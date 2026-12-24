"""Cutting a line, or a search, into words. The README says what a word is."""
from .errors import BadText


def split_words(text: str) -> list:
    """The words of `text`, without their quotes. Raises BadText for a quote that isn't closed."""
    words = []
    word = ""
    started = False  # so that "" is a word too, an empty one
    quoted = False
    literal = False
    for char in text:
        if literal:
            word += char
            started, literal = True, False
        elif char == "\\":
            literal = True  # the next character stands for itself
        elif char == '"':
            quoted = not quoted
            started = True
        elif char == " " and not quoted:
            if started:
                words.append(word)
            word, started = "", False
        else:
            word += char
            started = True
    if quoted:
        raise BadText("A quote is never closed")
    if started:
        words.append(word)
    return words


def join_words(words) -> str:
    """The opposite: text that split_words() cuts into these words again."""
    return " ".join(_quote(word) for word in words)


def _quote(word: str) -> str:
    if word and " " not in word and '"' not in word:
        return word
    escaped = word.replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'
