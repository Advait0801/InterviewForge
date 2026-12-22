"""Usage figures. Each function takes any list of bookings, in any order."""
from collections import defaultdict

from .policy import CLOSES, OPENS

OPEN_MINUTES = (CLOSES.hour - OPENS.hour) * 60 + CLOSES.minute - OPENS.minute


def utilisation(bookings, room_ids, day) -> dict:
    """The share of the open day each room is booked for, from 0.0 to 1.0."""
    booked = defaultdict(int)
    for booking in bookings:
        if booking.active and booking.start.date() == day:
            booked[booking.room_id] += booking.minutes
    return {room_id: booked[room_id] / OPEN_MINUTES for room_id in room_ids}


def peak_usage(bookings):
    """The most bookings that are ever in progress at once, and when that is first reached.

    Returns `(count, moment)`, where `moment` is the earliest time with that many in progress,
    or `(0, None)` when nothing is booked. Cancelled bookings don't count.
    """
    changes = []
    for booking in bookings:
        if booking.active:
            changes.append((booking.start, 1))
            changes.append((booking.end, -1))
    # Starts go before ends at the same moment, so a booking is counted before any leaves.
    changes.sort(key=lambda c: (c[0], -c[1]))
    best, moment, in_progress = 0, None, 0
    for at, change in changes:
        in_progress += change
        if in_progress > best:
            best, moment = in_progress, at
    return best, moment
