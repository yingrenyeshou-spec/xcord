# Xcord God Update

- DB schema drift repaired for ChannelMessage.isSystem and LoginSession device identity.
- Device identity now unique per account, not globally.
- Account switching no longer stores real NextAuth session tokens in localStorage.
- Presence tracks real sockets and avoids stale disconnect races.
- Socket.IO no longer trusts client-originated post/DM/group broadcast payloads as canonical data.
- Channel/DM/group writes fan out the database row after successful persistence.
- Story/Note avatars prefer fresh profile data.
- Story add control stays above the avatar without clipping.
- DM headers can resolve the target user directly.
- Chat UX receives a consistent motion/typography/focus layer.
- B2 full snapshot interval is configured for ten minutes.
