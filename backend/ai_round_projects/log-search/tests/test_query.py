import unittest

from logsearch.errors import BadQuery
from logsearch.search import Log

LOG = Log("""2027-03-01T10:00:00 ERROR checkout "Card declined" user=ana
2027-03-01T10:01:00 WARN checkout "Slow answer from the bank" user=ben
2027-03-01T10:02:00 INFO accounts "Signed in" user=ana
2027-03-01T10:03:00 ERROR accounts "Password refused" user=cleo
""")


def found(query):
    return [line.number for line in LOG.search(query)]


class QueryTests(unittest.TestCase):
    def test_an_empty_search_finds_everything(self):
        self.assertEqual(found(""), [1, 2, 3, 4])

    def test_a_value(self):
        self.assertEqual(found("level:error"), [1, 4])
        self.assertEqual(found("user:ana"), [1, 3])

    def test_one_of_several_values(self):
        self.assertEqual(found("level:warn,info"), [2, 3])

    def test_a_word_in_the_message(self):
        self.assertEqual(found("DECLINED"), [1])
        self.assertEqual(found('"slow answer"'), [2])

    def test_every_word_has_to_match(self):
        self.assertEqual(found("level:error service:accounts refused"), [4])

    def test_a_minus_turns_a_word_round(self):
        self.assertEqual(found("-level:error"), [2, 3])
        self.assertEqual(found("service:checkout -declined"), [2])

    def test_searches_that_mean_nothing(self):
        for query in ("-", "level:", ":error"):
            with self.subTest(query):
                with self.assertRaises(BadQuery):
                    LOG.search(query)
