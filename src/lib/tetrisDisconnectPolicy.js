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

function tetrisRatingHistoryKey(userId, isGuest, guestKeyHash) {
  return isGuest ? `guest:${guestKeyHash}` : `user:${userId}`;
}

module.exports = {
  TETRIS_RATING_HISTORY_WINDOW,
  hasRepeatedTetrisDisconnect,
  applyTetrisDisconnectPenalty,
  tetrisRatingHistoryKey,
};
