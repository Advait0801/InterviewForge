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

    Workers are numbered from 1. As soon as a worker is free and a task can start, it's handed
    out: tasks in the order the README gives, each to the free worker with the lowest number.
    When several tasks end in the same minute, all of them are done before anything new is handed
    out. A worker finishes a task before starting another.

    A milestone (a task of 0 minutes) has no worker: its Slot has None, and the same start and end.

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
