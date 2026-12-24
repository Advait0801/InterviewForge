"""Counts and totals. Each function takes any list of lines."""
from collections import Counter


def count_by(lines, key: str) -> dict:
    """How many lines have each value of `key`, the most common first. Lines without it don't count."""
    values = (line.value(key) for line in lines)
    return dict(Counter(value for value in values if value is not None).most_common())


def error_rate(lines) -> float:
    """The share of lines that are errors, from 0.0 to 1.0."""
    if not lines:
        return 0.0
    return sum(line.level == "ERROR" for line in lines) / len(lines)


def busiest_hour(lines):
    """The hour with the most lines, as a datetime, or None. The earlier one if two are equal."""
    hours = Counter(line.time.replace(minute=0, second=0, microsecond=0) for line in lines)
    return min(hours, key=lambda hour: (-hours[hour], hour), default=None)


def total(lines, key: str) -> float:
    """The sum of a field over the lines where it's a number."""
    amount = 0.0
    for line in lines:
        try:
            amount += float(line.fields.get(key, ""))
        except ValueError:
            continue
    return amount
