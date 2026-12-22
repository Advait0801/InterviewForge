"""One room's bookings."""
from datetime import datetime, timedelta

from .errors import UnknownBooking
from .policy import CLOSES, OPENS


class RoomCalendar:
    def __init__(self, room):
        self.room = room
        self._bookings = {}

    def add(self, booking) -> None:
        self._bookings[booking.id] = booking

    def get(self, booking_id: int):
        try:
            return self._bookings[booking_id]
        except KeyError:
            raise UnknownBooking(f"No booking {booking_id} in {self.room.name}") from None

    def all(self) -> list:
        """Every booking, cancelled ones included, in the order they were made."""
        return list(self._bookings.values())

    def active(self) -> list:
        """The bookings that take up the room, earliest first."""
        return sorted((b for b in self._bookings.values() if b.active), key=lambda b: b.start)

    def conflicts(self, start, end, ignore=None) -> list:
        """The active bookings that overlap `[start, end)`, earliest first.

        `ignore` is the id of a booking to leave out: one that is being moved doesn't
        conflict with itself.
        """
        found = []
        for booking in self.active():
            if booking.id == ignore:
                continue
            starts_inside = booking.start <= start < booking.end
            ends_inside = booking.start < end <= booking.end
            if starts_inside or ends_inside:
                found.append(booking)
        return found

    def on_day(self, day) -> list:
        return [b for b in self.active() if b.start.date() == day]

    def free_slots(self, day, minutes: int) -> list:
        """The gaps of at least `minutes` on a day, as (start, end) pairs."""
        wanted = timedelta(minutes=minutes)
        slots = []
        cursor = datetime.combine(day, OPENS)
        for booking in self.on_day(day):
            if booking.start - cursor >= wanted:
                slots.append((cursor, booking.start))
            cursor = booking.end
        closing = datetime.combine(day, CLOSES)
        if closing - cursor >= wanted:
            slots.append((cursor, closing))
        return slots
