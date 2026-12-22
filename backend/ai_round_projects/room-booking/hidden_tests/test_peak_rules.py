import time
import unittest
from datetime import datetime, timedelta

from booking.models import Booking
from booking.reports import peak_usage


def at(hour, minute=0):
    return datetime(2027, 3, 1, hour, minute)


def bookings(*times):
    return [Booking(n, f"room {n}", f"Meeting {n}", start, end) for n, (start, end) in enumerate(times)]


class PeakRuleTests(unittest.TestCase):
    def test_touching_bookings_are_not_at_once(self):
        self.assertEqual(peak_usage(bookings((at(10), at(11)), (at(11), at(12)))), (1, at(10)))

    def test_times_that_are_not_quarter_hours(self):
        self.assertEqual(
            peak_usage(bookings((at(10, 1), at(10, 5)), (at(10, 7), at(10, 12)))), (1, at(10, 1))
        )

    def test_the_first_of_two_equal_peaks(self):
        twice = bookings((at(14), at(16)), (at(15), at(17)), (at(9), at(11)), (at(10), at(12)))
        self.assertEqual(peak_usage(twice), (2, at(10)))

    def test_a_large_history_is_fast(self):
        times = []
        for n in range(20_000):
            start = at(8 + n % 10) + timedelta(days=n % 1000)
            times.append((start, start + timedelta(minutes=45)))
        history = bookings(*times)
        began = time.process_time()
        count, _ = peak_usage(history)
        self.assertLess(time.process_time() - began, 1.0)
        self.assertEqual(count, 20)
