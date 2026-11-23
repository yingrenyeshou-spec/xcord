// 2026-11-24 0541 #13: 相手映像の表示判定（純粋関数。プローブで直接検証する）。
// MediaStream が存在するだけでは映像があるとは限らない。
// - 音声のみ通話では映像トラック自体が無い
// - カメラOFFでは送信側が track.enabled=false にし、受信側トラックは muted になる
// - 画面共有終了時（音声のみ参加時の replaceTrack(null)）はトラックが ended になる
// いずれも黒い画面・最終フレームを出さずアバター表示にする。
export function hasLiveVideoTrack(stream: MediaStream | null | undefined): boolean {
  if (!stream) return false;
  return stream
    .getVideoTracks()
    .some((t) => t.readyState === "live" && !t.muted && t.enabled);
}

export function shouldShowRemoteVideo(args: {
  stream?: MediaStream | null;
  remoteVideoEnabled: boolean;
  remoteScreenSharing: boolean;
}): boolean {
  if (!hasLiveVideoTrack(args.stream)) return false;
  // 画面共有中は映像トラックが画面内容そのものなので、カメラOFFでも表示する。
  // カメラ映像のときだけ相手の call:video 状態を見る。
  return args.remoteScreenSharing || args.remoteVideoEnabled;
}
