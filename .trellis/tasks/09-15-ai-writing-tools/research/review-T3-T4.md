# T3 / T4 评审（b4acc43）

结论：

- **T3 需返修**，问题 3 条（其中 1 条次要）；
- **T4 需返修**，问题 11 条（其中 2 条次要）。

另有两处请 CONTROL 定：

- T3 的门槛命令引用了不存在的 `test_storage.py`；
- T4 另起的撤回机制，和协作栏那一套怎么排先后（T4 问题 1）。

- **基线：** 分支 `ai-writing-tools` 的 `b4acc43`。
  - T3 = `fe7f0d4`、`096ad39`、`bf9e6e6`、`1507c44`（存储、接口、校验），加上 `214367b`、`dbb3451`（读工具）；
  - T4 = `901b0b7`、`b363647`、`dccc500`（守则存储与路由）、`87e7e78`（读守则）、`7b082ba`、`de61116`、`1f1b7c8`（自检）、`4757b64`、`aabd328`、`b4acc43`（`writing_rule_add` 提议与撤回）。
- **评审树：** `git worktree add --detach <会话临时目录>/awt-review b4acc43`，在里面开 `awt-fe-batch-review`，只读；前端 `node_modules` 从主检出软链。变异在 rsync 副本里做，探针只写临时目录。
- **隔离：**
  - `HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到 `/tmp/awtb-*`，`PYTHONUSERBASE=/Users/froyo/.local`，pytest 用绝对路径；
  - 没读作者设置，没碰真书，没开浏览器，没有外呼。
- **门槛与全量**（和 T1 / T2 第二轮同一次跑）：
  - 整套后端 692 passed；
  - 前端 `npm run verify` 只红 CONTROL 列过的两处已知 typecheck（`ChangeListPanel.tsx:461` 缺 `reverted`；`contract.ts:64`）；单跑 `test:run` 2506 passed，`vite build` 通过。
- **变异全部自己重跑。** 每个先跑本块门槛，T3 另跑存储层两份测试，都绿再跑整套。

## T3 · B2 别名与称谓

结论：**需返修**，问题 3 条（其中 1 条次要），另有门槛命令一处请 CONTROL 定。

- **范围：**
  - **存储与迁移：** `storage.py:184` 迁移 6 给 concept 加 `aliases_json`、`address_forms_json`，给 relation 加 `aliases_json`，默认都是 `'[]'`；`cards.py` 负责读写。
  - **接口：** `ConceptPatch` 收 `aliases` / `addressForms`，`RelationPatch` 只收 `aliases`，关系卡给 `addressForms` 回 422。
  - **校验**（`cards.py:175`、`:186`）：别名去空、去重；称谓的说话人 / 被称呼人必须是存在的概念卡，`form` 不能为空。
  - **读工具：** `agent_tools.py:663` 的 `read_aliases_terms`，`agent.py` 登记并在提示里加一句；前端 `toolNames` / `toolSummary` 登记。
- **门槛命令**（`implement.md:35`）：`pytest backend/tests/test_storage.py backend/tests/test_agent_tools.py`，结果是 **exit 4、no tests ran**，因为 `test_storage.py` 不存在。
  - 去掉那个文件照跑 `test_agent_tools.py`：73 passed；
  - 存储层的测试在 `test_schema.py`、`test_cards.py`：22 passed。
- **探针**（真包，经接口写、经读工具读）：
  - PATCH 沈砚（k1）别名 `["阿砚", " 阿砚 "]`、称谓「程录事 → 沈砚：沈大人」，回 200；读回来别名是 `["阿砚"]`，称谓原样。
  - 读工具按别名「阿砚」查得到，称谓方向对。
  - 关系卡别名 PATCH 回 200，但读工具查不到这张卡（问题 3）。

### 变异

| 变异 | 改哪儿 | 门槛（`test_agent_tools.py`） | 存储层（`test_schema` + `test_cards`） | 整套 |
| --- | --- | --- | --- | --- |
| s1-reader-drop-aliases | 读工具返回的 `aliases` 恒为空 | 红 | 绿 | — |
| s2-reader-no-alias-lookup | 读工具不按别名找卡 | 红 | 绿 | — |
| s3-reader-swap-speaker-addressee | 读工具把说话人 / 被称呼人对调 | **绿** | **绿** | **绿**（691 passed / 1 skipped） |
| s4-reader-at-default-origin | 不传 `at` 时不取此刻 | **绿** | **绿** | **绿** |
| s5-load-drop-aliases | `cards.py` 读概念卡别名恒为空 | **绿** | 红（2） | — |
| s6-store-swap-speaker-addressee | 存称谓时对调说话人 / 被称呼人 | **绿** | 红（`test_card_writes_round_trip_and_overwrite_snapshots`） | — |
| s6b-load-drop-address-forms | 读称谓恒为空 | **绿** | 红（2） | — |
| s7-migration-null | 迁移 6 加列不给默认、可为空 | **绿** | 红（4，含 `test_an_older_package_migrates_forward`） | — |
| s7b-migration-empty-string | 迁移 6 默认空串 | **绿** | 红（4） | — |
| s8-seed-drop-aliases | 种子写入时别名恒为 `[]` | **绿** | **绿** | **绿** |
| s9-setting-card-kind-lies | `read_setting_card` 把所有卡的 kind 都说成 `concept` | **绿** | **绿** | **绿**（问题 2） |

**门槛点名的三个变异：**

- **丢掉 aliases：**
  - 读工具那一层（s1）在门槛里红；
  - 存储那一层（s5）门槛绿，只在存储测试红；
  - 种子那一层（s8）全绿。
- **speaker / addressee 配错：**
  - 读工具那一层（s3）全绿，见问题 1；
  - 存储那一层（s6）只在 `test_cards` 的一条往返测试里红。
- **旧库迁移没补空数组：** s7、s7b 门槛都绿，只在 `test_schema` / `test_cards` 红。

所以照 `implement.md` 写的门槛命令，三个里只有「丢掉 aliases」在读工具那一层会红，见下「请 CONTROL 定」。

### 问题

#### 1. 称谓的说话人和被称呼人整体对调，所有测试都是绿的

- **位置：** `backend/agent_tools.py:682`；测试是 `test_agent_tools.py` 的 `test_read_aliases_terms_supports_alias_lookup_and_both_directions`。
- **为什么：**
  - 测试造的两条称谓正好一来一回（k1 → k2「师兄」、k2 → k1「小师弟」）；
  - 断言比的是说话人集合、被称呼人集合、form 集合，两边整体对调之后三个集合都一样；
  - s3 在门槛、存储测试、整套里都是绿的。存储那一层（s6）只在 `test_cards` 的一条往返测试里红，不在门槛里。
- **后果：** 「程录事当面叫沈砚沈大人」会被说成「沈砚叫程录事沈大人」，AI 照着写就把称呼用反了。B1 的自检读的也是同一份规则。
- **怎么验：**
  - 测试改用不对称的规则，比如只有 k2 → k1 一条；
  - 逐条断言 speaker 是 k2、addressee 是 k1、form 是那一句；
  - s3 必须红。

#### 2. `dbb3451` 删掉了一条和 T3 无关的旧测试，它守的事现在没人守

- **位置：** `dbb3451` 从 `test_agent_tools.py` 删掉了 `test_setting_card_kind_round_trips_into_description_proposal_base`（原在 `b233764:backend/tests/test_agent_tools.py:54`），连同对 `proposal_base` 的 import 一起删了。全仓没有别处再测这件事。
- **那条测试守的是：**
  - `read_setting_card` 读出来的 kind（概念 / 关系）原样喂给 `proposal_base("card.description")`，得到同一个 kind；
  - 另外点名：7 张卡找得到，8 个计划节点找不到。
- **变异 s9**：`read_setting_card` 把所有卡的 kind 都说成 `concept`，门槛、存储测试、整套全绿。
- **后果：** AI 读完一张关系卡再提议改它的描述，提议会挂到错的卡种上。
- **怎么验：** 把这条测试恢复，它和新写的别名测试可以并存；s9 必须红。

#### 3.（次要）关系卡的别名存得进去、读不出来

- **位置：** `read_aliases_terms` 只在概念卡里找（`agent_tools.py:663` 起）；`read_appearances` 也只认概念卡。
- **探针：** PATCH 关系卡 `aliases: ["旧称"]` 回 200；可 `read_aliases_terms` 按这张关系卡的 id 查、按「旧称」查，都是 `found: false`、「找不到这张设定卡」。
- **后果：** design §4 让关系卡也能记别名，但 AI 没有任何一个工具读得到，作者写了等于白写。
- **怎么验：** 读工具也到关系卡里找，返回里带上 kind；或者 design 写明「关系卡的别名只给界面用」。补上对应的测试。

### 请 CONTROL 定：T3 的门槛命令

- `implement.md:35` 里的 `test_storage.py` 不存在，照写的门槛命令跑下来是 exit 4，一条测试都没跑。be 如果报过「门槛通过」，不是这条命令跑出来的。
- 门槛点名的存储层变异（s5、s6、s6b、s7、s7b），照门槛（去掉不存在的那个文件）跑全绿，只在 `test_schema.py`、`test_cards.py` 里红。
- 建议把 T3 命令改成 `pytest backend/tests/test_schema.py backend/tests/test_cards.py backend/tests/test_agent_tools.py -q`。和上一轮 T2 那个门槛的洞一样，这一条不算后端的返修。

### 其余核对（不计入问题）

- **`at` 缺省取此刻那一句没人守**（s4 全绿）：测试都显式传了 `at`。
- **种子里带别名那一支没人守**（s8 全绿）：样书种子里本来就没有别名。
- **说话人此刻还没出现，读工具照样列出这条称谓、不加标注。** 探针里程录事到 t3 才出现，now=t1 查沈砚，`terms` 里照样有「程录事 → 沈砚：沈大人」。卡自己的 `state` 是标了的。记一笔。
- **别名和别的卡的标题重名时，取第一张**（`matches[0]`），不报歧义。样书里没有这种情况。
- **迁移 6 的写法和旧迁移一致：** 没有这一列才加，默认 `'[]'`，用 `INSERT OR IGNORE` 记版本。新包走同一套迁移，探针新建的包别名、称谓默认都是空数组。
- **HOME / config / work 的隔离**：见文末「隔离核对」。

## T4 · C1 写作守则 + B1 写作前自检

结论：**需返修**，问题 11 条（其中 2 条次要）。撤回那一套和协作栏的冲突请 CONTROL 定先后（问题 1）。

- **范围：**
  - **守则存储：** 迁移 7 建 `writing_rule` 表，`load_work` 带出 `writingRules`（`storage.py:838`）；`POST` / `PATCH` / `DELETE /writing-rules`（`writing_rules.py`）。
  - **读守则：** `read_writing_rules`（`agent_tools.py:725`），`at` 不参与筛选。
  - **自检：** `check_draft`（`agent_tools.py:688`），查此刻还没登场 / 已经退场的卡，查称谓（`:707` 起）。
  - **加守则的提议：** `writing_rule_add`，只进变更清单（`agent_tools.py:882`）。
  - **撤回：** `change_item` 加 `application_json`，状态加 `reverted`，新路由 `POST /change-items/{id}/revert`（`app.py:1015`）。
  - 提示加两句：先读守则、提议前先调 `check_draft`；前端 `toolNames` / `toolSummary` 登记。
- **门槛：** 后端全套 692 passed；本块相关的 8 份测试（`test_agent`、`test_agent_tools`、`test_check_draft`、`test_writing_rules`、`test_schema`、`test_change_set`、`test_response_shapes`、`test_contract`）222 passed / 1 skipped。

### CONTROL 要核的几件

| 项 | 结论 | 依据 |
| --- | --- | --- |
| C1 不进 settings | 通过 | 守则存在作品包的 `writing_rule` 表里。`b233764..b4acc43` 新增的后端代码里，没有一处读写 settings、`HOME`、`expanduser`、`NAVELSTAR_*` 或 `XDG` |
| 历史守卫 | 通过 | 守则的三条路由挂在全局的 `package_generation_guard` 与 `history_write_guard` 下面（`app.py:556`）；有测试守着「换包之后 409」和「当天第一次改动前」的历史点，只测了 `POST` |
| 撤回 application 完整 | **不通过** | 问题 1–5 |
| 守则没进开场清单 | 前端归 T8；后端读那条路**没人守** | 问题 7：w1 全绿 |
| 跨 thread 读不到 | 行为对，**没人守** | 探针：thread-A、thread-B 读到的是同一条；w1 全绿，见问题 7 |
| 采纳前就写进作品 | 守住了 | w5 红：`test_writing_rule_proposal_stays_out_of_work_and_is_listed` |

### 变异

每个变异先跑本块相关的 8 份测试，绿的再跑整套（T4 的门槛就是后端全套）。

| 变异 | 改哪儿 | 结果 | 红在哪 |
| --- | --- | --- | --- |
| w1-tool-reads-no-rules | `read_writing_rules_tool` 读一份空作品 | **绿**（8 份 222 passed；整套 691 passed / 1 skipped） | 没有测试，见问题 7 |
| w3-load-no-rules | `load_work` 不带守则 | 红 | `test_writing_rules`、`test_schema`、`test_contract` 各 1 条 |
| w4-enabled-ignored | 停用的守则也读出来 | 红 | `test_read_writing_rules_returns_enabled_rules_only_across_threads` |
| w5-write-before-adopt | 一提议就写进作品 | 红 | `test_writing_rule_proposal_stays_out_of_work_and_is_listed` |
| w6-application-unchecked | 采纳时不校验 application | 红 | `test_writing_rule_application_is_recorded_and_malformed_is_rejected` |
| w7-revert-no-adopted-check | 撤回路由不查「已采纳」 | **绿**（整套同上） | 见问题 4 |
| w8-revert-no-application-check | 撤回路由不查「有 application」 | **绿**（整套同上） | 见问题 4 |
| w9-no-not-yet | 不报 `not_yet_present` | 红 | `test_not_yet_present_reports_original_text_and_position`、`test_default_at_uses_chapter_pin_or_now_and_is_read_only` |
| w9b-no-already-gone | 不报 `already_gone` | 红 | `test_alias_of_gone_card_reports_already_gone` |
| w10-ignore-explicit-at | 不看传进来的 `at`，只用章的钉点 / 此刻 | 红 | `test_alias_of_gone_card_reports_already_gone`、`test_address_match_and_unknown_speaker_are_silent` |
| w11-project-at-origin | 一律按「初始」算 | 红 | 同上两条 |
| w12-now-before-pin | 不传 `at` 时，此刻优先于章的钉点 | **绿**（整套同上） | 见问题 11 |
| w13-no-form-check | 称谓不比对 | 红 | `test_address_mismatch_reports_speaker_addressee_form` |
| w14-rule-direction-swapped | 称谓规则的方向对调 | 红 | 同上 |
| w16-group-not-by-text | 守则提议不按正文分组 | 红 | `test_identical_writing_rule_text_shares_variant_group` |

### CONTROL 专门让看的几处

- **be 报的变异结果不可信**：这一轮全部自己重跑。锚点一律断言恰好命中一次，没对上的记 ANCHOR-MISS；三块 39 个变异，ANCHOR-MISS 0 个。
- **T4-2a：「不看此刻」那个变异只红了 default-at 那一条，`not_yet_present` 自己有没有测试守？**
  - **`not_yet_present` 有专门守它的测试。** w9（不报 `not_yet_present`）红了两条，其中 `test_not_yet_present_reports_original_text_and_position` 就是专门守它的。
  - **「不看此刻」我做了两种，都红，但红在别的测试上。**
    - w10 不看传进来的 `at`，w11 一律按「初始」算；
    - 红的是 `already_gone` 那条和称谓那条。称谓那条是顺带红的：它传的是 `at=t2`，沈砚 t2 才出现，按初始算，他就被误报成还没登场。
    - 缺一条正面的测试：同一张卡在它已经登场的时刻，不许报 `not_yet_present`。现在只有称谓那条碰巧守着。
  - **真正没人守的是缺省时刻的先后。** 不传 `at` 时应当是「章的钉点优先，没有才用此刻」；w12 把两者对调，全绿（问题 11）。测试里此刻和章的钉点都是 t1，分不出来。
- **`check_draft` 认说话人有多保守**：见问题 8 的探针表。在这本书上一句都认不出，还会误报。
- **`read_writing_rules` 的摘要写成「读了全书写作守则（此刻）」**：守则不分时间，这个「此刻」是错的（`toolSummary.ts:148`）。按 CONTROL 说的归 T7，这里只记下。
- **`writing_rule_add` 的采纳和撤回，真正写进作品归 T10**：这一轮只核后端的 schema、校验和撤回那条路：
  - 路是通的：采纳要求 application 键齐、正文不空，撤回要求已采纳且有 application；
  - 但 schema 这一层有四处接不上，见问题 2–5。

### 问题

#### 1. 撤回另起了一套，和协作栏已经做好的那套在同一处冲突

- **位置：**
  - `change_set.py:298` 起，`update_status` 的 application 校验只认 `writing_rule_add`，别的一律 `bad_application`（`:302`）；
  - `app.py:1015` 新加 `/change-items/{id}/revert`；
  - `change_item` 表加 `application_json`，状态加 `reverted`。
- **协作栏分支已经有一整套：** `collab-sidebar-d` 那边有 `application_json`、`adopted_at`、`reverted_at` 三列，`ChangeApplicationError` 按 13 类校验（`change_set.py:309`、`:313`），`/revert` 按墓碑判定（`app.py:1017`）。这个分支分叉于 `d73f981`，在那一套之前。
- **探针：** 给一条正文提议带上协作栏那种 application 去采纳，回 422 `bad_application`。
- **后果：** 合进 main 时，同一张表、同一个路由、同一个校验函数正面冲突；照这边的写法合，协作栏那 13 类的采纳全都会被拒。design §5 写的是「撤回按协作栏 adopted application 机制」，§1 写的是「AI 工具不另造状态机」。
- **怎么验：**
  - 协作栏合进 main 之后，把 `writing_rule_add` 作为一类加进协作栏的 `_APPLICATION_KINDS` 和撤回判定，删掉这边自己的撤回路由和校验；
  - 加测试：别的类的 application 照协作栏的规则收。
  - 先后请 CONTROL 定。

#### 2. 建守则的接口收不下提议预铸的 `ruleId`，也记不下来源；采纳时记下的 application 指向一条不存在的守则

- **位置：**
  - `agent_tools.py:882` 的 `propose_writing_rule` 预铸了 `ruleId`；
  - `app.py:251` 的 `WritingRuleCreate` 只有 `text`，`StrictRequest` 不收多余字段；
  - `writing_rules.py:18` 的 `create_writing_rule` 自己铸 uuid，`source_change_item_id` 永远写成 NULL。
- **探针：**
  - 带上 `ruleId` 去 `POST` → 422 `extra_forbidden`；
  - 不带 → 建出来的 id 和提议的 `ruleId` 不同；
  - 采纳时 application 里的 `ruleId` 还是提议的那个，作品里没有这条守则。
- **后果：** T10 按 application 的 `ruleId` 去撤回，找不到守则。design 要求的「后端预铸 id、前端不重铸」、`source_change_item_id`、「提议卡显示来源轮次」，现在都做不到。
- **怎么验：**
  - 建守则的接口收可选的 `id` 和 `sourceChangeItemId`，id 撞了回 409；
  - 加测试：用提议的 `ruleId` 建，`load_work` 里 id 相同，`sourceChangeItemId` 就是那条提议。

#### 3. 撤回把 application 清空了

- **位置：** 撤回路由调 `update_status(…, "reverted")` 时不带 application（`app.py:1015` 起），`change_set.py:308` 无条件把 `application_json` 写成 NULL。
- **探针：** 采纳时 application 是 `{kind, ruleId, text}`；撤回之后，回包里和再 GET 都是 null。
- **后果：** 撤回之后就查不到当时写进作品的是什么，再撤、复原、审计都没有依据。协作栏那一套撤回之后 application 照旧留着，另记 `reverted_at`。
- **怎么验：** 改状态时不带 application 就保留原值；加测试：撤回之后 application 不变。

#### 4. 状态路由能把任何一条直接改成 `reverted`，绕过撤回路由的检查；撤回路由自己的「只撤已采纳」也没人守

- **位置：** `ChangeStatus` 加了 `reverted`，`PATCH /change-items/{id}/status` 照收；撤回路由的 `not_adopted` 在 `app.py:1024`。
- **探针：** 一条还在 pending 的守则提议，`PATCH status=reverted` 回 200，状态变成 `reverted`。
- **变异：** w7（拆掉「不是已采纳就 409」）门槛、整套全绿；w8（拆掉「没有 application 就 409」）同样全绿。
- **怎么验：**
  - 改状态的路由不收 `reverted`，只能走撤回路由；
  - 加测试：撤回一条 pending 的回 409，`PATCH reverted` 被拒；
  - w7 必须红。

#### 5. application 不跟提议目标核对

- **位置：** `change_set.py:298` 起，只查键齐不齐、`text` 是不是空的。
- **探针：** 一条目标是「少写心理独白」的提议，采纳时 application 填 `ruleId`「别的id」、`text`「完全不同的一句」，回 200，原样记下。
- **后果：** 写进作品的和提议的不是一回事；撤回时照 application 去逆写，会动错一条。
- **怎么验：** `writing_rule_add` 的 application 必须和 target 的 `ruleId`、`text` 一致，`text` 按同样的规整方式比；加测试。

#### 6. `read_writing_rules` 取错字段名：来源和版本在真包上永远是空的

- **位置：** `agent_tools.py:729` 读的是 `source_change_item_id`、`updated_at`，`load_work` 给的是 `sourceChangeItemId`、`updatedAt`（`storage.py:838`）。
- **探针：** 真包上建一条守则再读，`source` 是 null，`updated_at` 是 null，`version` 是空串（连 null 都不是）。
- **为什么测试没发现：** `test_agent_tools.py` 那三条喂的都是按下划线写法手写的字典。
- **怎么验：** 改读驼峰写法的键；测试改用 `load_work` 读出来的作品。

#### 7. 后端读守则那条路、以及「跨对话读得到」，都没有测试守

- **变异 w1：** `read_writing_rules_tool` 改成读一份空作品，也就是这一轮什么守则都看不到。相关 8 份测试、整套后端全绿。
- **现有的测试守不住：**
  - `test_read_writing_rules_is_not_thread_scoped` 是把两个 thread id 当作 `at` 传给纯函数，根本没碰 thread；
  - 登记工具的那张表只核工具名。
- **探针：** 行为是对的，thread-A、thread-B 都读到同一条。
- **怎么验：**
  - 用真包：一条对话里提议并采纳一条守则（或者经接口建一条），换另一条对话的 `AgentDeps` 调 `read_writing_rules_tool`，要读得到；
  - w1 必须红。

#### 8. `check_draft` 的称谓检查：这本书的对白一句都认不出，常见写法也漏，没对任何人说话也报

- **位置：** `agent_tools.py:710` 的正则，只认「某人 道 / 说 / 叫 [：] “……”」这一种写法。
- **探针：**
  - 对白取自仓库里的样书 `frontend/src/fixture.ts`，这本书用直角引号「」；
  - 另加一张「伍长」卡和两条称谓：伍长 → 沈砚「大人」、沈砚 → 伍长「伍长」；
  - 章是 c3，此刻 t3。

| 草稿 | 该报 | 实际 |
| --- | --- | --- |
| 「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光……」（样书原文） | 不报 | 不报（没认出说话人） |
| 「报。」沈砚把信收进袖里，「先报火班，再报我。」（样书原文） | 不报 | 不报（没认出） |
| 原文 1 换成弯引号 | 不报 | 不报（没认出） |
| 原文 1 叫错：「沈砚。」值夜的伍长…… | **报** | **不报** |
| 伍长说：“大人，南市方向有火光。” | 不报 | 不报 |
| 伍长说：“沈砚，南市方向有火光。” | 报 | 报 |
| 雨停了，伍长说：“沈砚，……” | 报 | 报 |
| 伍长低声说：“沈砚，……” | **报** | **不报**（说话人被认成「伍长低声」） |
| 伍长说道：“沈砚，……” | **报** | **不报** |
| 伍长问：“沈砚，要不要报？” | **报** | **不报** |
| 沈砚说：“今天雨真大。”（没对任何人说） | **不报** | **报**「称谓应为『伍长』」 |

- **后果：**
  - B1 的「叫错称呼报出来」在作者的书上等于不存在；
  - 反过来，沈砚每开口一次都会被报「称谓应为『伍长』」，AI 会被逼着往每句话里塞称呼。
- **怎么验：**
  - 至少认直角引号「」；
  - 只有引号里提到了某个被称呼的人（他的标题、别名、或者称谓表里的任何一种称呼）才去比对称谓，谁都没提就不报；
  - 说话人的认法放宽到「说 / 道 / 问」之前最近的那一个卡名；
  - 加测试：样书原文两句、「沈砚自言自语」不报、「伍长低声说：“沈砚…”」要报。

#### 9. `check_draft` 找不到章时回一份空清单，像是查过了、没问题

- **位置：** `agent_tools.py:692`。
- **探针：** `chapter_id` 写错，回 `{"issues": [], "chapter_id": "no-such-chapter", "at": null}`。
- **为什么：** design §3 写的是「不成功不伪造空命中」。
- **怎么验：** 返回 `found: false` 和原因；加测试。

#### 10.（次要）空白守则也能提议

- **位置：** `agent_tools.py:882`。
- **探针：** 用 `"   "` 去提议，照样收下，`target.text` 是空串。基线之后的 `b99b1dc` 在采纳时拒绝空白，但提议这一头还是收。
- **怎么验：** 提议时就拒绝空白，回 `ok: false` 和原因。

#### 11.（次要）不传 `at` 时「章的钉点优先于此刻」没人守

- **位置：** `check_draft` 开头取 `effective_at` 的那一句（`agent_tools.py:688` 起）。
- **变异 w12：** 把两者对调，全绿。`test_default_at_uses_chapter_pin_or_now_and_is_read_only` 里，此刻和 c1 的钉点都是 t1。
- **后果：** 给钉在 t1 的一章写新文，而此刻在 t5 时，会按 t5 去查，把 t1 时还在的人报成已经退场，或者反过来。
- **怎么验：**
  - 测试里让此刻和章的钉点不同，例如 now=t2、c1 钉在 t1，断言按 t1 查；
  - w12 必须红。

### 其余核对（不计入问题）

- **同一段话的守则提议分组：** 同一条对话里，同样一段话的两次提议归同一组（`change_set.py:212`）。w16（不按正文分组）红：`test_identical_writing_rule_text_shares_variant_group`。
- **此刻判断：** `check_draft` 对「此刻还没登场」判得对。探针里程录事到 t3 才出现：在 c1（t1）里提到会报 `not_yet_present`，同一句放在 c3（t3）里不报。
- **读守则不看 `at`：** 和「全书一份、不分时间」一致。

## 隔离核对（T3、T4 都要求核 HOME / config / work）

- **整套后端：** 在 `HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 都指向空的临时目录的情况下跑，跑完这几个目录里一个文件都没有（`awtb-base.log` 里 leftover 为空）。39 个变异那一轮同样（`awtb-mut.log` 末行 leftover 为空）。
- **新测试：** 都用 `tmp_path` / `seeded`，建的包都在 pytest 的临时目录里。
- **探针：** 只写了它自己在 `works/` 下建的那个包（`collab.sqlite3`、`history/`、`work.sqlite3`），`home`、`config`、`xdg` 下一个文件都没有。
- **新增后端代码：** `b233764..b4acc43` 新增的后端代码（7 个文件，+286 行）里，没有一处读写 `Path.home`、`expanduser`、环境变量、settings、`XDG` 或 `.config`。
- **结论：** 通过。

## 原始输出

在前端 agent 会话临时目录 `…/scratchpad/`：

- `awtb-base.sh`、`awtb-base.log`，以及 `awtb-t3.log`（门槛照写跑的 exit 4）、`awtb-full.log`、`awtb-verify.log`、`awtb-fe-test.log`、`awtb-fe-build.log`；
- `awtb-mut.py`、`awtb-mut.log`，以及 `awtb-mut-<名>-{gate,storage,full}.log`：三块共 39 个变异；
- `awtb-probe.py` → `awtb-probe.log`：T3 与 T4 探针（别名与称谓的往返、守则读取、提议 → 采纳 → 撤回、状态绕过、`check_draft` 对白），以及 T1 / T2 的 G、H。
