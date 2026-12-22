"""Everything the library raises on purpose. All of it is a BookingError."""


class BookingError(Exception):
    pass


class UnknownRoom(BookingError):
    pass


class UnknownBooking(BookingError):
    pass


class PolicyViolation(BookingError):
    """The time or the size isn't allowed, whatever else is booked."""


class Conflict(BookingError):
    """The room is taken. `bookings` are the ones in the way."""

    def __init__(self, bookings):
        self.bookings = list(bookings)
        titles = ", ".join(b.title for b in self.bookings)
        super().__init__(f"Room is taken by: {titles}")


class SeriesConflict(BookingError):
    """A repeating booking can't be made. `dates` are the days that are taken."""

    def __init__(self, dates):
        self.dates = list(dates)
        super().__init__("Room is taken on: " + ", ".join(d.isoformat() for d in self.dates))
