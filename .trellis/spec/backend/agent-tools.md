# Agent tool contracts

本页记录会影响 `backend/agent.py`、`backend/agent_tools.py`、`backend/change_set.py` 和协作轮次持久化的约定。新增或修改 agent tool 时，先核对这里的边界，再用真实失败测试证明守卫有效。

## 改正文提议：提交时验证地址，不要把错误留给采纳

### 我应该问什么

如果模型按段号提交正文改动，提交当下是否会把段号、范围和 `head` 对回作品当前正文？会不会把越界范围截到最后一段？

### 约定

会。`propose_text_change` 在提交时使用专门的 `_addressable_paragraphs`：段号是 1-based，插入允许 `after_paragraph=0`，替换/删除范围必须在当前段数内且不能倒置，非空 `head` 必须匹配目标段开头；不匹配或越界返回 `invalid_target`，不写入 change item。越界必须拒绝，不能截断后继续记清单。返回的消息应让模型照做——例如“先重读这一章”，而不是让采纳阶段再猜一次。

这道闸必须在提交时存在：作者看到的清单必须对应模型当时读到的正文；如果把校验推迟到采纳，清单会先保存一个已经失去地址含义的提议，作者还会看到一个看似可采纳但实际无法定位的条目。拆章、拆节拍早已有同样的“提交时验证唯一锚点/结构条件”模式，正文段号不能成为例外。

### 证据

- 实现：`backend/agent_tools.py:1317` 的 `propose_text_change`，以及其段落地址校验分支。
- 正向与存储：`backend/tests/test_change_set.py:test_text_proposal_accepts_paragraph_addresses_and_stores_target`、`test_insert_after_final_paragraph_is_valid`。
- 负向：`backend/tests/test_change_set.py:test_text_proposal_rejects_stale_or_out_of_range_paragraph_address_without_append`、`test_text_proposal_rejects_reverse_range_without_append`、`test_text_proposal_rejects_replace_range_out_of_bounds_without_append`。
- 合同样例：`contracts/manuscript-paragraph-cases.json`，由后端段落地址测试消费；不要另造一套段号口径。

## 两种分段器：搜索切块和定位地址不能混用

### 我应该问什么

为什么不能直接改现有 `_paragraphs` 来满足正文定位？

### 约定

`_paragraphs` 是搜索/向量索引的切块器：按现有搜索契约处理空行分段。`_addressable_paragraphs` 是正文定位器：按前端段号合同处理单回车段落。两者是有意分开的职责，不得为了一个工具把搜索和索引的切块行为改掉。

两边必须以同一份跨层合同校准：`contracts/manuscript-paragraph-cases.json`。修改任一实现时，先跑合同用例，再检查搜索和向量索引的既有测试；不能用“看起来都是段落”的直觉替换其中一个 helper。

### 证据

- 定位实现与调用：`backend/agent_tools.py` 的 `_addressable_paragraphs` 及 `propose_text_change` 段落分支。
- 搜索/索引实现：`backend/agent_tools.py` 的既有 `_paragraphs` 使用点及搜索、向量索引测试。
- 跨层合同：`contracts/manuscript-paragraph-cases.json`。
- 防止两者漂移：`backend/tests/test_change_set.py` 中消费该合同的段落地址测试。

## 提议作废：同组和血缘是两条不同的轴

### 我应该问什么

新提议应通过 `variant_group` 还是 `derived_from_item_id` 作废旧提议？

### 约定

先区分语义：

1. 同一目标/同一族的替代版本，用 `variant_group`；
2. 作者明确从某一条提议继续推导的新版本，用 `derived_from_item_id` 链；
3. 采纳时两条关系都要按各自契约处理，不能把其中一条伪装成另一条。

