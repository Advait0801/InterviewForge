"""The records the library passes around."""
from dataclasses import dataclass
from datetime import date

from .money import split


@dataclass(frozen=True)
class Expense:
    id: int
    day: date
    title: str
    paid_by: str
    cents: int
    shared_by: tuple

    def shares(self) -> list:
        """`(name, cents)` for every place on the bill, in its order."""
        return list(zip(self.shared_by, split(self.cents, len(self.shared_by))))

    def share_of(self, name: str) -> int:
        return sum(cents for person, cents in self.shares() if person == name)

    @property
    def is_refund(self) -> bool:
        return self.cents < 0


@dataclass(frozen=True)
class Transfer:
    """One payment that settles something."""

    payer: str
    receiver: str
    cents: int


@dataclass(frozen=True)
class Debt:
    """What one person owes another."""

    debtor: str
    creditor: str
    cents: int
