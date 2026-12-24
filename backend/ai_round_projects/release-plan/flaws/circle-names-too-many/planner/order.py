"""The order the tasks of a plan run in, one after the other."""
from .errors import CycleError


def run_order(plan) -> list:
    """The names of all tasks in the order they run. The README has the rules.

    Raises UnknownTask if a need isn't in the plan, and CycleError if tasks wait for each other.
    """
    plan.check()
    order = []
    waiting = {task.name: set(task.needs) for task in plan.tasks()}
    while waiting:
        ready = [name for name, needs in waiting.items() if not needs]
        if not ready:
            raise CycleError(waiting)
        chosen = plan.by_priority(ready)[0].name
        del waiting[chosen]
        order.append(chosen)
        for needs in waiting.values():
            needs.discard(chosen)
    return order
