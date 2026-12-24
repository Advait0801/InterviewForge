"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { Board } = require("../board/board");
const { addCard, finishCard, moveCard, removeCard, renameCard } = require("../board/commands");
const { BadChange, UnknownCard, UnknownColumn } = require("../board/errors");
const { History } = require("../board/history");
const { progress, toText } = require("../board/text");

describe("history", () => {
  let board;
  let history;
  beforeEach(() => {
    board = new Board(["To do", "Doing"]);
    history = new History(board);
    history.run(addCard("To do", "Invitations"));
    history.run(addCard("To do", "Music"));
  });
  const titles = () => board.columns.map((column) => column.cards.map((card) => card.title));

  test("changes show up on the board", () => {
    history.run(moveCard(1, "Doing"));
    history.run(finishCard(2));
    assert.equal(toText(board), "To do: 2 Music (done)\nDoing: 1 Invitations");
    assert.deepEqual(progress(board)[0], { name: "To do", cards: 1, done: 1 });
  });

  test("undo takes changes back one by one", () => {
    history.run(renameCard(1, "Letters"));
    history.run(moveCard(2, "To do", 0));
    assert.deepEqual(titles(), [["Music", "Letters"], []]);
    history.undo();
    assert.deepEqual(titles(), [["Letters", "Music"], []]);
    history.undo();
    assert.deepEqual(titles(), [["Invitations", "Music"], []]);
  });

  test("redo makes a change again", () => {
    history.run(removeCard(1));
    history.undo();
    assert.equal(history.redo(), true);
    assert.deepEqual(titles(), [["Music"], []]);
    assert.equal(history.redo(), false);
  });

  test("a new change after an undo leaves nothing to redo", () => {
    history.run(renameCard(1, "Letters"));
    history.undo();
    history.run(removeCard(1));
    assert.equal(history.canRedo, false);
    assert.equal(history.redo(), false);
    assert.deepEqual(titles(), [["Music"], []]);
  });

  test("with nothing left to undo", () => {
    assert.deepEqual([history.undo(), history.undo(), history.undo()], [true, true, false]);
    assert.equal(history.canUndo, false);
  });

  test("changes that cannot be made", () => {
    assert.throws(() => history.run(renameCard(9, "x")), UnknownCard);
    assert.throws(() => history.run(renameCard(1, " ")), BadChange);
    assert.throws(() => history.run(moveCard(1, "Done")), UnknownColumn);
    assert.deepEqual(titles(), [["Invitations", "Music"], []]);
  });
});
