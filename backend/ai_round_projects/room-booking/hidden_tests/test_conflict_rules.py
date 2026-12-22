import unittest
from datetime import datetime

from booking.errors import Conflict
from booking.models import Room
from booking.service import BookingService


def at(hour, minute=0):
    return datetime(2027, 3, 1, hour, minute)


class ConflictRuleTests(unittest.TestCase):
    def setUp(self):
        self.service = BookingService([Room("a", "Aspen", 6), Room("b", "Birch", 12)])

    def test_bookings_can_touch(self):
        self.service.book("a", "First", at(10), at(11))
        self.service.book("a", "After", at(11), at(12))
        self.service.book("a", "Before", at(9), at(10))
        self.assertEqual(len(self.service.calendar("a").active()), 3)

    def test_a_cancelled_slot_can_be_booked_again(self):
        old = self.service.book("a", "Old", at(10), at(11))
        self.service.cancel("a", old.id)
        new = self.service.book("a", "New", at(10), at(11))
        self.assertEqual(self.service.calendar("a").active(), [new])

    def test_every_booking_in_the_way_is_reported_in_order(self):
        late = self.service.book("a", "Late", at(14), at(15))
        early = self.service.book("a", "Early", at(10), at(11))
        with self.assertRaises(Conflict) as caught:
            self.service.book("a", "Workshop", at(9), at(16))
        self.assertEqual(caught.exception.bookings, [early, late])

    def test_find_room_skips_a_room_with_a_short_booking_inside(self):
        self.service.book("a", "Stand-up", at(10), at(10, 15))
        self.assertEqual(self.service.find_room(at(9), at(12), attendees=2).id, "b")

    def test_a_refused_move_changes_nothing(self):
        self.service.book("a", "Stand-up", at(10), at(10, 15))
        booking = self.service.book("a", "Planning", at(14), at(15))
        with self.assertRaises(Conflict):
            self.service.move("a", booking.id, at(9), at(12))
        self.assertEqual((booking.start, booking.end), (at(14), at(15)))
