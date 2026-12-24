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
    difference = sum(balances.values())
    if difference:
        raise Unbalanced(difference)
    open_balances = {name: cents for name, cents in balances.items() if cents}
    transfers = []
    while open_balances:
        payer = min(open_balances, key=lambda name: (open_balances[name], name))
        receiver = min(open_balances, key=lambda name: (-open_balances[name], name))
        cents = min(-open_balances[payer], open_balances[receiver])
        transfers.append(Transfer(payer, receiver, cents))
        open_balances[payer] += cents
        open_balances[receiver] -= cents
        open_balances = {name: left for name, left in open_balances.items() if left}
    return transfers
