"""When a repeating booking happens."""

EVERY = ("day", "week", "month")
MAX_OCCURRENCES = 52


def occurrences(start, end, every: str, count: int) -> list:
    """The `(start, end)` of each of `count` bookings, the first being the one given.

    `every` is "day", "week" or "month". Monthly keeps the first booking's day of the month.
    In a month that doesn't have that day, it's the last day of that month: a series starting
    on 31 January continues on 28 February (29 in a leap year), then on 31 March.

    Raises ValueError for any other `every`, or a `count` outside 1 to MAX_OCCURRENCES.
    """
    raise NotImplementedError
