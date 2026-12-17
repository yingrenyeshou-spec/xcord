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
  // 2026-12-15 日次 #12: 権限変更級の操作が監査ログに残っていなかった分。
  | "member.role_assign" | "member.role_unassign"
  | "emoji.create" | "emoji.delete"
  | "event.create" | "event.delete"
  | "webhook.create" | "webhook.delete"
  | "bot.create" | "bot.delete"
  | "invite.regenerate" | "invite.vanity"
  | "thread.archive" | "thread.unarchive"
  // 2026-12-10 日次 #1: サイト管理者の操作 (serverId が NULL の監査ログ)。
  | "admin.verification.approve" | "admin.verification.reject"
  | "admin.report.dismiss" | "admin.report.remove"
  | "admin.support.password_reset"
  | "admin.broadcast"
  | "admin.update_notes.publish"
  | "admin.ai.settings" | "admin.ai.autopost" | "admin.ai.xai_test"
  | "admin.site_redirect"
  // 2026-12-17 日次 #14: 認証バッジの直接付与・解除。
  | "admin.user.verify" | "admin.user.unverify"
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
  "member.role_assign": "ロールを付与",
  "member.role_unassign": "ロールを剥奪",
  "emoji.create": "絵文字を追加",
  "emoji.delete": "絵文字を削除",
  "event.create": "イベントを作成",
  "event.delete": "イベントを削除",
  "webhook.create": "Webhookを作成",
  "webhook.delete": "Webhookを削除",
  "bot.create": "Botを作成",
  "bot.delete": "Botを削除",
  "invite.regenerate": "招待リンクを再生成",
  "invite.vanity": "カスタム招待リンクを変更",
  "thread.archive": "スレッドをアーカイブ",
  "thread.unarchive": "スレッドのアーカイブを解除",
  // 2026-12-10 日次 #1: サイト管理者の操作。
  "admin.verification.approve": "認証バッジの申請を承認",
  "admin.verification.reject": "認証バッジの申請を却下",
  "admin.report.dismiss": "通報を問題なしとして閉じた",
  "admin.report.remove": "通報対象を削除",
  "admin.support.password_reset": "パスワードをリセット",
  "admin.broadcast": "全体通知を送信",
  "admin.site_redirect": "サイト移転案内を変更",
  "admin.update_notes.publish": "更新ノートのお知らせを公開",
  "admin.ai.settings": "AI設定を変更",
  "admin.ai.autopost": "AI自動投稿を今すぐ実行",
  "admin.ai.xai_test": "xAI接続テストを実行",
  "admin.user.verify": "青い認証バッジを直接付与",
  "admin.user.unverify": "青い認証バッジを直接解除",
  // 2026-12-11 Wiki 改善第1波。
  "wiki.delete": "Wiki ページを削除",
};
