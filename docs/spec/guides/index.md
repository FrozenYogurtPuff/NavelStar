# Thinking Guides

> **Purpose**: Expand your thinking to catch things you might not have considered.

---

## Why Thinking Guides?

**Most bugs and tech debt come from "didn't think of that"**, not from lack of skill:

- Didn't think about what happens at layer boundaries → cross-layer bugs
- Didn't think about code patterns repeating → duplicated code everywhere
- Didn't think about edge cases → runtime errors
- Didn't think about future maintainers → unreadable code

These guides help you **ask the right questions before coding**.

---

## Available Guides

| Guide | Purpose | When to Use |
|-------|---------|-------------|
| [Code Reuse Thinking Guide](./code-reuse-thinking-guide.md) | Identify patterns and reduce duplication | When you notice repeated patterns |
| [Cross-Layer Thinking Guide](./cross-layer-thinking-guide.md) | Think through data flow across layers | Features spanning multiple layers |
| [Build It to Find Out If It's Noise](./build-it-to-find-out-if-it-is-noise.md) | Judge a rule against real content, and delete it cleanly | A check/warning/hint whose value depends on how often it fires |
| [Write the Reason Next to the Code](./write-the-reason-next-to-the-code.md) | Leave a decision where the next person will meet it | Any non-obvious constant, boundary, or rejected alternative |
| [Can This Check Fail?](./can-this-check-fail.md) | The general rule behind the two below | Any time you are about to call something verified |
| [Mutation Verification Guide](./mutation-verification-guide.md) | Prove a test actually guards the behavior | Before reporting any suite as green |
| [Verify the Call Succeeded](./verify-the-call-succeeded.md) | Tell a failed tool call from a working one | Any `--json` CLI call, any dispatch |

---

## Quick Reference: Thinking Triggers

### When to Think About Cross-Layer Issues

- [ ] Feature touches 3+ layers (API, Service, Component, Database)
- [ ] Data format changes between layers
- [ ] Multiple consumers need the same data
- [ ] You're not sure where to put some logic
- [ ] You are adding an event kind, JSONL record, RPC payload, or config field
- [ ] UI / command code starts casting raw payload fields directly

→ Read [Cross-Layer Thinking Guide](./cross-layer-thinking-guide.md)

### When to Think About Code Reuse

- [ ] You're writing similar code to something that exists
- [ ] You see the same pattern repeated 3+ times
- [ ] You're adding a new field to multiple places
- [ ] **You're modifying any constant or config**
- [ ] **You're creating a new utility/helper function** ← Search first!
- [ ] Two files read the same untyped payload field with local casts
- [ ] Multiple branches update the same derived state from `kind` / `action`

→ Read [Code Reuse Thinking Guide](./code-reuse-thinking-guide.md)

### When You Are Adding a Check, Warning, or Hint

- [ ] Its value depends on how often it fires, and you have only fixtures to judge by
- [ ] It assumes something about the shape of the user's data that is nowhere written down
- [ ] A request to change wording is turning into a change of behaviour
- [ ] Something you built is being withdrawn after the author saw it

→ Read [Build It to Find Out If It's Noise](./build-it-to-find-out-if-it-is-noise.md)

### When You Make a Judgment Call

- [ ] You rejected an alternative that will look attractive to the next reader
- [ ] You are changing something back to the way it was before
- [ ] Two similar-looking things must NOT be unified
- [ ] The author/user chose this, and a later round could quietly reverse it

→ Read [Write the Reason Next to the Code](./write-the-reason-next-to-the-code.md)

### When You Are About to Say "Verified"

- [ ] You cannot name the input that would make this check report a problem
- [ ] An assertion quantifies over a collection that might be empty
- [ ] Your evidence is an absence — no error, no diff, no reply
- [ ] You have never once seen this check come out the other way

→ Read [Can This Check Fail?](./can-this-check-fail.md)

### When You Just Ran a Tool Call and Called It Done

- [ ] You grepped the output for a substring instead of parsing the field
- [ ] You cannot say what input would make your success-check report failure
- [ ] You recalled a subcommand or flag rather than confirming it exists
- [ ] You dispatched work and the only evidence it arrived is your own send call
- [ ] A worker has been quiet longer than the work should take

→ Read [Verify the Call Succeeded](./verify-the-call-succeeded.md)

### When Claiming a Test Guards Something

- [ ] You are about to report a suite as green / a behavior as covered
- [ ] You wrote "I broke it and the test went red" — but did not quote the assertion
- [ ] Two mutations both went red (are they the *same* assertion?)
- [ ] The change under test is a refactor with "no behavior in it"
- [ ] A cascade / cleanup path where the affected row lives somewhere else

→ Read [Mutation Verification Guide](./mutation-verification-guide.md)

### When Verifying AI Cross-Review Results

- [ ] Reviewer claims "user input can be malicious" → Check the actual data source (internal manifest? user config? external API?)
- [ ] Reviewer flags "missing validation" → Is the data from a trusted internal source?
- [ ] Reviewer says "behavior change" → Read the code comments — is it intentional design?
- [ ] Reviewer identifies a "bug" in test → Mentally delete the feature being tested — does the test still pass? If yes → tautological test

**Common AI reviewer false-positive patterns**:
1. **Trust boundary confusion**: Treating internal data (bundled JSON manifests) as untrusted external input
2. **Ignoring design comments**: Flagging intentional behavior documented in code comments as bugs
3. **Variable misreading**: Not tracing a variable to its actual definition (e.g., Map keyed by path vs name)

**Verification rule**: Every CRITICAL/WARNING finding must be verified against the actual code before prioritizing. Budget ~35% false-positive rate for AI reviews.

---

## Pre-Modification Rule (CRITICAL)

> **Before changing ANY value, ALWAYS search first!**

```bash
# Search for the value you're about to change
grep -r "value_to_change" .
```

This single habit prevents most "forgot to update X" bugs.

---

## How to Use This Directory

1. **Before coding**: Skim the relevant thinking guide
2. **During coding**: If something feels repetitive or complex, check the guides
3. **After bugs**: Add new insights to the relevant guide (learn from mistakes)

---

## Contributing

Found a new "didn't think of that" moment? Add it to the relevant guide.

---

**Core Principle**: 30 minutes of thinking saves 3 hours of debugging.
