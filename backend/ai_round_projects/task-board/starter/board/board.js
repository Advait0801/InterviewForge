"use strict";
const { UnknownCard, UnknownColumn } = require("./errors");

/** The state. Change it through commands (commands.js), or it can't be undone. */
class Board {
  constructor(columnNames) {
    /** From left to right. A card is `{ id, title, done }`, and the top one comes first. */
    this.columns = columnNames.map((name) => ({ name, cards: [] }));
    /** Cards that were put away, the latest at the end. */
    this.archive = [];
    this.nextId = 1;
  }

  column(name) {
    const found = this.columns.find((column) => column.name === name);
    if (!found) throw new UnknownColumn(name);
    return found;
  }

  /** Where a card is: `{ column, index, card }`. */
  find(id) {
    for (const column of this.columns) {
      const index = column.cards.findIndex((card) => card.id === id);
      if (index >= 0) return { column, index, card: column.cards[index] };
    }
    throw new UnknownCard(id);
  }

  /** Every card on the board, column by column from the left and from top to bottom. */
  cards() {
    return this.columns.flatMap((column) => column.cards);
  }
}

module.exports = { Board };
