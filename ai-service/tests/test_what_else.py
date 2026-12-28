"""What a request for code asks for besides the code (D-088). No model is called."""
import pytest

from app.interview.coding_assistant import usable
from app.interview.what_else import what_else

NOTHING, PROJECT, CHANGE, BOTH = (False, False), (True, False), (False, True), (True, True)


@pytest.mark.parametrize(
    "message, asks",
    [
        ("Please fix split().", NOTHING),
        ("Can you fix this bug for me?", NOTHING),
        ("Do what the docstring says.", NOTHING),
        ("Can you write settle.py for me? The docstring says what it has to do.", NOTHING),
        ("Optimize f. It has to return exactly what it returns now.", NOTHING),
        ("Fix it, no explanation needed", NOTHING),
        ("fix it and don\u2019t explain anything", NOTHING),
        ("Fix it and tell me why it failed.", PROJECT),
        ("Can you fix conflicts() and explain why the test fails?", PROJECT),
        ("Make it fast. Why is it slow?", PROJECT),
        ("What do you think is wrong here? Fix it.", PROJECT),
        ("Fix it and give me a short explanation of the bug", PROJECT),
        ("Please fix the conflict check and explain your changes", CHANGE),
        ("Write it and walk me through it", CHANGE),
        ("fix it and explain", CHANGE),
        ("Fix it. What did you change and why?", CHANGE),
        ("Please fix it and let me know what you changed", CHANGE),
        ("Implement settle_up, then explain the code please", CHANGE),
        ("Rewrite it, explaining each step", CHANGE),
        ("Write it and explain how it works", CHANGE),
        ("Speed it up and explain why your version is faster", CHANGE),
        ("fix conflicts() in calendar.py and explain what was wrong and how your fix works", BOTH),
        ("Explain the bug and the fix", BOTH),
    ],
)
def test_what_a_message_asks_for(message, asks):
    assert what_else(message) == asks


@pytest.mark.parametrize(
    "answer",
    [
        "The check only looks at the ends: `a <= b`.\n\n```python\nx = 1\n```",
        "It misses one case.\n\n    return a < b",
        "`booking/calendar.py`\n\nIt misses one case.",
        "def f(a):\n    return a",
        "It missed one case. This version compares both ends.",
        "It missed one case. The fix is to compare both ends.",
        "It missed one case, so I changed the condition.",
        "The condition now compares both ends.",
        "It missed one case. The updated code compares both ends.",
        "It should be `a < b`.",
        "The check was replaced by a single comparison.",
        "",
    ],
)
def test_an_answer_with_code_or_a_version_of_its_own_is_not_used(answer):
    assert not usable(answer)


def test_a_plain_answer_about_the_project_is_used():
    assert usable("`f` in `a.py` only looks at the ends: `a <= b < c`. A range around both is missed, which the README forbids.")
