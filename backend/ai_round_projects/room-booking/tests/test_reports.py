import time
import unittest
from datetime import date, datetime, timedelta

from booking.models import Booking
from booking.reports import peak_usage, utilisation


def at(hour, minute=0):
    return datetime(2027, 3, 1, hour, minute)


def booking(n, start, end, room="a", cancelled=False):
    return Booking(n, room, f"Meeting {n}", start, end, cancelled=cancelled)


class UtilisationTests(unittest.TestCase):
    def test_share_of_the_open_day(self):
        bookings = [booking(1, at(8), at(14)), booking(2, at(9), at(12), room="b")]
        self.assertEqual(
            utilisation(bookings, ["a", "b", "c"], date(2027, 3, 1)),
            {"a": 0.5, "b": 0.25, "c": 0.0},
        )


class PeakUsageTests(unittest.TestCase):
    def test_nothing_booked(self):
        self.assertEqual(peak_usage([]), (0, None))

    def test_overlapping_bookings(self):
        bookings = [
            booking(1, at(9), at(12)),
            booking(2, at(10), at(13), room="b"),
            booking(3, at(11), at(11, 45), room="c"),
            booking(4, at(15), at(16)),
        ]
        self.assertEqual(peak_usage(bookings), (3, at(11)))

    def test_cancelled_bookings_do_not_count(self):
        bookings = [booking(1, at(9), at(12)), booking(2, at(10), at(13), room="b", cancelled=True)]
        self.assertEqual(peak_usage(bookings), (1, at(9)))

    def test_a_year_of_bookings_is_fast(self):
        bookings = []
        for n in range(10_000):
            start = at(8 + n % 10) + timedelta(days=n % 250)
            bookings.append(booking(n, start, start + timedelta(minutes=45), room=str(n % 40)))
        began = time.process_time()
        count, _ = peak_usage(bookings)
        self.assertLess(time.process_time() - began, 1.0)
        self.assertEqual(count, 40)
