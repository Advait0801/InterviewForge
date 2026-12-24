import unittest
from datetime import datetime

from logsearch.lines import parse_line
from logsearch.search import Log
from logsearch.stats import busiest_hour, count_by, error_rate, total

TEXT = r"""2027-03-01T10:15:02 ERROR checkout "Card declined" order=1182 amount=20.5
2027-03-01T10:15:40 INFO support "Ana wrote \"it failed again\" in the chat" user="Ana Lima"
this is not a log line

2027-03-01T11:02:00 WARN checkout "Slow answer" url=/pay?id=7 amount=4
"""


class LogTests(unittest.TestCase):
    def setUp(self):
        self.log = Log(TEXT)

    def test_reading_a_line(self):
        line = parse_line('2027-03-01T10:15:02 ERROR checkout "Card declined" order=1182 user="Ana Lima"')
        self.assertEqual((line.level, line.service, line.message), ("ERROR", "checkout", "Card declined"))
        self.assertEqual(line.fields, {"order": "1182", "user": "Ana Lima"})
        self.assertEqual(line.time, datetime(2027, 3, 1, 10, 15, 2))

    def test_a_message_that_quotes_somebody(self):
        self.assertEqual([line.message for line in self.log.lines if line.service == "support"], ['Ana wrote "it failed again" in the chat'])

    def test_bad_lines_are_skipped_and_still_numbered(self):
        self.assertEqual(self.log.skipped, [3])
        self.assertEqual(self.log.lines[-1].number, 5)

    def test_a_value_can_hold_an_equals_sign(self):
        self.assertEqual(self.log.lines[-1].fields["url"], "/pay?id=7")

    def test_between(self):
        found = self.log.between(datetime(2027, 3, 1, 11), datetime(2027, 3, 1, 12))
        self.assertEqual([line.message for line in found], ["Slow answer"])

    def test_totals(self):
        lines = self.log.with_field("amount")
        self.assertEqual(total(lines, "amount"), 24.5)
        self.assertEqual(count_by(lines, "service"), {"checkout": 2})
        self.assertEqual(error_rate(lines), 0.5)
        self.assertEqual(busiest_hour(lines), datetime(2027, 3, 1, 10))
