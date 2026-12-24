"""Who owes whom, bill by bill, for people who would rather not settle through others."""
from collections import defaultdict

from .models import Debt


def pair_debts(expenses) -> list:
    """What each person owes each other person, as a list of Debts.

    Somebody owes the payer of a bill their share of it. For two people who paid for each other,
    the two sums are taken against each other and only the difference is a Debt. Two people who
    are even aren't listed.

    The largest debt comes first; equal ones are in order of debtor, then creditor.
    """
    net = defaultdict(int)  # what the first of a pair owes the second
    for expense in expenses:
        for person, cents in expense.shares():
            if person == expense.paid_by:
                continue
            first, second = sorted((person, expense.paid_by))
            net[first, second] += cents if person == first else -cents
    debts = []
    for (first, second), cents in net.items():
        if cents < 0:
            debts.append(Debt(second, first, -cents))
        else:
            debts.append(Debt(first, second, cents))
    return sorted(debts, key=lambda d: (-d.cents, d.debtor, d.creditor))
