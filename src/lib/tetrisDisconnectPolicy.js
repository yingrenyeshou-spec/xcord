const TETRIS_RATING_HISTORY_WINDOW = 15;

function hasRepeatedTetrisDisconnect(previousResults, reason) {
  return reason === "disconnect"
    && Array.isArray(previousResults)
    && previousResults.filter((result) => result && result.reason === "disconnect").length >= 1;
}

function applyTetrisDisconnectPenalty(deltas, repeated) {
  if (!repeated) return deltas;
  const base = deltas.voidMatch
    ? { ...deltas, voidMatch: false, voidReason: null, winnerDelta: 0, loserDelta: 0 }
    : deltas;
  return {
    ...base,
    winnerDelta: base.winnerDelta + 5,
    loserDelta: base.loserDelta - 10,
    disconnectBonus: 5,
    disconnectPenalty: 10,
  };
}

// 履歴に残す reason。切断した側 (敗者) の行だけ "disconnect" を残し、勝者の行は
// "opponent-disconnect" にする。勝者の行も "disconnect" だと、相手に切断された人が
// 自分の最初の切断で「反復切断」と誤判定される。
function tetrisHistoryReason(a, b, c) {
  // 新形式: tetrisHistoryReason(playerUserId, loserUserId, reason)
  // 旧形式: tetrisHistoryReason(reason, isWinner) も受け付ける。
  if (arguments.length >= 3) {
    return c === "disconnect" && a !== b ? "opponent-disconnect" : c;
  }
  return a === "disconnect" && b ? "opponent-disconnect" : a;
}

// 1 試合ごとに別のキーにする。リマッチは同じ match.id を再利用するため、
// そのまま matchId を履歴の複合一意キー (matchId, ratingUserKey) に使うと
// 2 戦目以降の履歴が skipDuplicates で消え、15 戦ウィンドウが 1 行しか
// 数えなくなる (2026-12-18 修正)。
function tetrisHistoryMatchId(matchId, rematchCount) {
  const n = Number.isFinite(rematchCount) && rematchCount > 0 ? Math.floor(rematchCount) : 0;
  return `${matchId}:${n}`;
}

function tetrisRatingHistoryKey(userId, isGuest, guestKeyHash) {
  return isGuest ? `guest:${guestKeyHash}` : `user:${userId}`;
}

module.exports = {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  applyTetrisDisconnectPenalty,
  tetrisHistoryReason,
  tetrisHistoryMatchId,
  tetrisRatingHistoryKey,
};
