# Quality Guidelines

> Code quality standards for frontend development.

---

## Overview

<!--
Document your project's quality standards here.

Questions to answer:
- What patterns are forbidden?
- What linting rules do you enforce?
- What are your testing requirements?
- What code review standards apply?
-->

(To be filled by the team)

---

## Forbidden Patterns

**Never compare narrative positions by hand.** Do not index into
`work.chapters`, compare chapter ids, or assume beats are ordered by array
position. Go through `narrativeIndex` / `spanRange` / `spanCovers` in
`model.ts`, which flatten volumes → chapters → beats into one total order.

Why it matters: a span's two endpoints must each be expanded before comparing.
An early version resolved the range as "start of `from`, end of `to`", which
silently dropped a chapter's own slot when the author wrote the endpoints
backwards — a whole-chapter span then failed to cover that chapter. The unit
test for reversed spans caught it; hand-rolled comparisons elsewhere would not
have been caught at all.

**Never write a second implementation of the projection.** `project(work, card, timeId)`
in `model.ts` is the only place that decides whether a tensed card is `not-yet`,
`ended`, or `active`, and which snapshot `active` resolves to. `projectCard`
(the id-taking form a tool will expose) is a lookup that delegates to it;
`versionAt` is the same walk with the existence range ignored, and it is
deliberately the one the editor uses so that setting a range wrongly cannot
lock a card shut.

Why it matters: the feature exists so that what the author sees and what the
model receives are the same world. Two implementations of the projection make
those two answers drift, and the drift is invisible — both look right in
isolation. If you need projection somewhere new, call it; do not inline the
three-way test.

**One write queue, not one per slice.** Every mutation that reaches disk goes through
`api/writeQueue.ts`: one serial chain, one epoch, one confirmed-state slot per slice.
Do not build a second chain, a second debounce, or a second confirmed snapshot for your
slice — extend the queue instead, and ask first.

Why it matters: the rollback is shared. Deleting a time node cascades across time nodes,
plan nodes, text refs, chapter pins and cards, so its rollback spans slices that a
per-slice snapshot could not restore. A second mechanism also means a second set of
failure wordings, and the author would meet two different vocabularies for one event.

**A slot registered for a later stage must be `live: false`.** It then hands back a
`ReservedSlot` with no `write` / `patch` / `commit`, so the stage that adopts it cannot
skip flipping it — that is a compile error, not a thing to remember. A live-but-unwired
slot is worse than no slot: its confirmed value never advances, so any unrelated write
failure rolls that whole slice back to load time. 637 tests were green while that was
true; see `../guides/can-this-check-fail.md` case 4.

**Never assemble the sent wording a second time.** `contextList.ts` owns how a
card is written out — whether it carries a moment name at all, the ordering
words (「先前（青绫抵司）」/「此刻（结案前夜）」), the `◷` badge, and the group
headings. Everything that needs a rendered entry calls `buildCardEntry`, and
everything that needs the whole text calls `renderContextList`.

Why it matters: the ordering words are what let a model line two cards up on
the same moment. A second copy in the UI layer would look correct on the day it
was written and disagree with the first one later — the same class of failure
the feature was built to remove, reintroduced one layer up. The UI may choose
*which* moments an entry carries; it may not choose how they are worded.

---

## Required Patterns

<!-- Patterns that must always be used -->

(To be filled by the team)

---

## Testing Requirements

Runner: **vitest** (added 2026-08-15, task `08-15-frontend-test-runner`). It shares the Vite
config — `frontend/vite.config.ts` imports `defineConfig` from `vitest/config`, so there is only
one build pipeline. Do not add a second config file.

| Command | When |
| --- | --- |
| `npm run test` | watch mode while developing |
| `npm run test:run` | single run — **part of the verification set, alongside `typecheck` and `build`** |

Conventions:

- Test files sit **next to the file under test** and end in `.test.ts` / `.test.tsx`. No
  `__tests__/` directory tree.
- Environment is jsdom with `@testing-library/react`; `src/test-setup.ts` registers the
  jest-dom matchers and runs `cleanup()` after each test.
