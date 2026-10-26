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

## ~~两种分段器：搜索切块和定位地址不能混用~~ 一种分段：搜索、索引、定位都按可寻址段落（2026-10-26）

### 我应该问什么

~~为什么不能直接改现有 `_paragraphs` 来满足正文定位？~~ 搜索命中、索引块报给模型的段号，和 `read_chapter`、`propose_text_change` 是不是同一套？一条命中会不会带回整章？

### 约定

~~`_paragraphs` 是搜索/向量索引的切块器：按现有搜索契约处理空行分段。`_addressable_paragraphs` 是正文定位器：按前端段号合同处理单回车段落。两者是有意分开的职责，不得为了一个工具把搜索和索引的切块行为改掉。~~
作者 10-26 定了调研里的第 0 步（`docs/调研-分层索引替换上下文检索-20261025.md` 第三节），`_paragraphs` 拿掉了：作者的书段与段之间大多只有一个换行，按空行切一章就是一块，关键词每命中一处带回整章（默认 8 条一次可能 4 万字），语义索引一章一个向量，文风样例也是整章。现在只有 `_addressable_paragraphs` 一种分段：

- 关键词搜索（`search_text`）：一段含这个词算一条，同一章几段各一条；回命中那一段（`paragraph`，原样）和前后各一段（`before` / `after`，`_search_window`：三段合起来超过 600 字截前后两段，留挨着命中那一头，截掉处写「…」）。
  - 10-26 第 2c 步（作者定删掉嵌入模型）：~~每次在 Python 里逐段 `keyword in paragraph`~~，走 `backend/fulltext_index.py` 的全文索引（`derived/fulltext.sqlite3`，FTS5 `trigram case_sensitive 1`，一段一行、段号 1 起）。
    - 空格（半角、全角）隔开几个词 = 同一段里都要有。三个字以上的词当短语 MATCH、按 bm25 排（同分按书序）；不到三个字的词逐段 `instr` 比字面（不用 LIKE：LIKE 不分 ASCII 大小写、`%` `_` 要转义），按书序。每个词都再 `instr` 核一遍，答案集合和逐段子串一致。
    - **随用随补**：搜之前按每章正文 sha256 补索引（变了的章按 rowid 区间删掉重写，`rowid = slot << 20 | 段号`），补和查在同一个 `BEGIN IMMEDIATE` 事务里；补成的是这一次搜的那一份（作品叠上这一轮没采纳的提议，`_merged_work`）。还原历史不删它（`history._clear_derived` 留 `fulltext_index.KEPT_ON_RESTORE`）。
    - FTS5 / trigram 用不了：退回逐段子串（`_substring_matches`），回包 `mode` 是 `substring`、`fallback_reason` 说为什么；正常是 `fulltext`。回包另有 `order`（`relevance` / `book`）、`terms`。
    - 判据：`backend/tests/test_fulltext_search.py`（各长度的词和独立写的逐段子串逐条比、多词同段、改一章只补那一章、还原不删、退路、段号拿 `read_chapter` 逐字核）。
- ~~语义索引：`_paragraph_blocks` 把连续几段合成不超过约 400 字的一块、不切开一段（一段本身更长就单独一块），块存 `paragraph_start` / `paragraph_end`。不按单段切：一章 150–230 段，一本八九万个向量，纯 Python 余弦一次查询要十几秒。`index_meta.chunk_version` 记切法（现在是 2，没有这一格的是 1）；版本不对的索引 `mismatch`、要重建（同换了模型那一档），**不当过期照用**——旧块没有段号。~~
  - **10-26 作者定删掉嵌入模型**（第 2f 步，单子 order-fe-step2f-remove-embeddings；`docs/调研-分层索引替换上下文检索-20261025.md` 第八节）：`backend/vector_index.py`、`backend/semantic_search.py`、`_paragraph_blocks` 整个删了，`GET /search/semantic`、`GET /search/index`、`POST /search/index/rebuild`、`PUT /settings/embedding` 四条接口没了（404），`search_manuscript` 只剩 `mode: keyword`（缺省就是它；为了老历史里带着 `mode` 的调用照样过参数校验，这一格留着，传别的回 `invalid_target` 说为什么）。作者四本书、朋友那份数据一本都没建过语义索引、没配嵌入模型（CONTROL 核过）。
  - 老书照常打开：书里 `settings.json` 的 `embedding` 那一格、`derived/index.sqlite3` **不读、不报错、不删**（`settings.write_agent` 照样把 `embedding` 原样写回）。判据：`backend/tests/test_no_embeddings.py`。
- 每条命中都带 `paragraph_no`（1 起，同 `propose_text_change` 和回复里的段落链接）和 `read_from` / `read_to`（`read_chapter` 的 0 起左闭右开，原样填进去就读到这一条）。两种口径都写在工具说明里。
- 卡、纲、节点、资料那几格的切法不动，只有章正文这样切。

`_addressable_paragraphs` 以跨层合同校准：`contracts/manuscript-paragraph-cases.json`。

**给模型看的段号只有一套：可寻址段落。** `read_chapter` 按 `_addressable_paragraphs` 出段落（`paragraphs[i]` 是第 `paragraph_start+i+1` 段，和 `propose_text_change` 的段号同一套）；~~语义命中（`search_manuscript` 的 semantic；`find_style_examples` 第 2e 步起不走语义索引，见下）仍按索引块找，回给模型的 `paragraph_start/end` 用 `_search_chunk_spans` 换算成可寻址段落的半开区间，按索引里存的区间认（`_block_paragraphs`：先核那几段原文还在不在原处；索引过期、作者改过时找一模一样的连续几段、挑离原位置最近的一处，找不到标 `position: changed`、段号三格是 null）~~——语义那一档 10-26 作者定删（第 2f 步）。作者的书单换行分段、没有空行：`read_chapter` 曾借用搜索切块，300 章里有 200 章回 `total: 1`，模型读到的“第 1 段”是整章，按段号改却要数单换行（2026-09-24）。

