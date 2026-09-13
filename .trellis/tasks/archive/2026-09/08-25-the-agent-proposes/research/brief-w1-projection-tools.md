# 任务书 · `tap-be-w1-projection-tools`（后端 · Pi 实现 / Claude 评审）

Active task: `.trellis/tasks/archive/2026-09/08-25-agent-conversation-tools`
分支 base：`the-agent-proposes`（**不是 `main`**）

## 开工前四步

1. `python3 ./.trellis/scripts/task.py start 08-25-agent-conversation-tools`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：两行 `name=<你>` / `initialized_at=<ISO8601>`
3. 读：本 worktree 的 `.trellis/tasks/archive/2026-09/08-25-the-agent-proposes/design.md` **第 2、3 节**（投影下沉、工具面），以及 `08-25-agent-conversation-tools/prd.md`
4. 验证命令：**从仓库根**跑（`.trellis/spec/backend/index.md`）：`ruff check backend` / `mypy backend` / `python3 -m pytest backend/tests`。**不要 `cd backend` 再跑**——`test_materials.py` 会 spawn `python3 -m backend.seed`，在 `backend/` 里跑会报 `No module named 'backend'`，那是跑错位置，不是代码坏了

## 只准动这些文件

```
backend/projection.py              新
backend/agent_tools.py             新
backend/tests/test_projection.py   新
backend/tests/test_agent_tools.py  新
contracts/projection-golden.json   新（仓库根，新目录）
```

**不要动** `backend/app.py`——本波另一个 worker 在加历史版本的路由，撞上就是冲突。你的工具**先写成纯函数，不接 agent、不加路由**，接进 loop 是波 2 的事。

## 要做什么

### 一、`backend/projection.py`

1. **时间轴先序摊平 + `rank`**。时间轴是一棵树（`TimeNode.kind` 为 `point` / `folder`），顺序就是这棵树从上往下摊平的样子。`folder` 不是时间点，不参与 rank。约定：**「初始」（`None`）早于一切具名时间点**。
2. **`project(card, time_id)`** → `not-yet` / `ended` / `active{text, as_of}`。
   - `active` 时取 rank 不晚于当前的**最近一份有效快照**；没有则用初始描述，`as_of=None`。
   - **闭区间**：落在 `exists_from` / `exists_until` 那一刻本身**仍然有效**。
   - 指向已删除时间点的孤儿快照**忽略，不报错**。
3. **存在区间之外的快照失效**。判定方式见下面「二·补」那一节——**复用 `project()`，不要另写区间比较**。它是算出来的，**后端没有也不许有 `disabled` 列**（citp design 4.1 已锁死这条契约）；区间放宽时那些快照自动恢复，因为它从来没被删过。

先后比较一律走 `rank`，不要读任何 `sequence` 字段（那个字段已经取消了）。

### 二、`contracts/projection-golden.json`

**用例不是新发明的，是整理来的。**`08-15-relation-cards-injection/design.md` 第 7.5 节（已归档）定了：投影的权威语义以前端 `model.ts` 的 `project()` / `versionAt()` 为**唯一定义**，后端照抄，**两侧共用一份语言无关的用例表，由 `model.test.ts` 的 project / versionAt 用例整理而来**。

所以你的第一步是**读这三段现成的用例**，把它们整理成 JSON：

| 位置 | 覆盖 |
| --- | --- |
| `frontend/src/model.test.ts` `describe("project")`（约 747–800 行） | not-yet / 初始早于一切 / 恰好 existsFrom / ended / 快照前推 / 退回初始 / 孤儿快照 / 关系与概念同一套 |
| 同文件 `describe("projectCard")`（约 801 行起） | 「取此刻在用的那一版，不是最新的」 |
| 同文件 `describe("narrowing the existence range")`（约 1484–1565 行） | ⑫ 区间收窄的全部行为 |

时间轴以 **fixture 那一条**（`frontend/src/fixture.ts`）为底：`sf1/sf2/sf3/sf4` 四个文件夹套着 `t0`–`t5`，本身就是「文件夹嵌套 + 与时间点交错 + 空文件夹」的压力形状。

**但必须改一处，否则这份用例是废的**：fixture 里时间点的 id 恰好就是先序（t0<…<t5），于是**用例分不出「顺序来自树的先序摊平」和「顺序来自 id 字典序」**——把 `point_ranks` 换成 `sorted(key=id)`，测试会全绿。而时间轴的定义就是「只有一套顺序，即文件夹树从上往下摊平的先后」（`08-14` PRD:474），作者拖动时间点改先后是日常操作。

**所以要加至少一个 id 序与先序不一致的时间点**，例如在 `sf1` 里、`t0` 之前插一个 `t7`：先序是 `t7,t0,t1,…`，id 序是 `t0,…,t7`。再加至少一条依赖这个先后的用例。

