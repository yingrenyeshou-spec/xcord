export function normalizeHandle(value?: string | null): string {
  return (value || "").trim().replace(/^@+/, "");
}
