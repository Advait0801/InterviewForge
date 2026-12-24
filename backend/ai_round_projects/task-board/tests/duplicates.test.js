"use strict";
const assert = require("node:assert/strict");
const { describe, test } = require("node:test");
const { Board } = require("../board/board");
const { duplicateTitles } = require("../board/duplicates");

function boardWith(...columns) {
  const board = new Board(columns.map((_, i) => `Column ${i + 1}`));
  columns.forEach((titles, i) => {
    board.columns[i].cards = titles.map((title) => ({ id: board.nextId++, title, done: false }));
  });
  return board;
}
const cpuSeconds = () => process.cpuUsage().user / 1e6;

describe("duplicates", () => {
  test("no title twice", () => {
    assert.deepEqual(duplicateTitles(boardWith(["Music", "Food"], ["Cake"])), []);
  });

  test("the same title in two columns", () => {
    assert.deepEqual(duplicateTitles(boardWith(["Music", "Food"], ["Cake", "Music"])), [{ title: "Music", ids: [1, 4] }]);
  });

  test("titles have to be exactly equal", () => {
    assert.deepEqual(duplicateTitles(boardWith(["Music", "music", "Music "])), []);
  });

  test("the group whose first card comes first is first", () => {
    const groups = duplicateTitles(boardWith(["Music", "Cake"], ["Cake", "Music"]));
    assert.deepEqual(groups, [{ title: "Music", ids: [1, 4] }, { title: "Cake", ids: [2, 3] }]);
  });

  test("a board with many cards is fast", () => {
    const board = boardWith(Array.from({ length: 30_000 }, (_, n) => `Card ${n}`), ["Card 29999"]);
    const began = cpuSeconds();
    const groups = duplicateTitles(board);
    assert.ok(cpuSeconds() - began < 0.5, "it took too long");
    assert.deepEqual(groups, [{ title: "Card 29999", ids: [30_000, 30_001] }]);
  });
});
