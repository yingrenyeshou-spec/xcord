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
function tetrisHistoryReason(reason, isWinner) {
  return reason === "disconnect" && isWinner ? "opponent-disconnect" : reason;
}

function tetrisRatingHistoryKey(userId, isGuest, guestKeyHash) {
  return isGuest ? `guest:${guestKeyHash}` : `user:${userId}`;
}

module.exports = {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  applyTetrisDisconnectPenalty,
  tetrisHistoryReason,
  tetrisRatingHistoryKey,
};
