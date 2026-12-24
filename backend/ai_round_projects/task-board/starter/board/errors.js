"use strict";

/** Everything the library throws on purpose. */
class BoardError extends Error {}

class UnknownCard extends BoardError {
  constructor(id) {
    super(`There is no card ${id} on the board`);
    this.id = id;
  }
}

class UnknownColumn extends BoardError {
  constructor(name) {
    super(`There is no column called ${name}`);
    this.column = name;
  }
}

/** A change that makes no sense, for example an empty title. */
class BadChange extends BoardError {}

module.exports = { BoardError, UnknownCard, UnknownColumn, BadChange };
