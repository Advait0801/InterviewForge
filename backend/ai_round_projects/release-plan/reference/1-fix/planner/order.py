"""The order the tasks of a plan run in, one after the other."""
from .errors import CycleError


def run_order(plan) -> list:
    """The names of all tasks in the order they run. The README has the rules.

    Raises UnknownTask if a need isn't in the plan, and CycleError if tasks wait for each other.
    """
    plan.check()
    order = []
    ready = {task.name for task in plan.tasks() if not task.needs}
    while ready:
        task = plan.by_priority(ready)[0]
        ready.remove(task.name)
        order.append(task.name)
        for other in plan.tasks():
            if task.name in other.needs and all(name in order for name in other.needs):
                ready.add(other.name)
    if len(order) < len(plan):
        raise CycleError(_circles(plan))
    return order


def _circles(plan) -> set:
    """The tasks that need themselves, directly or through others."""
    return {task.name for task in plan.tasks() if task.name in _all_needs(plan, task)}


def _all_needs(plan, task) -> set:
    found, waiting = set(), list(task.needs)
    while waiting:
        name = waiting.pop()
        if name not in found:
            found.add(name)
            waiting.extend(plan[name].needs)
    return found
