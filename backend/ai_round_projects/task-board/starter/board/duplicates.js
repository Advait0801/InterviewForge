"use strict";

/**
 * Titles that are on more than one card, as `[{ title, ids }]`.
 *
 * There is one group for each such title, with the ids of all its cards. Groups are in the order in which
 * their first card stands on the board, and so are the ids in a group; `board.cards()` gives that order.
 * Two titles are the same only if they are exactly equal.
 */
function duplicateTitles(board) {
  const groups = [];
  const cards = board.cards();
  cards.forEach((card, index) => {
    const isFirst = cards.findIndex((other) => other.title === card.title) === index;
    if (!isFirst) return;
    const ids = cards.filter((other) => other.title === card.title).map((other) => other.id);
    if (ids.length > 1) groups.push({ title: card.title, ids });
  });
  return groups;
}

module.exports = { duplicateTitles };
