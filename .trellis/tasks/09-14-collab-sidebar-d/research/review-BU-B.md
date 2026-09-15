# BU-B 评审（撤回 · 后端）

基线：`524305e`（分支 `csd-be-w1-undo`，与 `collab-sidebar-d` 的分叉点 `e53f8bf`）；评审树 `/Volumes/YumePower/Projects/csd-review-bub`（游离检出，`node_modules` 软链），只评不改，评完已移除。对照：`design.md` §4.4「BU-B 合同」，逐类条件引 §4.2.4。

## 结论

**需返修，问题 9 条。** 合同的骨架都在：`reverted` 终态、采纳记录闭集校验、三类删除带 `?tombstone=1` 记墓碑、`GET /tombstones/{id}`、`revert` 与 `restore-removed` 两个接口、复原先校验后写。可是复原本身有两处会在真书上撞到的错（第 1、2 条），前提校验漏了一类（第 3 条），几处合同形状没对上（第 4–6 条）。测试只守住了很少的一部分：23 个变异只红了 5 个（第 8 条）。

## 跑过的东西

- 后端全量：评审树里 `python3 -m pytest backend/tests`（`NAVELSTAR_CONFIG_HOME` / `NAVELSTAR_WORKS_HOME` 指到临时目录；conftest 自己也隔离了 `HOME`）→ **671 passed**。
- `npm run api:check` → 绿（`schema.ts` 与后端 OpenAPI 一致）。
- `npx tsc --noEmit` → 只有 1 处：`src/agent/ChangeListPanel.tsx(461,7)` 缺 `reverted`。D39 预期，不算问题。
- 行为实验：在评审树代码上、临时作品包里（`seed_package`）直接调删除 / 复原 / 路由（`TestClient`），结果见各条。
- 变异：评审树副本里 23 处逐个改错，跑 `test_tombstone.py`、`test_change_set.py`、`test_contract.py`（基线 70 passed / 1 skipped），见第 8 条。

## 必须返修

### 1. 复原把子孙当成根（时刻：500；计划节点：误判撤不回）

- 墓碑里的子树按 `parent_id` 排序：`backend/tombstone.py:86`（`ORDER BY parent_id IS NOT NULL, parent_id, position, id`）、`:113`（`ORDER BY line_id,parent_id,position,id`）。之后复原、校验都把 `nodes[0]` 当成被删的根：`:186`、`:253`、`:284`。
- 只要某个子孙的 `parent_id` 按字符串排在根自己的 `parent_id` 前面，`nodes[0]` 就是那个子孙。
- **实测**：
  - **时刻**：`tz` 下三个子时刻 `tp / tm / tn`，`tm` 下有 `ta`。删 `tm` 时带墓碑，墓碑里 `nodes[0] = ta`。复原抛 `sqlite3.IntegrityError: UNIQUE constraint failed: time_node.parent_id, time_node.position`，经路由就是 500（历史点会被撤掉）。
  - **计划节点**：同样的形状（`nz` → `np / nm / nn`，`nm` → `na`）。`nodes[0] = na`，`validate` 回 `plan parent is missing; sibling order changed`。经路由是 409 `already_modified`，作者会看到「已经修改，无法撤回」，可作品一个字没动过。
- **触发条件**：挪动过的节点（`timePointMove` / `planNodeMove`，本单要撤回的类别之一）挂在比它新的父级下，或者 id 不是按时间铸的（导入、种子）。
- **修法**：按 id 认根（墓碑里另存 `rootId`，或 `next(row for row in nodes if row["id"] == target_id)`），不要靠排序。补一条上面这个形状的测试：复原后逐行相等。

### 2. 登场 / 退场：什么都没动也判「已经修改」，复原还会覆盖另一端

- 删除时刻只清**指向被删时刻的那一端**。实测：`k1` 的 `(exists_from, exists_until) = ('t1', 't2')`，删掉 `t1` 后变成 `(None, 't2')`。
- 校验却要求两端都为空：`backend/tombstone.py:173`（`current[0] is not None or current[1] is not None`）。结果是删完什么都不碰，`validate` 就回 `['card existence reference changed']`，这一条永远撤不回。
- 复原又把两端都写回删除前的值：`restore` 里 `UPDATE … SET exists_from=?, exists_until=?`。如果作者后来改过另一端（没被清空的那一端），会被悄悄覆盖。
- §4.2.4 的原话是「每一处被清空的引用：目标还在，且**那个字段**现在仍是空的」。**修法**：墓碑按字段记（哪一端被清空、原值），校验与复原都只动那一端。

### 3. 快照的前提少了「卡还在」

