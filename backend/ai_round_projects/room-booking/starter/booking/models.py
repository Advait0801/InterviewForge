from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class Room:
    id: str
    name: str
    capacity: int


@dataclass
class Booking:
    """A room taken for `[start, end)`: the start is included, the end is not."""

    id: int
    room_id: str
    title: str
    start: datetime
    end: datetime
    attendees: int = 1
    cancelled: bool = False

    @property
    def active(self) -> bool:
        return not self.cancelled

    @property
    def minutes(self) -> int:
        return int((self.end - self.start).total_seconds() // 60)
