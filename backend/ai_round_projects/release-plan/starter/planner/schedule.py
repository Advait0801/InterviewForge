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

    Workers are numbered from 1. As soon as a worker is free and a task can start, it's handed
    out: tasks in the order the README gives, each to the free worker with the lowest number.
    When several tasks end in the same minute, all of them are done before anything new is handed
    out. A worker finishes a task before starting another.

    A milestone (a task of 0 minutes) has no worker: its Slot has None, and the same start and end.

    Raises ValueError for fewer than one worker, and whatever run_order() raises.
    """
    raise NotImplementedError
