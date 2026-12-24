"use strict";

/** Makes changes to a board and remembers them. The README has the rules. */
class History {
  constructor(board) {
    this.board = board;
    this.made = []; // the latest at the end
    this.undone = [];
  }

  /** Make a change. Throws whatever the command throws. */
  run(command) {
    command.apply(this.board);
    this.made.push(command);
    this.undone.length = 0; // a new change ends what could be redone
  }

  /** Take the latest change back. Returns false when there is nothing to undo. */
  undo() {
    const command = this.made.pop();
    if (!command) return false;
    command.undo(this.board);
    this.undone.push(command);
    return true;
  }

  /** Make the change that was undone last again. Returns false when there is nothing to redo. */
  redo() {
    const command = this.undone.pop();
    if (!command) return false;
    this.run(command); // the same two steps as for any change
    return true;
  }

  get canUndo() {
    return this.made.length > 0;
  }

  get canRedo() {
    return this.undone.length > 0;
  }
}

module.exports = { History };
