# Task board

A board with columns of cards, where every change can be undone. Everything is in memory.

    board/board.js        Board: the columns, the cards and the archive
    board/errors.js       everything the library throws
    board/commands.js     the changes: add, move, rename, finish, remove
    board/history.js      History: making changes, undo and redo
    board/archive.js      moving finished cards away, as one change
    board/duplicates.js   cards that say the same
    board/text.js         the board as text

## Rules

- A change is a command: an object with `apply(board)` and `undo(board)`. A command is only ever undone
  when the board is as it was right after it was applied.
- `undo` takes back the latest change that is still in place, and can be used again and again until
  nothing is left. `redo` makes the changes that were taken back again, one at a time, the latest undone
  first, until all of them are back.
- Making a new change ends that: whatever was undone before it can't be redone any more.
- A command that can't be applied throws and leaves everything as it was: the board, and also what can be
  undone and redone.
- Undoing puts every card back exactly where it was.

## Tests

    node --test
