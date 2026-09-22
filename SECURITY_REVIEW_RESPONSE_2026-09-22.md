# Xcord v4 Security Review Response — 2026-09-22

This tree is the supplied `xcord-v4.zip` hardened against the static-review findings that were actionable in source/configuration.

## Applied fixes

- AI image fetches are now restricted to an exact HTTPS host allowlist, with ImageKit's configured host trusted automatically.
- AI image fetches reject credentials, non-443 HTTPS ports, private/loopback/link-local/multicast/documentation IP ranges, excessive redirects, non-image MIME types, and responses above the 8.5 MB cap. DNS results are checked and the selected address is pinned for the HTTPS request.
- AI image data URLs accept only JPEG/PNG/GIF/WebP.
- HTTPS redirects no longer use `Host` or `X-Forwarded-Host` to build `Location`; the canonical HTTPS origin comes only from `NEXTAUTH_URL` or `RENDER_EXTERNAL_URL`.
- HSTS no longer uses `includeSubDomains` automatically.
- Upload requests have both a `Content-Length` fast-fail and a streaming request-body cap of 40.5 MB, plus process-wide/user concurrency limits. HTML uploads are not allowed.
- `next/image` no longer accepts an arbitrary HTTPS hostname wildcard. It is built from the configured ImageKit host and exact `AI_IMAGE_ALLOWED_HOSTS` entries.
- Dependency minimums/overrides were raised for the findings reviewed: `next-auth` 4.24.15, `postcss` 8.5.23, `socket.io-parser` 4.2.7, `nanoid` 3.3.18, `qs` 6.16.0, and `uuid` 11.1.1.

## Verification performed here

- `node --check server.js` passed.
- `next.config.js` loaded successfully with representative environment variables.
- Static checks confirmed the HTTPS redirect no longer constructs a destination from `Host`/`X-Forwarded-Host` and the `next/image` wildcard `hostname: "**"` is gone.
- The archive is rebuilt and tested with `unzip -t` after packaging.

## Validation limits

This environment could not reach the npm registry reliably, so a fresh `npm ci`, full production build, and live `npm audit` were not completed here. The lockfile was edited to the patched versions, but the `next-auth@4.24.15` integrity field could not be regenerated from the registry in this offline environment. Before production promotion, run a clean networked `npm ci` and `npm audit --omit=dev` and commit the npm-generated lockfile result.

## Next.js version note

The supplied tree is on Next.js 15.5.25. The current advisories checked during this review list 15.5.16 as the fix for several May 2026 RSC issues, 15.5.21 for the rewrite-host SSRF issue, and 15.5.24 for the August 2026 AVIF image-optimization RCE. Therefore 15.5.25 is above those specific patched versions. Keep the regular Next.js security-update process in place rather than downgrading it to address the pasted review.

## Required deployment environment

- `NEXTAUTH_URL` should be the canonical HTTPS origin.
- `IMAGEKIT_URL_ENDPOINT` should be set at build/runtime.
- Add only exact additional image-edit hosts to `AI_IMAGE_ALLOWED_HOSTS`, comma-separated.
- Run a clean networked install and security audit before promoting this archive.