- `backend/tombstone.py:166-168` 对每一格快照只查「那一格现在没有快照」，不查卡还在不在。§4.4.4 `timePointRemove` 列了「任一卡不存在 → 不满足」。
- `card_snapshot` 没有外键（`backend/storage.py:219-225`），复原会插进一行指向已删卡的孤行。
- 这一条是读代码读出来的。两次实验都被「删概念会连带删它的关系」干扰，没能单独复现。

### 4. `PATCH …/status` 带 `reverted` 是 500

- `ChangeStatus` 加了 `reverted`，请求体校验会放行它；`backend/change_set.py:432` 再抛 `ValueError("invalid change item status")`，而路由不接 `ValueError`。实测 `TestClient` 直接把异常抛出来，线上就是 500。
- 合同说「`PATCH …/status` 不收 `reverted`」，应回 4xx（422 最顺），并补一条测试。

### 5. 错误码的回包形状不统一

- `revert` 回 `{"error": 码, "detail": 码}`，实测 `not_adopted`、`no_application` 都是这个形状。
- 以下只回 `{"detail": 码}`，没有 `error`：
  - `restore-removed` 的 `already_reverted` / `not_adopted` / `no_application` / `unsupported_kind`（`backend/app.py:1038` 起，`HTTPException(detail=…)`）；
  - 同一路由的 `bad_application`（`:1049`）；
  - PATCH 的 `bad_application`（`:1002`）。

  实测：`restore-removed on pending -> 409 {"detail":"not_adopted"}`，`PATCH rejected+application -> 422 {"detail":"bad_application"}`。
- §4.4.5 定的是稳定错误码，现有的 409（`package_switched`、`write_busy`）都带 `error`。**修法**：统一成 `{"error": 码, "detail": …}`。`app.py` 里本来就注册了 `ChangeApplicationError` 的处理器，路由里又把它转成 `HTTPException`，处理器反而没用上。

### 6. `restored` 不是读 DTO 的形状，时刻那一项还丢了类型

- §4.4.4 要「`restored` 用现有读 DTO 的形状列出」。实际是原始行、snake_case（`parent_id`、`time_point_id`、`exists_from`），`backend/response_models.py:369` 又声明成 `list[dict[str, object]]`，生成的 `schema.ts` 里没有类型。
- `backend/tombstone.py:267` 写 `{"kind": "timeNode", **row}`：时刻行自己有 `kind` 列（`point` / `folder`），后写的覆盖先写的。实测一次成功复原的回包 `kind` 依次是 `['point', 'planNode', 'textRef', 'chapter', 'cardExistence']`，前端认不出第一项是时刻。
- **修法**：分字段回（例如 `timeNodes`、`planNodes`、`textRefs`、`snapshots`、`references`），每一种用现有读 DTO 的模型。

### 7. 删除类撤回会留两条「撤回变更前」

- 路由在校验通过后自建一条「撤回变更前」（`backend/app.py:1056`，失败时用新加的 `history.py:438 remove_version` 撤掉），并整个跳过 `history_write_guard`（`app.py:499`）。
- 可 §4.2.3 第 3 步（D47）里，前端在写之前本来就会用 `ensurePoint` 打「撤回变更前」。删除三类于是一次撤回两条同名历史版本。
- **建议**：路由不自建点；前端那一点已经在写之前，失败时也不会因为这一次多留一条。守卫照现在这样跳过就行。`remove_version` 随之不再需要（也就回答了「`history.py` 为什么要动」：只因为自建了点）。
- 这一条合同原文写的是「过同一套依赖……做法由 BU-B 在守卫与路由之间选」，它和 D47 的前端打点叠在一起了。**要 CONTROL 定是照我这个建议改，还是另定。**

### 8. 测试守不住（§4.4.7）

变异结果：基线 70 passed / 1 skipped，23 个变异只红 5 个。

- **红的**：
  - 终态守卫（`test_reverted_is_terminal_and_cannot_be_reopened`）；
  - 非 adopted 带 application（`test_non_adopted_status_rejects_application`）；
  - 引用字段非空（`test_restore_conflict_does_not_change_work`）；
  - 登场非空（`test_restore_rejects_changed_nonempty_existence_reference`）；
  - 不带参数回包不变（`test_delete_without_tombstone_keeps_legacy_response_shape`）。