- Import `describe` / `it` / `expect` / `vi` explicitly from `vitest`. Globals are **not**
  enabled, so no extra type config is needed for them.
- Pure logic in `model.ts` / `manuscript.ts` is the primary target: narrative-position ordering,
  derived plan-node values, story-time resolution and tensed projection are all pure functions
  and must be covered including their **refusal branches** (ambiguous input must not be guessed).
- Component tests assert observable output — accessible role/name, `aria-hidden`, rendered text,
  computed style. Drag and pointer-heavy interactions are still verified by manual browser
  regression, not by testing-library.
- Tests are excluded from the production bundle automatically because nothing in the `main.tsx`
  entry graph imports them. Do not add them to `tsconfig` excludes — `tsc --noEmit` must keep
  type-checking them.

### Browser E2E is outside `npm run verify` — run it before integration

`frontend/e2e/**` starts a real seed, uvicorn, a page server, and Chromium. It is not part of
`npm run verify`, so a broken browser contract can stay red unnoticed: after the 2026-09-12
「+ 新增卷」redesign removed 「新建章」, five of six E2E cases remained red until 2026-09-13;
`596b86d` brought them up to date.

Since GATEFAST (2026-12-22) the browser never sees a Vite dev server. `global-setup.ts` runs
`vite build --sourcemap` from the current source into a directory under `test-results/` that only
this run can own (Playwright empties `test-results/` before global setup); a failed build fails the
whole run, and every world refuses a build directory that this run did not stamp. Each world then
starts `e2e/lib/webServer.ts`, which serves that build the way `backend/app.py` `_serve_web`
does and forwards `/api` exactly the way `vite.config.ts` `server.proxy["/api"]` does (503
`backend_unreachable` when the backend is down, the browser side cut when the upstream body
breaks off, streaming, no timeout). Do not add a `preview` block or anything else to
`vite.config.ts` for the tests. A build-time variable (`VITE_APP_VERSION`) needs its own entry in
`e2e/lib/web.ts` `WEB_BUILDS`. To debug against the dev server, run with `NAVELSTAR_E2E_DEV=1`;
to read a minified stack, pipe it through `node scripts/e2e-map-stack.mjs`. Details in
`frontend/e2e/README.md`.

Run E2E in a detached tree. Clone `frontend/node_modules` with `cp -c -R`; never symlink it,
because a symlink makes a dev-mode E2E Vite process (`NAVELSTAR_E2E_DEV=1`) and the author's live
dev server contend for `node_modules/.vite`. Set `NAVELSTAR_PYTHON`, `PYTHONUSERBASE`, and
`NAVELSTAR_WORKS_HOME=<temporary directory>`, then verify that the author's settings-file
sha256 is unchanged after the run.

`no-outbound.spec.ts` observes requests without blocking them and asserts that every request
stays on the two ports owned by that test world (`58afade`). Fonts must remain self-hosted via
`@fontsource-variable`; do not reintroduce an external font request. Agentation remains enabled
by default for the author's development server; the built page used by E2E tree-shakes it, and the
dev-mode E2E Vite (`NAVELSTAR_E2E_DEV=1`) disables it with `VITE_AGENTATION=off`.

### 在真浏览器里自查时，这两条让人白跑一趟（2026-09-19 各踩了一次）

**一、`querySelector("[role='region']")` 读不到那些区。** 清单那几块是
`<section aria-label="…">`，role 是**隐式**的——DOM 上根本没有 `role` 属性，所以属性选择器
读出来是空数组。那一次差点把它当成「这一块没了」写进自查报告。要用 Testing Library /
Playwright 的 `getByRole`（它们按可及性树算隐式 role），或者退一步按 `section[aria-label]` 选。

同一个坑对 `[role='complementary']` 也成立：侧栏是 `<aside aria-label="统一侧边栏">`。

**二、`startSampleWorld()` 里对话是停用的，底栏那个对话框根本不渲染。** 样例包没配模型，
右栏是「对话暂时停用 / 还没配模型」，于是白胶囊、收起钮、以及挂在轮次上的「上下文」清单
全都不存在。凡是要看对话框或清单的自查，用 **`startGatedWorld()`**（`lib/world.ts`，那一套
配了一个脚本模型，框是活的）。

