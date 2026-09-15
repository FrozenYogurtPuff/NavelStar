# T6 评审（0e0f9f8）：资料卡提议

结论：**需返修**，问题 3 条。另有一处请 CONTROL 定（提议的 kind 叫什么）。

- **范围：**
  - T6-1 `materialEdit` = `80ff17e`、`a374311`（design §6 E3）；
  - T6-2 `materialAdd` = `e73d105`。
- **基线、评审树、隔离：** 同 `review-SYNC-1.md`。
- **门槛：**
  - 本块相关的 4 份测试（`test_agent`、`test_change_set`、`test_response_shapes`、`test_contract`）：162 passed / 1 skipped；
  - 整套后端 790 passed；
  - 前端 `npm run verify` 全绿。
  - 那 1 条 skip 是 `conftest.py:259`：变异用的 rsync 副本不带 `frontend/`，读不到 `types.ts`。评审树里整套跑没有 skip。
- **变异全部自己重跑**，锚点一律要求恰好命中 1 次。每个先跑上面 4 份，绿的再跑整套后端。前端变异单跑 `toolNames.test.ts` / `toolSummary.test.ts`。

## CONTROL 要核的几件

| 项 | 结论 | 依据 |
| --- | --- | --- |
| T6-1 提议工具 `propose_material_edit` | 通过 | 登记在 `agent.py:110`，实现在 `:343`；合同、中文名、摘要都有。摘要把卡名印坏了，见问题 1 |
| T6-1 改前在提议那一刻从作品读 | 通过 | 探针：`before` 和 `load_work` 读到的 m1 的正文、使用提示逐字相同；e1 / e2 / e3 都红 |
| T6-1 `variant_group` 按 thread + kind + 资料卡 id | 通过 | e4（分组键换成 `{}`）红。e4b（删掉这一支）绿，但那是等价变异，见下「其余核对」 |
| T6-1 application 键恰好 `{kind, materialId, before, after}`，值都是字符串 | 通过；`materialId` 的类型没人守 | 多键、子键超出 `{body, useWhen}`、值是 null，都有测试：e10、e10b、SYNC 的 s-b 都红。`materialId` 不是字符串，两道闸门一起拆（e11b）全绿；R3 核对 `materialId` 之后自然挡住，列进「其余核对」给 R3 的清单 |
| T6-1 改后（`after`）只带改了的字段；什么都不改就拒 | **没人守** | 问题 2 |
| T6-2 id 由后端预铸 | **只守了一半** | 探针：26 位 ULID，`target`、`payload`、`base` 里是同一个；拿它 `POST /materials` 回 200，作品里有了这张卡；同一个 id 再 POST 回 409。`payload` 里的 id 有人守（a5 红），`target` 里的没人守（a6、a6b 绿），见问题 3 |
| T6-2 标题为空或全空白、`after_id` 找不到都拒 | 通过 | a1（拆掉拒绝）、a2（只拒空串、放过全空白）、a3（`after_id` 找不到照样提议）都红；反方向 a4（`after_id` 为 null 也拒）红 |
| T6-2 `variant_group` 按规整后的标题 | 通过 | a7（按原样标题）、a8（按 target）、a9（分组键 `{}`）都红，红在 `test_material_add_variant_groups_normalize_title_and_separate_titles` |
| T6-2 application 键恰好六个，`afterId` 可以是 null | 通过 | a10（`afterId` 为 null 也拒）、a11（全空白标题也收）、a12（正文、使用提示不查字符串）、a16（拿掉这一类）都红 |

## 变异

后端 37 个（主跑 34 个，补跑 `after` 的 3 个），前端 4 个；ANCHOR-MISS 0 个。

