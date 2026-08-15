# Type Safety

> Type safety patterns in this project.

---

## Overview

<!--
Document your project's type safety conventions here.

Questions to answer:
- What type system do you use?
- How are types organized?
- What validation library do you use?
- How do you handle type inference?
-->

(To be filled by the team)

---

## Type Organization

All domain types live in `src/types.ts`. Derived helpers and their return types
live in `src/model.ts`. Components do not define domain shapes locally.

Three rules the story-structure model depends on (task
`08-15-story-model-unification`):

**1. Derived values are computed, never stored.** Outline numbers (`2.1.1`), a
parent node's envelope of 对应正文, and its story-time range are all functions
of the tree. Storing them creates a second source of truth that goes stale on
every reorder. If you find yourself adding a field that could be recomputed,
add a function to `model.ts` instead.

**2. Shared behaviour is expressed as an intersection, not duplication.**
`Tensed` carries `description` / `snapshots` / `existsFrom` / `existsUntil`, and
both `Concept` and `Relation` are `Tensed & {...}`. `project()` accepts `Tensed`
and knows nothing about either. Adding a third tensed card kind must not add a
third projection function.

**3. Sentinels are explicit and must be handled.** `narrativeIndex` returns `-1`
for a position that no longer resolves; `spanRange` and `derivedTimeRange`
return `null`. These mean "this reference is dead", which is a normal state
(the author deleted a chapter) — treat it as "not covered" / "not placed", never
coerce it into index `0` or the first time point.

---

## Validation

<!-- Runtime validation patterns (Zod, Yup, io-ts, etc.) -->

(To be filled by the team)

---

## Common Patterns

<!-- Type utilities, generics, type guards -->

(To be filled by the team)

---

## Forbidden Patterns

**No folder/leaf discriminant on `PlanNode`.** Two cancelled tasks
(`08-14-nested-time-nodes`, `08-14-plan-folder-tree-sidebar`) tried splitting the
plan tree and the timeline into organising folders and selectable leaves. It
cost a second ordering field on the timeline, a "reject folder ids" guard in
every selector, and it demoted any node the author broke down into an
uneditable shell — the opposite of how outlining works. Every node can hold
body text, hold 对应正文, and be broken down. A node's children *are* its
sub-line; sub-lines are not objects.

Grouping that must scale (the timeline's 段) is modelled as a **contiguous
range over the single ordering**, not as a free-form tree. Contiguity is what
keeps grouping and ordering from becoming two orderings that fight.
