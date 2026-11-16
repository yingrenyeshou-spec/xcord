// Safe JSON body parsing for API routes.
// Returns the parsed body, or null when the body is empty or invalid JSON
// (instead of throwing, which Next.js turns into a 500).
// Callers: return a 400 when null, unless the route legitimately works
// without a body — then treat null as {}.
export async function parseJsonBody(req: Request): Promise<unknown | null> {
  try {
    const text = await req.text();
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}
