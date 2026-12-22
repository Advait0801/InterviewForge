import unittest
from datetime import datetime

from booking.errors import Conflict, PolicyViolation, UnknownRoom
from booking.models import Room
from booking.service import BookingService


def at(hour, minute=0):
    return datetime(2027, 3, 1, hour, minute)


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.service = BookingService([Room("a", "Aspen", 6), Room("b", "Birch", 12)])

    def test_book(self):
        booking = self.service.book("a", "Planning", at(10), at(11), attendees=4)
        self.assertEqual(self.service.calendar("a").active(), [booking])

    def test_a_long_booking_over_a_short_one_is_refused(self):
        short = self.service.book("a", "Stand-up", at(10), at(10, 15))
        with self.assertRaises(Conflict) as caught:
            self.service.book("a", "Workshop", at(9), at(12))
        self.assertEqual(caught.exception.bookings, [short])

    def test_unknown_room(self):
        with self.assertRaises(UnknownRoom):
            self.service.book("z", "Planning", at(10), at(11))

    def test_policy(self):
        for start, end, attendees in [
            (at(11), at(10), 1),
            (at(7), at(9), 1),
            (at(19), at(20, 30), 1),
            (at(8), at(17), 1),
            (at(10), at(11), 7),
        ]:
            with self.subTest(start=start, end=end, attendees=attendees):
                with self.assertRaises(PolicyViolation):
                    self.service.book("a", "Planning", start, end, attendees)

    def test_move_can_overlap_its_own_old_time(self):
        booking = self.service.book("a", "Planning", at(10), at(11))
        self.service.move("a", booking.id, at(10, 30), at(11, 30))
        self.assertEqual((booking.start, booking.end), (at(10, 30), at(11, 30)))

    def test_cancel_takes_it_off_the_calendar(self):
        booking = self.service.book("a", "Planning", at(10), at(11))
        self.service.cancel("a", booking.id)
        self.assertEqual(self.service.calendar("a").active(), [])
        self.assertEqual(self.service.all_bookings(), [booking])

    def test_find_room_picks_the_smallest_that_fits(self):
        self.assertEqual(self.service.find_room(at(10), at(11), attendees=4).id, "a")
        self.assertEqual(self.service.find_room(at(10), at(11), attendees=8).id, "b")
        self.assertIsNone(self.service.find_room(at(10), at(11), attendees=20))
