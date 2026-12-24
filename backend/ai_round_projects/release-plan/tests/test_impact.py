import time
import unittest

from planner.impact import impact
from planner.models import Plan, Task
from planner.reader import read_plan
from planner.report import riskiest


def layers(count, width):
    """Every task needs all the tasks of the layer before."""
    tasks = []
    for layer in range(count):
        needs = tuple(f"t{layer - 1}-{n}" for n in range(width)) if layer else ()
        tasks.extend(Task(f"t{layer}-{n}", 5, needs) for n in range(width))
    return Plan(tasks)


class ImpactTests(unittest.TestCase):
    def test_nothing_waits(self):
        self.assertEqual(impact(read_plan("a 5m\nb 5m")), {"a": 0, "b": 0})

    def test_directly_and_through_others(self):
        plan = read_plan("build 5m\ntest 5m after build\npublish 5m after test")
        self.assertEqual(impact(plan), {"build": 2, "test": 1, "publish": 0})

    def test_several_tasks_wait_for_one(self):
        plan = read_plan("build 5m\ntest 5m after build\ndocs 5m after build\nparty 5m")
        self.assertEqual(impact(plan), {"build": 2, "test": 0, "docs": 0, "party": 0})

    def test_the_riskiest_come_first(self):
        plan = read_plan("party 5m\nbuild 5m\ntest 5m after build\npublish 5m after test")
        self.assertEqual(riskiest(plan, 2), [("build", 2), ("test", 1)])

    def test_a_plan_with_many_connections_is_fast(self):
        plan = layers(40, 3)
        began = time.process_time()
        counts = impact(plan)
        self.assertLess(time.process_time() - began, 1.0)
        self.assertEqual(counts["t39-0"], 0)
