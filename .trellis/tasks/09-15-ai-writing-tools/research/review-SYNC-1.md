# SYNC-1 评审（0e0f9f8）

结论：**通过**，问题 0 条。另记 3 笔（不计入问题），其中第 3 笔请 CONTROL 写进 R3 的派单。

- **基线：** 分支 `ai-writing-tools` 的 `0e0f9f8`。
  - SYNC-1 = 合并提交 `7d87344`（父提交 `a374311` + `74d7776`），加上收口的 `bd694e5`、`76d3a3d`、`9eb64c1`、`b99b1dc`。
- **评审树：** 在会话临时目录里 `git worktree add --detach … 0e0f9f8`，在里面开 `awt-fe-batch2-review`；前端 `node_modules` 从主检出软链。
  - 只读。后端变异在 rsync 副本里做；前端变异在评审树里改一处、跑单文件、`checkout HEAD --` 还原。
  - 对照用的 `74d7776`、`a374311` 用 `git archive` 导到临时目录，没有另建 worktree。
- **隔离：** `HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到 `/tmp/b2*-iso.*`，`PYTHONUSERBASE=/Users/froyo/.local`，pytest 用绝对路径，`api:check` 的 `PYTHON` 指到同一个解释器。
  - 没读作者设置，没碰真书，没开浏览器，没有外呼。
  - 每一轮跑完，隔离目录里一个文件都没有。
- **全量：**
  - 后端 790 passed；
  - 前端 `npm run verify` exit 0：`api:check` 过，102 个文件 2793 条，`vite build` 过。

## 一、逐处和 74d7776 对照

| 位置 | 结论 | 依据 |
| --- | --- | --- |
| `update_status`（`change_set.py:458`） | 一字没动 | `git diff 74d7776 0e0f9f8 -- backend/change_set.py` 在这个函数里没有 hunk |
| `revert_status`（`:494`） | 一字没动 | 同上 |
| `_validate_application`（`:357`） | 只加不改 | 加了字段表里三行（`:384`–`:386`）、三个以新 kind 为条件的分支（`:397`–`:413`）；原来 13 类的分支和公共校验一行没动 |
| `/change-items/{id}/status`、`/revert`、`/restore-removed`（`app.py:1017`、`:1038`、`:1055`），以及写入守卫对后两条的豁免（`:522`） | 一字没动 | `app.py` 和 `74d7776` 的差异只在 import、守则和称谓的请求模型、三条 `/writing-rules` 路由 |
| 墓碑 `tombstone.py`；`history.py`、`plan.py`、`timeline.py` | 整个文件相同 | 不在 `git diff --stat 74d7776 0e0f9f8` 里 |
| `append_item`（`:224`–`:243`） | 两处改动，都不改协作栏的行为 | 见下 |

`append_item` 的两处改动：

- **分组：** 原来是 `_group(thread_id, kind, target)`，现在先算 `group_target`，默认仍是 `target`。只有三类新 kind 换键：
  - `writing_rule_add` 按规整后的正文（T4 就有，合并时并进同一段）；
  - `materialAdd` 按规整后的标题；
  - `materialEdit` 按资料卡 id。
- **INSERT** 显式写 `application_json = None`。协作栏那边省略这一列，默认也是 NULL，两者等价。

工具加进来的：

- application 三类：`writing_rule_add`、`materialEdit`、`materialAdd`；
- 分组分支三个，不是两个：派单说的两个之外，还有 T4 带来的 `writing_rule_add` 那一支。

## 二、13 类的采纳、撤回、复原，行为是不是完全一样

**一样。** 从四个方向看：

1. **校验函数对拍。**
   - 同一批 2646 个 application，分别喂给 `74d7776` 和 `0e0f9f8` 的 `_validate_application`。
   - 这批样例由 16 类各自的合法样例派生：逐个删键、加一个多余的键、每个键换成 30 种值、`kind` 换成另外 15 类，再加 3 个不是字典的。
   - 13 类的 2192 个结果**完全一致**，两边都收下 281 个。
   - 不一致的 54 个全在三类新 kind 上（`74d7776` 一律拒）。
2. **协作栏自己的测试，原样跑在合并后的后端上。**
   - 用的是 `74d7776` 的 6 份：`test_change_set`、`test_contract`、`test_e2e_fixture`、`test_history`、`test_response_shapes`、`test_tombstone`（`conftest.py` 两边相同）。
   - 在 `74d7776` 自己的树上跑两遍，都是 176 passed / 1 skipped。
   - 在合并后的后端上跑：173 passed / 1 skipped / 3 failed。3 条红都不是行为变了：
     - `test_contract` 两条：两张闭合清单，一张是写路由表多了三条 `/writing-rules`，另一张是 `Work` 的键多了 `writingRules`。
     - `test_tombstone::test_missing_snapshot_card_blocks_restore_route[concept]`：夹具按位置 INSERT 6 个值，而 concept 表多了 `aliases_json`、`address_forms_json` 两列，报 `table concept has 8 columns but 6 values were supplied`，在发出任何请求之前就断了。
3. **HTTP 往来逐条对拍。**
   - 上面那几轮都给 `TestClient` 挂了记录器：每个请求的方法、路径、请求体、状态码、响应体都落盘。
   - 比对前先规整：id、时间戳、pytest 临时路径按出现顺序换成占位符；去掉工具这边新加的三个字段（`aliases`、`addressForms`、`writingRules`）。
   - **`74d7776` 自己跑两遍：** 87 条有 HTTP 往来的测试里，86 条逐字相同；1 条是一个墓碑 id 没换干净，这是噪声底。
   - **`74d7776` 的测试跑在合并后的后端上：** 两边都有的 86 条，逐字相同，0 条不同。少的那 1 条就是上面按位置 INSERT 断掉的。
   - **合并树自己的测试：** 只多出 `9eb64c1` 加的「PATCH `reverted` 回 422」那一次请求。
4. **称谓字段和墓碑交叉的探针。**
   - 协作栏的墓碑代码没动，但表多了列，所以专门看了这一处：
     - 关系卡 `rel1` 加别名「旧称」；
     - `DELETE /relations/rel1?tombstone=1`；
     - 采纳 `relationRemove`；
     - `restore-removed`。
   - 回包里的关系卡 `aliases` 是 `["旧称"]`，`GET /work` 也是。原因：墓碑 capture 用的是 `SELECT *`，复原按载荷里的列插回，复原回包走 `_load_cards`。
   - 把载荷里的 `aliases_json` 删掉，模拟合并前建的墓碑：照样 200，别名回来是 `[]`。

## 三、76d3a3d：前端领域类型

- **字段没漏。** 对着 `schema.ts`（由 `api:check` 对着后端核过）：

  | 类型 | 补上的字段 |
  | --- | --- |
  | `Concept` | `aliases`、`addressForms` |
  | `Relation` | `aliases` |
  | `Work` | `writingRules` |
  | `WritingRule` | `id`、`text`、`enabled`、`createdAt`、`updatedAt`、`sourceChangeItemId` |
  | `AddressForm` | `speakerCardId`、`addresseeCardId`、`form`、`note` |

  - `schema.ts` 里另外几个新类型（`AddressFormPatch`、`WritingRuleCreate`、`WritingRulePatch`，以及 `ConceptPatch` / `RelationPatch` 的新字段）是请求体。
  - `writes.ts` 的 `ConceptPatchBody` / `RelationPatchBody` 直接从生成的类型取，不用手补。
- **`contract.ts`、`schema.ts` 这个提交没动**（`git show --stat 76d3a3d`）。
- **`session.tsx` 新建卡片补空数组，行为没变**（`:1716` 概念卡，`:1824` 关系卡）：
  - 改的只是本地 state 里那张新卡的对象；
  - 发给后端的 `createConcept` / `createRelation` 仍然逐字段挑（`id`、`title`、`type`、`description` / `id`、`aId`、`bId`、`type`、`directed`、`description`），`aliases` 进不了 StrictRequest；
  - 空数组也正好是后端给新卡的默认值，重载之后是同一个样子。
- **前端没有别处按字段重建 `Work` 或卡片，会丢掉新字段：**
  - 全仓搜 `as Work`、`: Concept = {`、`: Relation = {`、`as Concept`、`as Relation`，只有 session 这两处，加两处类型收窄和一处 `copyTensed(card as Relation)`；
  - 最后那处吃的是复原回包，回包里的关系卡带 `aliases`（见上面第 4 条探针）。

## 四、合并有没有丢测试

- **按测试名算：**
  - `74d7776` 725 条，`a374311` 697 条，并集 777 条；合并树 790 条。
  - 并集里只有 1 条合并树没有：`test_agent_tools.py::test_setting_card_kind_round_trips_into_description_proposal_base`。
  - 那是工具这边 `dbb3451` 删的（上一批 T3 问题 2），合并按三方规则保留了删除，不是合并丢的。
- **多出的 14 条**全是 `b99b1dc`（1 条）和 `e73d105`（13 条）加的。

## 变异

- 全部自己重跑，锚点一律要求恰好命中 1 次，ANCHOR-MISS 0 个。
- 门槛是上面那 6 份协作栏测试加 `test_agent.py`；绿的再跑整套后端。

| 变异 | 改哪儿 | 结果 | 红在哪 |
| --- | --- | --- | --- |
| s-a | 拿掉 `materialEdit` 这一类 | 红 | `test_agent.py::test_material_edit_application_and_invalid_shapes` |
| s-b | `materialEdit` 的 before / after 放过 null | 红 | 同上 |
| s-c | `writing_rule_add` 放过全是空白的正文（整句换成 `if False:`） | 红 | `test_agent.py::test_writing_rule_application_rejects_blank_text_and_stays_pending` |
| s-d | 撤回时把 application 清空 | 红 | `test_change_set.py::test_reverted_is_terminal_and_cannot_be_reopened` |
| s-e | PATCH 放行 `reverted` | 红 | 同上，另加协作栏自己的 `test_tombstone.py::test_patch_reverted_rejected_and_unchanged` |
| s-f | 默认分组键从 `target` 换成 `{}` | 红 | 协作栏自己的三条：`test_change_set.py` 的 `test_card_description_merge_rechecks_kind_by_id_and_reports_three_reasons`、`test_variant_group_crosses_change_sets_but_changes_with_target`、`test_change_items_route_lists_all_statuses_across_threads` |
| s-g | `materialEdit` 那一支改成 `else`，吞掉所有别的 kind | 红 | 同上三条 |
| s-h | INSERT 的 `application_json` 从 None 换成 `'{}'` | 红 | `test_change_set.py::test_old_change_tables_migrate_without_losing_rows` |

- s-a 到 s-e 是派单点名的五个。「放过 null」我理解成 `materialEdit` 的前后值放过 null（s-b）。
- s-f、s-g、s-h 是我加的：合并改写了分组那一段和 INSERT，这三个看的是这两处改写有没有人守。都有，而且 s-f、s-g 红在协作栏自己的测试上。

## 记一笔（不计入问题）

1. **`app.py` 组装处少了一行，注释挂错了地方。**
   - `app.py` 开头那一组 import 上面写着「做注册的模块都要在这里 import，没人 import 的模块在级联时会被静默跳过」。
   - `from . import timeline as _timeline  # noqa: F401  (imported for its registrations)` 这一行，在工具这边 `b363647`（T4 守则路由）就被换掉了，合并前的 `a374311` 已经是这样。
   - 现在「imported for its registrations」这句注释挂在 `writing_rules` 上（`app.py:29`），而它没有任何注册；`# noqa: F401` 还重复了两遍。
   - **行为没变：** `app.py:164` 的 `from .timeline import (...)` 照样把模块加载起来，注册照做。
   - 下次动 `app.py` 时把 timeline 那一行放回来。
2. **`test_tombstone.py:191` 顺手换了值。** 这一处改成具名列之外，值也换了：`type` 从 `'c'` 变成 `'person'`，`description` 从 `''` 变成 `'c'`。这条测试守的是快照卡不在，不读这两个值，不影响。
3. **请写进 R3 的派单：`9eb64c1` 加的 `_revert` 帮手在 R3 之后会红。**
   - 位置：`test_response_shapes.py:39` 的 `_revert`。
   - 它拿一条 `text.replace` 的提议，配上 `writing_rule_add` 的 application 去采纳。
   - 今天能过，是因为 application 不跟提议核对。R3 一加核对，`test_change_set_bodies_carry_the_keys_their_contract_model_promises[revert]` 就红。
   - R3 派单里写上：这个帮手改成先建一条 `writing_rule_add` 的提议。

## 原始输出

都在前端 agent 会话临时目录 `…/scratchpad/` 下：

- **全量：** `b2-base.sh` → `b2-base.log`、`b2-full.log`、`b2-verify.log`。
- **测试对拍和记录器：**
  - `b2-diff.sh` → `b2-diff.log`、`b2-diff-{c74a,c74b,ov,rv}.log`；
  - `b2_trace.py` 是记录器，`tr-*.jsonl` 是往来记录；
  - `b2-trace-cmp.py` → `b2-trace-cmp.log`。
- **校验函数对拍：** `b2-fuzz.py` → `fz-c74.json`、`fz-rv.json`。
- **测试名清单：** `ids-{c74,c37,rv}.txt`。
- **探针：** `b2-probe.py` → `b2-probe.log`（P3 是关系卡别名和墓碑）。
- **变异：** `b2-mut.py` → `b2-mut.log`、`b2-mut-<名>-{gate,full}.log`。
