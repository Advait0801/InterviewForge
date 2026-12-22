# Room booking

A small library that books meeting rooms. There is no database: everything is in memory.

    booking/models.py       Room and Booking
    booking/errors.py       everything the library raises
    booking/policy.py       which times and sizes are allowed
    booking/calendar.py     one room's bookings, conflicts and free time
    booking/recurrence.py   dates of a repeating booking
    booking/service.py      the entry point: book, move, cancel, repeat
    booking/reports.py      usage figures

## Rules

- Times are whole minutes, on one day, between 08:00 and 20:00. Any minute is allowed, not
  only quarter hours.
- A booking covers `[start, end)`: it includes its start and not its end. A room can be booked
  10:00-11:00 and 11:00-12:00.
- A cancelled booking stays in the calendar for the record. It no longer takes up the room.

## Tests

    python3 -m unittest discover -s tests -t .
