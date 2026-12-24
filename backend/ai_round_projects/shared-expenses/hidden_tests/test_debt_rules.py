import time
import unittest
from datetime import date

from expenses.debts import pair_debts
from expenses.models import Debt, Expense


def expense(n, paid_by, cents, shared_by):
    return Expense(n, date(2027, 5, 1), f"Bill {n}", paid_by, cents, tuple(shared_by))


class DebtRuleTests(unittest.TestCase):
    def test_a_guest_counts_as_a_share(self):
        self.assertEqual(pair_debts([expense(1, "Ana", 6000, ["Ana", "Ben", "Ben"])]), [Debt("Ben", "Ana", 4000)])

    def test_two_people_who_are_even_are_not_listed(self):
        bills = [
            expense(1, "Ana", 2000, ["Ana", "Ben"]),
            expense(2, "Ben", 1000, ["Ana"]),
            expense(3, "Cleo", 800, ["Ana", "Cleo"]),
        ]
        self.assertEqual(pair_debts(bills), [Debt("Ana", "Cleo", 400)])

    def test_equal_debts_go_by_name(self):
        bills = [expense(1, "Dora", 3000, ["Cleo", "Ben", "Dora"]), expense(2, "Ana", 2000, ["Ben", "Ana"])]
        self.assertEqual(pair_debts(bills), [Debt("Ben", "Ana", 1000), Debt("Ben", "Dora", 1000), Debt("Cleo", "Dora", 1000)])

    def test_a_refund_takes_a_debt_back(self):
        bills = [expense(1, "Ana", 5000, ["Ana", "Ben"]), expense(2, "Ana", -2000, ["Ana", "Ben"])]
        self.assertEqual(pair_debts(bills), [Debt("Ben", "Ana", 1500)])

    def test_a_large_group_is_fast(self):
        names = [f"P{n:03d}" for n in range(100)]
        bills = [expense(n, names[(n * 7) % 100], 9000 + n, [names[(n * 7 + k * k) % 100] for k in range(5)]) for n in range(5000)]
        began = time.process_time()
        pair_debts(bills)
        self.assertLess(time.process_time() - began, 0.7)
