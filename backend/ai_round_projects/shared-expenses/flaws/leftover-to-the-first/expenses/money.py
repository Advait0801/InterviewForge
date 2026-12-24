"""Amounts of money, as whole cents."""
import re

from .errors import InvalidAmount

_AMOUNT = re.compile(r"(-?)(\d+)(?:[.,](\d{1,2}))?")


def parse_amount(text: str) -> int:
    """'12.50', '12,5' or '12' in cents. A minus sign makes it a refund."""
    match = _AMOUNT.fullmatch(text.strip())
    if not match:
        raise InvalidAmount(f"Not an amount: {text!r}")
    sign, whole, decimals = match.groups()
    cents = int(whole) * 100 + int((decimals or "").ljust(2, "0"))
    return -cents if sign else cents


def format_amount(cents: int) -> str:
    """Cents as text with two decimals: 1250 is '12.50'."""
    sign = "-" if cents < 0 else ""
    return f"{sign}{abs(cents) // 100}.{abs(cents) % 100:02d}"


def split(cents: int, places: int) -> list:
    """The share of each place on a bill, in order, by the rules in the README.

    For a refund, split the bill it takes back and turn the signs round: split(-1000, 3) is
    split(1000, 3) with a minus sign before every share.
    """
    if places < 1:
        raise InvalidAmount("A bill needs at least one person")
    sign = -1 if cents < 0 else 1
    share = abs(cents) // places
    shares = [share] * places
    shares[0] += abs(cents) - sum(shares)
    return [sign * amount for amount in shares]