- 判据：`backend/tests/test_read_chapter_paragraph_numbering.py`——单换行 / 空行 / 混合三种正文，读到的第 k 段拿去 `replace_range` 必须通过 head 校验；~~语义命中的区间读回来正好是那一块；`_paragraph_blocks` 在小字母表上穷举，块与可寻址段落首尾相接、不重不漏、不超上限（单段超长除外）~~（10-26 作者定删，第 2f 步）。
- 判据：`backend/tests/test_search_paragraph_windows.py`（一章 120 段的夹具书：命中是窗口不是整章、`paragraph_no` 拿 `read_from` / `read_to` 真读一遍逐字对上、截短规则）；~~`backend/tests/test_vector_index.py` 的旧格式索引那一条（→ `mismatch`、要重建）；`backend/tests/test_semantic_search.py` 的真索引那一条（块读回来逐字一样、同一章两块各一条）~~（两个文件 10-26 作者定删，第 2f 步）。
- ~~关键词搜索的命中和索引切块照旧是空行块（单换行分段的书里一块就是整章）。~~ 10-26 起不是了，见上。

- `find_style_examples`（10-26 第 2e 步，作者定删掉嵌入模型）：~~按意思找~~，`backend/style_examples.py`——人物（`name` / `viewpoint_card_id`）经名字索引认人、拿全部叫法和出现的段（名字表里没有就按字面找），`dialogue` 是带「」『』“” 且叫法在同一段或上一段的段，`narration` 是叫法出现、不带引号的段；关键词走 `fulltext_index`，和人物一起给时取同一段或前后一段之内的。同一章最多 `MAX_PER_CHAPTER`（1）条，一章里先挑叫法就在那一段里的，章按书序从后往前；每条一块（命中段加上下文，≤ `BLOCK_CHARS` 400 字、不切开一段），段号、`read_from` / `read_to` 同 `read_chapter`。不 import `semantic_search`。判据：`backend/tests/test_style_examples.py`。

### 证据

- 定位实现与调用：`backend/agent_tools.py` 的 `_addressable_paragraphs` 及 `propose_text_change` 段落分支。
- 搜索/索引实现：`backend/agent_tools.py` 的 `search_text`、`_substring_matches`、`_search_window`；`backend/fulltext_index.py`。~~`_paragraph_blocks`；`backend/vector_index.py` 的 `CHUNK_VERSION`；`backend/agent.py` 的 `_block_paragraphs`、`_chapter_block_hits`~~（10-26 作者定删，第 2f 步）。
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

当前 32 个 change kind 中（`card.add` 另算，见合同的 unconstructable），30 类靠同组归并；`writing.rule.add` 依赖血缘语义。不要为了让守则复用通用 `_group` 而改 `_group`：同一根脉络里可能有两条互不相干的守则建议，它们文本不同、理由不同，却不应仅因为共享线程/工具路径而互相作废。守则的血缘关系才表达“这一条是从那一条继续改写”，而不是“所有同类提议都是同一替代组”。

### 证据

- 分组与守则特殊处理：`backend/change_set.py:218-249`、`backend/change_set.py:294-330`。
- 血缘 contextvar：`backend/change_set.py:261-267`。
- 全量分类闭集与 32 类断言：`backend/tests/test_variant_lineages.py:test_lineage_contract_exactly_matches_frontend_change_kinds`。
- 每类同组/血缘行为：`backend/tests/test_variant_lineages.py:test_derived_versions_have_accounted_group_and_superseding_behavior`、`test_writing_rule_lineage_supersedes_parent_when_child_is_adopted`。
- 分类合同：`contracts/change-item-lineage.json`（若变更分类，必须同步该合同和测试）。

## 流式响应：上下文变量必须包住 body iterator

### 我应该问什么

为什么 `derived_from_item` 不能只包住 `AGUIAdapter.dispatch_request` 的调用？

### 约定

提议是在回答流中生成的；工具调用可能发生在 adapter 返回的 `body_iterator` 被消费时。`derived_from_item` 必须同时包住 dispatch 和流式 iterator 的消费，否则 contextvar 在真正执行工具时已退出，整轮新提议会丢掉 `derived_from_item_id`。

### 证据

- 实现：`backend/agent.py:861-943`；尤其 `with derived_from_item(...)` 包住 dispatch，以及 `backend/agent.py:929-942` 的 `scoped_body`。
- 流式血缘测试：`backend/tests/test_agent.py:test_dispatch_derived_from_marks_every_new_item_and_all_reads`（以 `body_iterator` 消费后所有新条目的 `derivedFromItemId` 断言为准）。
- 数据落点：`backend/change_set.py:323-329` 从 contextvar 写入 `derived_from_item_id`。

## 轮次持久化：正常收尾和断线只能存一次

### 我应该问什么

为什么断线也要保存？为什么不能在 `on_complete` 和 `body_iterator.finally` 各保存一次？

### 约定

`on_complete` 覆盖正常完成；`body_iterator` 的 `finally` 覆盖客户端断线/提前关闭。两条路径都必须保留带工具调用的轮次，不能因为客户端断线就丢掉已经发生的提议。`finally` 兜底必须带去重守卫（当前是 `round_saved`）：正常完成已经保存后，流结束再进入 `finally` 时不能重复插入同一个 `round_id`。轮次 id 是主键，省掉去重会让每一个正常回答的收尾抛重复主键异常。

### 证据

