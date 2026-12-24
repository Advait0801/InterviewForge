import unittest

from logsearch.errors import BadQuery
from logsearch.search import Log

LOG = Log("""2027-03-01T10:00:00 ERROR checkout "Card declined" user=ana reason=limit
2027-03-01T10:01:00 INFO scheduler "Nightly job done"
2027-03-01T10:02:00 INFO accounts "Checkout limit raised" user=ben
2027-03-01T10:03:00 WARN accounts "Slow answer" user="Ana Lima"
""")


def found(query):
    return [line.number for line in LOG.search(query)]


class QueryRuleTests(unittest.TestCase):
    def test_a_minus_also_matches_lines_without_the_field(self):
        self.assertEqual(found("-user:ana"), [2, 3, 4])

    def test_a_plain_word_is_looked_up_in_the_message_only(self):
        self.assertEqual(found("limit"), [3])

    def test_a_value_has_to_be_the_whole_value(self):
        self.assertEqual(found("user:ana"), [1])

    def test_a_quoted_value(self):
        self.assertEqual(found('user:"ana lima"'), [4])

    def test_a_field_no_line_has(self):
        self.assertEqual(found("color:red"), [])

    def test_several_values_turned_round(self):
        self.assertEqual(found("-level:info,warn"), [1])

    def test_a_search_can_be_used_again(self):
        self.assertEqual((found("done"), found("done")), ([2], [2]))

    def test_a_minus_before_a_word_without_a_value(self):
        with self.assertRaises(BadQuery):
            LOG.search("-level:")
