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

## 部分复审 c4ea725

- **基线**：`c4ea725`（`csd-be-w1-undo`，`524305e` 之后 7 个提交）。
- **评审树**：游离检出 `/Volumes/YumePower/Projects/csd-review-bub-p`，只读，评完已删。
- **范围**：只复审第 1、2、3、5、6、7 条。第 4、8、9 条与提交整理后端在做（2c–2g），这次跳过、不计。
- **隔离**：`HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到临时目录，`PYTHONUSERBASE=/Users/froyo/.local`，pytest 用绝对路径，输出落盘再读。没碰 8000 与真书，没开浏览器。

### 结论

**需返修，问题 7 条。**

- 六条的代码修法都对，第 3 条通过。
- 第 1、2、5、7 条的修法有一部分拿掉也没有测试红。
- 第 6 条的回包还有一处和合同的「读 DTO 形状」对不上。
- 第 7 条留了一句过时的注释。

**测试缺口与第 8 条是同一批**：下面凡是「没有测试守」的，都可以并进后端正在做的第 8 条一起补。

### 跑过的东西

- **后端全量**：682 passed。
- **聚焦**：`test_tombstone.py`、`test_change_set.py`、`test_contract.py`、`test_response_shapes.py`，88 passed / 1 skipped。
- **`npm run api:check`**：绿。`schema.ts` 里 `RestoredRows` 等六个模型都有类型。
- **变异**：24 个，临时副本里一处一处改；聚焦绿的再跑全量确认。
  - 红 13：1c、1d、3、5f、5g、6a–6e。
  - 绿 11：1a、1b、2a、2b、2c、5a–5e、6f、7a、7b。
  - 绿的那些全量也是绿（681 passed / 1 skipped）。

### 第 1 条（按 id 认根）：代码通过；问题 1 条

**修法**

- 捕获时记 `rootId`（`backend/tombstone.py:112`、`:128`）。
- 复原与计划校验按 id 认根（`:267`、`:203`）。
- 没有 `rootId` 的旧墓碑，按「父不在子树里」找根（`:268-269`、`:199-201`）。

**问题 1-1：`rootId` 这条主路径没有测试守**

- 位置：`backend/tombstone.py:267`、`:203`。
- 把这两处换成 `nodes[0]`（变异 1a、1b），聚焦、全量都绿。
- 唯一测这个形状的是 `backend/tests/test_tombstone.py:205`，它先 `del payload["rootId"]`（`:225`），测的是旧墓碑那条退路（1c、1d 红）。每一份新墓碑走的都是 `rootId`，没人守。
- **怎么验**：用同一形状（`tz` 下 `tp / tm / tn`，`tm` 下 `ta`），**不删 `rootId`**，最好经路由再测一遍，逐行比；1a、1b 必须红。

### 第 2 条（登场 / 退场按字段）：代码通过；问题 1 条

**修法**

- 墓碑只记被清空的那一端（`backend/tombstone.py:109-110`）。
- 校验只看这些字段是否仍空（`:185`）。
- 复原只写这些字段（`:312-313`）。

这与 §4.2.4「那个字段现在仍是空的」对上，也不会再覆盖作者后来改过的另一端。

**问题 2-1：三处都没有测试守**

- 变异 2a（校验改回「两端都要空」）、2b（捕获两端都记）、2c（复原不写回库），聚焦、全量都绿。
- 现有 `test_restore_removed_route_time_shape`（`backend/tests/test_tombstone.py:264`）只断**回包**里 `exists_from == "t1"`（`:280`）。它不查库，也没有「另一端有值」的形状。
- **怎么验**：
  1. `k1` 设 `exists_from=t1`、`exists_until=t2`。删 `t1` 并记墓碑，之后把 `exists_until` 改成 `t3`。
  2. 复原应回 200，库里 `exists_from=t1`，`exists_until` 仍是 `t3`。
  3. 另造一张两端都指向被删子树的卡，复原后两端都回来。
  4. 2a–2c 必须红。

**附注（不计）**：`:185`、`:312` 直接取 `row["fields"]`。这一版之前记下的墓碑（登场 / 退场那一行只有 `exists_from` / `exists_until` 两列）会 `KeyError`，路由上就是 500。`rootId` 做了旧墓碑退路，这里没做，前后不一。BU-B 没上过真书，真书里没有旧墓碑，影响只在开发库。

### 第 3 条（快照的卡还在）：通过

- `validate_time` 对每一格快照查卡还在（`backend/tombstone.py:178-180`）。
- `test_missing_snapshot_card_blocks_restore_route`（`backend/tests/test_tombstone.py:171`，concept / relation 两组）经路由断 409 `already_modified`，作品两张表不变。
- 拿掉这道检查（变异 3），两组都红。

### 第 5 条（错误码回包形状）：代码通过；问题 1 条

**修法**

- `restore-removed` 各路都回 `{"error": 码, "detail": …}`（`backend/app.py:1040-1051`，`already_modified` 在 `:1057`）。
- PATCH 的 `ChangeApplicationError` 一律是 `"bad_application"`（`backend/change_set.py` 各 `raise` 点），`ValueError` 也回 `bad_application`。

**问题 5-1：`restore-removed` 那五个码的回包没有测试**

- `already_reverted` / `not_adopted` / `no_application` / `unsupported_kind` / `bad_application`（`backend/app.py:1040`、`:1042`、`:1045`、`:1048`、`:1051`）。
- 任一条换回 `HTTPException(detail=…)`（变异 5a–5e），聚焦、全量都绿。
- PATCH 那条（5f）与 `already_modified`（5g）会红。
- **怎么验**：五个码各一条经路由的用例，断 `status_code` 与 `json()["error"]`；5a–5e 必须红。与第 8 条的错误码测试同一批。

### 第 6 条（`restored` 的形状）：合同对得上大部分，类型已生成；问题 2 条

**现在的形状**：`RestoredRows`（`backend/response_models.py:386`）六组。

- `timeNodes`（`TimeNode`）、`planNodes`（`PlanNode`，含 `textRefs`）、`relations`（`Relation`，含登场 / 退场与快照）是现有读 DTO：由 `_load_time_nodes` / `_load_plan_nodes` / `_load_cards` 在写的同一个连接上转换，按 id 过滤（`backend/tombstone.py:328-330`）。
- `snapshots`、`timeLinks`、`existence` 是新模型。
- 上次那个「时刻行的 `kind` 被盖掉」没了（`test_tombstone.py:276` 断 `kind == "point"`）。

**对 §4.4.4**：时刻、计划节点、对应正文、关系、快照、被恢复的引用字段，每一样都有一处可取——对得上。

**问题 6-1：`existence.fields` 的键是列名，不是读 DTO 的字段名**

- 键是 `exists_from` / `exists_until`（`backend/tombstone.py:314`；模型 `backend/response_models.py:383` 是 `dict[str, str | None]`）。读 DTO 里是 `existsFrom` / `existsUntil`。
- 合同要「现有读 DTO 的形状」，整个回包别处都是 camelCase，BU-F 只为这一处得另写一层翻译。
- **怎么验**：改成具名模型 `{ existsFrom?: string | null, existsUntil?: string | null }`；测试断 camelCase 键，并断旧键不在。

**问题 6-2：`snapshots` 的形状没人守**

- 把它换成原始行（snake_case，变异 6f），聚焦、全量都绿。测试只断条数（`backend/tests/test_tombstone.py:278`、`:311`）。
- **怎么验**：断一条快照的 `cardId` / `cardKind` / `timePointId` / `text`；6f 必须红。

**BU-F 对账够不够用**（记给 BU-F，不计入问题）

- **够用**：
  - `timeNodes` / `planNodes` / `relations` 直接放回 `planWork`；
  - `timeLinks` 按 `kind` 把章、计划节点、对应正文的 `timePointId` 写回；
  - `snapshots` 按 `(cardKind, cardId, timePointId)` 写回卡的 `snapshots`；
  - `existence` 写回卡的登场 / 退场（先翻字段名，见 6-1）。
- **要注意①：兄弟的新位置不在回包里。** 前端删除对账会把兄弟重排（`frontend/src/model.ts:396` `removeNodeSubtree` → `:418` `withSiblingOrder`）。复原后只插回根的话，根与它后一个兄弟 `position` 相同。BU-F 放回根之后，要照后端 `_restore_sibling_order`（`backend/tombstone.py:253-260`）同样重排那一组；时刻那一边（`frontend/src/model.ts:1626` `removeTimeSubtree`）也要核一次是否同样重排。
- **要注意②：六组在 `schema.ts` 里都是可选（`default_factory` → `?:`）。** 前端按 `?? []` 读，或者后端去掉默认值让它们必填。

### 第 7 条（不留两条「撤回变更前」）：代码通过；问题 2 条

**修法**：路由不再自建「撤回变更前」，`remove_version` 一并删掉；历史守卫对 `/restore-removed`、`/revert` 跳过（`backend/app.py:499`）。删除类撤回只剩前端 `ensurePoint` 那一条，与 CONTROL 定的做法一致。

**问题 7-1：没有测试守「不留历史版本」**

- 在校验之后补一次 `create_version`（变异 7a），或让守卫对 `restore-removed` 照常执行（变异 7b），聚焦、全量都绿。
- `test_tombstone.py` / `test_change_set.py` 里没有一处查历史版本。
- **怎么验**：成功与冲突各一条经路由的用例，前后 `list_versions` 条数不变；7a、7b 必须红。与第 8 条「前提失败用例不留历史版本」同一批。

**问题 7-2：守卫里的注释过时**

- `backend/app.py:500-501` 还写着「Restore also performs its own conditional snapshot after validation」，代码已经不打了。
- **怎么验**：改成「前端撤回前自己打『撤回变更前』，这两条路由不建历史版本」；grep 那句英文为零。

### 变异原始记录

在前端 agent 会话临时目录 `…/scratchpad/`：

- `bub-mut.sh`：变异清单与锚点；
- `bub-mut.log`：汇总；
- `bub-mut-<名>.log` / `bub-mut-<名>-full.log`：每个变异聚焦 / 全量的原始输出；
- `bub-base-full.log`、`bub-apicheck2.log`：基线全量与 `api:check`。

## 整单复审 205553e

- **基线**：`205553e`（`csd-be-w1-undo`）。同一个 sha 已合进 `collab-sidebar-d`（合并提交 `2b133eb`）。`1d48654..205553e` 只动 `backend/tests` 三个文件，生产代码一行没改。
- **评审树**：游离检出 `/Volumes/YumePower/Projects/csd-review-bub-final`，只读，评完已删。变异在它的 rsync 副本里做（副本不带 `frontend/`）。
- **范围**：review-BU-B.md 里还没闭合的全部条目，即首轮第 4、8、9 条，以及部分复审的 1-1、2-1、5-1、6-1、6-2、7-1、7-2。1d48654 里关系删除的 `tombstoneId`、`before-revert` 一并核。CONTROL 定了不修的两件（旧墓碑 `fields` 的 `KeyError` 只影响开发库；2h 取消）不在范围内。
- **隔离**：`HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到临时目录，`PYTHONUSERBASE=/Users/froyo/.local`，pytest 用绝对路径，输出落盘再读。没碰 8000 与真书，没开浏览器。
- CONTROL 附的逐条核对我没有照抄，每一条都自己变异过。

