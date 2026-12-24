import time
import unittest
from datetime import date

from expenses.debts import pair_debts
from expenses.models import Debt, Expense


def expense(n, paid_by, cents, shared_by):
    return Expense(n, date(2027, 5, 1), f"Bill {n}", paid_by, cents, tuple(shared_by))


class PairDebtTests(unittest.TestCase):
    def test_nothing_spent(self):
        self.assertEqual(pair_debts([]), [])

    def test_everyone_owes_the_payer(self):
        self.assertEqual(
            pair_debts([expense(1, "Ben", 9000, ["Ana", "Ben", "Cleo"])]),
            [Debt("Ana", "Ben", 3000), Debt("Cleo", "Ben", 3000)],
        )

    def test_bills_paid_for_each_other_are_taken_against_each_other(self):
        bills = [expense(1, "Ana", 8000, ["Ana", "Ben"]), expense(2, "Ben", 3000, ["Ana", "Ben"])]
        self.assertEqual(pair_debts(bills), [Debt("Ben", "Ana", 2500)])

    def test_the_largest_comes_first(self):
        bills = [expense(1, "Ana", 1000, ["Ana", "Ben"]), expense(2, "Cleo", 5000, ["Ana", "Cleo"])]
        self.assertEqual(pair_debts(bills), [Debt("Ana", "Cleo", 2500), Debt("Ben", "Ana", 500)])

    def test_a_long_shared_history_is_fast(self):
        names = [f"P{n:02d}" for n in range(90)]
        bills = [expense(n, names[n % 90], 4000 + n, [names[(n + k) % 90] for k in range(4)]) for n in range(6000)]
        began = time.process_time()
        debts = pair_debts(bills)
        self.assertLess(time.process_time() - began, 0.7)
        self.assertEqual(debts[0].cents, max(debt.cents for debt in debts))
