import unittest

from expenses.models import Transfer
from expenses.settle import settle_up


class SettleRuleTests(unittest.TestCase):
    def test_equal_amounts_go_by_name(self):
        self.assertEqual(
            settle_up({"Dora": -4000, "Cleo": 2000, "Ana": 2000}),
            [Transfer("Dora", "Ana", 2000), Transfer("Dora", "Cleo", 2000)],
        )

    def test_the_largest_is_looked_up_again_after_every_payment(self):
        self.assertEqual(
            settle_up({"Ana": 6000, "Ben": 5000, "Cleo": -7000, "Dora": -4000}),
            [Transfer("Cleo", "Ana", 6000), Transfer("Dora", "Ben", 4000), Transfer("Cleo", "Ben", 1000)],
        )

    def test_the_balances_are_not_changed(self):
        balances = {"Ana": 700, "Ben": -700}
        settle_up(balances)
        self.assertEqual(balances, {"Ana": 700, "Ben": -700})

    def test_the_payments_settle_everybody(self):
        balances = {"Ana": 5210, "Ben": -1000, "Cleo": -3333, "Dora": 1123, "Eli": -2000}
        left = dict(balances)
        for transfer in settle_up(balances):
            left[transfer.payer] += transfer.cents
            left[transfer.receiver] -= transfer.cents
        self.assertEqual(set(left.values()), {0})

    def test_nobody_pays_themselves_or_nothing(self):
        for transfer in settle_up({"Ana": 100, "Ben": -40, "Cleo": -60}):
            self.assertNotEqual(transfer.payer, transfer.receiver)
            self.assertGreater(transfer.cents, 0)
