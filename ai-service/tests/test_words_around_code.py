"""The server's words around code (D-088): what they're read from, and that they say nothing else. No model is called."""
import json
import os
import re
import time

import pytest

from app.eval import coding_assistant as ev
from app.interview import words_around_code as words
from app.interview.coding_assistant import files_in
from app.interview.words_around_code import after_code, before_code, read_change

OLD = '''"""Bills."""
from .errors import BadBill


def split(cents, places):
    """The share of each place. By the README's rules."""
    return [cents // places] * places


def total(bill):
    """Not written yet."""
    raise NotImplementedError


def name(bill):
    return bill.name
'''
NEW = '''"""Bills."""
import heapq
from .errors import BadBill


def split(cents, places):
    """The share of each place. By the README's rules."""
    # sorted(x) and other() are only mentioned here
    if places < 1:
        raise BadBill("no places")
    return _shares(cents, places)


def _shares(cents, places):
    seen = set()
    for i in range(places):
        seen.add(i)
    return sorted(seen)


def total(bill):
    """Not written yet."""
    return sum(split(bill.cents, 1))


def name(bill):
    return bill.name
'''
PROJECT = {"bill/a.py": OLD, "bill/errors.py": "class BadBill(ValueError):\n    pass\n\n\ndef other():\n    pass\n"}


def test_a_change_is_read_function_by_function():
    change = read_change("bill/a.py", OLD, NEW, PROJECT)
    assert [(f.name, f.state, f.calls, f.built_from) for f in change.functions] == [
        ("split", "changed", ["BadBill", "_shares"], []),
        ("total", "written", ["split"], []),
        ("_shares", "new", [], ["a loop", "a set", "sorting"]),
    ]
    assert change.purpose == "The share of each place."
    assert change.imports and change.only_functions


def test_a_javascript_change_with_a_method_and_a_comment_for_its_purpose():
    old = 'class Queue {\n  /** The next song. Null at the end. */\n  next() {\n    return null;\n  }\n\n  size() {\n    return 1;\n  }\n}\n'
    new = old.replace("    return null;", "    const seen = new Map();\n    // sort() this\n    while (seen.size) this.size();\n    return pick(seen);") + "\nfunction pick(m) {\n  return m;\n}\n"
    change = read_change("q.js", old, new, {"q.js": old})
    assert [(f.name, f.state, f.calls, f.built_from) for f in change.functions] == [
        ("next", "changed", ["pick", "size"], ["a loop", "a lookup by key"]), ("pick", "new", [], []),
    ]
    assert change.purpose == "The next song."


def test_something_outside_the_functions_is_never_called_nothing_else():
    change = read_change("a.py", "LIMIT = 1\n\n\ndef f():\n    return 1\n", "LIMIT = 2\n\n\ndef f():\n    return 2\n", {})
    assert not change.only_functions and [f.name for f in change.functions] == ["f"]
    said = " ".join(after_code([change]) for _ in range(200))
    assert not any(same in said for same in words._SAME)


@pytest.mark.parametrize("old, new", [("", "x = 1\n"), ("def f(:\n", "def f():\n    pass\n"), ("x = 1\n", ""), ("(" * 5000, "def f():\n    pass\n")])
def test_any_file_can_be_put_into_words(old, new):
    change = read_change("a.py", old, new, {"a.py": old})
    assert "`a.py`" in before_code([change]) and after_code([change])


def test_hostile_files_are_read_in_no_time():
    for old, new in [("x\n" * 40_000, "x\n" * 500), ("a\nb\n" * 20_000, "b\na\n" * 2_000), ('"""\n' * 20_000, '"""\n' * 6_000),
                     ("".join(f"def f{i}():\n" for i in range(5_000)), "".join(f"def f{i}():\n    f{i + 1}()\n" for i in range(500)))]:
        for path in ("a.py", "a.js"):
            began = time.perf_counter()
            read_change(path, old, new, {path: old})
            assert time.perf_counter() - began < 1.5


# --- over every planted file and every recorded draft ----------------------------------

with open(os.path.join(ev.FIXTURES, "coding_assistant_plain", "after.json")) as fh:
    DRAFTS = json.load(fh)["replies"]


def _changes():
    for case in ev.planted_cases():
        yield case, True, {f["path"]: f["content"] for f in case["request"]["prepared"]}
    for case in ev.load_cases(ev.PLAIN_CASES_FILE):
        yield case, False, files_in(DRAFTS[case["id"]]["reply"], [f["path"] for f in case["request"]["files"]])


CHANGES = list(_changes())


def test_the_words_are_true_of_all_of_them():
    """Every function named is in the new file, every call is made there, and the line counts add up."""
    for case, _, code in CHANGES:
        now = {f["path"]: f["content"] for f in case["request"]["files"]}
        for path, new in code.items():
            change = read_change(path, now[path], new, now)
            assert change.functions, case["id"]
            for f in change.functions:
                assert re.search(rf"\b{f.name}\b", new) and (f.state == "new") == (not re.search(rf"(?:def |function |^\s+){f.name}\(", now[path], re.M))
                assert all(re.search(rf"\b{call}\(", new) for call in f.calls)
            count = lambda text: len([line for line in text.split("\n") if line.strip()])
            assert change.lines[0] - change.lines[1] == count(new) - count(now[path])


def test_the_words_never_say_what_the_code_does_or_promise_anything():
    """All that isn't a name, a number or a quote from the project comes from the fixed lists."""
    lists = [v for k, v in vars(words).items() if re.fullmatch(r"_[A-Z_]+", k) and isinstance(v, tuple)]
    fixed = " ".join(entry if isinstance(entry, str) else entry[0] for v in lists for entry in v if not isinstance(entry, re.Pattern)).lower()
    allowed = set(re.findall(r"[a-z']+", fixed)) | {"in", "and", "among", "others", "old", "new", "line", "lines", "gone", "is", "are"}
    for case, _, code in CHANGES:
        now = {f["path"]: f["content"] for f in case["request"]["files"]}
        changes = [read_change(p, now[p], c, now) for p, c in code.items()]
        text = f"{before_code(changes)} {after_code(changes)}"
        for quote in {c.purpose for c in changes}:
            assert not quote or quote in " ".join(re.sub(r"(?m)^\s*(?://|/?\*+/?)", "", now[changes[0].path]).split())
            text = text.replace(f'"{quote}"', "")
        assert set(re.findall(r"[a-z']+", re.sub(r"`[^`]*`", "", text).lower())) <= allowed, text
    assert not re.search(r"correct|proper|ensure|guarantee|handles|all cases|\btests?\b|bug|mistake|careful|check", fixed.replace("haven't tested", ""))


def test_nobody_has_run_any_of_it_and_that_is_always_said():
    change = read_change("bill/a.py", OLD, NEW, PROJECT)
    for _ in range(300):
        said = after_code([change], "`x` is still open.")
        assert sum(line in said for line in words._NOT_RUN) == 1 and "`x` is still open." in said


def test_there_is_real_variety():
    change = read_change("bill/a.py", OLD, NEW, PROJECT)
    replies = [f"{before_code([change])}\n{after_code([change])}" for _ in range(300)]
    assert len(set(replies)) > 280
    assert 0.1 < sum("\n- " in r for r in replies) / 300 < 0.5
    lengths = sorted(map(len, replies))
    assert lengths[270] > 1.6 * lengths[30]