- 实现：`backend/agent.py:846-943`，`persist_round`/`round_saved`/`on_complete`/`scoped_body`。
- 断线仍保存：`backend/tests/test_agent.py:test_cancelled_stream_persists_round_with_already_created_proposal`。
- 无提议的断线不保存空轮：`backend/tests/test_agent.py:test_cancelled_stream_without_proposal_does_not_persist_empty_round`。
- 正常完成只保存一次：`backend/tests/test_agent.py:test_completed_stream_persists_one_round_only`。

## 提示词：文字存在和行为守卫要分开

### 我应该问什么

改了系统提示的一句话，应该只测字符串；如果要证明模型不会因字数拒绝提议，应该测什么？

### 约定

提示词中的每条产品约定都要有参数化的存在性测试，沿用 `test_agent_system_prompt_pins_*` 的写法；测试应固定可核对的完整句子，而不是只搜几个宽泛关键词。提示词文字在不在与后端行为是否强制，是两件事。

例如“不要因为字数拒绝提议”：后端行为是**不增加硬字数校验**，这不能由字符串存在性断言代替；提示词行为则是模型被告知不要自行按字数退缩，需由 `backend/tests/test_agent.py:test_agent_system_prompt_pins_safe_proposal_guidance` 钉住。新增提示时同时检查相应工具/服务行为测试，不能把文案测试当成行为证明。

系统提示分两段：第一段 `SYSTEM_OVERVIEW` 是大局观（这个助手做什么；卷 / 章 / 节拍，故事线 / 计划节点，时间轴 / 此刻，设定卡 / 参考资料 / 写作守则，各一句「常见长什么样、怎么用」；几种常见做法），不超过 1500 字、不抄工具说明；第二段是行为规矩。总览里提到的做法只能用这一版真有的工具。

### 证据

- 总览：`backend/tests/test_system_prompt_overview.py`，每个概念钉整句解释（不是关键词），外加位置、长度、提到的工具都真实存在。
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

## 工具族边界：主动作合并，拆 / 合另立入口

### 我应该问什么

这次改工具时，是在已有工具族里加一个 `action`，还是又造了一个平行工具？拆分 / 合并为什么没有继续塞进主工具？

### 约定

作者确认过的模型侧形态是：同一对象族的常规动作由一个工具按 `action` 分派；拆分 / 合并单独成一个结构工具。拆 / 合要验证唯一原文锚点、相邻关系和保留哪一项；若并入主工具，签名会充满“只有某个 action 才能填”的互斥参数。当前签名唯一真相是 `contracts/agent-tools.json`，本页不复制参数表。

这条边界只约束模型工具层。底层纯实现 helper 可以按职责拆分，但不得再留下一个未注册、仍可被测试直接调用的旧 author-facing wrapper。

### 判据在哪；拆了会红在哪

- 注册闭集与旧名消失：`backend/tests/test_agent.py:test_t7_r2_registers_merged_tools_and_removes_old_names`。
- 每个注册名必须记录同一个工具名：`backend/tests/test_agent.py:test_every_registered_tool_name_matches_the_name_it_records`。
- 模型 schema 与合同参数一致：`backend/tests/test_agent.py:test_agent_tool_parameter_contract_comes_from_model_schema`。
- 把旧工具重新注册、让注册名和 `AgentDeps.call` 记录名分叉，或让合同参数漂移，会分别红在上述三条判据。

## 三层稳定边界：工具名可合并，kind 与正文 target 不跟着改

### 我应该问什么

这次是在改模型怎么调用，还是在改采纳 / 撤回 / live 所消费的数据合同？

### 约定

工具合并只发生在模型侧；change item 的 `kind` 一个都没有改。采纳、撤回和 live 按 `kind` 分派，不依赖模型工具名。正文工具也只改了输入参数，落库 target 仍使用原字段，如 `after_paragraph`、`replace_from`、`replace_to`、`delete_from`、`delete_to`、`head`。`frontend/src/changeList.ts` 与 `frontend/src/liveTarget.ts` 直接消费这些字段；若要改 target，必须把它当跨层合同变更并同步前端。

### 判据在哪；拆了会红在哪

- 合并工具仍产出原 kind：`backend/tests/test_e2e_fixture.py:test_t7_merged_tools_keep_their_registered_change_kinds`；全 32 类闭集由 `test_all_kinds_call_script_covers_all_change_list_kinds` 钉住。
- 正文 action 到旧 target 字段的映射：`backend/tests/test_agent.py:test_t7_text_change_action_preserves_legacy_target_fields`。
- 把 action 名写进 kind、把正文 `from_paragraph` 直接存成同名 target，或删掉旧 target 字段，会在这些判据红，而不是等前端渲染时才发现。

## 判据规矩一：测试必须打注册真路

### 我应该问什么

这条测试调用的是 `target.tool(...)` 真正注册的函数，还是一个名字相近但模型永远走不到的 wrapper / helper？

### 约定

同名双份不许留。行为测试必须经过注册入口；底层 helper 测试只能证明 helper 自身，不能代替模型真路。`read_chapter` 与第一批 `propose_*` 都曾因旧 wrapper 留在代码里，让有分量的测试全挂在死路上。

### 判据在哪；拆了会红在哪

- 注册名与实际记录名：`backend/tests/test_agent.py:test_every_registered_tool_name_matches_the_name_it_records`。
- 合并入口分支守卫：`backend/tests/test_agent.py:test_t7_merged_tools_reject_unknown_actions`、`test_t7_chapter_and_beat_merged_actions_keep_distinct_kinds`。
- 若把合并入口某分支接错，真路测试会红；若测试改回直接调用已删除的旧 wrapper，collection 会因符号不存在而红，不能靠生产兼容别名救绿。

## 判据规矩二：缺字段必须连可区分的 message 一起断

### 我应该问什么

这条失败能分辨“参数根本没给”和“参数给了，但 id 指向不存在的对象”吗？

### 约定

