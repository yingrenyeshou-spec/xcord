// 2026-12-13 連続スイープ 2341 #2/#11/#17: パスワード変更による
// セッション・切替/復旧トークンの失効と、トークン発行・activate・
// 端末ログアウトの競合対策。関係する全経路がユーザー単位の
// アドバイザリロック "account-credential:<userId>" を Tx 内で取り、
// ロック内でセッション存続・passwordHash・トークン存続を再確認する。
// これにより「失効コミット後に発行された有効トークンが残る」
// 「rotation CAS に負けた側の孤児 LoginSession が残る」を防ぐ。

type TxLike = any;

/** ユーザー単位の認証情報ロックを取る。必ずトランザクション内で呼ぶこと。 */
export async function lockAccountCredential(tx: TxLike, userId: string): Promise<void> {
  const key = "account-credential:" + userId;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
}
