import unittest

from logsearch.errors import BadText
from logsearch.text import join_words, split_words


class WordTests(unittest.TestCase):
    def test_words_end_at_spaces(self):
        self.assertEqual(split_words("  one two   three "), ["one", "two", "three"])

    def test_quotes_keep_spaces(self):
        self.assertEqual(split_words('say "good morning" user="Ana Lima"'), ["say", "good morning", "user=Ana Lima"])

    def test_an_empty_word(self):
        self.assertEqual(split_words('note="" ""'), ["note=", ""])

    def test_a_quote_inside_quotes(self):
        self.assertEqual(split_words(r'"wrote \"card declined\" twice" order=7'), ['wrote "card declined" twice', "order=7"])

    def test_a_quote_that_is_never_closed(self):
        with self.assertRaises(BadText):
            split_words('say "good morning')

    def test_joining(self):
        self.assertEqual(join_words(["a", "b c", ""]), 'a "b c" ""')
