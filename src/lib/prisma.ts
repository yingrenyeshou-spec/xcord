import { PrismaClient } from "@prisma/client";

const globalForPrisma = global as unknown as { prisma: PrismaClient };

// 投稿のゴミ箱 (2026-11-21): Post.deletedAt によるソフトデリート。
// deletedAt が付いた投稿は「ゴミ箱行き」で、通常の取得からは一切見えない。
// これを各クエリに書き忘れないよう、Post の読み取り系にだけ拡張を掛ける:
//   - findMany / findFirst / count / aggregate / groupBy:
//     呼び出し側が deletedAt を明示していない限り where に deletedAt: null を足す。
//   - findUnique (where には一意キーしか書けないため注入不可):
//     結果に deletedAt を強制的に含めて返し、付いていれば null を返す。
//   - 明示の抜け道: 呼び出し側が where に deletedAt を書いた場合は
//     そのまま通す (ゴミ箱一覧・復元・完全削除・パージが使う)。
//   - 返却値から deletedAt は取り除く (呼び出し側が select で明示した場合を除く)。
//     → 既存 API の返却形は変わらない。
// 書き込み系 (create / update / delete / upsert) には掛けない。
// ゴミ箱への移動・復元・完全削除は各 API が update / delete を直接使う。
// なお $transaction 内の tx クライアントには拡張が及ばない場合があるため、
// トランザクション内で Post を読む箇所は deletedAt を明示すること。
function whereMentionsDeletedAt(where: any): boolean {
  if (!where || typeof where !== "object") return false;
  if ("deletedAt" in where) return true;
  for (const key of ["AND", "OR", "NOT"]) {
    const v = (where as any)[key];
    if (Array.isArray(v)) {
      if (v.some(whereMentionsDeletedAt)) return true;
    } else if (v && typeof v === "object") {
      if (whereMentionsDeletedAt(v)) return true;
    }
  }
  return false;
}

function selectRequestsDeletedAt(args: any): boolean {
  const sel = args?.select;
  return !!sel && typeof sel === "object" && sel.deletedAt === true;
}

// select がある場合は deletedAt を強制的に含める (findUnique の事後判定用)。
// 返却後に stripDeletedAt で取り除くため、呼び出し側の見た目は変わらない。
function ensureDeletedAtSelected(args: any): void {
  if (args?.select && typeof args.select === "object" && !selectRequestsDeletedAt(args)) {
    args.select = { ...args.select, deletedAt: true };
  }
}

function stripDeletedAt<T>(result: T, requested: boolean): T {
  if (requested || !result || typeof result !== "object") return result;
  if (Array.isArray(result)) {
    for (const item of result) {
      if (item && typeof item === "object") delete (item as any).deletedAt;
    }
    return result;
  }
  delete (result as any).deletedAt;
  return result;
}

function withNotDeleted(args: any): any {
  if (!args || typeof args !== "object") return { where: { deletedAt: null } };
  if (whereMentionsDeletedAt(args.where)) return args;
  return { ...args, where: { AND: [args.where ?? {}, { deletedAt: null }] } };
}

const basePrisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

export const prisma = basePrisma.$extends({
  query: {
    post: {
      async findMany({ args, query }: any) {
        const requested = selectRequestsDeletedAt(args);
        ensureDeletedAtSelected(args);
        return stripDeletedAt(await query(withNotDeleted(args)), requested);
      },
      async findFirst({ args, query }: any) {
        const requested = selectRequestsDeletedAt(args);
        ensureDeletedAtSelected(args);
        const result = await query(withNotDeleted(args));
        if (result && !whereMentionsDeletedAt(args?.where) && (result as any).deletedAt) return null;
        return stripDeletedAt(result, requested);
      },
      async findUnique({ args, query }: any) {
        const requested = selectRequestsDeletedAt(args);
        ensureDeletedAtSelected(args);
        const result = await query(args);
        if (result && (result as any).deletedAt) return null;
        return stripDeletedAt(result, requested);
      },
      async count({ args, query }: any) {
        return query(withNotDeleted(args));
      },
      async aggregate({ args, query }: any) {
        return query(withNotDeleted(args));
      },
      async groupBy({ args, query }: any) {
        return query(withNotDeleted(args));
      },
    },
  },
});

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = basePrisma;
