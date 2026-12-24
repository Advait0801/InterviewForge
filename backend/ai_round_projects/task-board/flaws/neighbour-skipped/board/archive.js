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
  let moved = [];
  return {
    apply(board) {
      moved = [];
      for (const { cards } of board.columns) {
        cards.forEach((card, index) => {
          if (!card.done) return;
          cards.splice(index, 1);
          moved.push({ cards, index, card });
        });
      }
      board.archive.push(...moved.map(({ card }) => card));
    },
    undo(board) {
      board.archive.length -= moved.length;
      // The last one taken goes back first, so every index is right again.
      for (const { cards, index, card } of [...moved].reverse()) cards.splice(index, 0, card);
    },
  };
}

module.exports = { archiveFinished };