**自验**：把先序换成 `sorted(key=id)`，**必须有测试红**。红不了就是没补到位。另加一条：folder 没有 rank，不能被当成时间点。

**规矩：**

- **不许增删或改写任何一条用例的期望值。**觉得某条不对，`orca orchestration ask` 问，不要自己改。
- **可以补**「TS 那边已经断言、但整理成 JSON 时漏掉」的条目——补之前先 `ask` 说明你要补哪一条、为什么。
- 整理完之后，**`model.test.ts` 要改成读这份 JSON**（那三个 describe 的期望值从此只有一份来源）。这一步归波 2 的前端那一格做，你只负责 JSON 与 Python 侧；**在任务书里写清楚交接点**。

### 二·补　失效的判定：复用 `project()`，不要另写区间比较

`cards-into-the-package/design.md` 第 4.2 节（已归档，已合入 main）把这条钉死了：

> **一个版本是否失效，就是 `project(work, card, 该版本的时间点).state !== "active"`。**
> 不要为 ⑫ 另写一个区间比较。另写一个的后果是：同一张卡在同一刻，可能「按 `project()` 是 active、按 ⑫ 的判定是 disabled」——两个都对不上的答案。

前端已经有 `standingAt()`（`model.ts`，`pickers.ts` 在用），做的就是这件事。**Python 侧照这个形状写**：一个函数问区间，所有需要「这一版还算不算数」的地方都问它，不要在 `versionAt` 里内联一段区间比较。

同节还有两条推论，都要有测试：

- **初始描述不受影响**——它不绑定任何时间点，谈不上落在区间外，区间收得再窄也还在。
- **区间收窄后，原先命中某个快照的时刻可能退回初始描述**（区间收成 `[t1,t2]`、唯一一版在 t0，则 t1 读到初始描述）。**这不是 bug，是这条规则的正确结果。**

### 三、批 1 的五个只读工具（`backend/agent_tools.py`）

纯函数，签名里带 `now_time_id`：

| 工具 | 返回要点 |
| --- | --- |
| `搜正文(关键词, 章范围?)` | 命中段落 + 所在章 / 节拍 |
| `读一章(chapter_id, 段落区间?)` | **必须能分段取**——不能分段的话一次调用就能撑爆上下文 |
| `读设定卡(标题或 id, 时间点?)` | 走 `project()`，返回带 `as_of`，`not-yet` / `ended` **明确标注** |
| `读计划节点(id 或 关键词)` | **必须标注为「尚未在正文中发生的安排」** |
| `读资料卡(id 或 关键词)` | 标题 / 正文 / 何时参考 |

三条硬约定：
1. **每个工具的返回里都有「此刻是哪个时间点」这一项，无例外。**
2. **查不到就返回明确的「查不到」，不返回近似项、不猜。**
3. 返回结构里不许出现原始的 `snapshots` 字典——那等于把投影绕过去了。

## 测试要求

- `test_projection.py` 逐条断言上表 19 条。
- **可证伪检查（评审会验）**。先读 `.trellis/spec/guides/can-this-check-fail.md`——这个项目已经被同一个形状咬过三次：**检查是对的，但它答不出另一种答案**。
  - 把闭区间改成开区间 → 「恰好 existsFrom 时 active」「退场那一刻仍 active」这两类**必须红**。
  - 去掉区间失效那段 → 「唯一一版在区间外时退回初始描述」**必须红**。
  - **每一条都要真的红一次给自己看**，并确认失败信息说的是那件事、不是旁边那件。断言里凡是对集合求值的，确保那个集合**非空**再跑（第一次咬中就是空种子让六条断言恒真）。
- `test_agent_tools.py`：每个工具至少一条「查得到」和一条「查不到」。

## 干完了要提交

**在你自己的分支上提交。**评审要另开 worktree，base 必须含被评审的改动；不提交的话评审者会在一份没有你代码的树上核验，然后报出一堆假的「不通过」。提交信息按仓库惯例（中文、说清为什么），末尾带 `Co-Authored-By` 那一行。

## 规矩

**先读 `ORCHESTRATION.md` 的「Worker 怎么做」那一节**（它按角色重写过，只读你那一节 + 最前面的五条不变量）。下面是本树的补充。


- 不许执行 `orca orchestration run-create` / `run-use` / `run-current`。
- 汇报只用前导里给的 task-id 与 dispatch-id；心跳 20 分钟一次。
- 有问题走 `orca orchestration ask` 阻塞提问，**不要写进文件然后停下**。
- 上浮只报路径 / 状态 / 决策 / blocker，10 行内。
- **任何会改变「作者是决定者」这个性质的实现选择，停下来问，不许自己定。**