### 结论

**需返修，问题 3 条。** 三条都是测试缺口，生产代码没有发现错：

- 两条属于第 8 条（§4.4.4 的前提用例还差两类）；
- 一条属于 1d48654（`before-revert` 这个历史点在路由上没人守）。

其余条目全部闭合：首轮第 4、9 条，第 8 条的其余各项，部分复审的 1-1、2-1、5-1、6-1、6-2、7-1、7-2。每一条的修法拿掉之后都有测试红。

### 跑过的东西

- **后端全量**（评审树，205553e）：721 passed。
- **聚焦**：`test_tombstone.py`、`test_change_set.py`、`test_contract.py`、`test_response_shapes.py`、`test_history.py`。
  - 评审树：172 passed。
  - 变异副本：171 passed / 1 skipped（副本不带 `frontend/`，要读前端的那一条跳过）。
- **`npm run api:check`**（评审树）：绿。
- **合并**：`collab-sidebar-d` 上合 205553e 后 `npm run verify` 全绿（api:check：`schema.ts` 与后端一致；99 个测试文件，2746 条；build 绿）。提交为 `2b133eb`，同一次带上 `research/review-B5.md`。
- **变异**：56 个单点，外加 1 个成对。
  - 每个先跑聚焦；聚焦绿的再跑全量。
  - 56 个里红 52、绿 4。绿的 4 个全量也是绿，逐个分析见下。