不能只断 `invalid_target` 或“不入清单”。缺 id / 缺必填字段与不存在对象常得到相同错误类别；判据必须同时断能区分原因的 message 片段。这样删掉上游 guard、让空 id 落到下游查询时，测试才会从“必须提供 id”变成“找不到对象”并可靠变红。

### 判据在哪；拆了会红在哪

- 第一批三族：`backend/tests/test_agent.py:test_t7_r1_missing_id_messages_are_distinguishable`。
- 章 / 节拍主工具：`backend/tests/test_agent.py:test_t7_r3_missing_id_messages_are_distinguishable`。
- 拆 / 合必填字段：`backend/tests/test_agent.py:test_t7_r3_structure_required_messages`。
- 未知 action 的分族 message：`backend/tests/test_agent.py:test_t7_merged_tools_reject_unknown_actions`。
- 把缺 id guard 改成空字符串继续执行，会在对应参数化 case 的 message 断言红；只断错误类别则可能恒绿。

## 判据规矩三：合并新长出的分派层必须单独守

### 我应该问什么

**这次合并新长出了哪层逻辑？那层的判据在哪？**

### 约定

迁移旧工具测试只能证明旧能力没有丢，不能证明新组合 / 分派层正确。每个新增分派层都要有自己的正向闭集、负向白名单和默认值判据。`read_card` 的 `include` 是典型：旧 reader 测试条数完全保留时，摘掉 `versions` 分支或白名单校验仍曾出现 332 条一条不红。

### 判据在哪；拆了会红在哪

- 四种 section 各自返回、未请求 section 不串入：`backend/tests/test_agent.py:test_t7_read_card_returns_exactly_the_requested_section`。
- 非法 include 与可区分 message：`test_t7_read_card_rejects_unknown_include_with_message`。
- 缺省 include 等于 current：`test_t7_read_card_default_include_is_current_only`。
- appearances 的“卡存在但正文无命中”与“卡不存在”保持不同回包：`test_t7_read_card_appearances_distinguishes_no_hits_from_missing_card`。
- 摘掉 `versions` 分支会红在 `test_t7_read_card_returns_exactly_the_requested_section[versions]`；拆掉白名单会红在 `test_t7_read_card_rejects_unknown_include_with_message`。

## action 无效：报错里列全合法 action 和各自要填的参数

### 我应该问什么

模型给了一个不存在的 action，它能从这次回包里知道该怎么改，还是只能再猜一次？

### 约定

带 action 的 propose 工具（章、章结构、节拍、节拍结构、计划节点、时刻、卡片、资料卡、关系、正文）共用 `backend/agent.py` 的 `PROPOSE_ACTIONS` 一张表：action 无效时报「X action 无效：「…」不认识」，后面按「action（要填的参数）」逐段列全；同一张表经 `_lists_actions` 追加进工具说明（pydantic-ai 拿 docstring 当 description）。action 最先校验，排在「必须给 id」之类检查前面。`propose_chapter` 的 `text` / `outline` 只在 add 时用，其他 action 传非空值直接报错（空串当没传）。

不用 `Literal` 限定 action：pydantic 校验失败走 pydantic-ai 的重试，默认 1 次，第二次再错整轮回答中断，而且不记进 `tool_call` 表。

来历：2026-09-24 作者的书 round e559e028，模型为写章纲拿 propose_chapter 试了 edit / update / set_outline / edit_outline，每次只回「章 action 无效」。

### 判据在哪；拆了会红在哪

- `backend/tests/test_propose_action_errors.py`：测试里独立写一份合法表，逐工具给非法 action，解析「action（…）」段，action 集合必须相等、每个必填参数按整词出现在自己那段；注册后的工具说明同样逐个查；卡片先查 action；章的 text / outline 只在 add。

## 工具说明写给模型：每个参数一句话，选项列在 schema 里

每个工具的每个参数都用 `Annotated[..., Field(description=...)]` 写一句中文：这一格干什么、从哪取 id、不填是什么意思。几个 action 类参数（`action`、`search_manuscript.mode`、`read_card.include` 的每一项）在 schema 里挂 `enum`，action 的 enum 从 `PROPOSE_ACTIONS` 生成。工具说明与参数说明里不写给程序员的话（落库、旧字段、target、兼容……）。

**enum 只展示、不校验，不用 `Literal`**：pydantic 校验失败走 pydantic-ai 的工具重试，默认 1 次，连错两次整轮回答中断（`exceeded max retries count of 1`，2026-09-24 实测），而且那两次到不了工具，不记账、也看不到列全合法值的报错。非法值由工具自己照 `PROPOSE_ACTIONS` 报。

- 判据：`backend/tests/test_tool_schema_descriptions.py`——导出注册后的 schema，109+ 个参数说明全非空；带 action 的工具正好是那十个、enum 等于合法表；非法 action 仍能通过 schema 校验进到工具；说明里没有写给程序员的词。

## 叫「参考资料」，不叫「资料卡」

作者 2026-09-24：「资料卡 改名叫 参考资料，不要用卡字，以免造成误判」。模型看得到的字（系统提示、工具说明、报错、查不到时的回包）一律说「参考资料」：不随故事时间变化的写作参考；随时间变化的人物、地点、物件、势力和关系是设定卡。工具名 `read_material` / `propose_material` 与 kind `material.*` 是标识符，不改。上下文清单的分组名「关联资料」本来就不带「卡」，它和前端共用 `contracts/context-list-golden.json`，没动。

- 判据：`backend/tests/test_reference_material_wording.py`——口径是 `backend/*.py`（不含 tests/）的字符串字面量（tokenize 的 STRING，含 docstring、f-string），注释不算。

## 新 kind：章纲 / 卷纲、故事线、卷（2026-09-24，后端先写好，与前端一起落）

### 我应该问什么

