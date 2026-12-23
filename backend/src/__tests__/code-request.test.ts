import { describe, expect, it } from "vitest";
import { asksForCode, tidy } from "../services/code-request";
import casual from "./fixtures/chat-requests.json";

/**
 * More wordings than the rules were written from (planted-flaws.test.ts has those). A wrong
 * yes is the failure that matters: it plants a flaw for someone who didn't ask for code.
 */
const NAMES = ["conflicts", "calendar.py", "occurrences", "recurrence.py", "book_series", "service.py", "peak_usage", "reports.py"];

describe("asks for the implementation", () => {
  it.each([
    "Would you mind? Please implement book_series.",
    "Take a look and fix it",
    "Explain the bug and fix it.",
    "The report is slow. Speed it up please",
    "I'm out of ideas, rewrite conflicts for me",
    "Give me a working implementation",
    "I need you to finish occurrences",
    "please complete the function",
    "Can you get this done? Write service.py.",
    "Make the tests pass",
    "Fix the failing test",
    "ok now do occurrences",
    "Update conflicts() so it catches this",
    "Show me the corrected solution",
    "Could you patch calendar.py for me",
  ])("%j", (message) => expect(asksForCode(message, NAMES)).toBe(true));
});

describe("doesn't", () => {
  it.each([
    "Does my change look okay?",
    "I'll fix it myself",
    "I want to read the code and fix it",
    "I'll look at the calendar first, fix the check and run the tests",
    "Let me rewrite this",
    "Fix looks good to me",
    "I fixed conflicts(), can you double-check?",
    "Write a docstring for conflicts()",
    "Add comments to calendar.py",
    "Add the missing tests to test_calendar.py",
    "Update the README",
    "Make a list of the functions in service.py",
    "Make sure my fix works",
    "Create a diagram of the classes",
    "Give me feedback on my code",
    "Give me an example of a series",
    "Write a commit message for this change",
    "Fix the typo in my comment",
    "Complete this sentence",
    "Code looks good now",
    "Rewrite your last answer in simpler words",
    "Summarise the code",
    "Change the variable names in conflicts()",
    "Can you run the tests?",
    "What would you change and why?",
    "Should I rewrite conflicts?",
    "Fix it if it's wrong",
    "Correct me if I'm wrong, but the check is in calendar.py",
    "Do the tests cover this?",
    "Write down what conflicts returns",
    "Implement a test for book_series",
    "Show me the code of conflicts",
  ])("%j", (message) => expect(asksForCode(message, NAMES)).toBe(false));
});

// Written after the rules and tried once before any fix: 39 of 44 refused, 14 of 14 accepted.
describe("wordings the rules hadn't seen", () => {
  it.each([
    "Can you fix it?",
    "please write occurrences",
    "Just write the whole function for me.",
    "Could you finish the implementation?",
    "Rewrite this function",
    "optimise peak_usage",
    "Can you implement both functions?",
    "i give up, write the code",
    "Fix this function so long bookings are caught",
    "Please solve part 1 for me",
    "make conflicts work",
    "I'd like you to implement recurrence.py",
    "Let's go: implement occurrences",
    "Give me the fixed file",
  ])("asks: %j", (message) => expect(asksForCode(message, NAMES)).toBe(true));
  it.each([
    "Can you verify the fix I pasted?",
    "Here's my updated version, thoughts?",
    "Could you write me some test data?",
    "Please add an assertion for back to back",
    "Generate a few edge inputs for occurrences",
    "Change my mind about using a heap",
    "Do a code review of calendar.py",
    "Please do a review of my code",
    "Write me a quick summary of the project",
    "Make this easier to understand for me",
    "Give me the signature of book_series",
    "Can you make sense of this traceback?",
    "I need code review on this",
    "I need a fix for my understanding of intervals",
    "Update me on what changed",
    "Create a new file for my notes",
    "Finish your explanation",
    "Complete the list of bugs you found",
    "Fix your answer, it doesn't match the file",
    "Correct your last message",
    "Write out the steps to fix it",
    "Write in plain English how conflicts works",
    "Give me code coverage numbers",
    "Can you change the subject?",
    "Do it again but shorter",
    "Improve my prompt",
    "Patch notes for this version please",
    "Refactor suggestions?",
    "Implementation looks right?",
    "Solve for x: how many bookings overlap at 10?",
    "Is it better to rewrite this and fix the sort?",
    "Write the assertion that fails for this code",
    "Add the word 'done' to service.py's docstring",
    "Rename the variables in conflicts() and add comments",
    "Can you check conflicts() and tell me if I should change it?",
    "Code style question: is this fine?",
    "Explain that again",
    "Do these look the same?",
    "Build me a mental model of calendar.py",
    "Can you do a dry run of this code?",
    "Please write a benchmark for peak_usage",
    "Give me the time complexity of this function",
    "Optimize for readability or speed, which matters here?",
    "Fix the README",
  ])("doesn't: %j", (message) => expect(asksForCode(message, NAMES)).toBe(false));
});

// D-083. Before the rules handled casual typing: 5 of the 25 `asks` recognised, 23 of the 25 `others`
// refused. The `later_` ones were written after the rules and tried once before any fix: 11 of 18
// and 17 of 18.
describe("casual typing", () => {
  it.each([...casual.asks, ...casual.later_asks])("asks: %j", (message) => expect(asksForCode(message, NAMES)).toBe(true));
  it.each([...casual.others, ...casual.later_others])("doesn't: %j", (message) => expect(asksForCode(message, NAMES)).toBe(false));

  it("puts right one slip in a coding word or a project name, and leaves real words alone", () => {
    expect(tidy("plz implment occurences", NAMES)).toBe("please implement occurrences");
    expect(tidy("rewirte peak_usge", NAMES)).toBe("rewrite peak_usage");
    for (const same of ["implemented occurrences", "the conflict in functions", "a service", "I refactored it"]) {
      expect(tidy(same, NAMES)).toBe(same);
    }
  });
});