### 已闭合（逐条的变异证据）

| 条目 | 变异（拿掉或改回修法） | 红在哪条测试 |
| --- | --- | --- |
| 首轮 4：PATCH `reverted` → 422 | 4a `update_status` 放行 `reverted`；4b 路由不接 `ValueError`（变 500） | `test_patch_reverted_rejected_and_unchanged` |
| 首轮 9：墓碑与删除一起落定 | 9a–9c 时刻 / 计划 / 关系三处把墓碑写入挪回作品事务之外 | `test_tombstone_save_failure_rolls_back_delete` 三组各红一组 |
| 首轮 8：经路由的前提用例 | 8p01–8p11 逐条拿掉（时刻 id 仍在 / 兄弟先后 / 原父级 / 快照那一格已被占；计划 id / 线 / 父级 / 兄弟先后 / 对应正文的章；关系仍在 / 一端的卡）；8p12 引用字段非空；8p13 快照的卡不在 | 前提那一组参数化用例，以及 `test_restore_time_parent_missing`、`test_restore_plan_line_missing`、`test_restore_plan_id_reused`、`test_restore_plan_parent_missing`、`test_missing_snapshot_card_blocks_restore_route`、`test_restore_conflict_does_not_change_work`。13 个全红，每个红在对应那一条 |
| 首轮 8：路由级「先建历史点」 | 8h1 校验之前先打一个 `before-revert` | 前提用例各条的历史条数断言 + `test_restore_route_does_not_create_history_before_validation`（15 条红） |
| 首轮 8：逐表逐行比对 | 8r1–8r3 计划节点 / 对应正文 / 章的时刻引用不写回；8r4 时刻那一边的快照不写回；8r5 计划的对应正文不写回；8r6 关系的快照不写回；8r7 不重排兄弟 | `test_three_delete_kinds_capture_and_restore_every_persisted_row`，另加各类形状用例；8r7 还红在深树与旧墓碑那几条 |
| 首轮 8：错误码 | 8e1–8e5 `restore-removed` 那五个码换回无 `error` 的 `HTTPException`；8e6 `revert` 不查 `no_application` | `test_restore_removed_error_codes` 五组各红一组；`test_restore_error_codes_and_no_application` |
| 首轮 8：墓碑对不上 a/b/c | 8t1–8t3 PATCH 上墓碑缺失 / kind / targetId 三道各拿掉一道 | `test_patch_remove_application_rejects_bad_tombstone` 三组各红一组 |
| 首轮 8：旧 generation | 8g 让 `package_generation_guard` 放过 `restore-removed` / `revert` | `test_old_generation_blocks_restore_removed_and_revert` |
| 首轮 8：迁移后能写 `reverted` | 8m 跳过 CHECK 重建 | `test_old_change_tables_migrate_without_losing_rows` |
| 首轮 8：运行时形状登记 | 8s1 复原回包多一个没声明的键；8s2 墓碑回包的 `createdAt` 退回 `created_at` | `test_undo_and_tombstone_routes_match_runtime_shapes`、`test_reversal_routes_are_runtime_audited` 等 |
| 首轮 8：写得太松的三条 | 8l1 读不到的墓碑回 200；8r7（深树逐行）；8s1 / 8s2（原来那个 `if adopted.status_code == 200` 已拿掉，断言不再能整段跳过） | `test_unknown_tombstone_is_not_readable`、`test_restore_handles_deep_nested_time_and_plan_trees`、`test_reversal_routes_are_runtime_audited` |
| 1-1 `rootId` 主路径 | 1a 复原按 `nodes[0]` 认根；1b 计划校验按 `nodes[0]` 认根 | `test_restore_route_root_id_preserves_deep_tree`：不删 `rootId`、按 id 排序让 `nodes[0]` 是子孙、经路由逐行比 |
| 2-1 登场 / 退场按字段 | 2a 校验改回「两端都要空」；2b 捕获两端都记；2c 复原不写库 | `test_restore_time_existence_restores_only_deleted_endpoint`（另一端改成 `t3` 之后复原仍是 `('t1','t3')`）、`…_both_deleted_endpoints` |
| 5-1 五个码的回包 | 同上 8e1–8e5 | 同上 |
| 6-1 `existence.fields` 用 camelCase | 6-1a 回包退回列名；6-1b 模型退回 `dict` | `test_restore_removed_route_time_shape`（断 `{"existsFrom": "t1"}`、断旧键不在）、`test_restored_existence_fields_contract` |
| 6-2 `snapshots` 的形状 | 6f 退回原始行 | `test_restore_removed_route_time_shape` 逐字段断言那一条 |
| 7-1 成功时不留历史 | 7a 校验之后补一个点；7b 历史守卫不再跳过这两条路由 | `test_successful_restore_removed_does_not_create_history` 三组；7b 另红 15 条 |
| 7-2 过时的注释 | —— | `grep -rn "performs its own conditional snapshot" backend` 为 0；守卫注释改成「前端撤回前自己打『撤回变更前』，这两条路由不建历史版本」（英文原句） |
| 1d48654 关系删除的 `tombstoneId` | x2 `RelationDeletionResponse` 去掉 `tombstoneId` | `test_relation_delete_declared_shape[True]`、`test_relation_delete_route_declares_tombstone_shape`、`test_contract.py`、`test_response_shapes.py` |

