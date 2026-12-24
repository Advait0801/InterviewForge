"""Giving the tasks of a plan to workers."""
from dataclasses import dataclass
from typing import Optional

from .order import run_order


@dataclass(frozen=True)
class Slot:
    """When a task runs, in minutes from the start of the release, and who does it."""

    worker: Optional[int]
    start: int
    end: int


def schedule(plan, workers: int) -> dict:
    """The Slot of every task, by name, when `workers` people share the work.

    Time starts at 0 and then moves from the end of one task to the next. At each of these
    moments, in this order:

    1. Every task that ends now is done, all of them before anything new is handed out.
    2. A milestone (a task of 0 minutes) that has everything it needs is done too. It has no
       worker: its Slot has None, and the same start and end. This can let others start,
       also other milestones.
    3. Tasks that can start now are handed out, in the order the README gives, each to the free
       worker with the lowest number, until there are no free workers left. Workers are
       numbered from 1.

    A task that can't start yet doesn't keep a worker waiting for it.

    Raises ValueError for fewer than one worker, and whatever run_order() raises.
    """
    raise NotImplementedError
