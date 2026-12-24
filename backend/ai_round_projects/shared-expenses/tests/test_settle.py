import unittest

from expenses.errors import Unbalanced
from expenses.models import Transfer
from expenses.settle import settle_up


class SettleTests(unittest.TestCase):
    def test_nothing_to_settle(self):
        self.assertEqual(settle_up({"Ana": 0, "Ben": 0}), [])

    def test_one_payment(self):
        self.assertEqual(settle_up({"Ana": 1250, "Ben": -1250, "Cleo": 0}), [Transfer("Ben", "Ana", 1250)])

    def test_the_largest_debt_is_paid_first(self):
        self.assertEqual(
            settle_up({"Ana": 9000, "Ben": -3000, "Cleo": -6000}),
            [Transfer("Cleo", "Ana", 6000), Transfer("Ben", "Ana", 3000)],
        )

    def test_a_large_debt_is_paid_to_several_people(self):
        self.assertEqual(
            settle_up({"Ana": 2500, "Ben": 4500, "Cleo": -7000}),
            [Transfer("Cleo", "Ben", 4500), Transfer("Cleo", "Ana", 2500)],
        )

    def test_balances_that_do_not_add_up(self):
        with self.assertRaises(Unbalanced) as caught:
            settle_up({"Ana": 1000, "Ben": -999})
        self.assertEqual(caught.exception.difference, 1)
