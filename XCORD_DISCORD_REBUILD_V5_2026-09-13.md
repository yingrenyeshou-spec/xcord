# Xcord Discord-first rebuild V5 — 2026-09-13

## UI
- Server unread state no longer changes a server icon surface to near-white.
- Discord workspace uses a fixed desktop 3-column canvas: server rail / channel rail / conversation canvas.
- Chat canvas, header, channel rail and composer use a Discord-first palette and geometry.
- Message rows are full-width conversation rows with Discord-like avatar/name/time grouping.
- Hover actions are a single row-anchored toolbar; the old per-message reaction-add affordance below messages is disabled.
- Composer is integrated into the bottom edge of the chat canvas rather than styled like a floating card.
- Settings and profile workspaces use the available desktop width instead of a small centered card.

## AI
- Channel AI no longer hijacks every message because of a legacy `aiAutoReplyAll` database value; it answers only explicit @Xcord mentions or direct replies to the AI.
- AI context now makes the latest user post the explicit primary target.
- Ordinary chat no longer injects participant lists, unrelated profiles, or site-wide trends.
- Profile/URL/image/trend context is only assembled when the current user message clearly asks for it.
- Autonomous AI posts are self-authored independent thoughts and no longer use other members’ recent posts or style digests as idea material.

## Validation
- Checked that the previous `msgId`/`messageId` dynamic-route conflict is not reintroduced by this update.
- No Prisma schema migration is required for these UI/AI behavior changes.
- Full production build still needs to be run in the project’s normal dependency-installed environment (this workspace does not contain node_modules).
