# Render deploy fix — 2026-09-12

## Cause
Next.js detected two routes with the same dynamic URL segment but different parameter names:

- `src/app/api/dm/messages/[msgId]/route.ts`
- `src/app/api/dm/messages/[messageId]/reactions/route.ts`

Both resolve under `/api/dm/messages/<dynamic-segment>`, so Next.js rejects the route tree with:

`You cannot use different slug names for the same dynamic path ('messageId' !== 'msgId').`

## Fix
The reactions endpoint was moved to:

`src/app/api/dm/messages/[msgId]/reactions/route.ts`

and its route parameter references were changed from `messageId` to `msgId`.

This keeps the endpoint URL unchanged:

`GET /api/dm/messages/<messageId>/reactions?emoji=...`

Only the internal Next.js dynamic-folder parameter name changed.

A scan of `src/app` confirms there are no remaining sibling dynamic-route name conflicts.

A full production build could not be executed in this environment because dependency installation timed out before `next` became available locally. The route-tree conflict itself was removed and the source structure was rechecked.
