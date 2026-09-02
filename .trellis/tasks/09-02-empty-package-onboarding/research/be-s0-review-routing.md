# S0 评审 findings 的去向（FC 裁定，2026-09-02）

评审对象 `42cc37e`，报告在评审树 `wtw-be-w1-create-chapter-review` 的
`research/be-s0-review-findings.md`（提交 `4f8ab98`）。评审员不改代码，返修由原实现者 Pi 做。

| Finding | 去向 | 裁定 |
| --- | --- | --- |
| 1　`schema.ts` 与后端 OpenAPI 脱节 | **不给 Pi，也不给前端树** | 事实成立、严重性判错。见 `implement.md` S5：两棵树各自都绿，合到一起才红；主人是集成时的持有者 |
| 2　「卷外章没有 schema 级保护」是错前提 | **不给 Pi——是我写错的** | 已更正四处：`design.md` B-甲 代价栏、`implement.md` S0 注意框、两份派工单。实现没因此写错 |
| 3　重复 id 预检查是死代码 | **回 Pi 返修** | **删掉 `manuscript.py:76-77`**，保留 78-81 的卷存在性检查 |

## Finding 3 为什么选删、不选补测试

`create_story_line`（`plan.py`）**没有**重复 id 预检查，`plan.py` 里一处 `DuplicateIdError` 都没有——
既有实体全靠 `_insert_at` 里的 `_insert_unique` 兜。Pi 那两行是独一份的分叉，
且两条路径出来的响应**逐字节相同**（409 `duplicate_id` / "id already exists"）。

唯一可观测的差异是「重复 id 与越界 position 同时出现」时谁先被拒。**没有任何判据钉过这个次序。**
留着它就得为一个没人要求过的行为补一条测试——那是**为了给代码找存在理由而写测试**，方向反了。

N3 已证明 78-81 的卷存在性检查咬得动（删掉 → 422 vs 404 红），**那两行不动。**

## 一条我自己的账

Finding 2 是我的错，错法很具体：读了 `storage.py:68-72` 的 `CREATE TABLE`，
看见 `UNIQUE(volume_id, position)` 对 NULL 不生效就下了结论，
**没往下读到同一个文件的 116 行**那条 partial index。
然后把它当既核实的事实写进四份文件、发给 worker 去执行。

Pi 没有因此写错代码，但它照着这个前提写了闸门 7 的推理。
**一个精确的前提不等于一个对的前提**——精确让它更容易被照抄，不是更容易被质疑。

---

## 收口（2026-09-02）

| 条 | 去向 | 状态 |
| --- | --- | --- |
| **F1** schema.ts 与后端 OpenAPI 脱节 | 集成项，写进 `implement.md` S5 | 待集成时执行，主人是集成持有者 |
| **F2** 「卷外章 position 无 schema 级保护」 | 我的账，四处文档更正 | 已完成（`b6f1143`） |
| **F3** 重复 id 预检查是死代码 | 回 Pi 返修 | 已完成（`71d45a7`） |

**F3 返修核对**：`git show 71d45a7 -- backend/manuscript.py` 是 `1 file changed, 2 deletions`，
删掉的正是 76-77 两行，78-81 的卷存在性检查原样在。`DuplicateIdError` 这个类**没有变成死代码**
（`manuscript.py:115`、`cards.py:65`、`materials.py:34` 都还在抛），所以没有留下无用 import。
Pi 报的全量：`ruff` / `mypy` 通过，`pytest backend/tests` 135 passed，工作树干净。

**裁定：F3 不复评。**
不是因为改动小——两行也能改错。是因为**这一次的返修后状态，正是评审员已经亲手跑过的那个状态**：
报告里的 N2 变异就是「删掉 `manuscript.py:76-77`」，它在 `42cc37e` 上跑出 135 全绿并记录在案。
返修后的文件与那次变异的产物逐字相同，所以复评能拿到的信息，报告里已经有了。

**这条豁免的边界**：它只在「返修 = 评审员已复现过的那个变异」时成立。
只要返修**多做了一点**——补一条测试、顺手改个命名、动了相邻的行——豁免立刻失效，
因为多出来的那部分没有任何人看过。F3 恰好没有多做（`2 deletions`，无新增测试），所以豁免成立。

**S0 到此收口**：实现 `71d45a7` + 独立评审 `4f8ab98` + 返修，三步齐了。
