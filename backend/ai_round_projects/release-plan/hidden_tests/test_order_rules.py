import unittest

from planner.errors import CycleError
from planner.models import Plan, Task
from planner.order import run_order
from planner.reader import read_plan


class OrderRuleTests(unittest.TestCase):
    def test_a_need_that_is_listed_twice(self):
        plan = Plan([Task("build", 5), Task("publish", 5, ("build", "build")), Task("announce", 5, ("publish",))])
        self.assertEqual(run_order(plan), ["build", "publish", "announce"])

    def test_only_the_circle_is_named(self):
        plan = Plan([Task("a", 5, ("b",)), Task("b", 5, ("a",)), Task("c", 5, ("a",)), Task("d", 5, ("c",))])
        with self.assertRaises(CycleError) as caught:
            run_order(plan)
        self.assertEqual(caught.exception.names, ["a", "b"])

    def test_priority_counts_again_after_every_task(self):
        plan = read_plan("a 5m !1\nb 5m\nc 5m !5 after a\nd 5m !7 after b, c")
        self.assertEqual(run_order(plan), ["a", "c", "b", "d"])

    def test_every_need_comes_first_in_a_long_plan(self):
        plan = read_plan("e 1m !9 after c, d\nd 1m !8 after a, b\nc 1m !7 after a\nb 1m\na 1m")
        order = run_order(plan)
        for task in plan.tasks():
            for need in task.needs:
                with self.subTest(task=task.name, need=need):
                    self.assertLess(order.index(need), order.index(task.name))

    def test_nothing_runs_twice(self):
        order = run_order(read_plan("a 1m\nb 1m\nc 1m !3 after a, b\nd 1m after c, a"))
        self.assertEqual(order, ["a", "b", "c", "d"])

    def test_an_empty_plan(self):
        self.assertEqual(run_order(Plan()), [])
