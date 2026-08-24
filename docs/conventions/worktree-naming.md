# Worktree 命名规范

> 由 CONTROL 会话维护。2026-08-24 定。
> 适用于 Orca worktree 名与它带出的分支名——两者保持一致。

---

## 两层

**第一层 · 特性分控**（Feature Coordinator 自己的 worktree）

用**完整特性名**，不缩写：

```
timeline-model-calculator
relation-cards-injection
backend-backfill
```

**第二层 · 分控派生出的实现 / 评审 worktree**

```
<initials>-<fe|be>[-w<N>][-<slug>][-r<N>][-review]
```

各段顺序固定，不得调换。

| 段 | 必填 | 说明 |
| --- | --- | --- |
| `<initials>` | 是 | 特性名各段首字母。`timeline-model-calculator` → `tmc`，`relation-cards-injection` → `rci`，`backend-backfill` → `bb` |
| `<fe\|be>` | **是** | 前端 `fe` / 后端 `be`。**紧跟首字母，不可省略**——它同时决定了实现用 Claude 还是 Pi |
| `w<N>` | 否 | **期数，只标 sub-feature**——即这个特性里一块独立的新工作。特性只有一块时省略；多块时从 `w1` 开始。**评审修改不算新 sub-feature，禁止自增 `w`**（见下） |
| `<slug>` | 否 | 该期做什么，kebab-case，尽量两三个词 |
| `r<N>` | 否 | 轮数。**第一轮省略**，返修后从 `r2` 起。挂在原 sub-feature 名下，**`w` 号不变** |
| `review` | 否 | 评审 worktree 加在最后 |

## 例

```
tmc-fe-now                          前端，无期号
tmc-be-w1                           后端，第一期
tmc-fe-w2-time-picker               前端，第二期，时间选取
tmc-fe-w2-time-picker-review        同上，首次评审
tmc-fe-w2-time-picker-r2-review     同上，第二轮评审
```

## `w` 与 `r` 的分工（最容易搞错的一处）

**`w<N>` 回答「这是这个特性里的哪一块新工作」。** 只有真正不同的 sub-feature 才分期。

**评审意见与对应修改不创造新的 sub-feature，因此禁止自增 `w`。** 处理顺序：

1. **优先原地做** —— 交回原来那个 implementer，改完交回原来那个 reviewer 复审。它们的 worktree 和终端都还活着，这是默认路径，连新 worktree 都不用开。
2. **原地做不了才开 `-r<N>`** —— 挂在**原来那个 sub-feature 的名字下**，`w` 号保持不变。

```
tmc-fe-w2-time-picker            第二块新工作
tmc-fe-w2-time-picker-review     它的评审
tmc-fe-w2-time-picker-r2         改动过多，另开一轮 —— w 号仍是 w2
tmc-fe-w2-time-picker-r2-review  对应评审
```

**错的写法**：把一批评审修改叫成 `tmc-fe-w3-review-fixes`。那会让 `w` 号变成"第几次返工"的计数器，而它本该是"第几块新工作"的编号。

---

## 配套规则

- **worktree 名 = 分支名。** 开 worktree 时不要另起分支名。
- **base 永远是分控自己的特性分支**，不是 `main`。`worker-start` 要显式带 `--base-branch <特性分支>`，否则用仓库默认 base。
- **agent 由 `fe`/`be` 决定**：`fe` 实现用 `claude`、评审用 `pi`；`be` 实现用 `pi`、评审用 `claude`。
- **display name 与 worktree 名保持一致**，不要另起中文显示名——中文名在 CLI 选择器里不好用。

## 已存在的例外

以下 worktree 建于本规范之前，**不改名**（有 worker 在跑，改名要连分支与 dispatch 一起动，代价大于收益）：

| 现名 | 若按本规范应为 |
| --- | --- |
| `work-package-and-read-be` | `bb-be-w1-work-package-and-read` |

`rci-*` 那批基本已合规。**新开的一律按本规范。**