当前 29 个 change kind 中，28 类靠同组归并；`writing.rule.add` 依赖血缘语义。不要为了让守则复用通用 `_group` 而改 `_group`：同一根脉络里可能有两条互不相干的守则建议，它们文本不同、理由不同，却不应仅因为共享线程/工具路径而互相作废。守则的血缘关系才表达“这一条是从那一条继续改写”，而不是“所有同类提议都是同一替代组”。

### 证据

- 分组与守则特殊处理：`backend/change_set.py:218-249`、`backend/change_set.py:294-330`。
- 血缘 contextvar：`backend/change_set.py:261-267`。
- 全量分类闭集与 29 类断言：`backend/tests/test_variant_lineages.py:test_lineage_contract_exactly_matches_frontend_change_kinds`。
- 每类同组/血缘行为：`backend/tests/test_variant_lineages.py:test_derived_versions_have_accounted_group_and_superseding_behavior`、`test_writing_rule_lineage_supersedes_parent_when_child_is_adopted`。
- 分类合同：`contracts/change-item-lineage.json`（若变更分类，必须同步该合同和测试）。

## 流式响应：上下文变量必须包住 body iterator

### 我应该问什么

为什么 `derived_from_item` 不能只包住 `AGUIAdapter.dispatch_request` 的调用？

### 约定

提议是在回答流中生成的；工具调用可能发生在 adapter 返回的 `body_iterator` 被消费时。`derived_from_item` 必须同时包住 dispatch 和流式 iterator 的消费，否则 contextvar 在真正执行工具时已退出，整轮新提议会丢掉 `derived_from_item_id`。

### 证据

- 实现：`backend/agent.py:861-943`；尤其 `with derived_from_item(...)` 包住 dispatch，以及 `backend/agent.py:929-942` 的 `scoped_body`。
- 流式血缘测试：`backend/tests/test_agent.py:test_dispatch_propagates_derived_from_item_to_streamed_tool_call`（若测试名在当前分支变化，以 `body_iterator` 与 `derivedFromItemId` 断言为准）。
- 数据落点：`backend/change_set.py:323-329` 从 contextvar 写入 `derived_from_item_id`。

## 轮次持久化：正常收尾和断线只能存一次

### 我应该问什么

为什么断线也要保存？为什么不能在 `on_complete` 和 `body_iterator.finally` 各保存一次？

### 约定

`on_complete` 覆盖正常完成；`body_iterator` 的 `finally` 覆盖客户端断线/提前关闭。两条路径都必须保留带工具调用的轮次，不能因为客户端断线就丢掉已经发生的提议。`finally` 兜底必须带去重守卫（当前是 `round_saved`）：正常完成已经保存后，流结束再进入 `finally` 时不能重复插入同一个 `round_id`。轮次 id 是主键，省掉去重会让每一个正常回答的收尾抛重复主键异常。

### 证据

- 实现：`backend/agent.py:846-943`，`persist_round`/`round_saved`/`on_complete`/`scoped_body`。
- 断线仍保存：`backend/tests/test_agent.py:test_cancelled_stream_persists_tool_call_round`。
- 无提议的断线不保存空轮：`backend/tests/test_agent.py:test_cancelled_stream_without_proposal_does_not_persist_empty_round`。
- 正常完成只保存一次：`backend/tests/test_agent.py:test_completed_stream_persists_one_round_only`。

## 提示词：文字存在和行为守卫要分开

### 我应该问什么

改了系统提示的一句话，应该只测字符串；如果要证明模型不会因字数拒绝提议，应该测什么？

### 约定

提示词中的每条产品约定都要有参数化的存在性测试，沿用 `test_agent_system_prompt_pins_*` 的写法；测试应固定可核对的完整句子，而不是只搜几个宽泛关键词。提示词文字在不在与后端行为是否强制，是两件事。

例如“不要因为字数拒绝提议”：后端行为是**不增加硬字数校验**，这不能由字符串存在性断言代替；提示词行为则是模型被告知不要自行按字数退缩，需由 `backend/tests/test_agent.py:test_agent_system_prompt_pins_safe_proposal_guidance` 钉住。新增提示时同时检查相应工具/服务行为测试，不能把文案测试当成行为证明。