### 问题

#### 8-A：关系复原的两条前提没有经路由的失败用例，其中一条完全没人守

- **位置**：`backend/tombstone.py` 的 `validate_relation`。
- §4.4.4 `relationRemove` 列的是「任一快照 / 登场 / 退场指向的时刻不存在 → 不满足」。
- **快照指向的时刻不在**（`reasons.append("snapshot time point is missing")`，`tombstone.py:228`）：拿掉（变异 8p16），聚焦、全量都绿（720 passed / 1 skipped）。
  - 这道门拿掉的后果：复原会往 `card_snapshot` 里插指向已删时刻的行。`card_snapshot` 没有外键，这一条和首轮第 3 条是同一类孤行。
- **登场 / 退场指向的时刻不在**（`tombstone.py:225`）：变异 8p15 会红，但红的只是 `test_restore_rejects_relation_existence_point_that_was_deleted`。
  - 那条是 `validate()` 单测，喂的是手改过的墓碑内容。它不经路由，也不查作品不变、历史不留。首轮第 8 条要的是「经路由，409 `already_modified`，作品不变，不留历史版本」。
- **怎么验**：各补一条经路由的用例：
  1. 删一条带快照 / 带登场的关系，并记墓碑；
  2. 采纳之后，把快照或登场指向的那个时刻删掉；
  3. `restore-removed` 应回 409 `already_modified`，`detail` 含对应原因，作品不变，历史条数不变；
  4. 8p15、8p16 必须红。

