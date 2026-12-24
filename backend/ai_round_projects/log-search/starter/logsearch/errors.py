"""Everything the library raises on purpose."""


class LogError(Exception):
    """The base of all of them."""


class BadText(LogError):
    """Text that can't be cut into words."""


class BadLine(LogError):
    """A line that isn't a log line."""


class BadQuery(LogError):
    """A search that doesn't mean anything."""
