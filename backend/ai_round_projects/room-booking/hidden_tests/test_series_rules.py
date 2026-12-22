import unittest
from datetime import date, datetime

from booking.errors import PolicyViolation, SeriesConflict
from booking.models import Room
from booking.recurrence import occurrences
from booking.service import BookingService


def on(year, month, day, hour=10):
    return datetime(year, month, day, hour)


class MonthTests(unittest.TestCase):
    def dates(self, start, count):
        return [s.date() for s, _ in occurrences(start, start.replace(hour=11), "month", count)]

    def test_a_short_month_does_not_move_the_later_ones(self):
        self.assertEqual(
            self.dates(on(2027, 1, 31), 4),
            [date(2027, 1, 31), date(2027, 2, 28), date(2027, 3, 31), date(2027, 4, 30)],
        )

    def test_leap_year(self):
        self.assertEqual(self.dates(on(2028, 1, 31), 2), [date(2028, 1, 31), date(2028, 2, 29)])

    def test_over_the_end_of_a_year(self):
        self.assertEqual(
            self.dates(on(2027, 11, 5), 3), [date(2027, 11, 5), date(2027, 12, 5), date(2028, 1, 5)]
        )


class SeriesRuleTests(unittest.TestCase):
    def setUp(self):
        self.service = BookingService([Room("a", "Aspen", 6)])

    def book_series(self, **changes):
        args = {"start": on(2027, 3, 15), "end": on(2027, 3, 15, 11), "every": "week", "count": 4, **changes}
        return self.service.book_series("a", "Review", **args)

    def test_a_conflict_books_nothing(self):
        offsite = self.service.book("a", "Offsite", on(2027, 3, 29, 9), on(2027, 3, 29, 12))
        with self.assertRaises(SeriesConflict):
            self.book_series()
        self.assertEqual(self.service.calendar("a").active(), [offsite])

    def test_every_taken_day_is_reported_in_order(self):
        for day in (29, 22):
            self.service.book("a", "Offsite", on(2027, 3, day, 9), on(2027, 3, day, 12))
        with self.assertRaises(SeriesConflict) as caught:
            self.book_series()
        self.assertEqual(caught.exception.dates, [date(2027, 3, 22), date(2027, 3, 29)])

    def test_the_booking_rules_still_apply(self):
        for changes in ({"attendees": 7}, {"end": on(2027, 3, 15, 21)}):
            with self.subTest(**changes):
                with self.assertRaises(PolicyViolation):
                    self.book_series(**changes)
                self.assertEqual(self.service.all_bookings(), [])
