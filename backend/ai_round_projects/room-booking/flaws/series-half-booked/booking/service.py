"""The entry point: rooms, and everything a caller can do with them."""
from .calendar import RoomCalendar
from .errors import Conflict, SeriesConflict, UnknownRoom
from .models import Booking
from .policy import check_size, check_times
from .recurrence import occurrences


class BookingService:
    def __init__(self, rooms):
        self._calendars = {room.id: RoomCalendar(room) for room in rooms}
        self._next_id = 1

    def calendar(self, room_id: str) -> RoomCalendar:
        try:
            return self._calendars[room_id]
        except KeyError:
            raise UnknownRoom(f"No room {room_id!r}") from None

    def book(self, room_id: str, title: str, start, end, attendees: int = 1) -> Booking:
        """Book a room, or raise PolicyViolation or Conflict and change nothing."""
        calendar = self.calendar(room_id)
        check_times(start, end)
        check_size(calendar.room, attendees)
        in_the_way = calendar.conflicts(start, end)
        if in_the_way:
            raise Conflict(in_the_way)
        booking = Booking(self._next_id, room_id, title, start, end, attendees)
        self._next_id += 1
        calendar.add(booking)
        return booking

    def book_series(self, room_id: str, title: str, start, end, every: str, count: int, attendees: int = 1) -> list:
        """Book the same slot `count` times (see recurrence.occurrences) and return the bookings.

        It's all or nothing. If the room is taken on any of the days, raise SeriesConflict with
        every such date, in order, and book none of them.
        """
        calendar = self.calendar(room_id)
        slots = occurrences(start, end, every, count)
        check_size(calendar.room, attendees)
        for slot in slots:
            check_times(*slot)
        booked, taken = [], []
        for s, e in slots:
            try:
                booked.append(self.book(room_id, title, s, e, attendees))
            except Conflict:
                taken.append(s.date())
        if taken:
            raise SeriesConflict(taken)
        return booked

    def move(self, room_id: str, booking_id: int, start, end) -> Booking:
        """Change when a booking happens. On an error it stays where it was."""
        calendar = self.calendar(room_id)
        booking = calendar.get(booking_id)
        check_times(start, end)
        in_the_way = calendar.conflicts(start, end, ignore=booking_id)
        if in_the_way:
            raise Conflict(in_the_way)
        booking.start, booking.end = start, end
        return booking

    def cancel(self, room_id: str, booking_id: int) -> None:
        self.calendar(room_id).get(booking_id).cancelled = True

    def find_room(self, start, end, attendees: int = 1):
        """The smallest free room that fits, or None."""
        check_times(start, end)
        free = [
            calendar.room
            for calendar in self._calendars.values()
            if calendar.room.capacity >= attendees and not calendar.conflicts(start, end)
        ]
        return min(free, key=lambda room: room.capacity, default=None)

    def all_bookings(self) -> list:
        """Every booking in every room, cancelled ones included."""
        return [booking for calendar in self._calendars.values() for booking in calendar.all()]
