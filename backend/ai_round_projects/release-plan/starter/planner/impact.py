"""What is held up when a task is late."""


def impact(plan) -> dict:
    """For every task, by name: how many other tasks can't start until it is done.

    That's the tasks that need it, the tasks that need those, and so on. Each of them counts
    once, however many ways lead to it. The plan must be one that run_order() accepts.
    """
    return {task.name: len(_waiting_for(plan, task.name)) for task in plan.tasks()}


def _waiting_for(plan, name: str) -> set:
    waiting = set()
    for task in plan.tasks():
        if name in task.needs:
            waiting.add(task.name)
            waiting |= _waiting_for(plan, task.name)
    return waiting