- **绿的**（拿掉那一行也没有测试红）：
  - **`change_set.py`**：`no_application` 检查；PATCH 上墓碑 kind / targetId 对不上的检查。
  - **`tombstone.py` · 时刻前提**：子树 id 仍在；兄弟先后；原父级不在；快照那一格已被占。
  - **`tombstone.py` · 计划 / 关系前提**：计划的线不在、兄弟先后、对应正文的章不在；关系仍在、关系一端的卡不在。
  - **`tombstone.py` · 复原写回**：时刻的计划节点 / 对应正文 / 章引用、快照、登场退场；计划的对应正文；关系的快照。
  - **`app.py`**：路由冲突时不撤历史点；路由先建历史点再校验。

具体缺的：

- **复原后逐行、逐字段比引用。** `test_three_delete_kinds_capture_and_restore_every_persisted_row`（`tests/test_tombstone.py:47`）只比 `time_node` / `plan_node` / `relation` 主表，没比 `plan_node.time_point_id`、`text_ref`、`chapter`、`card_snapshot`、登场退场。§4.4.3 要求时刻删除覆盖五种被清空的引用。
- **§4.4.4 每一条前提各一条失败用例。** 要经路由，409 `already_modified`，作品不变，**不留历史版本**。现在只有 `validate()` 的两条单测和一条冲突单测，都不经路由、不查历史。
- **错误码与 generation：**
  - `revert` / `restore-removed` 的 `no_application`；
  - `unsupported_kind`；
  - PATCH 墓碑对不上的 422；
  - 旧 generation 的 409（§4.4.5 末两条）。
- **迁移（§4.4.7 第一条）：** 旧库升级后 `reverted` 可写、旧条目 `application` 为空。现在的迁移测试只断「行没丢、CHECK 重建了」。
- **合同登记：** `test_response_shapes.py` 没登记三个新路由 / DTO（§4.4.5 末条）。
- **写得太松的：**
  - `test_unknown_tombstone_is_not_readable`（`:128`）的参数化只断 `kind in {…}`，恒真；
  - `test_reversal_routes_are_runtime_audited` 的 `if adopted.status_code == 200:`（`:152`）让那一段断言可以整个跳过；
  - `test_restore_handles_deep_nested_time_and_plan_trees`（`:24`）只断数量 `>=`。

### 9. 墓碑与删除不在一次落定里

- 三处都是删除先在作品库提交，退出 `_write_package` 之后才另开协作库写墓碑：`backend/timeline.py:304`、`backend/plan.py:298`、`backend/cards.py:330`。
- 墓碑写失败时，作品已经删了，回包却是 500、没有 `tombstoneId`。前端照现有对账会当这一笔没成，而这一条以后也撤不回。
- 两个库做不到原子。**修法**：墓碑在删除事务提交之前写好（多出一份没人引用的墓碑无害），或者墓碑写失败时照常回删除结果、只是不带 `tombstoneId`。

## 其余核对

- **改动范围**：
  - `cards.py` / `plan.py` / `timeline.py`：**必需**。墓碑要在删除的同一个作品库事务里抓（§4.4.3），只能改这三处删除函数。
  - `history.py`：只因为第 7 条的自建历史点才需要。
  - `tests/test_e2e_fixture.py:74` 的 `PYTHONPATH` / user-site 改动：与合同无关，是评审机环境的修补。应单独说明或拆成另一个提交。
- **8000 与真书：没有碰过。** 证据有两条：
  - 真书 `data/巡夜录.navelstar/collab.sqlite3`（读的是拷贝）没有 `application_json` / `adopted_at` / `reverted_at` 列、没有 `tombstone` 表、`CHECK` 不含 `reverted`。BU-B 的代码只要打开过它，就会建表加列。
  - 8000 的进程 2026-09-14 01:07 起，cwd 是主检出，所在分支不含 BU-B。
- **§4.4.6 agent 工具**：后端没有任何 agent 工具读条目状态，自然满足。
- **通过的**：
  - `reverted` 终态，PATCH 不能改回；
  - `application` 闭集、多键 / 类型不对即 422；
  - 迁移靠 `_table_status_values` 判 CHECK 重建，并带上三列；
  - 不带 `?tombstone=1` 时删除回包不变、不建表；
  - 复原先在一个事务里校验并回滚，写的那个事务里再校验一遍，冲突或异常都撤掉历史点；
  - package generation 仍由独立依赖 `package_generation_guard` 把关（`app.py:542`），`restore-removed` 旧 generation 会 409。
- **轻微，不计入**：
  - `GET /tombstones/{id}` 走 `get()` 会建表并 commit，读接口有写副作用；
  - `timePointEdit` 的 `title` / `description` 放行了 `null`（合同是 `string`）；
  - 6 个提交里有重复标题，两个带占位邮箱的尾注（`froyo@example.com`、`froyo@users.noreply.github.com`），合回前建议压成一个。
