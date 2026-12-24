"""Reading a plan from text."""
import re

from .errors import BadPlan
from .models import Plan, Task

_LINE = re.compile(r"(?P<name>[\w-]+)\s+(?P<minutes>\d+)m(?:\s+!(?P<priority>-?\d+))?(?:\s+after\s+(?P<needs>.+))?")


def read_plan(text: str) -> Plan:
    """One task per line: `publish 5m !2 after build, test`.

    That's the name, the minutes, the priority if it isn't 0, and what the task needs. Blank lines
    and lines that start with # are left out. Raises BadPlan for anything else, and UnknownTask
    for a need that isn't in the plan.
    """
    plan = Plan()
    for number, line in enumerate(text.splitlines(), start=1):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        match = _LINE.fullmatch(line)
        if not match:
            raise BadPlan(f"Line {number} isn't a task: {line!r}")
        needs = tuple(name.strip() for name in (match["needs"] or "").split(",") if name.strip())
        plan.add(Task(match["name"], int(match["minutes"]), needs, int(match["priority"] or 0)))
    plan.check()
    return plan
