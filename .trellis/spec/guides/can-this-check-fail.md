# Can This Check Fail?

> **Purpose**: This project has now been bitten three times by the same shape —
> not a wrong answer, but a **check with no power to give a different one**.

---

## The Shape

Every one of these was green, reviewed, and reported as verified:

| # | The check | Why it could not fail |
| --- | --- | --- |
| 1 | Six tests asserting over the seeded collections | The seed was **empty**. Every assertion quantified over nothing, so all six were vacuously true — and stayed true no matter what the code did |
| 2 | A test named for the cascade being one transaction | It was pinned to **registration order**, not the transaction boundary. Swapping two lines and adding `commit()` — a change with no behavior in it — kept 124 tests green while permanently erasing two cards' existence bounds |
| 3 | `grep -o '"ok":[a-z]*'` on a `--json` result | The JSON reads `"ok": false`, with a space. `[a-z]*` matches the **empty string**, so failure and success printed the identical line. Five failed calls in a row read as five successes |

Different layers — fixtures, tests, tooling. Same defect: **the verification was
insensitive to the thing it existed to verify.** In all three cases the output was
constant across the very condition being checked.

Note what this is *not*: none of the three was a wrong assertion. Assertion 1 was true.
The refactor in 2 really did preserve what that test named. The grep in 3 matched exactly
what it was written to match. **A check can be perfectly correct and still be worthless.**

---

## The One Question

Before trusting any check, ask:

> **What would have to be true for this to report a problem?**

If you cannot name a concrete input, state, or mutation that makes it come out the other
way, you do not have a check — you have a step that always says yes.

Then **produce that failure once** and watch it happen:

| Kind of check | How to make it fail on purpose |
| --- | --- |
| A test | Break the code it guards, and **read the failure message** — confirm the message names the behavior, not something adjacent → [Mutation Verification Guide](./mutation-verification-guide.md) |
| A fixture-backed assertion | Ask what it asserts when the fixture is empty. If the answer is "it passes", the fixture is carrying the test |
| A CLI success check | Feed it a real failure and confirm it says so → [Verify the Call Succeeded](./verify-the-call-succeeded.md) |
| A review | Name what the reviewer would have had to see to report a finding |

---

## Where This Bites Hardest

**Silence and success look the same.** A dispatched worker that never received its brief
looks exactly like one that is still thinking. A cascade that quietly erased data looks
exactly like one that had nothing to do. When a signal's absence is your evidence, you
have no evidence — get one independent confirmation that moved: the branch advanced, the
screen changed, the row is gone.

**Pure refactors are the sharpest probe you own.** A reordering with no behavior in it
*should* be invisible to every test. When one turns out to change the data, the tests were
describing the code's shape rather than its promises. Try one deliberately.

---

## Checklist

- [ ] For each check, you can name the input that makes it report failure
- [ ] You have seen it report failure at least once, on purpose
- [ ] Assertions that quantify over a collection are exercised with that collection **non-empty**
- [ ] At least one mutation tried is a behavior-free refactor
- [ ] No success check pattern-matches the *shape* of output where it could read the *value*
- [ ] Nothing is concluded from an absence — silence, no error, no diff — without one positive confirmation

---

**Core Principle**: A check that cannot come out both ways is decoration.
Green is only information if red was reachable.
