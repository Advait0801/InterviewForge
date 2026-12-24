"""Giving the tasks of a plan to workers."""
import heapq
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
    if workers < 1:
        raise ValueError("Somebody has to do the work")
    run_order(plan)  # raises if the plan can't be run
    slots, done = {}, set()
    free = list(range(1, workers + 1))
    running = []  # (end, worker, name)
    now = 0
    while len(done) < len(plan):
        startable = _startable(plan, slots, done)
        milestones = [task.name for task in startable if task.minutes == 0]
        if milestones:
            # Done at once, which may let others start in this same minute.
            slots.update({name: Slot(None, now, now) for name in milestones})
            done.update(milestones)
            continue
        for task, worker in zip(startable, sorted(free)):
            free.remove(worker)
            slots[task.name] = Slot(worker, now, now + task.minutes)
            heapq.heappush(running, (now + task.minutes, worker, task.name))
        now = running[0][0]
        while running and running[0][0] == now:
            _, worker, name = heapq.heappop(running)
            free.append(worker)
            done.add(name)
    return slots


def _startable(plan, slots, done) -> list:
    names = [t.name for t in plan.tasks() if t.name not in slots and all(need in done for need in t.needs)]
    return plan.by_priority(names)
