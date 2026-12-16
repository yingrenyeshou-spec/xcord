# Xcord live / OBS stability follow-up (2026-12-16)

## Changes in this branch

- Align the three failing privacy/upload regression assertions with the current implementation:
  - scheduled close-friends delivery uses the shared audience resolver with the explicit `close` visibility;
  - soft-deleted parent visibility is read through Prisma `findFirst` with both deleted and non-deleted rows included;
  - post edit and quote image upload setters apply functional updates against the latest state refs.
- Add a single OBS connect action that joins the LiveKit OBS room and starts the existing browser caption recognizer. OBS Studio's own Start Streaming button remains a separate action.
- Separate the live list and OBS dock elapsed-time clocks from their parent components so timer ticks do not rerender the full list or chat dock.
- Pause live-list refreshes and OBS-dock polling while the document is hidden.
- Use the real device-pixel ratio for automatic live quality sizing rather than forcing 2x on every display.
- Reduce the local speaking-ring microphone analyser from a per-frame loop to a 20Hz timer and suspend its sampling while the document is hidden.
- Add regression coverage for these behaviors.

## Explicit limitations / remaining architecture work

1. The current caption recognizer is the browser Web Speech API and reads the browser/OS default microphone. It does **not** transcribe the RTMP audio arriving from OBS Ingress. The one-click flow removes a second UI step, but browser microphone permission and the correct OS default input are still required. Direct OBS-ingress transcription needs a separate server-side audio consumer and a selected STT engine; it is not silently approximated here.
2. The OBS browser dock remains a read-only chat/status dock. Full room creation, stream lifecycle, caption controls, moderation, and comment sending inside OBS require a scoped, revocable control token and additional authenticated dock APIs.
3. Server voice/group calls still use peer-to-peer mesh. Migrating them to LiveKit SFU is a protocol migration (signaling, participant state, device controls, screen share, stage roles, reconnect behavior), not a safe one-file optimization. Keep 1:1 DM calls on P2P unless product requirements demand otherwise.
4. Live performance still requires real-device telemetry: publisher bitrate, received resolution/FPS, jitter-buffer delay, dropped frames, CPU and memory under multiple viewers. This branch does not claim to prove a production CPU or latency reduction without those measurements.

## Validation

The GitHub Actions pipeline should run `npm ci`, Prisma migrations/generate, TypeScript, `npm run gate:live`, all `tests/*.test.mjs`, and the production build. Do not merge unless all steps pass. The previous `main` head had 3/39 test failures and skipped the production build.
