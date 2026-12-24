"use strict";

/**
 * A command that moves every finished card from the board to the end of `board.archive`, in the order of
 * `board.cards()`: column by column from the left, and from top to bottom. The other cards stay in their
 * columns, in the same order.
 *
 * Undoing it takes those cards off the archive and puts each back exactly where it was: from a column with
 * a, b, c and d, of which a and c are finished, b and d stay, and undo makes it a, b, c and d again. Like
 * every command it can be redone after that. When no card is finished, applying it changes nothing.
 */
function archiveFinished() {
  let before; // each column's cards as they were
  let moved;
  return {
    apply(board) {
      before = board.columns.map((column) => column.cards);
      moved = board.cards().filter((card) => card.done);
      for (const column of board.columns) column.cards = column.cards.filter((card) => !card.done);
      board.archive.push(...moved);
    },
    undo(board) {
      board.columns.forEach((column, i) => (column.cards = before[i]));
      board.archive.splice(board.archive.length - moved.length);
    },
  };
}

module.exports = { archiveFinished };
