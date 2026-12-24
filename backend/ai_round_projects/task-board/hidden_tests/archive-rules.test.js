"use strict";
const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const { archiveFinished } = require("../board/archive");
const { Board } = require("../board/board");

/** A board from text: `["a* b", "c"]` has two columns, and a is finished. */
function boardWith(...columns) {
  const board = new Board(columns.map((_, i) => `Column ${i + 1}`));
  columns.forEach((text, i) => {
    for (const word of text.split(" ").filter(Boolean)) {
      board.columns[i].cards.push({ id: board.nextId++, title: word.replace("*", ""), done: word.endsWith("*") });
    }
  });
  const titles = (cards) => cards.map((card) => card.title).join(" ");
  return { board, state: () => [...board.columns.map((column) => titles(column.cards)), `archive: ${titles(board.archive)}`] };
}

describe("archive rules", () => {
  test("finished cards next to each other all go", () => {
    const { board, state } = boardWith("a b* c* d", "e* f*");
    archiveFinished().apply(board);
    assert.deepEqual(state(), ["a d", "", "archive: b c e f"]);
  });

  test("several cards of a column go back to their own places", () => {
    const { board, state } = boardWith("a* b c* d e*");
    const command = archiveFinished();
    command.apply(board);
    command.undo(board);
    assert.deepEqual(state(), ["a b c d e", "archive: "]);
  });

  test("cards that were in the archive before stay there", () => {
    const { board, state } = boardWith("a b*");
    board.archive.push({ id: 99, title: "old", done: true });
    const command = archiveFinished();
    command.apply(board);
    assert.deepEqual(state(), ["a", "archive: old b"]);
    command.undo(board);
    assert.deepEqual(state(), ["a b", "archive: old"]);
  });

  test("the cards themselves are kept", () => {
    const { board } = boardWith("a*");
    const [card] = board.cards();
    const command = archiveFinished();
    command.apply(board);
    assert.equal(board.archive[0], card);
    command.undo(board);
    assert.equal(board.cards()[0], card);
  });

  test("undone and redone several times", () => {
    const { board, state } = boardWith("a b* c", "d*");
    const command = archiveFinished();
    for (let i = 0; i < 3; i++) {
      command.apply(board);
      assert.deepEqual(state(), ["a c", "", "archive: b d"]);
      command.undo(board);
      assert.deepEqual(state(), ["a b c", "d", "archive: "]);
    }
  });
});
