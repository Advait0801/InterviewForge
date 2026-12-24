"""Text for people to read."""
from .impact import impact
from .order import run_order


def total_minutes(plan) -> int:
    """How long the release takes when one person does everything."""
    return sum(task.minutes for task in plan.tasks())


def checklist(plan) -> str:
    """The tasks in the order they run, one per line, numbered."""
    lines = []
    for number, name in enumerate(run_order(plan), start=1):
        task = plan[name]
        length = "milestone" if task.minutes == 0 else f"{task.minutes} min"
        lines.append(f"{number}. {name} ({length})")
    return "\n".join(lines)


def riskiest(plan, count: int = 3) -> list:
    """The tasks that hold up the most others, as `(name, how many)`, most first."""
    counts = impact(plan)
    return sorted(counts.items(), key=lambda item: -item[1])[:count]


def timeline(slots: dict) -> str:
    """What schedule() returned, by start: `0-10 worker 1: build`."""
    lines = []
    for name, slot in sorted(slots.items(), key=lambda item: (item[1].start, item[1].worker or 0)):
        who = "milestone" if slot.worker is None else f"worker {slot.worker}"
        lines.append(f"{slot.start}-{slot.end} {who}: {name}")
    return "\n".join(lines)
