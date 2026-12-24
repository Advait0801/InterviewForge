"""Who owes whom, bill by bill, for people who would rather not settle through others."""
from .models import Debt


def pair_debts(expenses) -> list:
    """What each person owes each other person, as a list of Debts.

    Somebody owes the payer of a bill their share of it. For two people who paid for each other,
    the two sums are taken against each other and only the difference is a Debt. Two people who
    are even aren't listed.

    The largest debt comes first; equal ones are in order of debtor, then creditor.
    """
    people = sorted({name for expense in expenses for name in (expense.paid_by, *expense.shared_by)})
    debts = []
    for debtor in people:
        for creditor in people:
            if debtor != creditor:
                cents = _owed(expenses, debtor, creditor) - _owed(expenses, creditor, debtor)
                if cents > 0:
                    debts.append(Debt(debtor, creditor, cents))
    return sorted(debts, key=lambda d: (-d.cents, d.debtor, d.creditor))


def _owed(expenses, debtor: str, creditor: str) -> int:
    """The debtor's shares of everything the creditor paid."""
    return sum(expense.share_of(debtor) for expense in expenses if expense.paid_by == creditor)
