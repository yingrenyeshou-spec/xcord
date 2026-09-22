# Xcord v4 — Security hardening applied (2026-09-22)

This patch applies the static-review findings against the supplied `xcord-v4.zip`. It is intentionally defensive and does not claim that a dynamic penetration test or a live production audit was performed.

## Application fixes

- **AI image SSRF protection** (`src/lib/safeRemoteImage.ts`): HTTPS-only, exact host allowlist, no credentials, port 443 only, DNS resolution with private/link-local/loopback/multicast/documentation-range rejection, pinned DNS result for the TLS request, manual redirect handling with the same validation on each hop, 10s timeout, image MIME allowlist, and an 8.5 MB response cap.
- **AI data-URL validation**: only JPEG/PNG/GIF/WebP are accepted.
- **HTTPS redirect hardening** (`server.js`): redirect targets come only from `NEXTAUTH_URL` / `RENDER_EXTERNAL_URL`; `Host` and `X-Forwarded-Host` are never copied into `Location`.
- **HSTS** (`render.yaml`, `next.config.js`): `includeSubDomains` was removed so unrelated HTTP-only subdomains are not pinned accidentally.
- **Upload memory defense** (`src/app/api/upload/route.ts`): content-length fast-fail plus a streaming request-body cap (40.5 MB), maximum concurrent uploads (2 process-wide / 1 per user), and guaranteed slot release on every exit path. HTML uploads are removed from the allowlist.
- **Next image remote source policy** (`next.config.js`): the previous `hostname: "**"` wildcard is removed. Only the configured ImageKit host and exact hosts from `AI_IMAGE_ALLOWED_HOSTS` are enabled for `next/image`.

## Dependency hardening

- `next-auth` raised to `^4.24.15`, the 4.x security patch release.
- `postcss` raised to `^8.5.23`.
- `socket.io-parser` resolved to `4.2.7`.
- `nanoid` resolved to `3.3.18`.
- `qs` resolved to `6.16.0`.
- `uuid` resolved to `11.1.1` for NextAuth/ImageKit paths.

The patched versions correspond to the current published security guidance: NextAuth 4.24.15 fixes the 2026 email-normalization, malformed-Bearer, and OAuth provider-binding advisories; Socket.IO parser 4.2.7 fixes the zero-attachment memory exhaustion; PostCSS 8.5.23 contains the later source-map disclosure fix; nanoid 3.3.18 is above the affected <3.3.18 range; and qs 6.16.0 fixes the August 2026 DoS/array-limit issues.

## Verification limits

The container had no working npm registry access during this edit. Static JavaScript syntax checking succeeded for `server.js`; a full `npm ci` / `next build` / `npm audit` could not be completed here because registry access was unavailable. The `next-auth@4.24.15` lock entry therefore intentionally omits its integrity hash rather than embedding an unverified hash. In a networked environment, run a clean `npm install`/`npm ci` workflow to regenerate and verify the lockfile before production deployment.

## Deployment checklist

1. Set `NEXTAUTH_URL` to the canonical HTTPS origin.
2. Ensure `IMAGEKIT_URL_ENDPOINT` is set; that host is automatically trusted for AI image editing and `next/image`. Add only additional exact hosts to `AI_IMAGE_ALLOWED_HOSTS`.
3. Run `npm ci` on a clean tree and then `npm audit --omit=dev`.
4. Run the full build and regression-test login/session handling, Socket.IO, uploads, AI image editing, and image display before promoting to production.
