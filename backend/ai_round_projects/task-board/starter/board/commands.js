"use strict";
const { BadChange } = require("./errors");

/** The changes. Each function returns a command for History.run(). */

function addCard(columnName, title) {
  let id;
  return {
    apply(board) {
      const { cards } = board.column(columnName);
      checkTitle(title);
      id ??= board.nextId++; // the same card again when it's redone
      cards.push({ id, title, done: false });
    },
    undo(board) {
      board.column(columnName).cards.pop();
    },
  };
}

/** Move a card to a place in a column; without an index, to the bottom. */
function moveCard(id, columnName, index = Infinity) {
  let from;
  return {
    apply(board) {
      const target = board.column(columnName);
      from = board.find(id);
      from.column.cards.splice(from.index, 1);
      target.cards.splice(Math.min(index, target.cards.length), 0, from.card);
    },
    undo(board) {
      const { column, index: at } = board.find(id);
      column.cards.splice(at, 1);
      from.column.cards.splice(from.index, 0, from.card);
    },
  };
}

function renameCard(id, title) {
  return changeCard(id, () => ({ title: checkTitle(title) }));
}

function finishCard(id) {
  return changeCard(id, () => ({ done: true }));
}

function removeCard(id) {
  let from;
  return {
    apply(board) {
      from = board.find(id);
      from.column.cards.splice(from.index, 1);
    },
    undo() {
      from.column.cards.splice(from.index, 0, from.card);
    },
  };
}

function changeCard(id, changes) {
  let before;
  return {
    apply(board) {
      const { card } = board.find(id);
      const after = changes();
      before = { ...card };
      Object.assign(card, after);
    },
    undo(board) {
      Object.assign(board.find(id).card, before);
    },
  };
}

function checkTitle(title) {
  if (typeof title !== "string" || !title.trim()) throw new BadChange("A card needs a title");
  return title;
}

module.exports = { addCard, moveCard, renameCard, finishCard, removeCard };