清单还多一层：**它挂在某一轮上**，所以即使在 gated 世界里也要先真发一句、放行那个闸，
清单那几区才出得来。空对话时不渲染是已知行为（注释记在 `VariantAWrite.tsx` 画清单那一处）。

### The empty package is the discriminating fixture, not the sample one

Every affordance in this app used to be a local mutation. Once the write chain
went in, each one became a request that a real service can refuse — and the
sample package hides that, because in it every entity the UI points at happens
to exist.

Regress the **empty** package too. Found this way, in one pass:

- 故事计划 renders a root layer and an 「在第 1 个位置插入节点」 slot even when the
  package has zero story lines. `lineId` falls back to `""` (`session.tsx`
  `useState(initial.lineId ?? "")`, fed by `work.lines[0]?.id ?? null`), so the
  insert posts `lineId: ""` and the service answers `404 no such story line`.
  The fallback predates the write chain; before it, the insert "worked" in
  memory and nobody could see the hole.
- 创作's 「+新建章」 has no `onClick` at all (`VariantAWrite.tsx`) — an unwired
  stub since `1427d33`. Clicking it is silent, which reads exactly like a write
  that failed quietly.

The rule that falls out: **an affordance is only honest if the entity it writes
into is guaranteed to exist.** When a slice moves from local state to the write
chain, walk its empty case and either create the parent first, hide the
affordance, or wire the create endpoint that already exists
(`POST /story-lines` does).

### The failure sentence is a promise; test that the promise is kept

`failureSentence()` in `api/writeQueue.ts` assembles one sentence: **which
thing · what state it is in now · why.** The middle clause is a claim about the
DOM, and it differs by `failureMode`:

| mode | what the sentence promises | what must actually be true |
| --- | --- | --- |
| `keep` | 「你写的字还在，没有丢。」 | the characters the author typed are still in the editor |
| `rollback` | 「刚才的改动已经还原。」 | the optimistic insert is gone from the tree |

A test that only asserts the wording passes even when the behaviour behind it is
backwards. Assert the sentence **and** the state it claims, in the same test.
Verified by pulling the backend out mid-write on all three slices; both promises
held.

Note the reason clause has one case with no `服务说：…` suffix — `unreachable`,
「连不上本机服务（后端没起来？）」 — because there is no service to quote. That is
also the branch a power-cut takes, so it is the one worth exercising by hand.

### The fixture stays coherent; bad states are seeded per test

`src/fixture.ts` is a readable sample of one book — it is what the running app shows. It must
stay a **valid** book. States that only exist because the author's data is wrong (contradictory
time marks, dangling references) do **not** belong in it: shipping a deliberately broken sample
makes the demo app look broken and makes every other test read against a book that does not
make sense.

Seed those states instead:

- Pure functions: build a scoped `Work` in the test (`{ ...work, chapters, nodes }`).
- Components: pass a seed prop to `SessionProvider` (`initialSurface`, `initialNodes`). These
  props exist for exactly this reason. Add another one rather than corrupting the fixture.

### Verifying HTML5 drag and drop in a real browser

Drag reordering in this codebase uses native HTML5 DnD (`draggable` plus
`onDragStart` / `onDragOver` / `onDrop`). Two things make it awkward to drive
from a script, and both cost time to rediscover:

- **Synthetic mouse events do not start a drag.** Chromium only begins a drag
  for `Input.dispatchDragEvent`, so a browser tool's `drag` action that moves
  the pointer will appear to do nothing at all. Dispatch real `DragEvent`s with
  a constructed `DataTransfer` instead.
- **The events must not share a tick.** `dragstart` sets React state that
  `dragover` reads; fired back to back the drop target is still computing
  against `null` and the drop is discarded. Await a timeout between them. This
  is a scripting artefact, not a defect — a real drag spans many frames.

