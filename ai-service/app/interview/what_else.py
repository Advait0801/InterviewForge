"""
What a request for code asks for besides the code (D-088), read from the message alone: a question about the project as it
is, which a model answers, and an explanation of the change, which is offered for the next message.
"""
from __future__ import annotations

import re
from typing import Tuple

_POLITE = re.compile(r"\b(?:can|could|would|will) you\b|\bthank you\b|\bif you (?:can|could|want|like)\b", re.I)
# "Do what the docstring says" asks nothing: a question word has to begin the clause or follow a verb for telling.
_ASKS = re.compile(
    r"^\W*(?:(?:so|also|please|then|just|ok|okay|hey|hi)\W+)*(?:why|what|what's|how|which)\b|\b(?:why|explain(?:ing)?|explanation|describ(?:e|ing)|tell me|let me know|(?:walk|talk|take)(?:ing)? me through|summari[sz]e)\b", re.I
)
_DECLINED = re.compile(r"\b(?:no|without|don't|do not|skip|not)\b.{0,20}\b(?:expla\w+|describ\w+|tell)\b", re.I)
# The change itself, or whoever makes it. "You think" is about the project again.
_THE_CHANGE = re.compile(
    r"\byou(?:r|'ve|'d)?\b(?! (?:think|see|know|find|believe)\b)|\b(?:the|this|each|every|any|all|all the|a) (?:chang(?:e|es)|fix(?:es)?|solution|rewrite|new \w+|approach|reasoning)\b"
    r"|\bwhat (?:has |have |is |was |got )?chang(?:ed|es)\b",
    re.I,
)
# An explanation of nothing in particular is one of the code to come, unless it's about what is wrong now.
_NOTHING_ELSE = re.compile(
    r"\bexplanation\b|\b(?:it|this|that|they) (?:all )?works?\b|^\W*(?:(?:then|also|please|to|and|just|briefly) )*"
    r"(?:explain(?:ing)?|describe|(?:walk|talk|take) me through)(?: (?:it|them|this|that|everything|the code|the function|the steps|each step|every step))?"
    r"(?: (?:to me|for me|please|briefly|too|as well|in detail|step by step|line by line))*\W*$",
    re.I,
)
_WRONG_NOW = re.compile(r"\b(?:wrong|fail\w*|broke\w*|bugs?|slow\w*|problem|issue|was|were|old|current\w*|before)\b", re.I)
_BARE_QUESTION = re.compile(r"^\W*(?:(?:why|how|what|for)\W*)+$", re.I)


def what_else(message: str) -> Tuple[bool, bool]:
    """(asks about the project, asks to have the change explained)."""
    project = change = False
    before = None  # what the clause before this one asked about
    for clause in re.split(r"[.,;:?!\n]+(?=\s|$)|\s+(?:and|but|then)\s+", _POLITE.sub(" ", message.replace("\u2019", "'"))):
        if not clause or not clause.strip():
            continue
        named = bool(_THE_CHANGE.search(clause))
        asks = _ASKS.search(clause)
        if _DECLINED.search(clause) or not (asks or (before and named)):  # "explain the bug and the fix"
            before = None
            continue
        if _BARE_QUESTION.match(clause) and before:  # "what you changed and why"
            continue
        before = "change" if named or (_NOTHING_ELSE.search(clause) and not _WRONG_NOW.search(clause)) else "project"
        change, project = change or before == "change", project or before == "project"
    return project, change
