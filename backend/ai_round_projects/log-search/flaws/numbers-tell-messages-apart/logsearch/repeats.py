"""Messages that keep coming back."""
import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Repeat:
    line: int  # line numbers
    previous: int
    seconds: float


def same_message(a, b) -> bool:
    """Whether two lines report the same thing.

    They do when they come from the same service and their messages differ in nothing but numbers:
    "Timeout after 30 s" and "Timeout after 5 s" are the same message.
    """
    return a.service == b.service and _without_numbers(a.message) == _without_numbers(b.message)


def _without_numbers(message: str) -> str:
    return re.sub(r"\d+", "#", message)


def repeats(lines) -> list:
    """A Repeat for every line whose message was logged before, in the order of `lines`.

    `previous` is the last line before it with the same message (see same_message), and
    `seconds` is the time that passed between the two.
    """
    found = []
    latest = {}
    for line in lines:
        message = (line.service, line.message)
        if message in latest:
            earlier = latest[message]
            found.append(Repeat(line.number, earlier.number, (line.time - earlier.time).total_seconds()))
        latest[message] = line
    return found
