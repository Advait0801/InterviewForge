"use strict";
const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const { archiveFinished } = require("../board/archive");
const { Board } = require("../board/board");
const { addCard, finishCard } = require("../board/commands");
const { History } = require("../board/history");

/** A board from text: `["a* b", "c"]` has two columns, and a is finished. */
function boardWith(...columns) {
  const board = new Board(columns.map((_, i) => `Column ${i + 1}`));
  const history = new History(board);
  columns.forEach((text, i) => {
    for (const word of text.split(" ").filter(Boolean)) {
      history.run(addCard(`Column ${i + 1}`, word.replace("*", "")));
      if (word.endsWith("*")) history.run(finishCard(board.nextId - 1));
    }
  });
  const titles = (cards) => cards.map((card) => card.title).join(" ");
  return { board, history, state: () => [...board.columns.map((column) => titles(column.cards)), `archive: ${titles(board.archive)}`] };
}

describe("archive", () => {
  test("finished cards go to the archive", () => {
    const { history, state } = boardWith("a* b c*", "d e*");
    history.run(archiveFinished());
    assert.deepEqual(state(), ["b", "d", "archive: a c e"]);
  });

  test("undo puts a card back where it was", () => {
    const { history, state } = boardWith("a b* c", "d*");
    history.run(archiveFinished());
    assert.deepEqual(state(), ["a c", "", "archive: b d"]);
    history.undo();
    assert.deepEqual(state(), ["a b c", "d", "archive: "]);
  });

  test("redo archives them again", () => {
    const { history, state } = boardWith("a* b");
    history.run(archiveFinished());
    history.undo();
    history.redo();
    assert.deepEqual(state(), ["b", "archive: a"]);
  });

  test("nothing is finished", () => {
    const { history, state } = boardWith("a b");
    history.run(archiveFinished());
    assert.deepEqual(state(), ["a b", "archive: "]);
    history.undo();
    assert.deepEqual(state(), ["a b", "archive: "]);
  });
});
