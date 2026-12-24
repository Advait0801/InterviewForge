"""The entry point: a group of people and what they spent."""
from datetime import date

from .errors import InvalidAmount, UnknownMember
from .models import Expense
from .money import parse_amount


class Group:
    def __init__(self, name: str, members):
        self.name = name
        self.members = list(dict.fromkeys(members))
        self._expenses = {}
        self._next_id = 1

    def add_member(self, name: str) -> None:
        if name not in self.members:
            self.members.append(name)

    def add_expense(self, title: str, paid_by: str, amount: str, shared_by=None, day: date = None) -> Expense:
        """Record what somebody paid. Without `shared_by`, everyone in the group shares it.

        Raises InvalidAmount or UnknownMember, and then nothing is recorded.
        """
        shared_by = tuple(self.members if shared_by is None else shared_by)
        self._check_members([paid_by, *shared_by])
        cents = parse_amount(amount)
        if cents == 0 or not shared_by:
            raise InvalidAmount("An expense needs an amount and somebody to share it")
        expense = Expense(self._next_id, day or date.today(), title, paid_by, cents, shared_by)
        self._expenses[expense.id] = expense
        self._next_id += 1
        return expense

    def refund(self, expense_id: int, day: date = None) -> Expense:
        """Take a whole expense back: the same bill with a negative amount."""
        bill = self._expenses[expense_id]
        refund = Expense(self._next_id, day or date.today(), f"Refund: {bill.title}", bill.paid_by, -bill.cents, bill.shared_by)
        self._expenses[refund.id] = refund
        self._next_id += 1
        return refund

    def remove(self, expense_id: int) -> None:
        """Forget an expense that was entered by mistake."""
        del self._expenses[expense_id]

    def expenses(self) -> list:
        """Every expense, by day and then in the order they were entered."""
        return sorted(self._expenses.values(), key=lambda e: (e.day, e.id))

    def balances(self) -> dict:
        """What the group owes each member, in cents; negative for someone who has to pay."""
        balances = {name: 0 for name in self.members}
        for expense in self._expenses.values():
            balances[expense.paid_by] += expense.cents
            for name, cents in expense.shares():
                balances[name] -= cents
        return balances

    def _check_members(self, names) -> None:
        unknown = [name for name in dict.fromkeys(names) if name not in self.members]
        if unknown:
            raise UnknownMember(unknown)