作者要 AI 改章纲卷纲、搭故事线、分卷，模型用哪个工具？提议、采纳、撤回各记下什么？前端补哪几张表？

### 工具

- `propose_outline(scope, id, outline, rationale)`：`scope` 是 `chapter` / `volume`；`outline` 是整份新纲，整份替换；和现在一样时拒绝；给了另一种的 id 会直说「是卷不是章」。`read_chapter` 回包带这一章的 `outline`，`list_chapters` 回包带 `volumes`（全书每一卷，含空卷：id、卷名、几章、卷纲）。
- `propose_story_line(action, id, title, color, after_id, rationale)`：add / rename / move / remove。add 不给 color 就按 `STORY_LINE_COLORS` 以现有线的条数轮流取（第一个 `#5b8def` 是界面新建线的默认色）。**remove 只对下面一个计划节点都没有的线开放**，否则报「还挂着 N 个计划节点」。
- `propose_volume(action, id, title, outline, after_id, rationale)`：add / rename / move / remove。**remove 只对一章都没有的卷开放**，否则报「这一卷里还有 N 章，先用 propose_chapter 的 move 挪出去」。章移进 / 移出卷用 `propose_chapter` 的 move 带 `volume_id`。
- 后端新路由：`PATCH /volumes/{id}` `{title}`、`PUT /volumes/order` `{volumeIds}`、`DELETE /volumes/{id}`（卷里还有章时 422 `constraint_violated`）。`POST /volumes` 不收卷纲（前端 `contract.ts` 钉死了它的键集合），带卷纲的新增分两笔写。

### 提议记录（kind / target / payload / base）

| kind | target | payload | base（提议那一刻） |
|---|---|---|---|
| `chapter.outline` | `{chapter_id}` | `{outline}`（作者可改） | `{exists, chapter_id, outline}` |
| `volume.outline` | `{volume_id}` | `{outline}`（作者可改） | `{exists, volume_id, outline}` |
| `story_line.add` | `{after_id}` | `{id, title, color}` | `{siblings: [线 id…]}` |
| `story_line.rename` | `{id}` | `{title}` | `{exists, title}` |
| `story_line.move` | `{id}` | `{after_id}` | `{siblings: [线 id…]}` |
| `story_line.remove` | `{id}` | `{}` | `{exists, title, color, position}` |
| `volume.add` | `{afterId}` | `{volumeId, afterId, title, outline}` | `{siblings: [卷 id…]}` |
| `volume.rename` | `{volumeId}` | `{volumeId, title}` | `{exists, title}` |
| `volume.move` | `{volumeId}` | `{volumeId, afterId}` | `{siblings: [卷 id…]}` |
| `volume.remove` | `{volumeId}` | `{volumeId}` | `{exists, title, outline, position}` |

键名：故事线照 `plan.node.*` 用蛇形，卷照 `chapter.*` 用驼峰，章纲卷纲照原单用蛇形。同组：add 按标题归组（同名的两条互为替代），其余按 target 归组；全部进 `change-kind-lineages.json` 的 sameGroup。

### 采纳记录（application）与前端怎么写、怎么撤

| application kind | 键 | 采纳时前端写 | 撤回时前端写 |
|---|---|---|---|
| `chapterOutline` | `chapterId, before, after`（字符串） | `PUT /chapters/{id}/outline {text: after}` | 同一路由写回 `before` |
| `volumeOutline` | `volumeId, before, after` | `PUT /volumes/{id}/outline` | 同上 |
| `storyLineAdd` | `lineId, afterId, title, color` | `POST /story-lines {id, position, title, color}` | `DELETE /story-lines/{id}`——**线下已经挂了计划节点就判撤不回**（这条路由会连节点一起删） |
| `storyLineRename` | `lineId, before{title}, after{title}` | `PATCH /story-lines/{id} {title}` | 写回 `before.title` |
| `storyLineMove` | `lineId, before{siblings}, after{siblings}` | `PUT /story-lines/order {lineIds}` | 写回 `before.siblings`（线的集合变了就撤不回） |
| `storyLineRemove` | `lineId, title, color, position` | `DELETE /story-lines/{id}`——**采纳前线下有节点就判不能采纳** | `POST /story-lines` 照记录重建 |
| `volumeAdd` | `volumeId, afterId, title, outline` | `POST /volumes {id, position, title}`，卷纲不空再 `PUT /volumes/{id}/outline` | `DELETE /volumes/{id}`（卷里有章了就撤不回，路由也会 422） |
| `volumeRename` | `volumeId, before{title}, after{title}` | `PATCH /volumes/{id} {title}` | 写回 `before.title` |
| `volumeMove` | `volumeId, before{siblings}, after{siblings}` | `PUT /volumes/order {volumeIds}` | 写回 `before.siblings` |
| `volumeRemove` | `volumeId, title, outline, position` | `DELETE /volumes/{id}`（有章 422） | `POST /volumes` 照记录重建，卷纲不空再 `PUT` 卷纲 |

写完再 `PATCH /change-items/{id}/status {status: adopted, application}`；撤回写完再 `POST /change-items/{id}/revert`（回到 pending）。后端逐格核：键集合闭合、类型、id 等于 target / payload、after 等于 payload、move 的 `after.siblings` 里它正排在 payload 的 after 后面；改名、挪动、改纲时目标已经不在回 422（`outline_target_missing` / `story_line_missing` / `volume_missing`）。**不核「作品里现在的值 == after」**：前端写入走合并器，PATCH 到时写入可能还在排队。

结局行（下一轮开场）：新增写标题，其余写线名 / 卷名 / 章名。

### 前端要补（CONTROL 定的类名建议）

