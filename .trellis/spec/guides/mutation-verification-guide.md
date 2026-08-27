# Mutation Verification Guide

> **Purpose**: A green suite proves the tests ran. It does not prove they guard anything.

---

## The Problem

**"It went red" is not "it held".**

The 08-25 backend line reported green three times and needed three repair rounds.
Every round the suite was green, the coverage looked fine, and the guarantee was absent.
The distinguishing action is always the same: **break the fix on purpose and watch the test**.
But the watching has a second half that is easy to skip — **read the failure message**.

---

## The Two Failures This Catches

### 1. Two mutations, one assertion

An implementer broke cascade A → red. Broke cascade B → red. Reported both as guarded.

The reviewer read the two failure messages: **they were the same assertion**. One shared
setup line happened to be reachable from both mutations, so a single tripwire fired twice.
Cascade B had no guard at all.

> A test that goes red tells you *something* is wrong. Only the message tells you *what*.

### 2. The pure refactor that erased data

Swapping two registration lines and adding a `commit()` — a change with no behavior in it —
left **124 tests green** while permanently erasing two cards' existence bounds.

No test failed because no test asserted on the invariant. Green here meant
"nothing I happened to write down changed", not "the data survived".

---

## The Procedure

For each behavior you claim is guarded:

1. **Break exactly one thing.** One line, one condition, one ordering.
2. **Run the suite.**
3. **Read the failure message.** Name the assertion that fired.
4. **Ask: does that assertion mention the thing I broke?**
   If it names something adjacent — a count, a setup fixture, a shared helper —
   the behavior is still unguarded. Write the test that names it.
5. **Restore, confirm green.**

Record the mutation, the assertion that caught it, and the message. A mutation log with
"broke X → red" and no message is not evidence; it is the claim being restated.

---

## Checklist

- [ ] Every write path has at least one behavior test, not just a "it returns 200" test
- [ ] Each mutation's failure message names the behavior under test
- [ ] Two different mutations produce two *different* failures
- [ ] A pure reordering / refactor of the code under test is one of the mutations tried
- [ ] Cascades and cleanup paths are mutated with the *target row living elsewhere*
      (deleting `t1` while the snapshots live on `t3`/`t5`) — the same-row case passes by luck
- [ ] For ordering bugs: a matrix, not a single case (N actions × the orders that matter)

---

## For Reviewers

**Reviewers report; they do not edit.** A reviewer who fixes the code destroys the only
independent reading of it. Send findings back to the original implementer, in place.

When an implementer reports "I mutated it and it went red", the review is not finished
until you have seen **which assertion** went red. Ask for the message. Re-run the mutation
yourself if the log does not carry it.

---

**Core Principle**: Green means the tests ran. Red means something broke.
Only the message tells you whether it was the thing you meant to guard.

---

This is one instance of a more general rule — see [Can This Check Fail?](./can-this-check-fail.md).
