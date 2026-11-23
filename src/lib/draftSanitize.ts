// 下書きの pollDraft / extrasDraft の正規化ヘルパ。
// 2026-11-23 0341 #14: POST (src/app/api/drafts/route.ts) と PATCH
// (src/app/api/drafts/[id]/route.ts) で同じ検証を通すため、POST 側に
// あったローカル関数をここへ移した共有モジュール。POST の挙動は変えない。
export function sanitizePollDraft(input: any): any | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const question = typeof input.question === "string" ? input.question.trim().slice(0, 140) : "";
  const options = Array.isArray(input.options)
    ? input.options
        .filter((o: any) => typeof o === "string")
        .map((o: string) => o.trim().slice(0, 60))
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
      const images: string[] = Array.isArray(ex.images)
        ? ex.images.filter((u: any) => typeof u === "string").slice(0, 4)
        : [];
      const attachmentMeta = Array.isArray(ex.attachmentMeta)
        ? ex.attachmentMeta.filter((m: any) => m && typeof m.url === "string" && images.includes(m.url)).slice(0, 4)
        : [];
      const altByUrl =
        ex.altByUrl && typeof ex.altByUrl === "object" && !Array.isArray(ex.altByUrl)
          ? Object.fromEntries(
              Object.entries(ex.altByUrl)
                .filter(([k, v]) => typeof k === "string" && typeof v === "string" && images.includes(k))
                .map(([k, v]) => [k, (v as string).slice(0, 200)])
            )
          : {};
      return {
        content: typeof ex.content === "string" ? ex.content.slice(0, 500) : "",
        images,
        attachmentMeta,
        altByUrl,
      };
    })
    .filter((ex: any) => ex.content.trim() || ex.images.length > 0);
  return cleaned.length > 0 ? cleaned : null;
}
