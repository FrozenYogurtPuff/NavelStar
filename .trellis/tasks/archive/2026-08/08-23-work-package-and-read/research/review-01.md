# 波 1 · BE 第一次交付的协调端复核

复核人：Feature Coordinator（`backend-backfill`）
被复核：`task_fff56635e739` / `ctx_f410b291ad1e`，agent = pi，worktree `work-package-and-read-be`
时间：2026-08-23
结论：**退回返修**，已派 Claude 后端评审（`task_9e53a0a9b981` / `ctx_ed329768e5ac`）逐条核实并修。

交付表面齐全：`backend/` 骨架、9 张权威表、迁移、`GET /work`、五份 spec、交接文档，379 行，
`ruff check backend` / `mypy backend` / 6 个 `pytest` 全绿。**绿是假的**，原因见 A。

---

## 硬伤

### A. 种子是空的，所以全部测试是空跑

`backend/storage.py` 的 `sample_seed()`：

```python
{"title": "巡夜录", "volumes": [], "chapters": [], "timeNodes": [], "lines": [], "nodes": [], "materials": []}
```

一部没有任何内容的书。全部 6 个测试都在**零行数据**上通过。`test_backend.py:29` 那句

```python
all(set(ch) == {...} for ch in payload["chapters"])
```

对空列表恒真——从没验过任何一章、一个节拍、一个计划节点、一处对应正文、一个时间点、一张资料卡。

child 1 的验收标准是「打开应用，看到的作品来自包；改包里的数据、重启服务，界面跟着变」。空书过不了。

**要求**：种子换成 `frontend/src/fixture.ts` 那部真《巡夜录》——8 章、2 卷、6 个节拍、10 个时间节点
（含嵌套文件夹与空文件夹 `sf4`）、2 条线、8 个计划节点（含三层嵌套 `n1→n2→n7`、`n8` 的五处对应正文）、
2 张资料卡。概念与关系仍留空数组（另一棵树的，已推迟）。

### B. 交给另一棵树的两个接口是死代码

`backend/aggregate.py` 定义了 `AggregateAssembler` 与 `CascadeRegistry` 及两个模块级单例，但：

- `load_work` 内联拼整个 dict，**从没调用 `aggregate_assembler.assemble`**
- `cascade_registry` 没有任何真实调用点；测试里自己 `new` 了一个 `CascadeRegistry()`

这两样正是 design 4.3(3)(4) 留给 `08-15` 注册的接口。现在的形态是「有个类、有个测试」，
不是「系统真的走这条路」——它回来时无处可注册。

**要求**：`load_work` 真的走 assembler，本树各段作为已注册 loader；`cascade_registry` 要有真实调用点
（波 1 无删除接口，则把「删时间点的用例函数」骨架立起来并让它调 registry，波 2 往里填）。

### C. `UNIQUE(parent_id, position)` 在树根处是空约束

SQLite 的 UNIQUE 把 NULL 视为互不相同，于是这三条约束在根层全部失效：

| 表 | 约束 | 失效场景 |
| --- | --- | --- |
| `time_node` | `UNIQUE(parent_id, position)` | 根层节点（fixture 的 `sf1`/`sf2`/`sf4` 全在根层） |
| `plan_node` | `UNIQUE(line_id, parent_id, position)` | 根层计划节点 |
| `chapter` | `UNIQUE(volume_id, position)` | 无卷章节 |

顺序恰恰是这棵树的语义本身（`types.ts:14-17`：先后就是这棵树摊平的样子）。约束在最需要的地方不生效。

**要求**：选一种修法（哨兵值 / 部分唯一索引），并写进 `.trellis/spec/backend/database-guidelines.md`——
波 2 的三条线都要照它做，不能各发明一次。

---

## 其余五条

| # | 问题 | 位置 |
| --- | --- | --- |
| D | 打开不存在的包会**静默创建**空包（`mkdir(parents=True, exist_ok=True)`），路径打错一字即得新空包。「打开」与「新建」必须分开 | `storage.py:95` |
| E | 崩溃路径：表 `work` 存在但无 `id=1` 行时 `fetchone()` 返回 `None`，`None[0]` 抛 `TypeError`。种子中途失败即可达 | `storage.py:116` |
| F | 章的跨卷顺序按 `volume_id` **字符串**排。现在 `v1`/`v2` 碰巧对，id 改成 ULID（design 3.1 已定）后变随机。应按卷的 `position` | `storage.py:184` |
| G | `work.revision` 取了却没进 DTO。design 3.2 要求随任何读取下发 | `storage.py:180,195` |
| H | 全部改动未提交 | worktree |

---

## 评审方另需独立判断

- `GET /work` 在**有真实数据之后**逐字段对 `types.ts` 的 `Work`，不是只对顶层 key 集合
- 五份 spec 每条是否指向本仓库真实存在的文件或命令，有无空话
- 「日志与错误信息不得写出作品正文或密钥」（`08-14-first-version-scope/prd.md:300`）**在代码里怎么保证**；
  抽查包路径错误、schema 版本过新、seed 失败三条路径
- 交接物 `research/handoff-to-08-15.md` 在 B 修完后要跟着更新
- `FutureSchemaError` 现返回 409，是否合适，改不改都要给理由

**证伪要求**：补的测试要能证伪 A / C / D / E / F——把修复回退掉，对应测试必须失败。
