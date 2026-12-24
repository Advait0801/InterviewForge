import time
import unittest

from planner.impact import impact
from planner.models import Plan, Task
from planner.reader import read_plan


class ImpactRuleTests(unittest.TestCase):
    def test_two_ways_to_the_same_task_count_once(self):
        plan = read_plan("build 5m\ntest 5m after build\ndocs 5m after build\npublish 5m after test, docs")
        self.assertEqual(impact(plan), {"build": 3, "test": 1, "docs": 1, "publish": 0})

    def test_tasks_with_one_follower_in_common_keep_their_own_counts(self):
        plan = read_plan("a 5m\nb 5m\nc 5m\nboth 5m after a, b, c\nonly-b 5m after b")
        self.assertEqual(impact(plan), {"a": 1, "b": 2, "c": 1, "both": 0, "only-b": 0})

    def test_the_order_of_the_plan_does_not_matter(self):
        plan = read_plan("publish 5m after test\ntest 5m after build\nbuild 5m")
        self.assertEqual(impact(plan), {"publish": 0, "test": 1, "build": 2})

    def test_an_empty_plan(self):
        self.assertEqual(impact(Plan()), {})

    def test_a_large_plan_is_fast(self):
        tasks = []
        for layer in range(60):
            needs = tuple(f"t{layer - 1}-{n}" for n in range(4)) if layer else ()
            tasks.extend(Task(f"t{layer}-{n}", 5, needs) for n in range(4))
        plan = Plan(tasks)
        began = time.process_time()
        impact(plan)
        self.assertLess(time.process_time() - began, 1.0)