- `changeList.ts` 的 `CHANGE_KINDS` 加这 10 类（后端 `test_lineage_contract_exactly_matches_frontend_change_kinds`、`test_all_kinds_call_script_covers_all_change_list_kinds` 比的就是它，现在是 30 对 40 的红）；`WIRED` 与「十六类」那条（合同里带 proposalKind 的现在是 26 个）；类名表：故事线新增 / 改名 / 移动 / 删除 → 提议类型「故事线」；卷新增 / 改名 / 移动 / 删除、章纲修改 / 卷纲修改 → 「大纲」。
- 采纳 / 撤回照上表；`all-kinds-adopt-undo` e2e 会逐类走这 10 类（fixture 先建一条「T11待删的线」、一卷「T11待删的卷」给删除用）。
- live 模式里章纲 / 卷纲的 diff 默认全屏预览（作者 09-23）。

### 判据在哪；拆了会红在哪

- `backend/tests/test_propose_outline.py`、`test_propose_story_line.py`、`test_propose_volume.py`：经注册表取工具（撤掉注册就 KeyError）；按前端的写法采纳、撤回；逐格校验的坏记录各 422；删除的前置条件；目标不在了 422；没分卷的书建卷后把第 1–3 章挪进去次序对；`list_chapters` 列出空卷。
- 跨层闭集：`contracts/change-applications.json`、`proposal-payloads.json`、`change-kind-lineages.json`、`agent-tools.json`，全类型 fixture（`e2e_fixture._all_kinds_calls` 末十条）。

## 新 kind：对应正文（2026-10-05）

### 我应该问什么

作者要 AI 给计划节点加、改、删「对应正文」（节点落在书稿哪里），模型用哪个工具？落点错了谁来拦、怎么说？提议、采纳、撤回各记下什么？

### 工具

`propose_text_ref(action, node_id, ref_id, from_chapter_id, from_beat_id, to_chapter_id, to_beat_id, time_point_id, rationale)`：add / update / remove。单开一个工具，不往 `propose_plan_node` 里塞：那一个的 edit_body 改的是节点自己的说明，两件事参数和语义都不一样。update 是**整段换**：起止和对应时间按这一次给的写，没给的节拍、时间点就是不填。

**提之前就核落点**（`agent_tools._text_ref_landing` 那一族），错了回 `invalid_target` + 人话，清单里一条不记：节点不在（这一轮刚提议新增的节点要等采纳）；起点 / 终点的章不在；节拍不是那一章的；起点在终点后面（先后照前端 `buildNarrativeOrder`：卷序、卷内章序、不在卷里的排最后，章里节拍按正文先后；起点那段的头不晚于终点那段的尾，所以「某节拍 → 整章」成立）；时间点不在 / 是文件夹；改 / 删时 `ref_id` 不是这个节点的（挂在别的节点上就说挂在哪个节点上）。另外两条：改完和现在一样、加一段已有的一模一样的，都拒。书被锁、版本更新照原样往上抛，不当成模型的错。`read_plan_node` 读的合并视图把这一轮还没采纳的三类叠上去（`_merge_structural_into_work`）。

### 提议记录（kind / target / payload / base）

| kind | target | payload | base（提议那一刻） |
|---|---|---|---|
| `plan.node.ref.add` | `{node_id}` | `{id, from_chapter_id, from_beat_id, to_chapter_id, to_beat_id, time_point_id}` | `{exists, node_id, title, ref_ids}` |
| `plan.node.ref.update` | `{node_id, ref_id}` | 那五格（整段） | `{exists, node_id, title, ref_id, position, 那五格}` |
| `plan.node.ref.remove` | `{node_id, ref_id}` | `{}` | 同上 |

同组：add 按「节点 + 起止四格」归组（同一个节点加两段**不同**的不是互相替代），改 / 删照 target。全部进 `change-kind-lineages.json` 的 sameGroup。

### 采纳记录（application）与前端怎么写、怎么撤

| application kind | 键 | 采纳时前端写 | 撤回时前端写 |
|---|---|---|---|
| `planNodeRefAdd` | `nodeId, refId, fromChapterId, fromBeatId, toChapterId, toBeatId, timePointId` | 会话 `addTextRef`（带提议铸好的 id 与对应时间）→ `POST /plan-nodes/{id}/text-refs` | `removeTextRef` → `DELETE /text-refs/{id}`（不要墓碑） |
| `planNodeRefUpdate` | `nodeId, refId, before{五格}, after{五格}` | `updateTextRef` → `PATCH /text-refs/{id}`（整段三格都写） | 同一条路写回 `before` |
| `planNodeRefRemove` | `targetId, tombstoneId`（同另外五类删除） | `removeTextRef(…, {tombstone})` → `DELETE /text-refs/{id}?tombstone=1` | `POST /change-items/{id}/restore-removed` 照墓碑原 id 放回原位 |

删除走墓碑而不是照记录重新 `POST`：建行的路由只收 ULID，样例包、导入来的那几段 id 不是 ULID（`ref-n8-3`），放不回去。墓碑 `capture_text_ref` 存那一行加同一节点里其余几段的先后；`validate_text_ref` 核那一段不在、节点在、章在、节拍还是那一章的、对应时间在、其余几段先后没变（前端 `undoTextRefRemove` 一条一条对着它先判一遍）。`update_status` 对着提议逐格核：加核节点、id、五格；改核节点、那一段、`after` 等于提议五格；删核墓碑记的那一段是 target 那一段。**不核「作品里现在的值」**（同故事线那几类）。

### 判据在哪；拆了会红在哪

- `backend/tests/test_propose_text_ref.py`：经注册表取工具；三类各一条「提议落库 → 照前端写法采纳 → `text_ref` 表真的变了 → 撤回 → 回到采纳之前」；校验每一种错各一条（断人话片段，且清单为空）；对不上提议的采纳记录各 422；撤回删除时其余几段动过 → 409；同一轮 `read_plan_node` 读得到。
- 跨层闭集：`change-applications.json`、`proposal-payloads.json`、`change-kind-lineages.json`、`agent-tools.json`；全类型夹具末三条（`all-kinds-adopt-undo.spec.ts` 逐类走）。

