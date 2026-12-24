import unittest

from planner.errors import CycleError
from planner.models import Plan, Task
from planner.reader import read_plan
from planner.report import timeline
from planner.schedule import Slot, schedule


class ScheduleTests(unittest.TestCase):
    def test_one_worker_does_one_thing_after_the_other(self):
        self.assertEqual(schedule(read_plan("a 10m\nb 5m"), 1), {"a": Slot(1, 0, 10), "b": Slot(1, 10, 15)})

    def test_two_workers_share_the_work(self):
        slots = schedule(read_plan("a 10m\nb 5m\nc 5m"), 2)
        self.assertEqual(slots, {"a": Slot(1, 0, 10), "b": Slot(2, 0, 5), "c": Slot(2, 5, 10)})

    def test_a_task_waits_for_what_it_needs(self):
        slots = schedule(read_plan("build 10m\ntest 5m after build"), 3)
        self.assertEqual(slots["test"], Slot(1, 10, 15))

    def test_priority_decides_who_is_next(self):
        slots = schedule(read_plan("a 5m\nlow 5m\nhigh 5m !1 after a"), 1)
        self.assertEqual([slots[name].start for name in ("a", "high", "low")], [0, 5, 10])

    def test_a_milestone(self):
        slots = schedule(read_plan("build 10m\nfreeze 0m after build\nship 5m after freeze"), 1)
        self.assertEqual(slots["freeze"], Slot(None, 10, 10))
        self.assertEqual(timeline(slots), "0-10 worker 1: build\n10-10 milestone: freeze\n10-15 worker 1: ship")

    def test_plans_that_cannot_run(self):
        with self.assertRaises(ValueError):
            schedule(read_plan("a 5m"), 0)
        with self.assertRaises(CycleError):
            schedule(Plan([Task("a", 5, ("a",))]), 1)
