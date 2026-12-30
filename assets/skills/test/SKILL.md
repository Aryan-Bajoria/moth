---
name: test
description: Write or improve tests for a file, function or change.
---

# Test

1. Find the project's test runner, helpers and naming, and use them.
2. List the behaviors a user of this code depends on: the normal case, the limits, bad input and failures.
3. Write one focused test per behavior. Name it after the behavior. Check results, not internal calls. Use a real dependency when it is fast and a fake only at a boundary.
4. Break the code on purpose once to see that the test fails, then restore it.
5. Run the file, then the suite.

If a test uncovers a bug, report it. Do not write the test to match the wrong behavior.
