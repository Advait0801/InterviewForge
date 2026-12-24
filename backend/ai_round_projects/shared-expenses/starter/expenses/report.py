"""Text for people to read."""
from .money import format_amount


def summary(group) -> str:
    """The group's name, what it spent, and where everybody stands."""
    spent = sum(expense.cents for expense in group.expenses())
    lines = [f"{group.name}: {format_amount(spent)} spent"]
    for name, cents in group.balances().items():
        lines.append(f"  {name} {_standing(cents)}")
    return "\n".join(lines)


def _standing(cents: int) -> str:
    if cents > 0:
        return f"gets back {format_amount(cents)}"
    if cents < 0:
        return f"owes {format_amount(-cents)}"
    return "is even"


def statement(group, name: str) -> list:
    """`(day, title, change, balance)` for every expense that changed a member's balance."""
    rows, balance = [], 0
    for expense in group.expenses():
        paid = expense.cents if expense.paid_by == name else 0
        change = paid - expense.share_of(name)
        if change:
            balance += change
            rows.append((expense.day, expense.title, change, balance))
    return rows


def transfer_lines(transfers) -> list:
    """One line per payment: 'Ben pays Ana 12.50'."""
    return [f"{t.payer} pays {t.receiver} {format_amount(t.cents)}" for t in transfers]
