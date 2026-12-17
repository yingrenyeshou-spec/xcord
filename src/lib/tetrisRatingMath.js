const TETRIS_RATING_LOSS_CAP = 20;
const TETRIS_PROVISIONAL_GAMES = 10;

function tetrisRatingK(games, rating) {
  if (games < TETRIS_PROVISIONAL_GAMES) return 28;
  return rating >= 2100 ? 18 : 24;
}

function capTetrisLoss(loss) {
  return Math.min(TETRIS_RATING_LOSS_CAP, Math.max(0, loss));
}

module.exports = {
  TETRIS_RATING_LOSS_CAP,
  tetrisRatingK,
  capTetrisLoss,
};
