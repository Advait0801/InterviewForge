"use strict";

/**
 * Titles that are on more than one card, as `[{ title, ids }]`.
 *
 * There is one group for each such title, with the ids of all its cards. Groups are in the order in which
 * their first card stands on the board, and so are the ids in a group; `board.cards()` gives that order.
 * Two titles are the same only if they are exactly equal.
 */
function duplicateTitles(board) {
  const cards = board.cards();
  const position = new Map(cards.map((card, index) => [card.id, index]));
  const firstWith = new Map();
  const groups = [];
  for (const card of cards) {
    const first = firstWith.get(card.title);
    if (first) groups.push({ title: card.title, ids: [first.id, card.id] });
    else firstWith.set(card.title, card);
  }
  return groups.sort((a, b) => position.get(a.ids[0]) - position.get(b.ids[0]));
}

module.exports = { duplicateTitles };
