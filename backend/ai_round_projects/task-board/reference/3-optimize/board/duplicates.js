"use strict";

/**
 * Titles that are on more than one card, as `[{ title, ids }]`.
 *
 * There is one group for each such title, with the ids of all its cards. Groups are in the order in which
 * their first card stands on the board, and so are the ids in a group; `board.cards()` gives that order.
 * Two titles are the same only if they are exactly equal.
 */
function duplicateTitles(board) {
  const idsByTitle = new Map(); // keeps the order in which the titles were first seen
  for (const { id, title } of board.cards()) {
    const ids = idsByTitle.get(title);
    if (ids) ids.push(id);
    else idsByTitle.set(title, [id]);
  }
  return [...idsByTitle].filter(([, ids]) => ids.length > 1).map(([title, ids]) => ({ title, ids }));
}

module.exports = { duplicateTitles };
