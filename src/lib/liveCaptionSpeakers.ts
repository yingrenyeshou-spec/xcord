// 複数人配信の字幕を「話者ごと・色分け」で扱う純粋ロジック。
// UI (LiveRoomClient) からも node テストからも使えるよう、React/DOM には依存しない。
//
// 方針:
// - 話者は LiveKit の DataReceived で渡される participant.identity から決める。
//   (パケット内の自己申告は信用しない。なりすまし防止)
// - OBS入力 (`${hostId}:obs`) は配信者本人として扱う。
// - 色は [配信者, 共同配信者1, 2, ...] の順で固定。同じ人は常に同じ色。

// 途中字幕の保持時間。短すぎると発話の切れ目で字幕が消えては出る
// 点滅になる。送信側は表示中 interim を定期再送するので、ここは
// 再送が止まった（本当に終わった）ときの後始末までの猶予。
export const CAPTION_INTERIM_MS = 3500;
export const CAPTION_MAX_VISIBLE = 3;

export type CaptionSpeakerColor = { id: string; text: string; chip: string; chipText: string };

// 暗い映像の上でも読める明るい色。先頭が配信者。
export const CAPTION_SPEAKER_COLORS: readonly CaptionSpeakerColor[] = [
  { id: "sky", text: "#bae6fd", chip: "#0284c7", chipText: "#ffffff" },
  { id: "rose", text: "#fecdd3", chip: "#e11d48", chipText: "#ffffff" },
  { id: "lime", text: "#d9f99d", chip: "#65a30d", chipText: "#ffffff" },
  { id: "amber", text: "#fde68a", chip: "#d97706", chipText: "#ffffff" },
  { id: "violet", text: "#ddd6fe", chip: "#7c3aed", chipText: "#ffffff" },
  { id: "teal", text: "#99f6e4", chip: "#0d9488", chipText: "#ffffff" },
] as const;

export type CaptionSpeaker = {
  id: string;
  name: string;
  final: string;
  interim: string;
  finalUntil: number;
  interimUntil: number;
  updatedAt: number;
};

export type CaptionPacket = {
  speakerId: string;
  name: string;
  final: string;
  interim: string;
};

/** `${hostId}:obs` を配信者IDに寄せる。 */
export function captionSpeakerKey(identity: string): string {
  return identity.endsWith(":obs") ? identity.slice(0, -4) : identity;
}

/** order = [配信者, ...共同配信者]。含まれない人は identity から安定して色を決める。 */
export function captionSpeakerColor(identity: string, order: readonly string[]): CaptionSpeakerColor {
  const key = captionSpeakerKey(identity);
  const idx = order.indexOf(key);
  if (idx >= 0) return CAPTION_SPEAKER_COLORS[idx % CAPTION_SPEAKER_COLORS.length];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return CAPTION_SPEAKER_COLORS[hash % CAPTION_SPEAKER_COLORS.length];
}

/**
 * 字幕パケットを状態へ反映する。話者ごとに final/interim を持ち、
 * 他の話者の字幕を消さない。変化が無ければ同じ配列参照を返す。
 * final が空で interim も空なら、その話者の途中字幕だけを消す。
 */
export function applyCaptionPacket(
  state: readonly CaptionSpeaker[],
  packet: CaptionPacket,
  now: number,
  finalMs: (text: string) => number,
): readonly CaptionSpeaker[] {
  const id = captionSpeakerKey(packet.speakerId);
  const prev = state.find((s) => s.id === id);
  const nextFinal = packet.final || prev?.final || "";
  const finalUntil = packet.final ? now + finalMs(packet.final) : prev?.finalUntil ?? 0;
  const interim = packet.interim;
  const interimUntil = interim ? now + CAPTION_INTERIM_MS : 0;
  const name = packet.name || prev?.name || "";
  if (prev && prev.final === nextFinal && prev.interim === interim && prev.name === name && !packet.final) {
    // 同じ途中字幕の定期再送（キープアライブ）は表示期限だけ延ばす。
    // これが無いと、話し続けていても途中字幕が期限切れで消えてしまう。
    if (interim && interimUntil > prev.interimUntil) {
      return state.map((sp) => (sp.id === id ? { ...sp, interimUntil, updatedAt: now } : sp));
    }
    return state;
  }
  if (!nextFinal && !interim && !prev) return state;
  const next: CaptionSpeaker = { id, name, final: nextFinal, interim, finalUntil, interimUntil, updatedAt: now };
  return prev ? state.map((s) => (s.id === id ? next : s)) : [...state, next];
}

/** 期限切れの字幕を落とす。何も変わらなければ同じ配列参照を返す。 */
export function pruneCaptionSpeakers(state: readonly CaptionSpeaker[], now: number): readonly CaptionSpeaker[] {
  let changed = false;
  const next: CaptionSpeaker[] = [];
  for (const s of state) {
    let { final, interim, finalUntil, interimUntil } = s;
    if (final && now >= finalUntil) { final = ""; finalUntil = 0; changed = true; }
    if (interim && now >= interimUntil) { interim = ""; interimUntil = 0; changed = true; }
    if (!final && !interim) { changed = true; continue; }
    next.push(final === s.final && interim === s.interim ? s : { ...s, final, interim, finalUntil, interimUntil });
  }
  return changed ? next : state;
}

/** 次に期限切れになる時刻 (なければ null)。タイマー1本で済ませるために使う。 */
export function nextCaptionExpiry(state: readonly CaptionSpeaker[]): number | null {
  let min: number | null = null;
  for (const s of state) {
    if (s.final && (min === null || s.finalUntil < min)) min = s.finalUntil;
    if (s.interim && (min === null || s.interimUntil < min)) min = s.interimUntil;
  }
  return min;
}

/**
 * 表示順: order (配信者→共同配信者) の並びで固定し、画面が入れ替わらないようにする。
 * 多すぎる場合は直近に更新された話者を優先して CAPTION_MAX_VISIBLE 人まで。
 */
export function visibleCaptionSpeakers(
  state: readonly CaptionSpeaker[],
  order: readonly string[],
  max = CAPTION_MAX_VISIBLE,
): CaptionSpeaker[] {
  const active = state.filter((s) => s.final || s.interim);
  const recent = [...active].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, max);
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length + 1 : i;
  };
  return recent.sort((a, b) => rank(a.id) - rank(b.id) || a.updatedAt - b.updatedAt);
}

/** 話者の表示名 (長すぎる名前は切る)。 */
export function captionSpeakerLabel(name: string, max = 12): string {
  const t = name.trim();
  if (!t) return "";
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
