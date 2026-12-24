"""What is held up when a task is late."""
from .order import run_order


def impact(plan) -> dict:
    """For every task, by name: how many other tasks can't start until it is done.

    That's the tasks that need it, the tasks that need those, and so on. Each of them counts
    once, however many ways lead to it. The plan must be one that run_order() accepts.
    """
    needed_by = {task.name: set() for task in plan.tasks()}
    for task in plan.tasks():
        for name in task.needs:
            needed_by[name].add(task.name)
    held_up, counts = {}, {}
    for name in reversed(run_order(plan)):
        # Start from the largest set that is already there, so that less has to be merged.
        waiting = max((held_up[other] for other in needed_by[name]), key=len, default=set())
        for other in needed_by[name]:
            waiting |= held_up[other]
            waiting.add(other)
        held_up[name] = waiting
        counts[name] = len(waiting)
    return {task.name: counts[task.name] for task in plan.tasks()}
