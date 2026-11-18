// Safe JSON body parsing for API routes.
// Returns the parsed body, or null when the body is empty or invalid JSON
// (instead of throwing, which Next.js turns into a 500).
// Callers: return a 400 when null, unless the route legitimately works
// without a body — then treat null as {}.
//
// DoS protection: the body is read as a stream with a byte cap
// (MAX_JSON_BODY_BYTES, 1 MiB). If the body exceeds the cap, the stream is
// cancelled early (so a multi-hundred-MB body is never buffered into
// memory) and a JsonBodyTooLargeError (status 413) is thrown. Callers
// should catch it with isJsonBodyTooLargeError() and return a 413.
export const MAX_JSON_BODY_BYTES = 1_048_576; // 1 MiB

export class JsonBodyTooLargeError extends Error {
  readonly status = 413;
  constructor() {
    super("リクエストボディが大きすぎます");
    this.name = "JsonBodyTooLargeError";
  }
}

export function isJsonBodyTooLargeError(e: unknown): e is JsonBodyTooLargeError {
  return e instanceof JsonBodyTooLargeError;
}

export async function parseJsonBody(req: Request, maxBytes: number = MAX_JSON_BODY_BYTES): Promise<unknown | null> {
  // Content-Length が分かれば読む前に弾く (ボディを一切読まない)。
  const lenHeader = req.headers.get("content-length");
  if (lenHeader !== null) {
    const n = Number(lenHeader);
    if (Number.isFinite(n) && n > maxBytes) throw new JsonBodyTooLargeError();
  }
  try {
    const stream = req.body;
    if (!stream) return null;
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          // 巨大ボディはここで打ち切り、残りを読まない (メモリ枯渇防止)。
          await reader.cancel().catch(() => {});
          throw new JsonBodyTooLargeError();
        }
        chunks.push(value);
      }
    }
    if (total === 0) return null;
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      buf.set(c, off);
      off += c.byteLength;
    }
    const text = new TextDecoder().decode(buf);
    if (!text.trim()) return null;
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof JsonBodyTooLargeError) throw e;
    return null;
  }
}