#### 8-B：时刻复原前提「任一卡不存在」（登场 / 退场那一侧）没有测试

- **位置**：`backend/tombstone.py` 的 `validate_time`。
- §4.4.4 `timePointRemove` 末条是「任一卡不存在 → 不满足」。
  - 快照那一侧已经有 `test_missing_snapshot_card_blocks_restore_route`（首轮第 3 条，8p13 红）。
  - 登场 / 退场那一侧有两道门：引用检查里的 `current is None`（`tombstone.py:185`）和「card is missing」那一圈（`:187-189`）。
- **变异结果**：
  - 单拿掉后一道（8p14）是绿的。那是冗余闸门：前一道已经挡住了。
  - **两道一起拿掉（成对变异），聚焦、全量仍然全绿**。「登场被清空的那张卡后来被删了」这一种，没有任何测试。
- 后果比 8-A 轻：复原的 `UPDATE` 落空（0 行），回包里却列出这张卡「登场已恢复」，前端对账会去找一张不存在的卡。
- **怎么验**：
  1. 一张卡的登场指向被删的时刻，删这个时刻并记墓碑；
  2. 采纳之后删掉这张卡；
  3. 经路由应回 409 `already_modified`，作品不变、历史不留；
  4. 成对变异必须红。

#### 1d48654-A：`POST /history {"source": "before-revert"}` 在路由上没人守

这正是前端撤回第 3 步发的那一笔（`createHistoryVersion(null, "before-revert")`）。

