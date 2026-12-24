"""What is held up when a task is late."""


def impact(plan) -> dict:
    """For every task, by name: how many other tasks can't start until it is done.

    That's the tasks that need it, the tasks that need those, and so on. Each of them counts
    once, however many ways lead to it. The plan must be one that run_order() accepts.
    """
    needed_by = {task.name: [] for task in plan.tasks()}
    for task in plan.tasks():
        for name in set(task.needs):
            needed_by[name].append(task.name)
    return {name: len(_waiting_for(needed_by, name)) for name in needed_by}


def _waiting_for(needed_by, name: str) -> set:
    found, to_visit = set(), [name]
    while to_visit:
        for other in needed_by[to_visit.pop()]:
            if other not in found:
                found.add(other)
                to_visit.append(other)
    return found