### 证据

- 参数化提示测试：`backend/tests/test_agent.py:test_agent_system_prompt_pins_directions_first_guidance`、`test_agent_system_prompt_pins_safe_proposal_guidance`、`test_agent_system_prompt_pins_serialized_rhythm_and_foreshadowing_guidance`。
- 行为与提议守卫：`backend/tests/test_change_set.py` 的正文段落地址/范围拒绝测试，以及 `backend/tests/test_agent.py` 的工具行为测试。

## 只读统计作者作品：不要让观测改变活书

### 我应该问什么

要统计作者真实作品里的 `tool_call`，能不能直接用应用连接器或打开库后顺手初始化？统计结果要如何复现？

### 约定

不能。`./data` 下的作品包是活书；统计必须用 SQLite URI `mode=ro` 打开 `collab.sqlite3`，只执行只读查询，不调用会建目录、建表或迁移的应用连接器，不写 `data/`。报告必须记录：作品包路径、表名（`tool_call`）、统计时间、总行数/分组结果，以及统计时的数据库校验和（至少 SHA-256）。如果库不存在或读不到，写“数不到”，不能用 0 或猜测替代。

### 证据

- 统计样本与时间：`.trellis/tasks/09-18-ai-tools-rework/research/t7-tool-inventory.md` 的统计口径段；其中记录了 `./data/巡夜录.navelstar/collab.sqlite3`、`tool_call`、`2026-09-18 21:52:28 +0800` 与 SHA-256。
- 只读数据库边界：`backend/collab.py` 的连接/初始化实现（不要用于活书观测）。

## 新增工具：后端注册、中文名和摘要句必须一起落地

### 我应该问什么

把新工具注册进后端并更新 `contracts/agent-tools.json` 后，是否已经算完成？

### 约定

不算。工具合同是跨层入口：新增、改名或删除工具时，必须同时完成三件事：

1. 后端注册与 `contracts/agent-tools.json` 的工具名、参数合同一致；
2. 前端 `TOOL_NAMES_IN_CHINESE` 有唯一、纯中文的显示名；
3. 前端 `toolSummary` 能生成摘要句；如果确实不应有摘要，必须显式写入带理由的豁免，并处理豁免后参数可能逃出管辖的问题。

三样齐全、对应守卫全绿，才算工具落地完成。只更新后端合同会让作者在协作记录里看到英文工具名或空摘要；后端测试自身看不见这类跨层缺口。

### 证据

- 后端合同闭集：`backend/tests/test_agent.py:test_agent_tools_contract_names_and_params_match_registration`。
- 中文名守卫：`frontend/src/agent/toolNames.test.ts` 的“合同里的每一个工具都查得到中文名”。
- 摘要守卫：`frontend/src/agent/toolSummary.test.ts` 的“乙 · 合同里的每个工具，要么出得来句子，要么在「故意不出句子」名单上”。
- 豁免绊线：同文件的“绊线 · 「故意不出句子」名单空着”。新增豁免不能只删这条测试。

## 修改前检查表

- 新增、改名或删除工具时，同步后端合同、前端中文名和前端摘要句。
- 段号、范围、`head` 在提交时核对；拒绝越界和陈旧地址，不截断。
- 不把搜索 `_paragraphs` 与定位 `_addressable_paragraphs` 混成一个 helper。
- 变体替代和作者明确续写分别使用 `variant_group` 与 `derived_from_item_id`。
- 流式工具调用必须在 contextvar 生效期间消费 `body_iterator`。
- 轮次正常完成和断线都持久化；用 round id/`round_saved` 去重。
- 提示词句子用参数化存在性测试，行为约定另有行为测试。
- 统计作者作品时使用 SQLite `mode=ro`，记录路径、时间、表、计数和校验和。