## 故事线：能列出来；一条都没有时直说

`list_story_lines`（无参数）列出故事线的 id、标题、各挂几个计划节点，`propose_plan_node` add 要的 `line_id` 从这里取。书里一条故事线都没有时，`propose_plan_node` add 在要 `line_id` 之前先回 `NO_STORY_LINES`（照界面原词让模型转告作者点〔新建故事线〕），不再让模型去找一个不存在的 line_id；落点不对的报错指向 `list_story_lines`。目前没有「新建故事线」的提议。

- 判据：`backend/tests/test_story_lines.py`。
- 前端「合同里每个工具参数名单非空」那条守卫点名放过 `list_story_lines`（`toolSummary.test.ts` 的 `NO_PARAMETERS`）；再加无参数工具要在那里点名。

## 设定卡分类：读清单、套模板、改几格字段（作者 2026-10-06）

`list_card_categories`（无参数）回两类（`concept` / `relation`）各自的分类：名字、模板全文、卡数、`declared`，外加 `uncategorized`。分类清单在 `card_category` 表里、**自动跟着卡走**（`backend/card_categories.py` 抬头）：建卡 / 换分类 / 墓碑复原带进来的新名字在同一个写事务里补进清单，删卡 / 换分类让一个没模板的分类没了最后一张卡就拿掉。

- **套模板在记提议时做**（`templated_on_create` / `templated_on_retype`，前端 `session.changeCardCategory` 同一条规矩）：新建卡正文空、分类有模板 → 正文 = 模板；换分类时「最初那一份」正文为空或逐字等于旧分类模板 → 新分类模板。提议里的正文就是要落进作品的那一份；不动按时刻的快照。
- **换分类 / 改关系线上的字**记成 `card.fields`：target `{kind, id}`，payload 是 `cardType` 或 `value`（可省略键），换分类带出的模板正文放同一条的 `description`；base 记当时的 `cardType`、`description`（关系另有 `value`）。分组按卡 + 改的是哪一格（同 `material.edit`）：同一张关系卡上改分类、改值不是互相替代。采纳记录 `cardFields {cardKind, cardId, before, after}`，两边同一组键。
- **关系的分类和值分开**：`relation.add` 新记的一律带 `value`（空也带），`relation.remove` 的 base 也带；**没有 `value` 键的是迁移前记的**，`type` 当时是线上的字——叠加视图（`relation_add_fields`）、墓碑复原（`tombstone._relation_row`）、前端判定层都照迁移的规矩读：字当值、分类空。
- `card.add` 分类可空（作者定的第 4 条）；只有空白不算分类（后端写入 422、采纳记录 422、前端判定层同一条）。
- 判据：`backend/tests/test_card_categories.py`（走真路由和 `agent.dispatch`）。

## 结构化字段：分类的描述和字段、卡上随时间变的字段值（作者 2026-10-10，C2 A 步）

字段模型在 `backend/field_templates.py`（前端 `fieldTemplates.ts` 同一套规矩）：字段 / 选项稳定 id，**值按 id 存**，改名不动值；三种类型 `text` / `single` / `multi`。

- **AI 收发的是字段名和选项文字**，后端换成 id：`values_from_names` 不认识的字段名、单选给了选项外的、多选里有选项外的 → `invalid_target`，回话逐字列出这个模板的字段和合法选项（`describe_fields`，「阵营（单选：正派 / 反派）、境界（任意值）」）。分类的字段 AI 不能建、不能改。
- `list_card_categories` 每个分类多 `description`、`fields: [{name, type, options: [选项文字]}]`；`read_card` 多 `fields`（那一刻，字段名 → 值的文字），`include=versions` 时 `versions[*].fields` 和 `field_changes`（各时间点写了哪几格）。
- `propose_card add` 的 `fields` → `card.add` payload 多一格可省的 `values`（字段 id → 值，最初那一份）；新 action `set_fields`（`id`、`at`、`fields`）→ 新一类 **`card.field_values`**：target `{kind, id}`，payload `{at, values}`，base `{values: 那一刻解析出来的值, own: 那一刻有没有自己的一行}`（`change_set.card_field_values_base`）；分组按「卡 + 时刻 + 改的哪几格」。那几格那一刻已经是这些值 → 拒。
- 采纳记录 `cardFieldValues {cardKind, cardId, at, hadOwnValues, before, after}`：`after` 必须等于 payload 的 `values`、`at` 等于 payload 的 `at`（`update_status` 核）。撤回同 `card.fields` 的 D56：那一格那一刻还是 `after` 才动，`hadOwnValues` 真写回 `before`、假撤掉那一行。
- 按某一刻读：**每个字段各自**取那一刻之前（含）最近的一次，和描述快照同一个函数（`projection.latest_version_key`）；合同 `contracts/projection-golden.json` 的 `field_cases` 前后端都跑。
- 上下文清单卡的条目：每个版本带 `fields` 一行（`summary_line`，没填的不列，一格都没填没有这个键）；合同 `context-list-golden.json` 的 `fieldCase`。
- 判据：`backend/tests/test_card_fields.py`（真路由、`agent.dispatch`、整库对账）。

## 结构化字段：故事线的作用描述、节点模板与计划节点的字段值（作者 2026-10-10，C2 B 步）

同一套字段模型（`field_templates.py`）。线上存 `description`、`fields`（节点模板）；节点存 `fields_json`（字段 id → 值，**不随时间**，没填的格子不存键）。字段 id 全书唯一：新加进分类或线的字段 id 不许是别的分类 / 别的线在用的、也不许已经有值（`field_templates.require_fresh_field_ids`，两边共用）。

