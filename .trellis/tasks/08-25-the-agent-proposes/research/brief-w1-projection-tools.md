# 任务书 · `tap-be-w1-projection-tools`（后端 · Pi 实现 / Claude 评审）

Active task: `.trellis/tasks/08-25-agent-conversation-tools`
分支 base：`the-agent-proposes`（**不是 `main`**）

## 开工前四步

1. `python3 ./.trellis/scripts/task.py start 08-25-agent-conversation-tools`
2. 补 `.trellis/.developer`（被 gitignore，新 worktree 没有）：两行 `name=<你>` / `initialized_at=<ISO8601>`
3. 读：本 worktree 的 `.trellis/tasks/08-25-the-agent-proposes/design.md` **第 2、3 节**（投影下沉、工具面），以及 `08-25-agent-conversation-tools/prd.md`
4. 验证命令：`cd backend && python -m pytest && ruff check . && mypy .`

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
3. **存在区间之外的快照失效**（`cards-into-the-package` 需求四）。**这是最容易漏的一条**：落在存在区间之外的快照不参与计算。**它是算出来的，不存字段**——后端没有也不许有 `disabled` 列。区间放宽时那些快照自动恢复，因为它从来没被删过。

先后比较一律走 `rank`，不要读任何 `sequence` 字段（那个字段已经取消了）。

### 二、`contracts/projection-golden.json`

**用例语义由协调端定。你负责让它通过，不许增删或改写任何一条用例的期望值。**觉得某条不对，`orca orchestration ask` 问，不要自己改。

作品（先序摊平后 rank 依次为 0/1/2/3）：

```
t1  point   初春
F1  folder  中卷
  t2 point  青绫抵司
  t3 point  结案前夜
t4  point   雪后
```

卡片：

| id | description | snapshots | exists_from | exists_until |
| --- | --- | --- | --- | --- |
| c1 | `初始描述A` | t2→`B`, t4→`D` | — | — |
| c2 | （空串） | t3→`C` | t2 | t3 |
| c3 | `X` | t1→`X1`, t3→`X3` | t1 | — |
| c4 | `Y` | `tX`(已删)→`Z`, t2→`Y2` | — | — |
| c5 | `初始E` | t1→`E1`, t3→`E3` | t2 | — |

期望（19 条，一条不许少）：

| # | 查询 | 期望 | 守的是什么 |
| --- | --- | --- | --- |
| 1 | c1 @ 初始 | active `初始描述A`, as_of=初始 | 初始层 |
| 2 | c1 @ t1 | active `初始描述A`, as_of=初始 | 早于第一份快照 |
| 3 | c1 @ t2 | active `B`, as_of=t2 | 恰好命中 |
| 4 | c1 @ t3 | active `B`, as_of=t2 | 落在两份快照之间 |
| 5 | c1 @ t4 | active `D`, as_of=t4 | 后一份接管 |
| 6 | c2 @ 初始 | **not-yet** | 初始早于 exists_from |
| 7 | c2 @ t1 | **not-yet** | 早于 exists_from |
| 8 | c2 @ t2 | active `""`, as_of=初始 | **闭区间起点本身有效** |
| 9 | c2 @ t3 | active `C`, as_of=t3 | **闭区间终点本身有效** |
| 10 | c2 @ t4 | **ended** | 晚于 exists_until |
| 11 | c3 @ 初始 | **not-yet** | 同 6，换一张卡 |
| 12 | c3 @ t1 | active `X1`, as_of=t1 | 起点本身且命中快照 |
| 13 | c3 @ t3 | active `X3`, as_of=t3 | 普通命中 |
| 14 | c4 @ 初始 | active `Y`, as_of=初始 | 有孤儿快照也不影响初始 |
| 15 | c4 @ t2 | active `Y2`, as_of=t2 | **孤儿快照被忽略，不报错** |
| 16 | c5 @ t1 | **not-yet** | 早于 exists_from |
| 17 | **c5 @ t2** | **active `初始E`, as_of=初始** | **区间外快照失效**——不实现这条会错误地返回 `E1` |
| 18 | c5 @ t3 | active `E3`, as_of=t3 | 区间内的快照正常生效 |
| 19 | c5 @ t4 | active `E3`, as_of=t3 | 失效不影响后续 |

**第 17 条是这份用例的核心**，它是唯一能把「实现了区间失效」和「没实现」区分开的一条。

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
- **可证伪检查（评审会验）**：把闭区间改成开区间，第 8、9、12 条**必须红**；去掉区间失效那段，第 17 条**必须红**。写完自己先反向验一次。
- `test_agent_tools.py`：每个工具至少一条「查得到」和一条「查不到」。

## 规矩

**先读 `ORCHESTRATION.md` 的「Worker 怎么做」那一节**（它按角色重写过，只读你那一节 + 最前面的五条不变量）。下面是本树的补充。


- 不许执行 `orca orchestration run-create` / `run-use` / `run-current`。
- 汇报只用前导里给的 task-id 与 dispatch-id；心跳 20 分钟一次。
- 有问题走 `orca orchestration ask` 阻塞提问，**不要写进文件然后停下**。
- 上浮只报路径 / 状态 / 决策 / blocker，10 行内。
- **任何会改变「作者是决定者」这个性质的实现选择，停下来问，不许自己定。**
