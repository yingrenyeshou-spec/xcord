// テトリス・ゲスト戦闘力の引き継ぎ (claim) 判定 (2026-12-18)。
//
// ゲスト対戦はテトリス独立サイト側のみで、guestId (秘密) の sha256
// ハッシュで TetrisGuestRating を引く。ログイン後にその guestId を
// POST /api/tetris-standalone/claim-guest へ送ると、ゲストの戦績を
// アカウントの TetrisRating へ1回だけ移せる。判定はこの純関数に
// 切り出し、API ルートはトランザクション内で読んだ行を渡すだけにする
// (判定表の単体テスト: tests/tetris-guest-claim.test.mjs)。
//
// 判定順序が仕様:
// 1. ゲスト行が無い / 戦績ゼロ → no-guest-rating。1回限り枠は消費
//    しない (claim 成功後に同じ guestId で再送しても、ゲスト行は
//    削除済みなのでここに落ちて ok:true になる = 実質冪等)。
// 2. アカウントが claim 済み (guestClaimedAt あり) → already-claimed。
// 3. アカウントに既に戦績あり → account-has-rating。強いゲストを
//    後付けして戦闘力を付け替える二重取りを防ぐ。枠は消費しない
//    (このアカウントでは今後も claim できないが、guestClaimedAt は
//    立てないので判定理由が already-claimed に化けない)。
// 4. それ以外 → claim 可。ゲストの rating/wins/losses/peak/streak/
//    bestStreak をアカウント行へ移し、guestClaimedAt を立てて
//    ゲスト行を削除する (実行はルート側のトランザクション)。

export interface TetrisGuestClaimGuestRow {
  rating: number;
  wins: number;
  losses: number;
  peak: number;
  streak: number;
  bestStreak: number;
}

export interface TetrisGuestClaimAccountRow {
  wins: number;
  losses: number;
  guestClaimedAt: Date | string | null;
}

export type TetrisGuestClaimDecision =
  | { kind: "no-guest-rating" }
  | { kind: "already-claimed" }
  | { kind: "account-has-rating" }
  | { kind: "claim"; rating: number };

export function decideTetrisGuestClaim(
  guest: TetrisGuestClaimGuestRow | null | undefined,
  account: TetrisGuestClaimAccountRow | null | undefined,
): TetrisGuestClaimDecision {
  if (!guest || guest.wins + guest.losses <= 0) {
    return { kind: "no-guest-rating" };
  }
  if (account?.guestClaimedAt) {
    return { kind: "already-claimed" };
  }
  if (account && account.wins + account.losses > 0) {
    return { kind: "account-has-rating" };
  }
  return { kind: "claim", rating: guest.rating };
}