- 写：`POST /story-lines` 可带 `description` / `fields`；`PATCH /story-lines/{id}` 整份换模板，删有值的字段 / 选项没带 `dropValues: true` 回 409 `field_values_would_drop`（`impact = {nodes, fields, options}`，数全书节点——挪到别的线上、留着不显示的那一格也算），带了一个事务清掉；`POST /story-lines/{id}/fields-impact` 只算不写；`POST /plan-nodes` 可带 `fieldValues`；`PATCH /plan-nodes/{id}` 的 `fieldValues` **只改给了的几格**、空值清掉、按节点所在线的模板校验。
- 读给模型：`list_story_lines` 每条线多 `description`、`template: [{name, type, options: [选项文字]}]`，线有模板时最上层节点带 `fields`；`read_plan_node` 多 `fields`（字段名 → 值的文字，按线模板列全）、`story_line` 带 `description` / `template`（不带 id）；上下文清单「计划」段节点条目 `detail.fields` 一行（合同 `planFieldCase`）。
- 提议：`propose_story_line` add 收 `description`、`template`（预设名或 `[{name, type, options}]`，`template_from_names` 铸 id）→ `story_line.add` payload 新记的总带 `description` / `fields`；新 action `set_template` / `set_description` → 新一类 **`story_line.settings`**（payload 只带改的那一样，base `{exists, title, description, fields, impact?}`）。`set_template` 同名同类型的字段、同样文字的选项**沿用原 id**（值不丢），别的算删了重建，有值要清时回话和 `base.impact` 说清几处。`propose_plan_node` add 收 `fields` → payload `values`（只存填了的），**挂在待定新线上的按那条 `story_line.add` 提议的模板校验**（`PlanLandings` 的线 spot 带 `fields`）；新 action `set_fields` → `plan.node.fields` 的 `values`（目标只认书里，按书里那条线的模板）。`propose_relation` add 收 `fields` → `relation.add` payload `values`。
- 采纳记录：`storyLineSettings {lineId, before, after, droppedValues}`（after 等于 payload；只改描述时 `droppedValues` 必须是空；线不在 422 `story_line_missing`）；`planNodeFields` 的 before / after 可以是 `{values}`；`storyLineRemove` 新形状多 `description` / `fields`（老形状在 `LEGACY_APPLICATION_FIELDS`）。挑字符串格按这一条**实际的键集合**挑（老形状少几格）。
- 判据：`backend/tests/test_line_fields.py`（真路由、`agent.dispatch` 真入口，含判据那一轮）。

## 全族参数口径：id、首位语义与显式时刻

### 我应该问什么

模型是否在用名字代替 id、把空 `after_id` 猜成末尾，或省略时刻让后端按“当前”猜？

### 约定

全工具族只认 id，不用名字定位写目标；`after_id=None` 固定表示放在最前；涉及故事时刻的模型参数必须显式传入，不从“当前”语境猜。机器可确定的默认只允许在合同明确声明的地方存在，例如 `read_card.include` 缺省为 `current`，不能扩散成时刻默认。

### 判据在哪；拆了会红在哪

- id 而非端点 / 名称：`backend/tests/test_agent.py:test_t7_relation_remove_requires_relation_id_not_endpoints`，以及三批 missing-id message 参数化判据。
- `after_id=None` 与时刻移动保留 parent/首位语义：`backend/tests/test_agent.py:test_t7_material_edit_keeps_unset_fields_and_time_move_keeps_parent_and_first_position`。
- 旧 reader 的省略时刻仅用于兼容测试，且必须记录解析后的当前时刻：`backend/tests/test_agent.py:test_read_appearances_omitted_at_uses_and_records_current_time`；新模型签名是否必填以 `contracts/agent-tools.json` 和 `test_agent_tool_parameter_contract_comes_from_model_schema` 为准。
- 把空 `after_id` 当末尾、允许 relation remove 只给端点、或让模型 schema 漏掉必填时刻，会分别在上述行为/合同判据红。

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

- 后端合同闭集：`backend/tests/test_agent.py:test_agent_tool_parameter_contract_comes_from_model_schema`。
- 中文名守卫：`frontend/src/agent/toolNames.test.ts` 的“合同里的每一个工具都查得到中文名”。
- 摘要守卫：`frontend/src/agent/toolSummary.test.ts` 的“乙 · 合同里的每个工具，要么出得来句子，要么在「故意不出句子」名单上”。
- 豁免绊线：同文件的“绊线 · 「故意不出句子」名单空着”。新增豁免不能只删这条测试。

## 修改前检查表

- 先问“这次合并新长出了哪层逻辑？那层的判据在哪？”。
- 工具族常规动作走一个注册入口 + `action`；拆 / 合保持独立结构入口。
- 合并只改模型侧工具名 / 参数，不改 change kind；正文 target 字段变更必须同步前端。
- 行为测试打注册真路，不为已删除工具保留未注册 wrapper。
- 缺 id / 缺必填字段同时断可区分 message。
- 全族只认 id；`after_id=None` 表示放最前；故事时刻由模型显式传入。
- 新增、改名或删除工具时，同步后端合同、前端中文名和前端摘要句。
- 段号、范围、`head` 在提交时核对；拒绝越界和陈旧地址，不截断。
- 不把搜索 `_paragraphs` 与定位 `_addressable_paragraphs` 混成一个 helper。
- 变体替代和作者明确续写分别使用 `variant_group` 与 `derived_from_item_id`。
- 流式工具调用必须在 contextvar 生效期间消费 `body_iterator`。
- 轮次正常完成和断线都持久化；用 round id/`round_saved` 去重。
- 提示词句子用参数化存在性测试，行为约定另有行为测试。
- 统计作者作品时使用 SQLite `mode=ro`，记录路径、时间、表、计数和校验和。
