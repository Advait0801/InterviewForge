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
    heapq.heapify(free)
    running = []  # (end, worker, name)
    now = 0
    while len(done) < len(plan):
        while free:
            task = _next_task(plan, slots, done)
            if task is None:
                break
            if task.minutes == 0:
                slots[task.name] = Slot(None, now, now)
                done.add(task.name)
                continue
            worker = heapq.heappop(free)
            slots[task.name] = Slot(worker, now, now + task.minutes)
            heapq.heappush(running, (now + task.minutes, worker, task.name))
        if not running:
            break
        now = running[0][0]
        while running and running[0][0] == now:
            _, worker, name = heapq.heappop(running)
            heapq.heappush(free, worker)
            done.add(name)
    return slots


def _next_task(plan, slots, done):
    """The first task that can start now, or None."""
    names = [t.name for t in plan.tasks() if t.name not in slots and set(t.needs) <= done]
    tasks = plan.by_priority(names)
    return tasks[0] if tasks else None
