"""Everything the library raises on purpose."""


class PlanError(Exception):
    """The base of all of them."""


class BadPlan(PlanError):
    """A plan that can't be read, or a task that doesn't fit in it."""


class UnknownTask(PlanError):
    def __init__(self, name: str):
        self.name = name
        super().__init__(f"No task called {name!r}")


class CycleError(PlanError):
    """Tasks that wait for each other."""

    def __init__(self, names):
        self.names = sorted(names)
        super().__init__(f"These tasks wait for each other: {', '.join(self.names)}")
