"""One line of a log, and reading a whole one."""
from dataclasses import dataclass, field
from datetime import datetime

from .errors import BadLine, BadText
from .text import split_words

LEVELS = ("DEBUG", "INFO", "WARN", "ERROR")


@dataclass(frozen=True)
class Line:
    number: int
    time: datetime
    level: str
    service: str
    message: str
    fields: dict = field(default_factory=dict)
    text: str = ""  # the whole line, as it was written

    def value(self, key: str):
        """The level, the service or a field, by name. None when the line doesn't have it."""
        if key == "level":
            return self.level
        if key == "service":
            return self.service
        return self.fields.get(key)


def parse_line(text: str, number: int = 1) -> Line:
    """Raises BadLine for anything that isn't a log line."""
    try:
        words = split_words(text)
    except BadText as error:
        raise BadLine(f"Line {number}: {error}") from None
    if len(words) < 4:
        raise BadLine(f"Line {number} is too short")
    time, level, service, message, *rest = words
    if level not in LEVELS:
        raise BadLine(f"Line {number}: unknown level {level!r}")
    try:
        when = datetime.fromisoformat(time)
    except ValueError:
        raise BadLine(f"Line {number}: {time!r} isn't a time") from None
    return Line(number, when, level, service, message, _fields(rest, number), text)


def _fields(words, number: int) -> dict:
    fields = {}
    for word in words:
        key, equals, value = word.partition("=")
        if not equals or not key:
            raise BadLine(f"Line {number}: {word!r} isn't a field")
        fields[key] = value
    return fields


def read_lines(text: str):
    """`(lines, skipped)`: every line that could be read, and the numbers of those that couldn't."""
    lines, skipped = [], []
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.strip():
            continue
        try:
            lines.append(parse_line(line, number))
        except BadLine:
            skipped.append(number)
    return lines, skipped
