import unittest

from planner.reader import read_plan
from planner.schedule import Slot, schedule


class ScheduleRuleTests(unittest.TestCase):
    def test_a_milestone_does_not_wait_for_a_worker(self):
        slots = schedule(read_plan("a 5m\nlong 30m\nnext 20m\ndone 0m after a"), 2)
        self.assertEqual(slots["done"], Slot(None, 5, 5))

    def test_everything_that_ends_together_is_done_before_work_is_handed_out(self):
        slots = schedule(read_plan("a 10m\nb 10m\nlow 5m\nhigh 5m !2 after b\nhigher 5m !3 after b"), 2)
        self.assertEqual(slots["higher"], Slot(1, 10, 15))
        self.assertEqual(slots["high"], Slot(2, 10, 15))
        self.assertEqual(slots["low"], Slot(1, 15, 20))

    def test_more_workers_than_work(self):
        self.assertEqual(schedule(read_plan("a 5m\nb 7m after a"), 9), {"a": Slot(1, 0, 5), "b": Slot(1, 5, 12)})

    def test_a_worker_may_have_to_wait(self):
        slots = schedule(read_plan("a 10m\nb 4m\nc 5m after a"), 2)
        self.assertEqual(slots["c"], Slot(1, 10, 15))

    def test_nobody_does_two_things_at_once(self):
        slots = schedule(read_plan("a 3m\nb 4m\nc 5m\nd 6m after a\ne 2m after b\nf 9m !4\ng 1m after f, e"), 2)
        for worker in (1, 2):
            times = sorted((s.start, s.end) for s in slots.values() if s.worker == worker)
            for (_, end), (start, _) in zip(times, times[1:]):
                self.assertLessEqual(end, start)
        self.assertEqual(len(slots), 7)

    def test_an_empty_plan(self):
        self.assertEqual(schedule(read_plan(""), 2), {})
