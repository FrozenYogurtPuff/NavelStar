# 派工单 · S0 后端建章端点（Pi 实现）

**Active task**: `.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding`
**你的树**: `wtw-be-w1-create-chapter`　**代码基线**: `26003c2`（分支 `wire-the-writes` 的 HEAD 是它 + 纯文档提交）

## 先读，按这个顺序

1. `.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/prd.md` —— 判据 AC1–AC8，每条都写了红态怎么造
2. `design.md` —— **开头那张裁定表先看**，五个岔口全定了，没有一条要回来问
3. `design.md §4.1` —— 你要实现的契约，**逐字为准**
4. `implement.md §S0` + 变异清单 M1–M10 里属于你的那几条
5. `.trellis/spec/backend/index.md` 及其指向的规范

## 范围

**只做 S0：`POST /chapters`。** 前端四段（S1–S4）是另一棵树的事，一行都不要碰。

契约已钉死，**不许自行改形状**：

```
POST /chapters   body: { id, volumeId: string | null, position: int, title: str }
                 → { revision: int }
```

四条口径（`design.md §4.1` 有完整理由，这里只列结论）：

- id 走 `_validate_id`，空 id 拒；
- 位置走 `_insert_at` 既有口径 —— **越界拒绝，不夹**。夹的规则只该有一份，在前端；
- 一个事务，末尾 `_bump(conn)` 返回 revision；
- **作用域谓词写 `volume_id IS ?`，不是 `= ?`**。SQLite 里 NULL 互不相等，
  写成 `=` 的话卷外的章一条都匹配不上，而 B-甲 让第一章就是卷外的。

**照抄的样板是 `plan.py:156 create_story_line`**，不是自己另起一套。

## 一个 schema 缺口，你要自己兜住

**更正（2026-09-02，评审查出，原文是我写错的）**：`UNIQUE(volume_id, position)` 对
`volume_id IS NULL` 的行确实不生效，**但 `storage.py:116-117` 另有 partial index
`ux_chapter_no_volume_position ON chapter(position) WHERE volume_id IS NULL` 兜住**，
自 `b3286a4` 就在，`test_schema.py:42` 一直盯着。原文「没有 schema 级保护」是错的。
只能由你的插入逻辑保证。这是本单最容易写错的一处，判据里有专门一条咬它。

## 规矩

- **每跑绿一条判据就提交一次，不许攒。** 曾经有人在一次集群故障里丢掉 176 行未提交的代码。
- **判据要能证伪**：每条守卫写成「让 X 发生，测试必须红」。变异要记原文——
  diff、跑的命令、原始输出，一条不缺，写进 `research/mutation-red-green.md`。
  **绿只有在红可达时才是信息。**
- **不许合 `main`**，也不许合任何别的分支。合 `main` 永远等作者点头。
- **不许碰前端目录**，不许碰别的 worktree，不许直接联系别的树。
- 验证：`ruff check backend` / `mypy backend` / `python3 -m pytest backend/tests`。

## 环境红线（作者的机器上有活着的东西）

**作者正在 5173 / 8000 上跑他自己的实例，`demo.navelstar` 是他的真数据。**

- **不许在 8000 上起后端**，不许起 `npm run dev`（5173 写死在 `vite.config.ts:8`）。
- 要手开就自己换端口：`python3 -m backend /tmp/wtw-be-w1.navelstar --port 8123`。
- 测试包一律建在 `/tmp/` 下、名字带上你的 worktree 名。
  **任何情况下不许把 `demo.navelstar` 传给任何命令** —— `seed` 会写它。

## 交回来什么

做完报给 FC（`run_84e1a9fe64c3`）：**提交 sha、判据逐条绿/红的证据位置、卡住的地方。**
不要贴代码正文，不要贴测试全文。后端评审由 Claude 做，我会按你交回的 sha 钉基线。
