import unittest

from planner.errors import BadPlan, CycleError, UnknownTask
from planner.models import Plan, Task
from planner.order import run_order
from planner.reader import read_plan
from planner.report import checklist, total_minutes


class OrderTests(unittest.TestCase):
    def test_tasks_without_needs_run_as_added(self):
        self.assertEqual(run_order(read_plan("b 5m\na 5m\nc 5m")), ["b", "a", "c"])

    def test_a_higher_priority_goes_first(self):
        self.assertEqual(run_order(read_plan("docs 5m\nhotfix 5m !3\nbuild 5m !1")), ["hotfix", "build", "docs"])

    def test_a_task_runs_after_what_it_needs(self):
        self.assertEqual(run_order(read_plan("publish 5m after build\nbuild 5m")), ["build", "publish"])

    def test_a_task_waits_for_everything_it_needs(self):
        plan = read_plan("build 10m\ntest 20m\npublish 5m !9 after build, test")
        self.assertEqual(run_order(plan), ["build", "test", "publish"])

    def test_a_circle(self):
        with self.assertRaises(CycleError) as caught:
            run_order(Plan([Task("a", 5, ("b",)), Task("b", 5, ("a",)), Task("c", 5)]))
        self.assertEqual(caught.exception.names, ["a", "b"])

    def test_a_need_that_is_not_in_the_plan(self):
        with self.assertRaises(UnknownTask):
            run_order(Plan([Task("a", 5, ("b",))]))


class ReaderTests(unittest.TestCase):
    def test_reading_a_task(self):
        plan = read_plan("# release 7\n\nbuild 10m\ntest 20m\npublish 5m !-2 after build, test")
        self.assertEqual(plan["publish"], Task("publish", 5, ("build", "test"), -2))

    def test_not_a_task(self):
        for text in ("build", "build 10", "build 10m before test", "a 1m\na 2m"):
            with self.subTest(text):
                with self.assertRaises(BadPlan):
                    read_plan(text)

    def test_checklist(self):
        plan = read_plan("build 10m\nfreeze 0m after build")
        self.assertEqual(checklist(plan), "1. build (10 min)\n2. freeze (milestone)")
        self.assertEqual(total_minutes(plan), 10)