- **变异 x1**：把 `before-revert` 从 `SERVER_LABEL_SOURCES`（`backend/history.py:26`）拿掉，聚焦、全量都绿。
- 拿掉的后果：`HistoryCreate` 对不带 label 的 `{"source": "before-revert"}` 回 422（`backend/app.py:352`），前端每一次撤回都停在打点那一步，卡上是「撤回没写进去，可以再点一次」。
- **为什么全绿**：
  - `test_every_runtime_source_can_actually_create_a_version`（`backend/tests/test_history.py:148`）只要求「带 label」「不带 label」任一能成。变异后带 label 的那一笔照样 200。
  - `test_automatic_history_sources_reject_client_labels`（`:200`）的清单还是 `before-apply` / `before-import` / `before-restore` 三个，1d48654 加 source 时没跟着加。
  - `before-apply`、`before-restore` 各有一条「不带 label → 200、label 由服务端给」的路由用例（`:183`、`:208`），`before-revert` 没有。
  - `:355` 那条直接调 `before_revert()` 函数，不经路由。
- 今天的代码是对的：BU-F 真浏览器自查在副本后端上打出了 `before-revert`「撤回变更前」。缺的只是守它的测试。
- **怎么验**：
  1. 照 `:208` 补一条 `{"source": "before-revert"}` → 200、`label == "撤回变更前"`、`source == "before-revert"`；
  2. `:203` 的清单加上 `before-revert`；
  3. x1 必须红。

### 其余核对（不计入问题）

- **绿的另一个是冗余闸门，不采纳**：8t4，复原路由上再核一次墓碑的 kind / targetId（`backend/app.py:1054`）。
  - PATCH 采纳时已经核过（`change_set.py:452`，8t1–8t3 各自红），墓碑 id 之后不会变。
  - 路由上那半道只剩「墓碑不存在」还有用，且由 `test_restore_removed_error_codes[bad_application]` 守着。
- **首轮 9 的落定顺序**：墓碑写进协作库并先提交，然后作品事务才提交。若作品那一步提交失败，会多一份没人引用的墓碑，无害。这与首轮建议的修法一致。
- **首轮 4 的错误码**：PATCH `reverted` 回的是 422 `bad_application`。§4.4.5 的 `bad_application` 写的是「`application` 形状不对」一类，严格说状态不对不在其中。首轮只要求「4xx，422 最顺」，这里照首轮算通过，措辞留给后端顺手时对齐。
- **首轮轻微那条「`GET /tombstones/{id}` 读接口有写副作用」**：已改。`get()` 查不到表就回 `None`，不建表、不 commit（`tombstone.py:59-69`）；`test_unknown_tombstone_is_not_readable` 断言墓碑表前后一致。
- **CONTROL 定的不修**：旧墓碑 `fields` 的 `KeyError`（开发库才有）；2h 取消。照定，不计。

### 变异原始记录

在前端 agent 会话临时目录 `…/scratchpad/`：

- `bubf-mut.sh`：56 个变异的清单与锚点；
- `bubf-mut.log`：汇总；
- `bubf-mut-<名>.log` / `bubf-mut-<名>-full.log`：每个变异聚焦 / 全量的原始输出；
- `bubf-pair-focus.log` / `bubf-pair-full.log`：8-B 那个成对变异；
- `bubf-base-full.log`、`bubf-base-focus.log`、`bubf-apicheck.log`：评审树基线；
- `buf-verify8.log`：合并后的 `npm run verify`。

## 2i 复审 de43bef