```js
const dt = new DataTransfer();
const fire = (el, type) =>
  el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
fire(source, "dragstart");
await wait();          // let React re-render
fire(target, "dragover");
await wait();
fire(target, "drop");
```

Component tests do not hit this: `fireEvent` flushes between calls.

### An intermittent drag is usually geometry — measure it, don't reason about it

A scripted drag dispatches its `dragover` and `drop` straight at an element, so
it lands dead centre every time and every case passes. That tells you the
handlers are wired; it tells you nothing about a drag that "sometimes works",
because the thing that varies for a human is *which element the pointer is over
at the moment they let go.*

Walk the list container's children and print each one's `getBoundingClientRect`
top/bottom along with what it is:

```js
[...list.children].map((el) => ({
  label: el.textContent.trim().slice(0, 10) || "(slot)",
  top: Math.round(el.getBoundingClientRect().top),
  bottom: Math.round(el.getBoundingClientRect().bottom),
}));
```

That prints the real vertical bands, including where negative margins make
neighbours overlap — and paint order decides the overlap, so a later sibling
wins. Reading which band belongs to which drop target found the timeline bug in
one call, after reading the code had turned up nothing.

Print **whether each band accepts a drop at all**, not only which target it
maps to. The first pass over this list checked only the mapping and so found
one real fault while missing a larger one: the rows in between had no
`onDragOver` at all and were simply dead.

### jsdom has no `DragEvent`, so pointer coordinates never arrive

`fireEvent.dragOver(el, { clientY: -1 })` looks like it passes a coordinate. It
does not: jsdom does not implement `DragEvent`, Testing Library falls back to a
plain `Event`, and `clientY` reads back `undefined`. Combined with every box
measuring 0×0, any "which half of the row was hit" logic collapses to one
branch, silently.

Do not write a component test that appears to cover both branches — it will
pass for the wrong reason. Pull the decision out as a pure function over
numbers, unit-test that, and let the component test cover the wiring. Say in
the test file which half jsdom actually lands in, so the next reader does not
assume the other one is covered somewhere.

### CSS `:hover` cannot be driven from a script; a mouse handler can

Same family of limitation, worth stating separately because the failure looks
different. A browser tool's `hover` moves the pointer, but the CSS `:hover`
state does not survive into a following `evaluate` or `screenshot` — nothing
matches `:hover`, and a hover-only style photographs as absent. jsdom has no
cascade at all, so a component test cannot cover it either.

A highlight driven from `onMouseMove` has neither problem. The native event
fires for a CDP mouse move and for `fireEvent.mouseMove`, and the resulting
state outlives both, so the same feature is verifiable in a browser *and* in a
component test. When the design already wants JS — the chart's crosshair does,
because only the topmost element under the pointer takes `:hover` — take the
testability with it.

jsdom reports every box as 0,0, which is what makes the coordinates workable:
`clientX` lands directly on the SVG's own coordinate system, so a test can read
a column's `x` off the DOM, add a few pixels, and assert which cell lit.

If a hover style genuinely has to be CSS, verify what can be verified — that
the generated rule resolves (walk `document.styleSheets`), that the elements
carry the classes, that the styled node descends from the `group`, and that
anything the rule depends on resolves (`pointer-events` especially: an SVG
shape only takes the pointer where it is painted, and a `fill-transparent` hit
area never is) — and then say you did not see it, rather than implying you did.

### Query by accessible name, and scope with `within`

Chinese UI text repeats across a screen — a time point's title appears both in a conflict list
and in the picker below it, a beat title appears in the sidebar and in the manuscript. A bare
`getByText("名册被点")` then fails with "found multiple elements", and the fix is *not* to grab
`[0]`:

- Give the container a real accessible name (`role="group" aria-label="…"`, `role="dialog"`)
  and scope with `within(...)`. This improves the actual accessibility of the UI, not just the
  test.
- Prefer `getByRole("button", { name: … })` over `getByText`. Interactive elements already carry
  a specific `aria-label` in this codebase (`节拍「未拆的信」字数 64`), which disambiguates for free.

---

## Code Review Checklist

<!-- What reviewers should check -->

(To be filled by the team)
