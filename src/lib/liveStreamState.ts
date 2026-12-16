// ライブ配信の状態判定（表示バグ対策）。純粋関数＋ホスト不在の猶予管理。
// 2026-12-15: 「配信表示されなかったりのバグ多発。配信にリンク発行してくれ」対応。
//
// 背景:
// - OBS配信は LiveKit webhook (ingress_started) が届かないと status が
//   "starting" のままになり、一覧にも出ず視聴もできなかった。
//   → 参加者一覧に OBS 入力が居たら starting→live へ昇格させる。
// - 配信者がタブを閉じても status="live" のまま一覧に残り続けた。
//   → ホスト不在が続いたら ended にする。ただし一瞬の回線断で
//     終了扱いにしないよう、不在が連続した時間で判定する。
// - 開始前 (starting) のまま放置された配信が新規作成を永久に塞いだ。
//   → 一定時間過ぎたら期限切れとして終了扱いにする。
// - 視聴者数に OBS 入力 (creatorId:obs) が数えられていた。

export const LIVE_STARTING_TTL_MS = 30 * 60_000; // 開始前のまま30分で期限切れ
export const LIVE_HOST_ABSENT_GRACE_MS = 3 * 60_000; // ホスト不在3分連続で終了扱い

export function obsIdentity(creatorId: string): string {
  return `${creatorId}:obs`;
}

export function isHostIdentity(identity: string, creatorId: string): boolean {
  return identity === creatorId || identity === obsIdentity(creatorId);
}

/** 視聴者数（配信者本人・OBS 入力・共同配信者は数えない） */
export function countLiveViewers(
  identities: readonly string[],
  creatorId: string,
  coHostIds: readonly string[] = [],
): number {
  return identities.filter((id) => !isHostIdentity(id, creatorId) && !coHostIds.includes(id)).length;
}

export function hasHostParticipant(identities: readonly string[], creatorId: string): boolean {
  return identities.some((id) => isHostIdentity(id, creatorId));
}

/** OBS 入力が参加しているのに starting のままなら live へ昇格すべき */
export function shouldPromoteObsStream(
  status: string,
  identities: readonly string[],
  creatorId: string,
): boolean {
  return status === "starting" && identities.includes(obsIdentity(creatorId));
}

/** 開始前のまま放置された配信か */
export function isStaleStartingStream(
  status: string,
  createdAt: Date | string,
  now: number = Date.now(),
): boolean {
  if (status !== "starting") return false;
  const created = new Date(createdAt).getTime();
  return Number.isFinite(created) && now - created > LIVE_STARTING_TTL_MS;
}

// ホスト不在の開始時刻（プロセス内メモリ。単一インスタンス前提で、
// 再起動したら猶予がリセットされるだけなので安全側に倒れる）。
const hostAbsentSince = new Map<string, number>();

/**
 * live 中の配信について、参加者一覧から終了扱いにすべきか判定する。
 * ホストが居れば不在記録を消して false。居なければ不在開始を記録し、
 * 猶予時間を超えて不在が続いたときだけ true。
 * identities が null（LiveKit へ問い合わせ失敗）のときは判定しない。
 */
export function shouldEndHostAbsentStream(
  streamId: string,
  status: string,
  identities: readonly string[] | null,
  creatorId: string,
  now: number = Date.now(),
  absentSince: Map<string, number> = hostAbsentSince,
): boolean {
  if (status !== "live" || identities === null) return false;
  if (hasHostParticipant(identities, creatorId)) {
    absentSince.delete(streamId);
    return false;
  }
  const since = absentSince.get(streamId);
  if (since === undefined) {
    absentSince.set(streamId, now);
    return false;
  }
  if (now - since >= LIVE_HOST_ABSENT_GRACE_MS) {
    absentSince.delete(streamId);
    return true;
  }
  return false;
}

/** 配信の共有リンク（OGP付き公開ページ）のパス */
export function liveSharePath(streamId: string): string {
  return `/share/live/${encodeURIComponent(streamId)}`;
}

/** OGP に出してよい配信か（全体公開・非公開アカウントでない・終了前） */
export function canExposeLiveOg(stream: {
  status: string;
  visibility: string;
  creator?: { isPrivate?: boolean } | null;
}): boolean {
  return (
    (stream.status === "live" || stream.status === "starting") &&
    stream.visibility === "public" &&
    !stream.creator?.isPrivate
  );
}
