"use strict";
const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");
const { Board } = require("../board/board");
const { addCard, moveCard, removeCard, renameCard } = require("../board/commands");
const { UnknownCard } = require("../board/errors");
const { History } = require("../board/history");

describe("history rules", () => {
  let board;
  let history;
  beforeEach(() => {
    board = new Board(["To do", "Doing"]);
    history = new History(board);
    history.run(addCard("To do", "Music"));
  });
  const title = () => board.find(1).card.title;

  test("everything that was undone can be redone", () => {
    for (const next of ["one", "two", "three"]) history.run(renameCard(1, next));
    for (let i = 0; i < 3; i++) history.undo();
    const seen = [];
    while (history.redo()) seen.push(title());
    assert.deepEqual(seen, ["one", "two", "three"]);
  });

  test("a refused change does not end what can be redone", () => {
    history.run(renameCard(1, "Band"));
    history.undo();
    assert.throws(() => history.run(removeCard(7)), UnknownCard);
    assert.equal(history.redo(), true);
    assert.equal(title(), "Band");
  });

  test("a new change ends every redo, not only the latest", () => {
    history.run(renameCard(1, "one"));
    history.run(renameCard(1, "two"));
    history.undo();
    history.undo();
    history.run(moveCard(1, "Doing"));
    assert.deepEqual([history.redo(), history.redo()], [false, false]);
    assert.equal(title(), "Music");
  });

  test("undo still works after a new change", () => {
    history.run(renameCard(1, "Band"));
    history.undo();
    history.run(moveCard(1, "Doing"));
    history.undo();
    assert.equal(board.find(1).column.name, "To do");
    assert.deepEqual([history.undo(), history.undo()], [true, false]);
  });

  test("what was redone can be undone", () => {
    history.run(renameCard(1, "Band"));
    history.undo();
    history.redo();
    history.undo();
    assert.equal(title(), "Music");
  });
});
