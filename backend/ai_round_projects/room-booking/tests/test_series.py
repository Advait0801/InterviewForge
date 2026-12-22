import unittest
from datetime import date, datetime

from booking.errors import SeriesConflict
from booking.models import Room
from booking.recurrence import occurrences
from booking.service import BookingService


def on(month, day, hour, minute=0):
    return datetime(2027, month, day, hour, minute)


class OccurrenceTests(unittest.TestCase):
    def starts(self, every, count):
        return [start for start, _ in occurrences(on(3, 15, 10), on(3, 15, 11), every, count)]

    def test_daily(self):
        self.assertEqual(self.starts("day", 3), [on(3, 15, 10), on(3, 16, 10), on(3, 17, 10)])

    def test_weekly(self):
        self.assertEqual(self.starts("week", 3), [on(3, 15, 10), on(3, 22, 10), on(3, 29, 10)])

    def test_monthly(self):
        self.assertEqual(self.starts("month", 3), [on(3, 15, 10), on(4, 15, 10), on(5, 15, 10)])

    def test_every_occurrence_keeps_its_length(self):
        slots = occurrences(on(3, 15, 10), on(3, 15, 11, 30), "week", 2)
        self.assertEqual([end for _, end in slots], [on(3, 15, 11, 30), on(3, 22, 11, 30)])

    def test_bad_arguments(self):
        for every, count in [("year", 2), ("week", 0), ("week", 53)]:
            with self.subTest(every=every, count=count):
                with self.assertRaises(ValueError):
                    self.starts(every, count)


class SeriesTests(unittest.TestCase):
    def setUp(self):
        self.service = BookingService([Room("a", "Aspen", 6)])

    def test_books_every_occurrence(self):
        made = self.service.book_series("a", "Review", on(3, 15, 10), on(3, 15, 11), "week", 4)
        self.assertEqual(len(made), 4)
        self.assertEqual(self.service.calendar("a").active(), made)

    def test_a_taken_day_is_reported(self):
        self.service.book("a", "Offsite", on(3, 22, 9), on(3, 22, 12))
        with self.assertRaises(SeriesConflict) as caught:
            self.service.book_series("a", "Review", on(3, 15, 10), on(3, 15, 11), "week", 3)
        self.assertEqual(caught.exception.dates, [date(2027, 3, 22)])
