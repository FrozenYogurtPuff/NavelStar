# Build It to Find Out If It's Noise

> **Purpose**: Some requirements can only be judged on screen. Getting one built and then
> withdrawn is the process working, not the process failing.

---

## What Happened

A plan-tree check — "you pointed at this moment but no child node has taken it over" —
went the full distance: the author asked for a wording change; the coordinator refused to
treat that as authorisation to change *behaviour*; the choice was put to the author as
**(甲) wording only / (乙) a new check**; he picked 乙; four semantics were settled,
including a leaf-node exemption; it was built, tested, reviewed, shipped.

Then he looked at it and removed it.

His tree had a node holding the opening passage itself, with children carrying later
ones. The check fired at it, every time. Nothing was wrong with the tree — **the check
assumed a plan tree is a strict decomposition**, where opening a node hands all its detail
to children. His trees are parent-and-child jointly held: a parent locates prose too.

That assumption was never written down as an assumption. It was invisible until it was
on screen, firing at something reasonable.

---

## Why This Is Not Waste

**A specification cannot tell you whether something is noise.** Noise is a property of
the relationship between a rule and real data — how often it fires, at what, and whether
the person reading it agrees each time. You get that only by running it against a real
document and watching a real author react.

What the round actually produced:

- **The assumption got named.** "Strict decomposition vs jointly held" is now a known
  property of this product's plan trees. The next feature that wants to reason about
  parent/child coverage starts from a fact instead of a guess.
- **A related check survived.** The overflow checks (`subtreeOutsideOwn` /
  `subtreeTimeOutsideOwn`) ask something different — *did the subtree exceed the range
  this node declared* — and were not withdrawn. Deleting the wrong one would have cost
  far more than building the withdrawn one.
- **The exemption was proved right and proved insufficient.** The leaf-node exemption
  suppressed most of the noise. What leaked past it was precisely the case that showed
  the premise was wrong. Without the exemption the author would have drowned sooner —
  and learned less, because the volume would have looked like a tuning problem.

---

## How to Run a Requirement Like This

1. **Do not smuggle it in.** A request to change wording is not authorisation to change
   behaviour. Put the fork to the person: *wording only, or a new rule?*
2. **Write down what the rule assumes about the data**, not just what it does. That
   sentence is what gets falsified later.
3. **Get it in front of the author against real content early.** Fixtures agree with
   whatever you built; a real document does not.
4. **When it comes back as noise, delete the whole thing** — the function, the render,
   the tests, the wording. A rule kept "in case" is a rule that fires.
5. **Say why in the deletion commit.** Not "this had problems" but *what it assumed and
   why that was false*. Otherwise the gap where it used to be reads as an oversight, and
   someone rebuilds it.

---

## Checklist

- [ ] The behaviour question was put to the person, not inferred from a wording request
- [ ] The rule's assumption about the data is written down somewhere falsifiable
- [ ] It was seen against real content, not only fixtures, before being called done
- [ ] A withdrawal removes the code, the tests, and the words — not just the render
- [ ] The deletion commit says which assumption failed
- [ ] Neighbouring rules that ask a *different* question were checked, not deleted along with it

---

**Core Principle**: Whether a rule is useful or is noise is not knowable from the
specification. Building it is how the question gets asked; the author's reaction is the
answer. Both directions of that answer are a result.
