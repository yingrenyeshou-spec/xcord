# Xcord social feature fixes — 2026-11-07

## Stories
- Fixed text-story creation being rejected: preset gradient values exceeded the old 40-character schema limit. The schema now accepts bounded `linear-gradient(135deg, #RRGGBB, ...)` values only.
- Enforced private-account visibility for story lists and individual story reads, including stories marked public by private accounts.
- Enforced the same visibility checks before story reactions, preventing reactions to stories the current user cannot view.
- Broadcast story deletion so other clients refresh their story lists.
- Removed redundant client-originated `story:new` emission; the server already broadcasts the persisted story.
- Added preview object-URL cleanup, safer file selection, busy-state close protection, and keyboard activation for the current user's story tile.
- Resume story playback when the pointer leaves the media area.

## Posts and attachments
- Prevented duplicate submissions even before React state updates; network/JSON failures now leave the draft in place and release the loading state.
- Added proper previews for video and document attachments in the composer.
- Changed attachment upload validation so posts can use the video/audio/PDF/ZIP types already advertised by the composer; profile, channel and emoji assets remain image-only.
- Made attachment updates use functional state updates, guarded concurrent uploads, and reset the file input so the same file can be selected again.
- Added server-side visibility checks for replies and quote posts, including private accounts and restricted-visibility posts.
- Fixed quote-only drafts not being saved and restored the quoted post when restoring a saved draft.

## Validation
- `node --check server.js`: passed.
- Preset story-gradient regex check: all five presets passed.
- Static feature assertions: passed.
- TypeScript parser check: no TS1xxx syntax/parser errors found.
- Full TypeScript/build validation could not complete because the archive's `node_modules` is incomplete and dependency installation timed out in this environment. Run `npm ci`, `npx prisma generate`, and `npm run build` before deploying.