| 变异 | 改哪儿 | 结果 | 红在哪 |
| --- | --- | --- | --- |
| e1 | 改前恒为空 | 红 | `test_material_edit_proposal_captures_before_and_does_not_write` |
| e2 | 改前的使用提示恒为空 | 红 | 同上 |
| e3 | 改前的正文恒为空 | 红 | 同上 |
| e4 | `materialEdit` 分组键换成 `{}` | 红 | `test_material_edit_different_materials_do_not_share_variant_group` |
| e4b | 删掉 `materialEdit` 那一支分组 | 绿 | 等价变异，见「其余核对」 |
| e5 | `after` 把 None 也收进去 | **绿** | 问题 2 |
| e5b | `after` 恒为 `{}` | **绿** | 问题 2 |
| e5c | `after` 丢掉 `useWhen` | **绿** | 问题 2 |
| e5d | `after` 里正文、使用提示对调 | **绿** | 问题 2 |
| e6 | 拆掉「至少要改一样」 | **绿** | 问题 2 |
| e7 | 找不到资料卡照样提议 | 红 | `test_material_edit_missing_material_is_honest_and_does_not_append` |
| e8 | 一提议就写进作品 | 红 | `test_material_edit_proposal_captures_before_and_does_not_write` |
| e10 | application 的 before / after 子键都不查 | 红 | `test_material_edit_application_and_invalid_shapes` |
| e10b | 只不查 after 的子键 | 红 | 同上 |
| e11 | 分支里不查 `materialId` 是字符串 | 绿 | 冗余闸门：公共的「字符串字段」那一道还挡着 |
| e11b | 两道一起拆 | **绿** | 列进 R3 的清单 |
| e12 | 不登记工具 | 红 | `test_every_registered_tool_name_matches_the_name_it_records` 等 3 条 |
| e13 | 工具不记录调用 | 红 | 同上，另加 `test_recorded_propose_arguments_are_json_and_match_contract` |
| e14 | 合同里删掉这个工具 | 红 | `test_agent_tool_parameter_contract_comes_from_model_schema`、`test_recorded_propose_arguments_are_json_and_match_contract` |
| a1 | 拆掉「标题为空就拒」 | 红 | `test_material_add_refuses_invalid_target_without_proposal[-None]`、`[   -None]` |
| a2 | 只拒空串，放过全空白 | 红 | `…[   -None]` |
| a3 | `after_id` 找不到照样提议 | 红 | `…[标题-missing]` |
| a4 | `after_id` 为 null 也拒 | 红 | `test_material_add_variant_groups_normalize_title_and_separate_titles` |
| a5 | `payload` 不带预铸的 id | 红 | `test_material_add_payload_is_persisted_without_writing_work` |
| a6 | `target` 写成 `{}` | **绿** | 问题 3 |
| a6b | `target` 另铸一个 id | **绿** | 问题 3 |
| a7 | 按原样标题分组 | 红 | `test_material_add_variant_groups_normalize_title_and_separate_titles` |
| a8 | 按 `target` 分组 | 红 | 同上 |
| a9 | 分组键换成 `{}` | 红 | 同上 |
| a10 | application 的 `afterId` 为 null 也拒 | 红 | `test_material_add_application_is_recorded[None]` |
| a11 | application 标题全空白也收 | 红 | `test_material_add_application_rejects_invalid_shape[blank]` |
| a12 | application 的正文、使用提示不查字符串 | 红 | `…[body-null]` |
| a13 | 一提议就写进作品 | 红 | `test_material_add_payload_is_persisted_without_writing_work` |
| a14 | 不登记工具 | 红 | 同 e12 |
| a15 | 工具不记录调用 | 红 | 同 e13 |
| a16 | 拿掉 `materialAdd` 这一类 | 红 | `test_material_add_application_is_recorded[None]`、`[anchor]` |
| a17 | 合同里删掉这个工具 | 红 | 同 e14 |
| f1 | 删掉 `propose_material_edit` 的中文名 | 红 | `toolNames.test.ts`「合同里的每一个工具都查得到中文名」 |
| f2 | 删掉 `propose_material_add` 那一句 | 红 | `toolSummary.test.ts`「乙」 |
| f3 | 改资料卡的句子不印使用提示 | 红 | `toolSummary.test.ts`「甲」 |
| f4 | 改资料卡的句子不印卡名 | **绿**（220 passed） | 问题 1 |

## 问题

### 1. 改资料卡的过程摘要把卡名印成 `[object Object]`，找不到时印成 `null`

- **位置：**
  - `frontend/src/agent/toolSummary.ts:186`：`const label = … lookupCardLabel(args.id) …`；
  - 下一句把 `label` 直接拼进字符串。
  - `lookupCardLabel` 返回的是 `{ kind, label } | null`（`toolSummary.ts:57`），不是字符串。
- **探针**（`toolSummary` 配一个真的 lookup，m1 查得到「值夜旧例」）：

  | 参数 | 句子 |
  | --- | --- |
  | `id: "m1"` | `提议改资料卡 · [object Object]（m1） · 正文「新正文」 · 理由「改」` |
  | `id: "missing"` | `提议改资料卡 · null（missing） · …` |
  | `id: "k1"`（一张概念卡） | `提议改资料卡 · [object Object]（k1） · …`：也不按族过滤 |
  | 对照 `read_material`，`title_or_id: "m1"` | `读取资料卡 · 值夜旧例` |

