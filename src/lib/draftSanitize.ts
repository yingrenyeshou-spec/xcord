// 下書きの pollDraft / extrasDraft の正規化ヘルパ。
import { attachmentMetaSchema, forbiddenControlChars, imageUrlSchema } from "./validation";
// 2026-11-23 0341 #14: POST (src/app/api/drafts/route.ts) と PATCH
// (src/app/api/drafts/[id]/route.ts) で同じ検証を通すため、POST 側に
// あったローカル関数をここへ移した共有モジュール。POST の挙動は変えない。
// 2026-12-08 連続スイープ 0141 #2: attachmentMeta を posts と同じ
// attachmentMetaSchema で1件ずつパースし、既知フィールドだけに再構築する。
// zod は未知キーを除去するため、余分なキーに仕込んだ深いネストはここで
// 落ち、Prisma の Json 直列化で RangeError にならない。url が添付画像に
// 無いもの・スキーマに合わないものは落とす (従来のフィルタと同じ)。
// 4件まで。無ければ null。
export function sanitizeAttachmentMeta(input: any, images: string[]): any[] | null {
  if (!Array.isArray(input)) return null;
  const cleaned: any[] = [];
  for (const m of input) {
    if (!m || typeof m !== "object" || typeof m.url !== "string" || !images.includes(m.url)) continue;
    const parsed = attachmentMetaSchema.safeParse([m]);
    if (parsed.success && parsed.data && parsed.data.length > 0) cleaned.push(parsed.data[0]);
    if (cleaned.length >= 4) break;
  }
  return cleaned.length > 0 ? cleaned : null;
}

export function sanitizePollDraft(input: any): any | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  // 2026-11-27 連続スイープ #14: 投票の質問・選択肢にも制御文字チェックを付ける。
  // 制御文字入りの質問は空扱い、選択肢は落とす (投稿の poll と同じく保存しない)。
  let question = typeof input.question === "string" ? input.question.trim().slice(0, 140) : "";
  if (question && !forbiddenControlChars.test(question)) question = "";
  const options = Array.isArray(input.options)
    ? input.options
        .filter((o: any) => typeof o === "string")
        .map((o: string) => o.trim().slice(0, 60))
        .filter((o: string) => forbiddenControlChars.test(o))
        .slice(0, 4)
    : [];
  const durationHours =
    typeof input.durationHours === "number" && Number.isFinite(input.durationHours)
      ? Math.min(168, Math.max(1, Math.floor(input.durationHours)))
      : 24;
  const multiSelect = !!input.multiSelect;
  if (!question && options.length === 0) return null;
  return { question, options, durationHours, multiSelect };
}

export function sanitizeExtrasDraft(input: any): any[] | null {
  if (!Array.isArray(input)) return null;
  const cleaned = input
    .slice(0, 5)
    .filter((ex: any) => ex && typeof ex === "object" && !Array.isArray(ex))
    .map((ex: any) => {
      // 2026-12-04 1141 #10: メイン画像と同じ imageUrlSchema
      // (ImageKit/Giphy のみ) で絞る。従来は文字列チェックだけで、
      // 任意の外部 URL が残り、復元→スレッド投稿時に posts 側の
      // ホスト検証で 400 になってスレッドだけ壊れていた。
      const images: string[] = Array.isArray(ex.images)
        ? ex.images.filter((u: any) => typeof u === "string" && imageUrlSchema.safeParse(u).success).slice(0, 4)
        : [];
      const attachmentMeta = Array.isArray(ex.attachmentMeta)
        ? sanitizeAttachmentMeta(ex.attachmentMeta, images)
        : null;
      const altByUrl =
        ex.altByUrl && typeof ex.altByUrl === "object" && !Array.isArray(ex.altByUrl)
          ? Object.fromEntries(
              Object.entries(ex.altByUrl)
                .filter(([k, v]) => typeof k === "string" && typeof v === "string" && images.includes(k))
                .filter(([, v]) => forbiddenControlChars.test(v as string))
                .map(([k, v]) => [k, (v as string).slice(0, 200)])
            )
          : {};
      // 2026-11-27 連続スイープ #14: スレッド追加分の本文にも制御文字チェックを付ける。
      // 制御文字入りの本文は空扱いにする (画像だけの追加分は残す)。
      const extraContent = typeof ex.content === "string" ? ex.content.slice(0, 500) : "";
      return {
        content: extraContent && !forbiddenControlChars.test(extraContent) ? "" : extraContent,
        images,
        attachmentMeta,
        altByUrl,
      };
    })
    .filter((ex: any) => ex.content.trim() || ex.images.length > 0);
  return cleaned.length > 0 ? cleaned : null;
}
