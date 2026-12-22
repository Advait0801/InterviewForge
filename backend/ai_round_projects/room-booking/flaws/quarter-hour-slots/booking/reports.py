"""Usage figures. Each function takes any list of bookings, in any order."""
from collections import Counter, defaultdict
from datetime import timedelta

from .policy import CLOSES, OPENS

OPEN_MINUTES = (CLOSES.hour - OPENS.hour) * 60 + CLOSES.minute - OPENS.minute
SLOT_MINUTES = 15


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
    # A day has only 48 quarter hours, so count bookings per quarter hour instead of comparing
    # every booking with every other one.
    in_progress = Counter()
    for booking in bookings:
        if booking.active:
            slot = booking.start - timedelta(minutes=booking.start.minute % SLOT_MINUTES)
            while slot < booking.end:
                in_progress[slot] += 1
                slot += timedelta(minutes=SLOT_MINUTES)
    if not in_progress:
        return 0, None
    best = max(in_progress.values())
    return best, min(slot for slot, count in in_progress.items() if count == best)
