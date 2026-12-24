"""A task, and a plan made of them."""
from dataclasses import dataclass

from .errors import BadPlan, UnknownTask


@dataclass(frozen=True)
class Task:
    name: str
    minutes: int
    needs: tuple = ()
    priority: int = 0


class Plan:
    def __init__(self, tasks=()):
        self._tasks = {}
        for task in tasks:
            self.add(task)

    def add(self, task: Task) -> None:
        """Add a task. What it needs may still be missing; check() finds that."""
        if task.name in self._tasks:
            raise BadPlan(f"There are two tasks called {task.name!r}")
        if task.minutes < 0:
            raise BadPlan(f"{task.name!r} takes less than no time")
        self._tasks[task.name] = task

    def __len__(self) -> int:
        return len(self._tasks)

    def __getitem__(self, name: str) -> Task:
        try:
            return self._tasks[name]
        except KeyError:
            raise UnknownTask(name) from None

    def tasks(self) -> list:
        """Every task, in the order they were added."""
        return list(self._tasks.values())

    def check(self) -> None:
        """Raise UnknownTask if something is needed that isn't in the plan."""
        for task in self._tasks.values():
            for name in task.needs:
                self[name]

    def by_priority(self, names) -> list:
        """These tasks in the order they'd be picked: highest priority first, then as added."""
        wanted = set(names)
        return sorted((t for t in self._tasks.values() if t.name in wanted), key=lambda t: -t.priority)
