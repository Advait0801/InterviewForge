"""What a search means."""
from .errors import BadQuery
from .text import split_words


def compile_query(query: str):
    """Turn a search into a function that takes a Line and says whether it matches.

    The search is cut into words the way a log line is, and a line has to satisfy all of them:

        level:error        the level, the service or a field has exactly this value
        level:error,warn   ... or exactly one of these
        declined           the message contains this. Only the message counts, not the fields or
                           anything else on the line.
        -word              turns any of the above round: it matches exactly the lines that `word`
                           on its own doesn't match

    Upper and lower case are the same in values and messages. A search without words matches
    every line. Raises BadQuery for a word with nothing before or after its colon, and for a
    lone minus sign.
    """
    checks = [_parse(word) for word in split_words(query)]

    def matches(line) -> bool:
        return all(_satisfies(line, *check) for check in checks)

    return matches


def _parse(word: str):
    """`(key, wanted, negated)`; the key is None for a word to look for in the message."""
    negated = word.startswith("-")
    term = word[1:] if negated else word
    if not term:
        raise BadQuery("A lone minus sign")
    key, colon, values = term.partition(":")
    if not colon:
        return None, [term.lower()], negated
    if not key or not values:
        raise BadQuery(f"{word!r} needs a name and a value")
    return key, values.lower().split(","), negated


def _satisfies(line, key, wanted, negated) -> bool:
    if key is None:
        return (wanted[0] in line.message.lower()) != negated
    value = line.value(key)
    if value is None:
        return False
    return (value.lower() in wanted) != negated
