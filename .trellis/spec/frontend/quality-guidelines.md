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

---

## Code Review Checklist

<!-- What reviewers should check -->

(To be filled by the team)
