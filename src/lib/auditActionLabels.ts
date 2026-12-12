// 監査ログのアクション種別と表示ラベル。
// サーバー専用の auditLog.ts から分離したクライアント安全なモジュール。
// Prisma を一切 import しないため、クライアントコンポーネントから読める。
export type AuditAction =
  | "role.create" | "role.update" | "role.delete"
  | "channel.create" | "channel.update" | "channel.delete"
  | "category.create" | "category.update" | "category.delete"
  | "server.update"
  | "member.kick" | "member.timeout" | "member.untimeout" | "member.ban" | "member.unban"
  | "invite.create" | "invite.delete"
  | "thread.archive" | "thread.unarchive"
  // 2026-12-10 日次 #1: サイト管理者の操作 (serverId が NULL の監査ログ)。
  | "admin.verification.approve" | "admin.verification.reject"
  | "admin.report.dismiss" | "admin.report.remove"
  | "admin.support.password_reset"
  | "admin.broadcast"
  | "admin.update_notes.publish"
  | "admin.ai.settings" | "admin.ai.autopost"
  // 2026-12-11 Wiki 改善第1波: Wiki ページの論理削除。
  | "wiki.delete";

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  "role.create": "ロールを作成",
  "role.update": "ロールを更新",
  "role.delete": "ロールを削除",
  "channel.create": "チャンネルを作成",
  "channel.update": "チャンネルを更新",
  "channel.delete": "チャンネルを削除",
  "category.create": "カテゴリーを作成",
  "category.update": "カテゴリーを更新",
  "category.delete": "カテゴリーを削除",
  "server.update": "サーバー設定を変更",
  "member.kick": "メンバーをキック",
  "member.timeout": "タイムアウトを設定",
  "member.untimeout": "タイムアウトを解除",
  "member.ban": "メンバーをBAN",
  "member.unban": "BANを解除",
  "invite.create": "招待を作成",
  "invite.delete": "招待を削除",
  "thread.archive": "スレッドをアーカイブ",
  "thread.unarchive": "スレッドのアーカイブを解除",
  // 2026-12-10 日次 #1: サイト管理者の操作。
  "admin.verification.approve": "認証バッジの申請を承認",
  "admin.verification.reject": "認証バッジの申請を却下",
  "admin.report.dismiss": "通報を問題なしとして閉じた",
  "admin.report.remove": "通報対象を削除",
  "admin.support.password_reset": "パスワードをリセット",
  "admin.broadcast": "全体通知を送信",
  "admin.update_notes.publish": "更新ノートのお知らせを公開",
  "admin.ai.settings": "AI設定を変更",
  "admin.ai.autopost": "AI自動投稿を今すぐ実行",
  // 2026-12-11 Wiki 改善第1波。
  "wiki.delete": "Wiki ページを削除",
};
