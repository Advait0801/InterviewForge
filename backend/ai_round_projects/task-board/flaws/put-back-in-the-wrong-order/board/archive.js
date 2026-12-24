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
  const taken = []; // { column, index, card }
  return {
    apply(board) {
      taken.length = 0;
      for (const column of board.columns) {
        let index = column.cards.findIndex((card) => card.done);
        while (index >= 0) {
          const [card] = column.cards.splice(index, 1);
          taken.push({ column, index, card });
          board.archive.push(card);
          index = column.cards.findIndex((other) => other.done);
        }
      }
    },
    undo(board) {
      for (const { column, index, card } of taken) {
        column.cards.splice(index, 0, card);
        board.archive.pop();
      }
    },
  };
}

module.exports = { archiveFinished };
