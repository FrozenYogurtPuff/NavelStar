# Bootstrap Task: Fill Project Development Guidelines

**You (the AI) are running this task. The developer does not read this file.**

The developer just ran `trellis init` on this project for the first time.
`.trellis/` now exists with empty spec scaffolding, and this bootstrap task
exists under `.trellis/tasks/`. When they want to work on it, they should start
this task from a session that provides Trellis session identity.

**Your job**: help them populate `.trellis/spec/` with the team's real
coding conventions. Every future AI session — this project's
`trellis-implement` and `trellis-check` sub-agents — auto-loads spec files
listed in per-task jsonl manifests. Empty spec = sub-agents write generic
code. Real spec = sub-agents match the team's actual patterns.

Don't dump instructions. Open with a short greeting, figure out if the repo
has any existing convention docs (CLAUDE.md, .cursorrules, etc.), and drive
the rest conversationally.

---

## Status (update the checkboxes as you complete each item)

- [ ] Fill backend guidelines — **无法进行**，见下方结项说明
- [~] Fill frontend guidelines — 部分完成
- [~] Add code examples — 已填的部分带真实路径与真实约定

---

## 结项说明（2026-08-17）

本任务以**部分完成 · 被增量方式取代**结项，不再作为待办保留。

### 为什么不继续按原方式做

原设计假定「先一次性把 spec 填满，之后所有 AI 会话照着写」。这个项目里它不成立：

- **后端还不存在。**范围 PRD 写明第一版后端是本机 Python 服务，但仓库里目前只有 `frontend/`。`backend/` 下那五份文档要求记录 ORM、迁移、错误处理、日志格式——没有代码可依据，现在写只能写成理想而非现实，而本任务自己第 93 行明确禁止这么做（「document reality, not ideals」）。
- **前端仍在快速成形。**模型层在 08-15 任务树里被整体重构过一次（folder/leaf 废弃、`chapterIds` → `textRefs`）。若在重构前把组件与状态约定写死，写下的就是即将作废的约定。

### 实际采用的方式

改为**在 Phase 3.3 增量沉淀**：每个任务收尾时判断是否产生了值得记录的知识，有则当场写进对应 spec。这样写下的每一条都有真实来由。

已经这样填入的内容：

| 文件 | 已有真实内容 | 来源任务 |
| --- | --- | --- |
| `frontend/quality-guidelines.md` | 测试运行器与约定（vitest 共用 Vite 配置、测试文件同目录、`test:run` 属于验证命令集）、fixture 保持自洽而坏状态按测试注入、按可及名查询并用 `within` 收窄 | `08-15-frontend-test-runner`、`08-17-current-story-time` |
| `frontend/type-safety.md` | 派生值不落库、叙述位置只经 `narrativeIndex` / `spanRange` 比较 | `08-15-story-model-unification` |
| `guides/*.md` | 随 `trellis init` 预置，未改 | — |

### 仍是占位的

`frontend/` 的 `directory-structure` / `component-guidelines` / `hook-guidelines` / `state-management`，以及 `backend/` 全部五份。

**这不构成待办。**它们应当在有真实约定可写时，由当时的任务在 Phase 3.3 填入：前端四份等组件边界稳定（`VariantAWrite.tsx` 已 1098 行，拆分时自然会产生约定）；后端五份等 Python 服务落地。

---

## Spec files to populate


### Backend guidelines

| File | What to document |
|------|------------------|
| `.trellis/spec/backend/directory-structure.md` | Where different file types go (routes, services, utils) |
| `.trellis/spec/backend/database-guidelines.md` | ORM, migrations, query patterns, naming conventions |
| `.trellis/spec/backend/error-handling.md` | How errors are caught, logged, and returned |
| `.trellis/spec/backend/logging-guidelines.md` | Log levels, format, what to log |
| `.trellis/spec/backend/quality-guidelines.md` | Code review standards, testing requirements |


### Frontend guidelines

| File | What to document |
|------|------------------|
| `.trellis/spec/frontend/directory-structure.md` | Component/page/hook organization |
| `.trellis/spec/frontend/component-guidelines.md` | Component patterns, props conventions |
| `.trellis/spec/frontend/hook-guidelines.md` | Custom hook naming, patterns |
| `.trellis/spec/frontend/state-management.md` | State library, patterns, what goes where |
| `.trellis/spec/frontend/type-safety.md` | TypeScript conventions, type organization |
| `.trellis/spec/frontend/quality-guidelines.md` | Linting, testing, accessibility |


### Thinking guides (already populated)

`.trellis/spec/guides/` contains general thinking guides pre-filled with
best practices. Customize only if something clearly doesn't fit this project.

---

## How to fill the spec

### Step 1: Import from existing convention files first (preferred)

Search the repo for existing convention docs. If any exist, read them and
extract the relevant rules into the matching `.trellis/spec/` files —
usually much faster than documenting from scratch.

| File / Directory | Tool |
|------|------|
| `CLAUDE.md` / `CLAUDE.local.md` | Claude Code |
| `AGENTS.md` | Codex / Claude Code / agent-compatible tools |
| `.cursorrules` | Cursor |
| `.cursor/rules/*.mdc` | Cursor (rules directory) |
| `.windsurfrules` | Windsurf |
| `.clinerules` | Cline |
| `.roomodes` | Roo Code |
| `.github/copilot-instructions.md` | GitHub Copilot |
| `.vscode/settings.json` → `github.copilot.chat.codeGeneration.instructions` | VS Code Copilot |
| `CONVENTIONS.md` / `.aider.conf.yml` | aider |
| `CONTRIBUTING.md` | General project conventions |
| `.editorconfig` | Editor formatting rules |

### Step 2: Analyze the codebase for anything not covered by existing docs

Scan real code to discover patterns. Before writing each spec file:
- Find 2-3 real examples of each pattern in the codebase.
- Reference real file paths (not hypothetical ones).
- Document anti-patterns the team clearly avoids.

### Step 3: Document reality, not ideals

**Critical**: write what the code *actually does*, not what it should do.
Sub-agents match the spec, so aspirational patterns that don't exist in the
codebase will cause sub-agents to write code that looks out of place.

If the team has known tech debt, document the current state — improvement
is a separate conversation, not a bootstrap concern.

---

## Quick explainer of the runtime (share when they ask "why do we need spec at all")

- Every AI coding task spawns two sub-agents: `trellis-implement` (writes
  code) and `trellis-check` (verifies quality).
- Each task has `implement.jsonl` / `check.jsonl` manifests listing which
  spec files to load.
- The platform hook auto-injects those spec files + the task's `prd.md`
  into every sub-agent prompt, so the sub-agent codes/reviews per team
  conventions without anyone pasting them manually.
- Source of truth: `.trellis/spec/`. That's why filling it well now pays
  off forever.

---

## Completion

When the developer confirms the checklist items above are done with real
examples (not placeholders), guide them to run:

```bash
python3 ./.trellis/scripts/task.py finish
python3 ./.trellis/scripts/task.py archive 00-bootstrap-guidelines
```

After archive, every new developer who joins this project will get a
`00-join-<slug>` onboarding task instead of this bootstrap task.

---

## Suggested opening line

"Welcome to Trellis! Your init just set me up to help you fill the project
spec — a one-time setup so every future AI session follows the team's
conventions instead of writing generic code. Before we start, do you have
any existing convention docs (CLAUDE.md, .cursorrules, CONTRIBUTING.md,
etc.) I can pull from, or should I scan the codebase from scratch?"
