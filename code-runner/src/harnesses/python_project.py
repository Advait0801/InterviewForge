"""Run a multi-file project's unittest tests and report one JSON line per test.

    python3 -I -B python_project.py <run.json>

run.json: { "root": dir, "tests": [dotted test ids], "detail": bool, "testTimeoutS": number }

Each line is {"name", "passed"}, plus "error" and "output" when `detail` is set. Lines are
written as tests finish, so a run that is killed keeps the results it had. Whatever the
project prints goes to a capture file, not to this process's real stdout, so a stray print
can't be read as a result. The project's code runs in this process, so code that sets out
to forge a line can: see docs/DECISIONS.md, D-081.
"""
import json
import os
import signal
import sys
import tempfile
import traceback
import unittest

MAX_ERROR = 4000
MAX_OUTPUT = 4000


class TestTimeout(BaseException):
    """Not an Exception, so a broad `except Exception` in the project doesn't swallow it."""


def main() -> None:
    with open(sys.argv[1], encoding="utf-8") as f:
        config = json.load(f)
    detail = config["detail"]
    limit = config["testTimeoutS"]

    report_fd = os.dup(1)
    capture = tempfile.TemporaryFile()
    capture_fd = capture.fileno()
    os.dup2(capture_fd, 1)
    os.dup2(capture_fd, 2)
    harness_pid = os.getpid()

    os.chdir(config["root"])
    sys.path.insert(0, config["root"])

    def on_alarm(_signum, _frame):
        raise TestTimeout(f"Timed out after {limit:g} s")

    signal.signal(signal.SIGALRM, on_alarm)

    for name in config["tests"]:
        flush()  # the last test's buffered output, before its file is emptied
        os.ftruncate(capture_fd, 0)
        os.lseek(capture_fd, 0, os.SEEK_SET)
        passed, error = False, None
        try:
            # The limit covers importing too: a loop at module level is caught here.
            signal.setitimer(signal.ITIMER_REAL, limit)
            try:
                passed, error = run_test(name)
            finally:
                signal.setitimer(signal.ITIMER_REAL, 0)
        except BaseException:  # SystemExit, a SyntaxError in the project, a late alarm...
            passed, error = False, traceback.format_exc()
        if os.getpid() != harness_pid:
            os._exit(0)  # a child the project forked and let return: only the parent reports

        line = {"name": name, "passed": passed}
        if detail:
            flush()
            if error:
                line["error"] = tail(error, MAX_ERROR)
            output = os.pread(capture_fd, MAX_OUTPUT, 0).decode("utf-8", "replace")
            if output:
                line["output"] = output
        data = ("\n" + json.dumps(line) + "\n").encode()
        while data:
            data = data[os.write(report_fd, data):]

    os._exit(0)  # don't wait for threads the project left running


def run_test(name: str):
    test = unittest.defaultTestLoader.loadTestsFromName(name)
    result = unittest.TestResult()
    test.run(result)
    problems = result.errors + result.failures
    if problems:
        return False, problems[0][1]
    # Anything but one plain pass is a fail: skipped, not found, expected failures.
    clean = not (result.skipped or result.expectedFailures or result.unexpectedSuccesses)
    if result.testsRun == 1 and clean:
        return True, None
    return False, "The test did not run to a plain pass"


def flush() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except Exception:
            pass  # the project closed or replaced it, or the capture file is full


def tail(text: str, limit: int) -> str:
    """The end of a traceback is the part that says what went wrong."""
    return text if len(text) <= limit else "..." + text[-limit:]


main()
