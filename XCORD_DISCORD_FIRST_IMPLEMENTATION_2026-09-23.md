# Xcord Discord-first implementation — 2026-09-23

Implemented against the supplied `xcord-v4.zip` using `XCORD_PRODUCT_UX_DESIGN_SPEC_v1.1_DISCORD_FIRST.docx` as the source of truth.

## Implemented

- Canonicalized the desktop shell to Discord-first instead of switching between discord/x/hybrid layouts.
- Kept the legacy `uiMode` data for compatibility, but the visual shell now always renders the Discord-first experience.
- Server rail unread state no longer recolors / washes out the server icon. Unread is communicated with a rail indicator and a small dot only.
- Removed the rounded/banner-heavy server header treatment from the conversation shell.
- Normalized the channel rail to 240px and the channel header to 48px.
- Reworked server message markup so the hover toolbar is anchored to `.message-body-wrapper`, not `.message-row` / viewport coordinates. This prevents toolbar drift for long messages, replies, attachments and reactions.
- Removed the permanent reaction-add affordance below messages in the Discord-first chat.
- Message hover toolbar is hidden until hover/focus (or touch selection), and desktop message clicks no longer toggle it.
- Composer is integrated into the bottom of the conversation canvas rather than rendered as a floating card.
- Emoji picker is rendered through a fixed portal anchored to its trigger, so it can escape overflow containers and stay visible at screen edges.
- DM messages use the same no-bubble conversation treatment and toolbar geometry.
- Settings UI-mode selector was removed in favor of one canonical Discord-first experience; appearance/theme remains configurable.
- Settings workspace uses the full desktop viewport with a left navigation + wide content workspace.
- Added a dedicated `src/app/discord-first.css` canonical design layer instead of continuing to pile CSS overrides into `globals.css`.
- AI channel replies now use only the latest three messages and a strict TARGET LOCK. Site-wide learning context and participant inference are no longer injected into ordinary channel replies.
- AI post replies only load rich auxiliary context when the user's post explicitly indicates an image/link/quote/summary-style request; ordinary replies stay focused on the target thread.

## Validation

- Source tree and route structure were re-scanned after edits.
- The security-hardened source was used as the merge base, so the SSRF, redirect, upload, HSTS, and dependency fixes remain included.
- `npm install --package-lock-only --ignore-scripts --no-audit` regenerated the lockfile, followed by a clean `npm ci`.
- `npm run build` completed successfully after wiring the channel read-state mutation and fixing the emoji portal container and upload-button props.
- `npm audit --omit=dev` reported 0 vulnerabilities.
- A development smoke test returned `200` for `/api/health` and `/login`.
