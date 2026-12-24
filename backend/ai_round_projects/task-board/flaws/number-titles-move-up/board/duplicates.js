"use strict";

/**
 * Titles that are on more than one card, as `[{ title, ids }]`.
 *
 * There is one group for each such title, with the ids of all its cards. Groups are in the order in which
 * their first card stands on the board, and so are the ids in a group; `board.cards()` gives that order.
 * Two titles are the same only if they are exactly equal.
 */
function duplicateTitles(board) {
  const byTitle = Object.create(null);
  for (const card of board.cards()) {
    byTitle[card.title] ??= [];
    byTitle[card.title].push(card.id);
  }
  return Object.entries(byTitle)
    .filter(([, ids]) => ids.length > 1)
    .map(([title, ids]) => ({ title, ids }));
}

module.exports = { duplicateTitles };
