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
    owed = defaultdict(lambda: defaultdict(int))  # owed[debtor][creditor]
    for expense in expenses:
        shares = dict(expense.shares())
        for person, cents in shares.items():
            if person != expense.paid_by:
                owed[person][expense.paid_by] += cents
                owed[expense.paid_by][person] -= cents
    debts = [
        Debt(debtor, creditor, cents)
        for debtor, creditors in owed.items()
        for creditor, cents in creditors.items()
        if cents > 0
    ]
    return sorted(debts, key=lambda d: (-d.cents, d.debtor, d.creditor))
