// マイク／カメラ取得失敗時のエラー文言。
// 2026-12-07 blitz I班 #14(a): 従来はエラー種別を見ず同一の汎用文言で、
// 学校PCで拒否された場合に再試行の道筋が無かった。getUserMedia の
// DOMException.name ごとに文言＋設定案内を出し分ける。
// DM通話（CallModal）とボイス参加（VoiceCallContext）で共用する。

const MEDIA_ERROR_NAMES = new Set([
  "NotAllowedError",
  "NotFoundError",
  "NotReadableError",
  "OverconstrainedError",
  "SecurityError",
  // 2026-12-15 DM通話調査: AbortError (OS／他アプリによる中断) と
  // NotSupportedError (ブラウザ非対応) も理由ごとの案内を出す。
  "AbortError",
  "NotSupportedError",
]);

/** getUserMedia 由来のエラーかどうか（name で判定する）。 */
export function isMediaError(e: unknown): boolean {
  return MEDIA_ERROR_NAMES.has((e as { name?: string } | null)?.name ?? "");
}

export function callMediaErrorMessage(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  switch (name) {
    case "NotAllowedError":
      return "マイク・カメラの使用が許可されていません。ブラウザのアドレスバー左のアイコンからサイト設定を開き、マイクとカメラを「許可」にしてから、もう一度お試しください。";
    case "NotFoundError":
      return "マイク／カメラが見つかりません。デバイスが接続されているか確認して、もう一度お試しください。";
    case "NotReadableError":
      return "マイク／カメラが他のアプリで使われています。他のアプリを閉じて、もう一度お試しください。";
    case "OverconstrainedError":
      return "マイク／カメラの条件に合うデバイスがありません。設定を確認して、もう一度お試しください。";
    case "AbortError":
      return "マイク／カメラの取得が中断されました。他のアプリが使っていないか確認して、もう一度お試しください。";
    case "NotSupportedError":
      return "このブラウザではマイク・カメラが使えません。別のブラウザで開き直してください。";
    case "SecurityError":
      return "安全でない接続のためマイク・カメラが使えません。https で開き直してください。";
    default:
      return "マイク・カメラへのアクセス、または通信の確立に失敗しました";
  }
}
