"""Which bookings are allowed at all, before looking at what else is booked."""
from datetime import time

from .errors import PolicyViolation

OPENS = time(8, 0)
CLOSES = time(20, 0)
MAX_MINUTES = 8 * 60


def check_times(start, end) -> None:
    if end <= start:
        raise PolicyViolation("A booking must end after it starts")
    if start.date() != end.date():
        raise PolicyViolation("A booking must start and end on the same day")
    if any(t.second or t.microsecond for t in (start, end)):
        raise PolicyViolation("Times are whole minutes")
    if start.time() < OPENS or end.time() > CLOSES:
        raise PolicyViolation(f"Rooms are open {OPENS:%H:%M}-{CLOSES:%H:%M}")
    if (end - start).total_seconds() > MAX_MINUTES * 60:
        raise PolicyViolation(f"A booking can't be longer than {MAX_MINUTES // 60} hours")


def check_size(room, attendees: int) -> None:
    if attendees < 1:
        raise PolicyViolation("A booking needs at least one person")
    if attendees > room.capacity:
        raise PolicyViolation(f"{room.name} holds {room.capacity} people")