- **为什么测试没发现：**
  - 「参数名对得上后端」那组（甲 / 乙）只看每个参数动了句子会不会变；
  - `id` 本身就印在括号里，所以卡名那一段印成什么都不影响它。
  - 前端变异 f4 把卡名那一段整个删掉，220 条全绿。
- **后果：** AI 每提议改一次资料卡，作者在「过程」里看到的就是 `[object Object]`。
- **顺带：** `propose_material_add` 的摘要写「接在 m1 后」（`:180`），印的是 id 不是卡名。
- **怎么验：**
  - 改用 `read_material` 那一支的写法：`cardLabel(id, lookupCardLabel, MATERIAL_KINDS)`（`:162`）；
  - `after_id` 同样查卡名；
  - 加测试：lookup 查得到时，句子里有卡名；查不到或是别族的卡时，退回 id；
  - f4 必须红。
- 摘要这一层归 T7；这一处是 `80ff17e` 带进来的，派给谁请 CONTROL 定。

### 2. `propose_material_edit` 的「改后」和「至少要改一样」都没有测试

- **位置：** `backend/agent_tools.py:910`（`after` 只收非 None 的字段），以及它上面那句「正文和使用提示都没给就拒」。
- **变异：**
  - e5：`after` 把 None 也收进去，门槛、整套全绿；
  - e6：拆掉「至少改一样」，门槛、整套全绿；
  - 补跑的三个也全绿：e5b `after` 恒为 `{}`、e5c 丢掉 `useWhen`、e5d 正文和使用提示对调。
- **为什么：**
  - `test_material_edit_proposal_captures_before_and_does_not_write` 只断言 `before`；
  - 别的测试都是手写 application 去采纳，没有一条看工具自己写进清单的 `payload.after`。
- **后果：**
  - 提议的「改成什么」没人守：写成空的、写反、带上 None，都照样全绿；
  - 「什么都不改」的提议会进清单，成为一张空卡。
  - T10 采纳时照着 `after` 写进作品，写反或带 None 都是真写。
- **探针：** 今天的行为是对的。只改使用提示，`after` 是 `{"useWhen": "新提示"}`，没有 `body` 键。
- **怎么验：**
  - 加测试：只给 `use_when` 时，`payload.after` 恰好是 `{"useWhen": …}`；两个都给时，恰好两键、值对得上；两个都不给时回 `invalid_target`、清单为空；
  - e5、e6 必须红，e5b、e5c、e5d 也必须红。

### 3. 新资料卡提议 `target` 里的 id 没人守；测试把铸 id 桩成常数，「三处是同一个 id」证伪不了

- **位置：** `backend/agent_tools.py:882` 起的 `propose_material_add`。铸好的 `material_id` 分别写进 `target`、`payload`、`base` 三处。
- **变异：** a6 把 `target` 写成 `{}`，a6b 给 `target` 另铸一个 id，门槛、整套全绿。
- **为什么：**
  - `test_material_add_payload_is_persisted_without_writing_work` 只断言 `payload`；
  - 而且它把 `_new_ulid` 桩成永远返回 `"minted-material-id"`。就算补上 `target` 的断言，a6b（多铸一次）照样是绿的。
- **后果：**
  - design §7 的 live mode 靠 `item.kind` 和 target 的 id，在资料卡页上画出候选；
  - T10 撤回 `materialAdd` 要按 id 删卡。
  - `target` 和 `payload` 的 id 一旦对不上，画出来的是一张不存在的卡，撤回会删错或删空。
- **探针：** 今天是对的，三处是同一个 26 位 ULID。
- **怎么验：**
  - 桩改成每次返回不同的值（计数器）；
  - 断言 `target`、`payload`、`base` 的 `materialId` 是同一个，而且是第一次铸的那个；
  - a6、a6b 必须红。

## 请 CONTROL 定：两类新提议的 kind 叫什么

- **现状：**
  - 提议写进清单的 `kind` 是 `materialEdit` / `materialAdd`，和 application 的 kind 同名；
  - design §6 E3 写的是 `material.edit` / `material.add`。
- **别的提议都是点号写法：** `text.replace`、`card.description`、`time.point.rename`……前端 `CHANGE_KINDS`（`changeList.ts:1723`）的键也是这种写法。
  - application 那一层才用驼峰（`timePointAdd` 等）。
  - T4 的 `writing.rule.add` 两层都用下划线，也不合这个规矩。
