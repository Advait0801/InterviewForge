import unittest

from expenses.errors import InvalidAmount
from expenses.money import format_amount, parse_amount, split


class AmountTests(unittest.TestCase):
    def test_reading(self):
        for text, cents in {"12.50": 1250, "12,5": 1250, " 7 ": 700, "-3.20": -320, "0.05": 5}.items():
            with self.subTest(text):
                self.assertEqual(parse_amount(text), cents)

    def test_not_an_amount(self):
        for text in ("", "ten", "1.234", "1.", "--5"):
            with self.subTest(text):
                with self.assertRaises(InvalidAmount):
                    parse_amount(text)

    def test_showing(self):
        self.assertEqual([format_amount(c) for c in (1250, 5, 0, -320)], ["12.50", "0.05", "0.00", "-3.20"])


class SplitTests(unittest.TestCase):
    def test_an_even_split(self):
        self.assertEqual(split(9000, 3), [3000, 3000, 3000])

    def test_a_cent_left_over(self):
        self.assertEqual(split(10000, 3), [3334, 3333, 3333])

    def test_alone(self):
        self.assertEqual(split(1999, 1), [1999])

    def test_nobody_to_share_with(self):
        with self.assertRaises(InvalidAmount):
            split(100, 0)
