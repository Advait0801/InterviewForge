# Log search

Reads log files and finds things in them. A line looks like this:

    2027-03-01T10:15:02 ERROR checkout "Card declined" order=1182 user="Ana Lima"

That is the time, the level, the service, the message and then any number of fields.

    logsearch/text.py      cutting text into words
    logsearch/lines.py     Line, and reading a log
    logsearch/errors.py    everything the library raises
    logsearch/query.py     what a search means
    logsearch/search.py    the entry point: Log
    logsearch/repeats.py   messages that keep coming back
    logsearch/stats.py     counts and totals

## Words and quotes

- A word ends at a space, unless the space is inside double quotes. The quotes themselves are not
  part of the word: `user="Ana Lima"` is the word `user=Ana Lima`.
- Inside quotes a backslash makes the next character an ordinary one, whatever it is: `\"` is a
  quote and `\\` is one backslash.
- Outside quotes a backslash is an ordinary character itself, as in `path=C:\temp`.
- A quote that is never closed is an error, and the line it's on is skipped.

## Lines

- Lines are numbered from 1, blank and skipped ones included.
- A field's value starts after the first `=`, so `url=/pay?id=7` is the field `url`. When a field is
  there twice, the last one counts.

## Tests

    python3 -m unittest discover -s tests -t .
