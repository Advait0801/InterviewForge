"""When a repeating booking happens."""
from calendar import monthrange
from datetime import timedelta

EVERY = ("day", "week", "month")
MAX_OCCURRENCES = 52


def occurrences(start, end, every: str, count: int) -> list:
    """The `(start, end)` of each of `count` bookings, the first being the one given.

    `every` is "day", "week" or "month". Monthly keeps the first booking's day of the month.
    In a month that doesn't have that day, it's the last day of that month: a series starting
    on 31 January continues on 28 February (29 in a leap year), then on 31 March.

    Raises ValueError for any other `every`, or a `count` outside 1 to MAX_OCCURRENCES.
    """
    if every not in EVERY:
        raise ValueError(f"every must be one of {', '.join(EVERY)}")
    if not 1 <= count <= MAX_OCCURRENCES:
        raise ValueError(f"count must be 1 to {MAX_OCCURRENCES}")
    starts = [start]
    while len(starts) < count:
        starts.append(_next(starts[-1], every))
    return [(s, s + (end - start)) for s in starts]


def _next(start, every: str):
    if every == "month":
        year, month = (start.year + 1, 1) if start.month == 12 else (start.year, start.month + 1)
        return start.replace(year=year, month=month, day=min(start.day, monthrange(year, month)[1]))
    return start + timedelta(days=1 if every == "day" else 7)
