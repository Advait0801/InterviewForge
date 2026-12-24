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
    owed = defaultdict(int)  # by (debtor, creditor), the names in alphabetical order
    for expense in expenses:
        for person, cents in expense.shares():
            if person < expense.paid_by:
                owed[person, expense.paid_by] += cents
            elif person > expense.paid_by:
                owed[expense.paid_by, person] -= cents
    debts = [Debt(a, b, cents) if cents > 0 else Debt(b, a, -cents) for (a, b), cents in owed.items() if cents]
    return sorted(debts, key=lambda d: (-d.cents, d.debtor, d.creditor))
