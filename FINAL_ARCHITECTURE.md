# Xcord Final Architecture

This build treats PostgreSQL as the source of truth, uses API writes followed by canonical Socket.IO fan-out, tracks presence per socket, groups chat messages by author/time window, and stores account-switch capabilities as opaque hashed tokens. The live schema repair migration adds `ChannelMessage.isSystem`, the per-user device uniqueness, and AccountSwitchToken.

Backblaze B2 remains the external backup target. Change events are captured frequently and full snapshots are configured for ten-minute intervals.
