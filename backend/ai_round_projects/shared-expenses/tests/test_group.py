import unittest
from datetime import date

from expenses.errors import InvalidAmount, UnknownMember
from expenses.group import Group
from expenses.report import statement, summary


def day(n):
    return date(2027, 5, n)


class GroupTests(unittest.TestCase):
    def setUp(self):
        self.group = Group("Lisbon", ["Ana", "Ben", "Cleo"])

    def test_balances(self):
        self.group.add_expense("Taxi", "Ana", "30.00")
        self.group.add_expense("Museum", "Ben", "24.00", ["Ben", "Cleo"])
        self.assertEqual(self.group.balances(), {"Ana": 2000, "Ben": 200, "Cleo": -2200})

    def test_balances_add_up_to_zero(self):
        self.group.add_expense("Dinner", "Ben", "100.00")
        self.assertEqual(sum(self.group.balances().values()), 0)

    def test_a_guest_is_a_second_share(self):
        self.group.add_expense("Boat", "Ana", "40.00", ["Ana", "Ben", "Ben", "Cleo"])
        self.assertEqual(self.group.balances(), {"Ana": 3000, "Ben": -2000, "Cleo": -1000})

    def test_a_refused_expense_is_not_recorded(self):
        with self.assertRaises(UnknownMember):
            self.group.add_expense("Taxi", "Ana", "30.00", ["Ana", "Dora"])
        with self.assertRaises(InvalidAmount):
            self.group.add_expense("Nothing", "Ana", "0.00")
        self.assertEqual(self.group.expenses(), [])

    def test_expenses_are_in_order_of_day(self):
        self.group.add_expense("Second", "Ana", "3.00", day=day(2))
        self.group.add_expense("First", "Ana", "3.00", day=day(1))
        self.assertEqual([e.title for e in self.group.expenses()], ["First", "Second"])

    def test_statement(self):
        self.group.add_expense("Taxi", "Ana", "30.00", day=day(1))
        self.group.add_expense("Museum", "Ben", "24.00", ["Ben", "Cleo"], day=day(2))
        self.group.add_expense("Lunch", "Ben", "45.00", day=day(3))
        self.assertEqual(statement(self.group, "Ana"), [(day(1), "Taxi", 2000, 2000), (day(3), "Lunch", -1500, 500)])

    def test_summary(self):
        self.group.add_expense("Taxi", "Ana", "20.00", ["Ana", "Ben"])
        self.assertEqual(summary(self.group), "Lisbon: 20.00 spent\n  Ana gets back 10.00\n  Ben owes 10.00\n  Cleo is even")
