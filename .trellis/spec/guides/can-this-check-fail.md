# Can This Check Fail?

> **Purpose**: This project has now been bitten three times by the same shape —
> not a wrong answer, but a **check with no power to give a different one**.
> A fourth arrived on 2026-08-28, and it is the one worth reading twice.

---

## The Shape

Every one of these was green, reviewed, and reported as verified:

| # | The check | Why it could not fail |
| --- | --- | --- |
| 1 | Six tests asserting over the seeded collections | The seed was **empty**. Every assertion quantified over nothing, so all six were vacuously true — and stayed true no matter what the code did |
| 2 | A test named for the cascade being one transaction | It was pinned to **registration order**, not the transaction boundary. Swapping two lines and adding `commit()` — a change with no behavior in it — kept 124 tests green while permanently erasing two cards' existence bounds |
| 3 | `grep -o '"ok":[a-z]*'` on a `--json` result | The JSON reads `"ok": false`, with a space. `[a-z]*` matches the **empty string**, so failure and success printed the identical line. Five failed calls in a row read as five successes |
| 4 | 637 frontend tests over a shared rollback mechanism | A slot registered but **not yet wired** had nothing advancing its confirmed value, so any unrelated write failure silently reverted a whole other slice to its load-time state. No test failed, because none of them owned that combination: the slices that could observe it had no writes yet, and the slices that had writes never looked at the others |

Different layers — fixtures, tests, tooling, and a whole test suite. Same defect: **the verification was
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

**A half-wired mechanism is invisible to every test that exists.** Case 4 was not a missing
assertion — it was a state no test was *positioned* to see. The rollback was shared across
slices; the damage landed on a slice whose own writes had not been built yet, so its tests
never exercised a rollback, and the slices that did have writes never asserted about it. The
defect lived precisely in the gap between what each test file considered its business.

When you register something for a later stage to use — a slot, a hook, a handler, a feature
flag — ask what the shared machinery will do with it **before** that stage arrives. "Nothing
uses it yet" is a claim about callers, not about mechanisms that walk every registration. The
fix that holds is one the next stage cannot skip: give the placeholder a *type* that lacks the
methods, so wiring it up is a compile error rather than a thing to remember.

It was found by writing a probe — change a title, force an unrelated write to fail, watch the
title revert — not by reading test output. That is the move this guide asks for, and it is what
a green suite cannot do for you.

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
- [ ] Anything registered for a *later* stage is checked against the shared machinery that walks all registrations **now**, not when that stage lands

---

**Core Principle**: A check that cannot come out both ways is decoration.
Green is only information if red was reachable.
