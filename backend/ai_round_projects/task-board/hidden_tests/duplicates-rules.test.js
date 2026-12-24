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

describe("duplicates rules", () => {
  test("titles that are numbers keep their place", () => {
    const groups = duplicateTitles(boardWith(["Cake", "2027", "Cake", "2027"]));
    assert.deepEqual(groups, [{ title: "Cake", ids: [1, 3] }, { title: "2027", ids: [2, 4] }]);
  });

  test("three cards with one title are one group", () => {
    const groups = duplicateTitles(boardWith(["Cake", "Music"], ["Cake"], ["Cake"]));
    assert.deepEqual(groups, [{ title: "Cake", ids: [1, 3, 4] }]);
  });

  test("an empty board", () => {
    assert.deepEqual(duplicateTitles(boardWith([])), []);
  });

  test("the board stays as it was", () => {
    const board = boardWith(["Music", "Cake"], ["Music"]);
    duplicateTitles(board);
    assert.deepEqual(board.cards().map((card) => card.id), [1, 2, 3]);
  });

  test("many pairs are fast", () => {
    const board = boardWith(Array.from({ length: 40_000 }, (_, n) => `Card ${n % 20_000}`));
    const began = cpuSeconds();
    const groups = duplicateTitles(board);
    assert.ok(cpuSeconds() - began < 0.5, "it took too long");
    assert.equal(groups.length, 20_000);
  });
});
