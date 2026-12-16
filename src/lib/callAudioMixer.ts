// xcord内の通話（ボイスチャンネル/グループ通話）の相手の声を1本の音声トラックに
// ミックスして、配信へ流すための WebAudio ミキサー。ブラウザ専用。
//
// - 入力は「通話の相手 (remote peers) のストリーム」だけ。自分のマイクは
//   配信側のマイクトラックで別に送られるので、混ぜると二重になる。
// - 相手が入退室したら sync() で入力を差し替える。
// - 出力トラック (track) を LiveKit に publishTrack する。

export type MixerSource = { id: string; stream: MediaStream | null | undefined };

/** ストリームの音声トラック構成を表す文字列。変わったら入力ノードを作り直す。 */
export function audioTrackSignature(stream: Pick<MediaStream, "getAudioTracks"> | null | undefined): string {
  if (!stream) return "";
  return stream.getAudioTracks().filter((t) => t.readyState === "live").map((t) => t.id).sort().join(",");
}

export function clampMixerVolume(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.min(2, Math.max(0, v));
}

type Node = { sig: string; src: MediaStreamAudioSourceNode; gain: GainNode };

export class CallAudioMixer {
  private ctx: AudioContext | null = null;
  private dest: MediaStreamAudioDestinationNode | null = null;
  private master: GainNode | null = null;
  private nodes = new Map<string, Node>();
  private volume = 1;

  /** ミックス済みの音声トラック。ensure() 後に取得できる。 */
  get track(): MediaStreamTrack | null {
    return this.dest?.stream.getAudioTracks()[0] ?? null;
  }

  get sourceCount(): number {
    return this.nodes.size;
  }

  ensure(): MediaStreamTrack | null {
    if (!this.ctx) {
      const Ctor = typeof window !== "undefined" ? (window.AudioContext || (window as any).webkitAudioContext) : null;
      if (!Ctor) return null;
      this.ctx = new Ctor();
      this.dest = this.ctx.createMediaStreamDestination();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(this.dest);
    }
    void this.ctx.resume().catch(() => undefined);
    return this.track;
  }

  setVolume(v: number) {
    this.volume = clampMixerVolume(v);
    if (this.master) this.master.gain.value = this.volume;
  }

  sync(sources: readonly MixerSource[]) {
    if (!this.ctx || !this.master) return;
    const wanted = new Map<string, MediaStream>();
    for (const s of sources) if (s.stream && audioTrackSignature(s.stream)) wanted.set(s.id, s.stream);
    for (const [id, node] of this.nodes) {
      const stream = wanted.get(id);
      if (!stream || audioTrackSignature(stream) !== node.sig) {
        try { node.src.disconnect(); node.gain.disconnect(); } catch { /* 既に切断済み */ }
        this.nodes.delete(id);
      }
    }
    for (const [id, stream] of wanted) {
      if (this.nodes.has(id)) continue;
      try {
        const src = this.ctx.createMediaStreamSource(stream);
        const gain = this.ctx.createGain();
        src.connect(gain);
        gain.connect(this.master);
        this.nodes.set(id, { sig: audioTrackSignature(stream), src, gain });
      } catch { /* 音声トラックが無い・終了済みのストリームは無視 */ }
    }
  }

  dispose() {
    for (const node of this.nodes.values()) {
      try { node.src.disconnect(); node.gain.disconnect(); } catch { /* noop */ }
    }
    this.nodes.clear();
    try { this.master?.disconnect(); } catch { /* noop */ }
    this.dest?.stream.getTracks().forEach((t) => t.stop());
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null; this.dest = null; this.master = null;
  }
}
