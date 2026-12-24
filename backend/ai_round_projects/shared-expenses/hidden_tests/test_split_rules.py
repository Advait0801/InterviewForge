import unittest

from expenses.group import Group
from expenses.money import split


class SplitRuleTests(unittest.TestCase):
    def test_every_cent_left_over_goes_to_someone_else(self):
        self.assertEqual(split(1003, 5), [201, 201, 201, 200, 200])

    def test_a_refund_mirrors_the_bill(self):
        self.assertEqual(split(-1000, 3), [-334, -333, -333])

    def test_the_shares_always_add_up(self):
        for cents in (1, 2, 99, 1001, 12345):
            for places in range(1, 12):
                with self.subTest(cents=cents, places=places):
                    self.assertEqual(sum(split(cents, places)), cents)

    def test_a_bill_smaller_than_the_group(self):
        self.assertEqual(split(1, 3), [1, 0, 0])

    def test_a_group_with_uneven_bills_adds_up(self):
        group = Group("Flat", ["Ana", "Ben", "Cleo"])
        for payer, amount in (("Ana", "10.00"), ("Ben", "0.01"), ("Cleo", "33.34")):
            group.add_expense("Groceries", payer, amount)
        self.assertEqual(sum(group.balances().values()), 0)
