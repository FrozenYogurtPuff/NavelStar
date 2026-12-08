# Write the Reason Next to the Code

> **Purpose**: A decision with its reasoning beside it can overturn a wrong call two
> rounds later. A decision without one gets re-litigated, or quietly reversed.

---

## What Happened

`ui.tsx` carries this, written two rounds before anyone needed it:

```ts
/**
 * The fold arrow for every tree in the app … It lives here because it has been
 * resized twice already — a caret that reads clearly in one tree and not in
 * another is one control pretending to be two.
 *
 * Full-size triangles rather than ▸/▾, which are the *small* variants and draw
 * at roughly half the height of the text beside them.
 */
export const CARET_OPEN = "▼";
```

Two rounds later the author complained that a *different* arrow was "too small, sitting
too low", and a coordinator classified `▸/▾` as "renders reliably, leave it". The comment
settled it: the project had **already reached the author's conclusion**, already rejected
those exact characters, and said why. One `▸` in the codebase had simply never been
brought in line.

The comment did three things a commit message could not:

1. It was **where the question came up**, so it was read by the person deciding
2. It named the **rejected alternative**, so "why not ▸?" did not have to be re-derived
3. It gave the **failure mode** ("half the height"), which is what let it be matched
   against a new complaint phrased in completely different words

---

## What to Write Down

Not what the code does — the code says that. Write what a reader would otherwise have to
reconstruct:

| Write | Because |
| --- | --- |
| **The alternative you rejected, and why** | Otherwise the next person tries it, and their version looks like an improvement |
| **What went wrong before** ("resized twice already") | A constraint with a scar behind it survives; one stated as a preference gets overridden |
| **The failure mode in concrete terms** | "Half the height of the text beside it" can be matched against a future complaint; "looks wrong" cannot |
| **The boundary to a neighbouring thing** | `Chevron`'s comment says *do not unify me with `Caret`* and why each is what it is |
| **Which decision was the author's** | So a later round doesn't quietly reverse something a person chose |

Skip: restating the implementation, apologising for it, or "TODO: revisit" with no
criterion for revisiting.

---

## Where It Goes

**Next to the thing.** A decision about a constant goes above the constant; about a
function, in its doc comment; about a shape that spans files, in the one place that
defines it, with the others pointing there rather than restating it.

Not in a commit message — nobody reads `git log` before editing a line. Not only in a
task's design doc — those get archived, and the code outlives them.

> One statement per thing. If a second file needs the same rule, **point at the first**
> rather than repeating it: two copies drift, and when they do, both look authoritative.

---

## Checklist

- [ ] Every non-obvious constant says why it is that value and not the obvious one
- [ ] Rejected alternatives are named, not merely avoided
- [ ] Anything that has been changed and changed back carries the reason it came back
- [ ] Decisions the user/author made are marked as theirs, with the date
- [ ] Two components that look alike but must not merge each say so, once, in one of them

---

**Core Principle**: The next person to touch this will have your conclusion or your
absence. Leave the conclusion, and leave the reason — the reason is what lets someone
recognise your decision when the question comes back wearing different words.
