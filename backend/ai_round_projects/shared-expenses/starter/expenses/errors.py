"""Everything the library raises on purpose."""


class ExpenseError(Exception):
    """The base of all of them."""


class InvalidAmount(ExpenseError):
    """Text that isn't an amount of money, or an amount that makes no sense."""


class UnknownMember(ExpenseError):
    def __init__(self, names):
        self.names = list(names)
        super().__init__(f"Not in the group: {', '.join(self.names)}")


class Unbalanced(ExpenseError):
    """Balances that don't add up to zero can't be settled."""

    def __init__(self, difference: int):
        self.difference = difference
        super().__init__(f"The balances are off by {difference} cents")
