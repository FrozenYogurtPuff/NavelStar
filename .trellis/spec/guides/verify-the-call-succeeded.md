# Verify the Call Succeeded

> **Purpose**: A tool call that failed and a tool call that worked must not look the same.

---

## What Happened

A coordinator dispatched two briefs and three reports. All five calls failed. All five
were read as successes. The worker sat idle for the better part of an hour waiting for
instructions that were never sent, and nobody noticed until the worker's screen was read
directly.

Two independent mistakes lined up:

**1. Wrong command surface.** `orca orchestration report` does not exist (it is `send`).
`terminal send --message` is not a flag (it is `--text`, plus `--enter` to submit).
`worktree set` requires `--worktree`.

**2. A check that could not fail.** Success was read with:

```bash
... --json | grep -o '"ok":[a-z]*'
```

The JSON is pretty-printed as `"ok": false` — with a space. `[a-z]*` matches the **empty
string**, so the grep printed `"ok":` for a failure and `"ok":` for a success. The check
had no power to distinguish the two outcomes it existed to distinguish.

---

## The Rule

**Parse the field. Do not pattern-match the shape.**

```bash
# Wrong — matches on both success and failure
... --json | grep -o '"ok":[a-z]*'

# Right — reads the value, and says which
... --json | python3 -c "
import json,sys
d=json.loads(sys.stdin.read())
print('ok =', d.get('ok'), '| err =', (d.get('error') or {}).get('message',''))"
```

A verification step must be able to come out **both** ways. If you cannot state the input
that would make it report failure, it is decoration.

> This is the same defect as a test that passes whether or not the feature works — see
> [Mutation Verification Guide](./mutation-verification-guide.md). There, the fix is to
> break the code and read the failure message. Here, it is to feed the checker a failure
> and confirm it says so.

---

## Checklist

- [ ] Every `--json` call's result is parsed, not grepped for a substring
- [ ] The success check names the field it read and the value it got
- [ ] Before trusting a new command, confirm the subcommand and flags exist
      (`<tool> <cmd> --help`) rather than recalling them
- [ ] A dispatch is not "sent" until something independent confirms receipt —
      the worker's screen moved, the branch advanced, a reply arrived
- [ ] When a worker has been silent longer than the work should take, suspect the
      **channel** before suspecting the worker

---

## For Coordinators

Silence is ambiguous: it means "still working" and "never heard you" equally well.
**Do not let a dispatch's only evidence be your own send call.** Read the worker's screen
or its branch once, shortly after dispatching. One read costs seconds; the failure mode
costs the whole interval.

Long instructions belong in the repository, not the terminal: commit the brief and send a
short message pointing at `git show <branch>:<path>`. A committed brief is verifiable —
the worker can produce it — while a pasted one leaves no trace when it fails to arrive.

---

**Core Principle**: If your check cannot report failure, you do not have a check.

---

This is one instance of a more general rule — see [Can This Check Fail?](./can-this-check-fail.md).