- **基线**：`de43bef`（`csd-be-w1-undo`）。`205553e..de43bef` 四个提交（`c2a9e29`、`3748fd7`、`8186275`、`de43bef`），只动 `backend/tests/test_history.py`、`backend/tests/test_tombstone.py`，生产代码一行没改。
- **范围**：只看整单复审提的三条测试缺口：1d48654-A、8-A、8-B。
- **评审树**：游离检出 `/Volumes/YumePower/Projects/csd-review-bub-2i`，只读，评完已删。变异在它的 rsync 副本里做（副本不带 `frontend/`）。
- **隔离**：照整单复审。`HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到临时目录，`PYTHONUSERBASE=/Users/froyo/.local`，pytest 用绝对路径，输出落盘再读。没碰 8000 与真书，没开浏览器。
- CONTROL 附的变异结果我没有照抄，每一个都自己做了一遍。

### 结论

**通过，问题 0 条。** 三条缺口都补上了，而且每条补法的判据都满足「让它发生，测试必须红」：

- x1、8p15、8p16 各自红；
- 8-B 的成对变异红。

### 跑过的东西

- **后端全量**：
  - 评审树副本（de43bef）：724 passed / 1 skipped，即整单复审时的 720 加这次的 4 条；
  - 合并后的 `collab-sidebar-d`：725 passed（主检出带 `frontend/`，那一条不再跳过）。
- **聚焦**（`test_tombstone.py`、`test_change_set.py`、`test_contract.py`、`test_response_shapes.py`、`test_history.py`）：175 passed / 1 skipped。
- **`npm run api:check`**（合并后）：`src/api/schema.ts matches the backend's OpenAPI document.`
- **合并**：`d62af07`，只动那两个测试文件；`git merge-tree` 预演无冲突。只动测试，8000 不用重启。
- **新测试的前提**：拿样书核过数据。
  - rel1 的登场在 t3，快照在 t3、t5；把登场改到 t2 之后，t2 上没有 rel1 的快照。所以两条关系用例各自只会触发自己那一个原因。
  - k1 原本没有登场。8-B 那条先把 k1 的登场改成 t1，再删 t1 并记墓碑，然后删卡。
- **类型标注**：`de43bef` 把辅助函数返回值里的作品改标成 `dict[str, Any]`。与 `load_work`（`backend/storage.py:843`）的返回类型一致。

### 逐条

| 缺口 | 变异 | 结果 | 红在哪、怎么红的 |
| --- | --- | --- | --- |
| 1d48654-A `before-revert` 走路由 | x1：把 `before-revert` 从 `SERVER_LABEL_SOURCES`（`backend/history.py:26`）拿掉 | 红 2 条 | `test_history_endpoint_routes_before_revert_to_server_label`：422 ≠ 200。`test_automatic_history_sources_reject_client_labels`：自带 label 的那一笔变成 200 ≠ 422。 |
| 8-A 快照指向的时刻不在 | 8p16：拿掉 `snapshot time point is missing`（`tombstone.py:228`） | 红 1 条 | 只红 `test_restore_removed_relation_rejects_missing_snapshot_time_point`：复原回 200 ≠ 409。登场那条仍绿。 |
| 8-A 登场 / 退场指向的时刻不在 | 8p15：拿掉 `relation existence time point is missing`（`tombstone.py:225`） | 红 2 条 | `test_restore_removed_relation_rejects_missing_existence_time_point`：复原回 200 ≠ 409。另一条是原有的 `validate()` 单测。快照那条仍绿。 |
| 8-B 时刻复原「卡已经不在了」 | 成对：`:185` 改成 `current is not None and any(…)`（卡不在时放过而不是崩），加上拿掉 `:189` 的 `card is missing` | 红 1 条 | `test_restore_removed_time_rejects_missing_card`：复原回 200 ≠ 409。这正是整单复审写的后果：落空的复原被当成成功。 |
| 8-B 单拆 `:185` | 同上，只拆这一道 | 绿（聚焦、全量 724 passed） | 冗余闸门：后一道「card is missing」照样挡住。与 CONTROL 跑的一致。 |
| 8-B 单拆 `:189`（整单复审里的 8p14） | 只拿掉 `card is missing` | 红 1 条 | 同一条用例。仍是 409，但 `detail` 只剩两句 `card existence reference changed`。用例钉的是「card is missing」这个原因，所以红。 |

- 8-B 单拆 `:189` 时 `detail` 里有两句，是因为删 k1 连带删掉了以 k1 为一端的关系，那条关系在 t1 上的登场引用也一起落空。
- 门是逐行查的，多出来那一行不影响这条用例守的东西。

### 变异原始记录

在前端 agent 会话临时目录 `…/scratchpad/`：

- `bu2i-mut.sh`：6 个变异的清单与锚点（8-B 的成对变异这次把改法写死在脚本里）；
- `bu2i-mut.log`：汇总；
- `bu2i-mut-<名>.log` / `bu2i-mut-8b-185-only-full.log`：原始输出；
- `bu2i-base-full.log`、`bu2i-base-focus.log`：评审树基线；
- `bu2i-merged-full.log`、`bu2i-apicheck.log`：合并后。
