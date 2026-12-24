"use strict";

/** The board as text, one line per card: `Doing: 3 Write the invitation (done)`. */
function toText(board) {
  return board.columns
    .flatMap((column) => column.cards.map((card) => `${column.name}: ${card.id} ${card.title}${card.done ? " (done)" : ""}`))
    .join("\n");
}

/** How far each column is: `[{ name, cards, done }]`. */
function progress(board) {
  return board.columns.map(({ name, cards }) => ({
    name,
    cards: cards.length,
    done: cards.filter((card) => card.done).length,
  }));
}

module.exports = { toText, progress };
