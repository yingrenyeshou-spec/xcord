const noStore = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...noStore, "Content-Type": "application/json; charset=utf-8" },
  });
}

function copyVideoHeaders(upstream) {
  const headers = new Headers({
    ...noStore,
    "Content-Type": upstream.headers.get("content-type") || "video/mp4",
    "Accept-Ranges": upstream.headers.get("accept-ranges") || "bytes",
    "Content-Disposition": "inline",
    "Cross-Origin-Resource-Policy": "same-origin",
  });

  for (const name of ["content-length", "content-range", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

export default {
  async fetch(request, env) {
    const requestUrl = new URL(request.url);
    const match = requestUrl.pathname.match(/^\/api\/live\/rooms\/([A-Za-z0-9_-]{1,128})\/archive$/);
    if (!match) return new Response("Not found", { status: 404 });
    if (request.method !== "GET") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET" } });
    }

    let origin;
    try {
      origin = new URL(env.XCORD_ORIGIN_URL || "");
      if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("invalid origin");
    } catch {
      return jsonError("Archive edge is not configured", 503);
    }
    if (!env.LIVE_ARCHIVE_EDGE_SECRET) {
      return jsonError("Archive edge secret is not configured", 503);
    }

    try {
      const sourceUrl = new URL(
        `/api/live/rooms/${encodeURIComponent(match[1])}/archive/sign`,
        origin.origin,
      );
      const authHeaders = new Headers({ Accept: "application/json" });
      const cookie = request.headers.get("Cookie");
      if (cookie) authHeaders.set("Cookie", cookie);
      authHeaders.set("X-Xcord-Archive-Edge-Secret", env.LIVE_ARCHIVE_EDGE_SECRET);

      // Render performs only the short authorization + URL-signing request.
      // The large MP4 response is fetched directly by this Worker.
      const source = await fetch(sourceUrl.toString(), {
        method: "GET",
        headers: authHeaders,
        redirect: "manual",
        cf: { cacheTtl: 0, cacheEverything: false },
      });
      if (!source.ok) {
        return new Response(source.body, {
          status: source.status,
          headers: {
            ...noStore,
            "Content-Type": source.headers.get("content-type") || "application/json",
          },
        });
      }

      const payload = await source.json();
      let objectUrl;
      try {
        objectUrl = new URL(payload.url);
        if (objectUrl.protocol !== "https:" || objectUrl.username || objectUrl.password) {
          throw new Error("invalid signed URL");
        }
      } catch {
        return jsonError("Archive storage returned an invalid URL", 502);
      }

      const storageHeaders = new Headers();
      for (const name of ["Range", "If-Range"]) {
        const value = request.headers.get(name);
        if (value) storageHeaders.set(name, value);
      }
      const upstream = await fetch(objectUrl.toString(), {
        method: "GET",
        headers: storageHeaders,
        redirect: "error",
      });

      if (!upstream.ok && upstream.status !== 206) {
        await upstream.body?.cancel();
        return jsonError(
          upstream.status === 404 ? "Archive object not found" : "Could not read archive object",
          upstream.status === 404 ? 404 : 502,
        );
      }

      return new Response(upstream.body, {
        status: upstream.status,
        headers: copyVideoHeaders(upstream),
      });
    } catch {
      return jsonError("Archive playback failed", 502);
    }
  },
};
