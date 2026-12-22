import unittest
from datetime import date, datetime

from booking.calendar import RoomCalendar
from booking.errors import UnknownBooking
from booking.models import Booking, Room


def at(hour, minute=0):
    return datetime(2027, 3, 1, hour, minute)


class CalendarTest(unittest.TestCase):
    def setUp(self):
        self.calendar = RoomCalendar(Room("a", "Aspen", 6))
        self.existing = Booking(1, "a", "Planning", at(10), at(12))
        self.calendar.add(self.existing)


class ConflictTests(CalendarTest):
    def test_a_free_time_has_no_conflict(self):
        self.assertEqual(self.calendar.conflicts(at(14), at(15)), [])

    def test_overlapping_the_start(self):
        self.assertEqual(self.calendar.conflicts(at(9), at(11)), [self.existing])

    def test_overlapping_the_end(self):
        self.assertEqual(self.calendar.conflicts(at(11), at(13)), [self.existing])

    def test_inside_an_existing_booking(self):
        self.assertEqual(self.calendar.conflicts(at(10, 30), at(11, 30)), [self.existing])

    def test_around_an_existing_booking(self):
        self.assertEqual(self.calendar.conflicts(at(9), at(13)), [self.existing])

    def test_an_ignored_booking_is_left_out(self):
        self.assertEqual(self.calendar.conflicts(at(11), at(13), ignore=1), [])


class LookupTests(CalendarTest):
    def test_unknown_booking(self):
        with self.assertRaises(UnknownBooking):
            self.calendar.get(99)

    def test_free_slots(self):
        self.assertEqual(
            self.calendar.free_slots(date(2027, 3, 1), 60),
            [(at(8), at(10)), (at(12), at(20))],
        )

    def test_free_slots_leaves_out_short_gaps(self):
        self.assertEqual(self.calendar.free_slots(date(2027, 3, 1), 180), [(at(12), at(20))])