- **为什么现在定：**
  - T10 要把这几个 kind 登记进 `CHANGE_KINDS`；
  - 工具分支还没合 main，作者的书里没有这些提议，现在改名不用迁移。登记之后再改，就要连已存的提议一起改。
- **两条路：**
  - 改成 `material.edit` / `material.add`（`writing.rule.add` 顺带改成 `writing_rule.add`）；
  - 或者保持现状，把 design §6 改成实际的名字。

## 其余核对（不计入问题）

- **今天前端遇到这几类提议不会坏。**
  - T10 之前，前端对这三类一无所知，但：取清单的校验只要求 `kind` 是字符串（`api/writes.ts:1624`）；
  - 判定层查不到就给 `unrecognised`（`changeList.ts:1919`）；
  - 面板写「这一条我暂时不认识」（`ChangeListPanel.tsx:243`）。
  - 清单不会整张读不出来。
- **e4b 是等价变异，不是洞。** 删掉 `materialEdit` 那一支分组（`change_set.py:229`），就落回默认的 `target`；而工具给的 `target` 恰好就是 `{"materialId": id}`。e4（分组键换成 `{}`）红在 `test_material_edit_different_materials_do_not_share_variant_group`。
- **按卡分组的后果**（照派单写的就是这样，请 CONTROL 心里有数）：
  - 同一条对话里，先提议「只改正文」、后提议「只改使用提示」，两条同组；
  - 探针：采纳前者，后者变成 `superseded`；
  - 如果不想这样，分组键加上改动的字段集合。
- **application 和提议不核对，今天这些都收**（R3 会一起管，列在这里给 R3 做清单）：

  | application | 回 |
  | --- | --- |
  | `after: {}` | 200 |
  | `materialId: ""` | 200 |
  | `before` 只有 `body`、`after` 只有 `useWhen` | 200 |
  | `materialId` 换成另一张资料卡 | 200 |

  - application 的 `materialId` 不是字符串，今天也没有测试：e11b 把两道闸门一起拆，全绿。
  - R3 除了核对 `materialId`，还要核对 before / after 的键集合和提议一致。
- **边界，照现在的写法都收下，design 没说不行：**
  - 改成和现在一模一样的正文（`after` 等于现值）；
  - 把正文改成空串；
  - 新卡的标题和已有的卡同名；
  - 新卡的正文、使用提示都是空串。
- **拒得对的：**
  - `propose_material_edit` 传一张概念卡的 id：回「找不到资料卡「k1」」，清单不变；
  - `propose_material_add` 的 `after_id` 是概念卡：回「找不到指定的前一张资料卡」。
- **撤回、复原两条路：**
  - 两类都能撤回（200，application 保留）；
  - 对 `materialAdd` 调 `restore-removed` 回 409 `unsupported_kind`。
- **写入接口接得上：**
  - `PATCH /materials/{id}` 收 `{body}`；
  - `POST /materials` 收预铸的 id。
  - 但 `POST /materials` 要的是 `position`，application 记的是 `afterId`：T10 采纳时要自己换算，撤回时按 id 删。记给 T10。
- **design 的字段名旧了：** design §6 写「body / instructions」，实现用的是 `useWhen`，和资料卡本来的字段（`use_when`）一致。design 那句该改。
- **出错的形状：** 两个工具出错回 `{"error": "invalid_target", "message": …}`，和其他 `propose_*` 一致（`agent.py:339` 等），不是 design §3 的 `{ok:false, code, message}`。那是早就有的写法，不算 T6 的。

## 原始输出

都在前端 agent 会话临时目录 `…/scratchpad/` 下：

- **变异：**
  - `b2-mut.py` → `b2-mut.log`；
  - 补跑的 `after` 三个：`b2-mut2.py` → `b2-mut2.log`；
  - 每个变异的原始输出是 `b2-mut*-<名>-{gate,full}.log`。
- **前端：**
  - 摘要探针 `rv/frontend/src/agent/zz-b2probe.test.ts`（不提交，删树前拷出为 `b2-fe-probe.test.ts`）→ `b2-fe-probe.json`；
  - 前端变异 `b2-fe-mut.log`、`b2-fe-mut-<名>.log`。
- **后端探针：** `b2-probe.py` → `b2-probe.log`（P1 改资料卡，P2 新资料卡）。
