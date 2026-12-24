import time
import unittest
from datetime import datetime, timedelta

from logsearch.lines import Line
from logsearch.repeats import Repeat, repeats

START = datetime(2027, 3, 1, 10)


def line(number, message, seconds, service="checkout"):
    return Line(number, START + timedelta(seconds=seconds), "INFO", service, message)


def word(n):
    """A different word for every number, without digits in it."""
    letters = ""
    for _ in range(4):
        n, rest = divmod(n, 26)
        letters += chr(97 + rest)
    return letters


class RepeatTests(unittest.TestCase):
    def test_nothing_repeated(self):
        self.assertEqual(repeats([line(1, "Started", 0), line(2, "Ready", 1)]), [])

    def test_a_message_that_came_back(self):
        lines = [line(1, "Started", 0), line(2, "Ready", 1), line(3, "Started", 90)]
        self.assertEqual(repeats(lines), [Repeat(3, 1, 90.0)])

    def test_another_service_is_another_message(self):
        self.assertEqual(repeats([line(1, "Started", 0), line(2, "Started", 5, service="accounts")]), [])

    def test_in_the_order_of_the_log(self):
        lines = [line(1, "A", 0), line(2, "B", 1), line(3, "B", 2), line(4, "A", 3)]
        self.assertEqual(repeats(lines), [Repeat(3, 2, 1.0), Repeat(4, 1, 3.0)])

    def test_a_long_log_is_fast(self):
        lines = [line(n, f"Could not read {word(n)}", n) for n in range(4000)]
        began = time.process_time()
        found = repeats([*lines, line(4000, "Could not read aaaa", 4000)])
        self.assertLess(time.process_time() - began, 0.7)
        self.assertEqual(found, [Repeat(4000, 0, 4000.0)])
