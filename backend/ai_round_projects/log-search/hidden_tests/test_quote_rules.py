import unittest

from logsearch.lines import parse_line
from logsearch.search import Log
from logsearch.text import join_words, split_words


class QuoteRuleTests(unittest.TestCase):
    def test_a_value_that_ends_in_a_backslash(self):
        self.assertEqual(split_words(r'dir="C:\\" user=ana'), ["dir=C:\\", "user=ana"])

    def test_a_backslash_outside_quotes_is_kept(self):
        self.assertEqual(split_words(r"path=C:\temp done"), [r"path=C:\temp", "done"])

    def test_several_quoted_words_in_one_message(self):
        self.assertEqual(split_words(r'"\"a b\" or \"c d\""'), ['"a b" or "c d"'])

    def test_fields_after_a_quoting_message_are_read(self):
        line = parse_line(r'2027-03-01T10:15:02 INFO support "He said \"no thanks\"" ticket=4')
        self.assertEqual((line.message, line.fields), ('He said "no thanks"', {"ticket": "4"}))

    def test_a_message_that_quotes_one_word(self):
        self.assertEqual(split_words(r'"the \"gold\" card"'), ['the "gold" card'])

    def test_joined_words_can_be_split_again(self):
        words = ['say "hello there"', "plain", ""]
        self.assertEqual(split_words(join_words(words)), words)

    def test_an_unclosed_line_is_skipped(self):
        self.assertEqual(Log('2027-03-01T10:15:02 INFO support "never closed').skipped, [1])
