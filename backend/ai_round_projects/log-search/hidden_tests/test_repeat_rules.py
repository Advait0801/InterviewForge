import time
import unittest
from datetime import datetime, timedelta

from logsearch.lines import Line
from logsearch.repeats import Repeat, repeats

START = datetime(2027, 3, 1, 10)


def line(number, message, seconds, service="checkout"):
    return Line(number, START + timedelta(seconds=seconds), "INFO", service, message)


class RepeatRuleTests(unittest.TestCase):
    def test_messages_that_differ_only_in_numbers_are_the_same(self):
        lines = [line(1, "Timeout after 30 s", 0), line(2, "Timeout after 5 s", 10)]
        self.assertEqual(repeats(lines), [Repeat(2, 1, 10.0)])

    def test_the_third_time_counts_from_the_second(self):
        lines = [line(1, "Restarted", 0), line(2, "Restarted", 60), line(3, "Restarted", 75)]
        self.assertEqual(repeats(lines), [Repeat(2, 1, 60.0), Repeat(3, 2, 15.0)])

    def test_clocks_that_run_back(self):
        self.assertEqual(repeats([line(1, "Synced", 20), line(2, "Synced", 5)]), [Repeat(2, 1, -15.0)])

    def test_no_lines(self):
        self.assertEqual(repeats([]), [])

    def test_a_log_of_different_messages_is_fast(self):
        lines = [line(n, "x" * (n % 70) + "y" * (n // 70), n) for n in range(5000)]
        began = time.process_time()
        repeats(lines)
        self.assertLess(time.process_time() - began, 0.7)
