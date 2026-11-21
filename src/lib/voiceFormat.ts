// 通話時間の表示用ユーティリティ（D5 2026-11-21）。
// CallModal.tsx の formatDuration と同じ mm:ss 形式に揃える。
// 1時間以上は h:mm:ss。
export function formatCallDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}
