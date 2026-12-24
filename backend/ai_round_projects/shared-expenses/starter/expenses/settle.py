"""Settling up: turning balances into as few payments as is practical."""
from .errors import Unbalanced
from .models import Transfer


def settle_up(balances: dict) -> list:
    """The Transfers that bring every balance to zero, in the order they are worked out.

    Every payment goes from whoever owes the most at that moment to whoever is owed the most at
    that moment, and is as large as it can be without either of them passing zero. When two people
    owe, or are owed, the same, the one whose name comes first in the alphabet is taken.

    `balances` is what Group.balances() returns, and isn't changed. Raises Unbalanced if it
    doesn't add up to zero.
    """
    raise NotImplementedError
