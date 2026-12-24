"""The entry point: a log that can be searched."""
from .lines import read_lines
from .query import compile_query
from .repeats import repeats


class Log:
    def __init__(self, text: str):
        self.lines, self.skipped = read_lines(text)

    def search(self, query: str) -> list:
        """The lines that match, in the order of the log. query.py says what can be asked."""
        matches = compile_query(query)
        return [line for line in self.lines if matches(line)]

    def between(self, start, end) -> list:
        """The lines from `start` up to and including `end`."""
        return [line for line in self.lines if start <= line.time <= end]

    def repeats(self) -> list:
        return repeats(self.lines)

    def with_field(self, key: str) -> list:
        return [line for line in self.lines if key in line.fields]
