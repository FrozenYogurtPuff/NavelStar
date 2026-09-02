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
