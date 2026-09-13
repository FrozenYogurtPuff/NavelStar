# State Management

> How state is managed in this project.

---

## Overview

All application state lives in one React context, `session.tsx`, built from
plain `useState`. There is no store library.

**State is persisted.** The work is read once at startup from `GET /work`, and every
mutation writes back through one shared queue (`api/writeQueue.ts`) — see
`.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/write-path-contract.md`
for its shape and the rules that keep it honest. Reloading the page returns to what is
on disk, not to a fixture. `SessionProvider` also
assembles `planWork`, a `useMemo` that overlays every edited collection onto
the *loaded* `Work` so the rest of the app reads one object. (`fixture.ts` is
still imported on the run path in exactly one place — `withMockedPanels`, which
fills the five panels that have no service behind them yet. That is a recorded
exception, not the base of `planWork`.)

Two consequences worth stating up front:

- **Anything added to `planWork` must be in its dependency array.** The
  chronology chart and the timeline both memoize off it; a missing dependency
  does not break rendering, it makes those two views quietly stale.
- **A `useState` holding a list needs a ref beside it** when callbacks batch
  several updates in one tick. `session.tsx` pairs `conceptsRef` with
  `concepts`, `nodesRef` with `nodes`, and so on, and every setter writes both.
  Deleting a concept and its relations in one call reads the ref, not the state.

---

## Debounce holds pauses; it never holds a commit

`writeQueue.ts` owns both halves and they are not interchangeable:

- **`WRITE_DELAY = 300`** — how long typing has to stop before a coalesced edit
  is sent. It is deliberately inherited from the materials slice's old
  `MATERIAL_WRITE_DELAY` rather than newly chosen, so there is one number and
  one story for it. Its job is *"short enough that one crash loses a word, long
  enough that a sentence is one write and not thirty."*
- **`flush()`** — send everything waiting, now. Leaving a field calls it. The
  debounce therefore only ever bounds a *pause*; **it never bounds a commit.**

Do not lengthen `WRITE_DELAY` to batch more, and do not add a second timer in a
slice. If your slice can lose the author's focus without a write going out, the
missing call is `flush()`, not a shorter delay.

`retry()` is the same code path as `flush()` under a second exported name, and
that duplication is on purpose (contract §5.2 rule 3): the call sites are saying
two different things — 「我写完了」 on blur, 「刚才那次没成，再来一次」 on the
error banner's 〔重试保存〕. Keep both names; do not collapse them.

`resetConfirmed()` is the third member of this family and is *not* a send at
all — it is what a whole-package swap (history restore) calls to disarm
everything still pointing at the package that was just replaced. Its four steps
are individually load-bearing; the table in `writeQueue.ts` says which hole each
one plugs. Call it **before** committing the new package's values, never after.

---

## Derived state is derived, never copied

**此刻 — the story time the manuscript is at — is computed from the caret and
is read-only.** `currentStoryTime()` resolves it through five tiers;
`session.nowTimeId` exposes the result. Nothing writes it back.

The world page and the timeline page each keep their *own* viewing time, and
each is a three-state value:

```
undefined  follow 此刻
null       初始 (before every moment)
string     this moment, chosen deliberately
```

**Do not initialise a viewing time by copying 此刻 at mount.** It reads as
equivalent and is not: the copy goes stale the moment the author moves the
caret, and the top bar then reports a 此刻 that nothing else agrees with.
`undefined` means "whatever it is right now", which stays true. Dialling back
to 此刻 *drops* the override rather than pinning today's value.

The boundary this protects: **moving the world page's viewing time must not
change what the writing page sends to the model.** That is the entire reason
each page has its own. There is a regression test for it; if you touch either
page's viewing time, make sure it still fails when you wire the two together.

---

## Sparse overrides, not whole snapshots

The context list is rebuilt from scratch on every render by
`buildContextList(work, focus, now)`. What the session stores is only the
author's *departures* from it:

```ts
contextOverrides: Record<string, ContextOverride>   // override[id] ?? default
contextAdditions: …                                 // cards the author pinned in
```

**Never store the assembled list.** The two designs behave identically while
the caret sits still, and diverge the moment it moves — which is the only
moment that matters. A stored list keeps showing the world as it was at the
old position; a sparse override lets every item the author did *not* touch
follow the caret, while the ones they did touch stay put.

That property is why an author can write forward and watch a card light up on
its own. It is the point of the whole feature, and it is invisible in any
static test.

**Test it by moving the caret.** A test that only asserts the list looks right
at one position passes under both designs. The discriminating test is: change
one item → move the caret so the defaults change → assert the untouched items
followed and the changed one did not.

Item ids therefore have to be stable across rebuilds — `card:<cardId>`,
`text:<chapterId>`, `plan:<nodeId>`, and so on. An id derived from list
position would silently reattach an override to a different item.

---

## Common Mistakes

- **Copying a derived value into state "for convenience."** See 此刻 above. If
  it is computable, compute it.
- **Storing the output of an assembler instead of the input to it.** See sparse
  overrides above.
- **Adding to `planWork` without adding to its dependency array.** Nothing
  breaks loudly; two other pages just stop updating.
- **Updating a list from a callback without the paired ref.** Two updates in
  one tick and the second reads a stale closure.
