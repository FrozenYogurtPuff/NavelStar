# T1 / T2 评审（9b7c725、2411a92）

结论：**需返修**，问题 9 条（T1 三条、T2 六条）。

- 基线：分支 `ai-writing-tools`，T1 = `9b7c725`（对照 `a0beb74`），T2 = `2411a92`（对照 `9b7c725`）。
- 评审树：`git worktree add --detach /Volumes/YumePower/Projects/awt-review-t1t2 2411a92`，只读；变异与探针都在 `git archive` / rsync 出来的临时副本里做，没有改任何检出。评审完已删评审树。`/Volumes/YumePower/Projects/ai-writing-tools` 只多了这一份报告（未提交）。
- 实际范围：T1 只改 `backend/agent.py` 六行（系统提示），没加测试；T2 改 `backend/agent.py`（+40）、`backend/tests/test_agent.py`（工具登记数 20→23）、`contracts/agent-tools.json`（+3 个工具名），没碰 `agent_tools.py`、`semantic_search.py` 和门槛那两个测试文件。
- 隔离：`HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 全指到 `/tmp/awt-review.*`；`PYTHONUSERBASE` 指到用户包目录，只为能 import 依赖（不读任何设置）。没读作者的 `~/.config/navelstar/settings.json`，没发任何带作者 key 的请求（探针用假 embedder、服务商地址 `127.0.0.1:9`），没碰 `data/巡夜录.navelstar`，没开浏览器。临时目录里事后只有 npm 的两份日志。

## 跑门槛命令

| 命令（评审树里，隔离环境） | 结果 |
| --- | --- |
| T1：`pytest backend/tests/test_agent.py -q` | 47 passed |
| T2：`pytest backend/tests/test_agent_tools.py backend/tests/test_semantic_search.py -q` | 79 passed |
| 整套后端 `pytest backend/tests -q` | 646 passed |
| 前端 `npx vitest run src/agent/toolNames.test.ts src/agent/toolSummary.test.ts` | **2 failed / 218 passed**（见问题 9） |

（整套后端第一遍在我的隔离下有 1 条 `test_e2e_fixture` 红：那条测试起子进程时把 `PYTHONPATH` 换成仓库根，我把依赖目录放在 `PYTHONPATH` 上、`HOME` 又挪走了，子进程 import 不到 `typing_extensions`。改用 `PYTHONUSERBASE` 后 646 全绿——是隔离方式造成的，不计入问题。）

## 变异（全部自己做，临时副本里改一处、跑、还原）

| 变异 | 改哪儿 | 跑的测试 | 结果 |
| --- | --- | --- | --- |
| 删「先读前后文」 | `agent.py:67` 删「动笔前先读要改之处的前后几段；」 | T1 命令；整套后端 | **绿**（47 passed；整套与基线一致） |
| 删「不许声称已改」 | `agent.py:65` 删「，不许声称已经修改作品（如‘我已经改好了’）」 | 同上 | **绿** |
| 候选上限改 4 | `agent.py:70`「两到三个候选，最多三个」→「两到四个候选，最多四个」 | 同上 | **绿** |
| 强制 semantic 命中（A1 工具） | `agent.py:105` 换成固定假命中 | T2 命令 + `test_agent.py` | **绿**（126 passed） |
| 强制 semantic 命中（C2 工具） | `agent.py:130` 换成固定假命中 | 同上 | **绿** |
| 移除 unavailable 分支（C2 工具） | `agent.py:131` `if not result.get("available")` → `if False` | 同上 | **绿** |
| 故事时间过滤反转（A2 工具） | `agent.py:123` `cr > nr` → `cr < nr` | 同上 | **绿** |
| 去掉故事时间过滤（A2 工具） | `agent.py:123` 整句换成 `pass` | 同上 | **绿** |
| 对照：核心层去掉「没建索引就早退」 | `semantic_search.py:78-79` | 同上 | 红（2 条） |
| 对照：核心层去掉 stale 理由 | `semantic_search.py:26-27` | 同上 | 红（3 条） |
| 对照：核心层去掉分数下限 | `semantic_search.py:98` | 同上 | 红（2 条） |

门槛点名的变异，落在 T1 / T2 自己写的代码上**一条都没红**；同类变异落在 T2 之前就有的 `semantic_search.py` 上会红——旧核心有人守，新加的这一层没人守。

## 另外核的两件

- **T1 原有的提示原句都保留：通过。** `agent.py:64-66` 与 `a0beb74` 逐字相同，T1 的 diff 只有 6 行新增。
- **T1 新工具在什么时机用写得清楚：不通过**，见问题 2（T1 时还没有新工具；T2 加了三个，提示没跟上）。
- **T2 的 A1 与 HTTP 搜索共用同一份索引、没有自己给自己发 HTTP：通过。** `agent.py:34` import 的是 `backend.semantic_search.semantic_search`，HTTP 路由 `app.py:639-642` 调的是同一个函数、读同一份向量索引；工具路径上没有 HTTP 客户端，唯一外呼是 `embed_texts` 去作者已配置的 embedding（`design.md:12` 允许）。探针：没有服务商档案时回 `available: False` + 「向量索引用的那个服务商档案已经不在了」，诚实。
- 顺带核过、不算问题：`agent.py:105,130` 在同步工具里用 `asyncio.run`——pydantic-ai 把同步工具放进线程池跑（`pydantic_ai/_function_schema.py:89` 的 `run_in_executor`），那个线程里没有正在跑的事件循环，不会炸。

## 问题

### 1. T1 的提示没有任何测试钉住，门槛点名的三个变异全绿

- **位置**：`backend/agent.py:64-72`；`backend/tests/test_agent.py` 里没有一条断言提示内容（grep「不许声称 / 前后几段 / 候选」零处）。
- **为什么**：`implement.md` §2 T1 要求「删先读前后文、删不许声称已改、候选上限改 4，固定样例必须红」。现在这三句可以被悄悄删改，测试和整套后端都不会有反应；T0 的「固定样例」也还没有（`a0beb74` 只是文档提交）。
- **怎么验**：加测试读 `_get_agent()` 的系统提示（或 T0 固定样例），断言三句都在、上限是三；重做上表前三行变异，`pytest backend/tests/test_agent.py -q` 必须红。

### 2. 新工具的使用时机没写进提示，也没写 A1 不可用时改用关键词搜

- **位置**：`backend/agent.py:64-72`（提示里没有 `semantic_search` / `read_appearances` / `find_style_examples` / `search_text` 任何一个名字或时机句）；三个工具的说明 `agent.py:104,110,129` 只说做什么、不说什么时候用。依据 `prd.md:52`、`prd.md:61`。
- **为什么**：F1 要求「每个工具的说明写清什么时候用它；新工具的使用时机写进提示」；A1 要求「没配 Embedding 或索引过期时如实说，AI 改用关键词搜，不装作找过」。`implement.md` 写的是「T1 提示可后接」，T2 交了三个工具，提示没接。
- **怎么验**：提示里逐个工具写出名字与时机（按意思找 / 查出场 / 找样子；A1 不可用改用 `search_text`），工具说明各补一句「什么时候用」；加测试断言这些工具名和降级句都在提示里。

### 3. 提示要求「改正文前先做自检」，但自检工具（B1）还不存在（次要）

- **位置**：`backend/agent.py:72`；B1 排在 T4（`implement.md:20`）。
- **为什么**：模型手上没有可调的自检，只能口头说「已自检」——这正是 F1 要防的「声称做过没做的事」。`prd.md` B1 的原意是「提议前先调自检工具」。
- **怎么验**：B1 落地前先不写这句，或写成「有自检工具时先调」；T11 副本样例里核 tool calls：出现「已自检」的回答必须有对应的自检调用。

### 4. T2 三个新工具没有一条行为测试，门槛点名的变异全绿

- **位置**：`backend/agent.py:103-135`；`backend/tests/test_agent.py:759-761` 只把它们登记进「每个工具都能调」那张表，`:844`、`:1119` 只改了数；门槛那两个测试文件没动。
- **为什么**：`implement.md` §2 T2 要求「强制 semantic 命中、移除 stale/unavailable 分支、故事时间过滤反转，均须红」。上表五个落在新代码上的变异全绿——问题 5–8 那几处错都在这层，没有测试会发现。
- **怎么验**：用假 embedder 建索引（同 `test_semantic_search.py:28-36` 的写法），给 `semantic_search_tool`、`find_style_examples_tool`、`read_appearances_tool` 各写行为断言（命中形状、不可用 / 过期的状态、此刻过滤）；重做上表 T2 那五行，必须红。

### 5. `read_appearances` 缺省不按「此刻」过滤，「初始」也不过滤——把此刻之后的出场当已发生

- **位置**：`backend/agent.py:115`、`:122-123`；`backend/agent_tools.py:36-40`。
- **为什么**：`resolve_at_alias` 只换 `"now"`，`at` 为 `None` 时原样回 `None`，于是模型最常见的调法（不传 `at`）整段过滤被跳过；传 `at="now"` 而此刻是初始时得到 `"origin"`，`ranks.get("origin", inf)` 是无穷大，也什么都不滤。`prd.md:66` 明令「此刻之后才出现的要么不列、要么明确标此刻之后，不许把后文当已发生的事给 AI」。
- **探针**（样例书《巡夜录》，c1/c2/c3 各对 t1/t2/t3）：此刻 t2，「北衙」（k4）只在 c3 出现——`at=None` 列出 c3；此刻初始、`at="now"` 也列出 c3。只有「此刻是具名时间点 + 显式传 `at="now"`」这一种组合才滤得对。
- **怎么验**：`at` 缺省取 `ctx.deps.now_time_id`；初始改用 `projection.point_rank`（`None` 排在最前）；加测试：此刻 t2 时 k4 不列 c3（或带「此刻之后」标记），此刻初始时同理。

### 6. `read_appearances` 的返回不合 A2 的形状

- **位置**：`backend/agent.py:117-125`；依据 `prd.md:65`、`design.md:29`。
- **为什么**：每章只取第一处（`text.find`），没有「第一次 / 最近一次 / 每次一句上下文」；按章节存储次序排，不按故事时间；没有 design 要的 `status`（此刻之后的标记）；按别名命中时摘录宽度仍按标题长度算（`:124`）。另外 `point_ranks` 每章重算一遍（`:122`）。
- **怎么验**：加测试：一张卡在两章各出现两次，章节存储次序与故事时间相反——断言按故事时间排、每次出现都在、首末可辨、此刻之后的带标记。

### 7. `semantic_search` 的口径和返回不合 A1 与设计合同

- **位置**：`backend/agent.py:103-106`（直接把界面搜索框那一份结果交给 AI）；`backend/semantic_search.py:43-65`（命中形状）；依据 `prd.md:60-61`、`design.md:28`。
- **为什么**：
  - 命中里混着设定卡、计划节点、资料——探针查「北衙」得 chapter ×1、concept ×5、planNode ×2；A1 要的是「几段正文，带章节 id 和位置」。
  - 没有章节 id + 段落位置（只有 `id` / `field` / 前 80 字），AI 拿到之后没法接着 `read_chapter` 读那一段。
  - 没有 `mode`（semantic / keyword_fallback / unavailable / stale），也没有关键词降级；不收 `chapter_ids`。
  - 没走 `search_text` 的口径（`agent_tools.py:440` 的 `_merged_work` 视图与此刻标注）。
- **怎么验**：按 `design.md:28` 补参数、形状与降级；测试：索引缺失时 `mode` 是 `unavailable` 或 `keyword_fallback` 且带 `search_text` 的命中；索引里设定卡与正文都命中时只回正文，并带 `chapter_id` 与段落范围。

### 8. `find_style_examples` 把设定卡描述、卡片版本当成「作者自己的段落」

- **位置**：`backend/agent.py:128-135`；依据 `prd.md:86`、`design.md:33`。
- **为什么**：它直接取 `semantic_search` 前 3 条、不筛类型——探针查「北衙」得 `[chapter/text, concept/description, concept/snapshot]`。C2 要的是作者写过的正文场面（同一视角人物、同类情境），拿设定卡说明当文风样本会把 AI 带偏；也没有 `viewpoint_card_id` 参数。
- **怎么验**：只取正文段落并带位置（接问题 7 的形状）；加测试：索引里设定卡与正文都命中时只回正文。

### 9. 分支上前端两条合同测试变红

- **位置**：`contracts/agent-tools.json:103-114`；`frontend/src/agent/toolNames.test.ts:22`、`frontend/src/agent/toolSummary.test.ts:2364`。
- **为什么**：合同多了三个工具名，前端 `toolNames` / `toolSummary` 没登记，这两条测试在 `2411a92` 上红（报错点名的正是 `semantic_search` 等三个），分支的 `npm run verify` 过不了。`toolSummary` 按计划归 T7，但合同是 T2 改的；「每块跑测试」这一块现在交不了绿。
- **怎么验**：前端补三个中文名与句式（或按 `toolSummary.test.ts` 的提示列进「故意不出句子」名单并写理由），`cd frontend && npx vitest run src/agent/toolNames.test.ts src/agent/toolSummary.test.ts` 绿；或 T2 与 T7 的先后由 CONTROL 另定。

## 原始输出

都在前端 agent 的会话临时目录 `…/scratchpad/`：`awt-t1-base2.log`、`awt-t2-base2.log`、`awt-full-tree2.log`、`awt-fe-tools.log`、`awt-mut.log`（T1 变异）、`awt-mut2.log`（T2 变异与核心对照）、`awt-probe.log`（探针）。

## 返修复审 d994b8c

结论：**需返修**，问题 7 条。首轮 9 条里 #1、#2、#3、#5、#9 闭合。#4、#6 修法对，但各留一处测试形同虚设或没人守（问题 6、7）。#7、#8 字段与形状都对了，但探针打出了新问题（问题 1–5），多数落在两个工具共用的「命中换算成段落」那一步。

- 基线：分支 `ai-writing-tools` 的 `d994b8c`，对照 `45e5be9`（首轮报告）。`45e5be9..d994b8c` 12 个提交，改了 `backend/agent.py`、`backend/tests/test_agent.py`、`contracts/agent-tools.json`、`frontend/src/agent/toolNames.ts`、`toolSummary.ts`、`toolSummary.test.ts`。
- 分支现在已经到 `096ad39`，多出的 `fe7f0d4`、`096ad39` 是 T3（别名与称谓），不在这次范围。
- 评审树：`git worktree add --detach /Volumes/YumePower/Projects/awt-review-t1t2-r d994b8c`，只读，前端 `node_modules` 从主检出软链；评完已删。变异在 rsync 副本里做，探针只写临时目录。
- 隔离：`HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到 `/tmp/awtr-*`，`PYTHONUSERBASE=/Users/froyo/.local`，pytest 用绝对路径。
  - 探针用真索引（`rebuild_index`）加假 embedder，把 `backend.semantic_search.embed_texts` 换成假的，服务商地址 `127.0.0.1:9`，没有任何外呼。
  - 没读作者设置，没碰真书，没开浏览器。临时目录事后只剩 npm 的两份日志。

### 跑门槛命令

| 命令（评审树，隔离） | 结果 |
| --- | --- |
| T1：`pytest backend/tests/test_agent.py -q` | 62 passed |
| T2：`pytest backend/tests/test_agent_tools.py backend/tests/test_semantic_search.py -q` | 79 passed |
| 整套后端 `pytest backend/tests -q` | 661 passed |
| 前端 `npx vitest run src/agent/toolNames.test.ts src/agent/toolSummary.test.ts` | 220 passed |
| 前端 `npm run verify` | 绿：api:check 一致，89 个文件 2505 条，build 过 |

### 变异（全部自己做）

每个变异先跑门槛命令；T2 那一组再跑 `test_agent.py`；都绿的再跑整套。

**门槛命令本身有个洞，请 CONTROL 定：** T2 那三个工具的行为测试都写在 `test_agent.py` 里，而 `implement.md` §2 的 T2 命令只跑 `test_agent_tools.py`、`test_semantic_search.py`。下表 T2 那一组，照门槛命令跑**全是绿的**（79 passed），红都红在 `test_agent.py`。要么把 T2 命令加上 `test_agent.py`，要么把测试挪进门槛那两个文件。这一条不算后端的返修。

| 变异 | 改哪儿（`backend/agent.py`） | 结果 | 红在哪 |
| --- | --- | --- | --- |
| t1-del-read-context | 删「动笔前先读要改之处的前后几段；」 | 红 | `test_agent_system_prompt_pins_safe_proposal_guidance` |
| t1-del-no-claim | 删「，不许声称已经修改作品（如‘我已经改好了’）」 | 红 | 同上 |
| t1-cap-4 | 候选上限改 4 | 红 | 同上 |
| t1-del-tool-timing | 删 `find_style_examples` 的时机句 | 红 | 同上 |
| t1-del-mode-honesty | 删「mode 不是 semantic 时，照实告诉作者……」 | 红 | 同上 |
| t1-selfcheck-back | 自检句改回「先做自检；」 | 红 | 同上 |
| a1-force-semantic | `semantic_search_tool` 判 mode 的第一道改成 `if True` | 红（门槛命令绿） | `test_agent.py` 关键词降级、过期、空查询三条 |
| a1-drop-stale-branch | 拆掉 stale 那一支 | 红（门槛命令绿） | `test_semantic_search_stale_uses_stale_mode` |
| a1-drop-unavailable-branch | 拆掉 unavailable 那一支 | 红（门槛命令绿） | `test_semantic_search_empty_is_unavailable` |
| a1-fallback-labelled-semantic | 关键词降级标成 `semantic` | 红（门槛命令绿） | `test_semantic_search_keyword_fallback_matches_search_text` |
| a1-no-chapter-ids-filter | 拆掉 `chapter_ids` 筛选 | 红（门槛命令绿） | `test_semantic_search_tool_returns_only_chapter_paragraph_hits_and_filters_chapters` |
| a1-stale-no-reason | stale 的 reason 换成「使用语义索引」 | 红（门槛命令绿） | `test_semantic_search_stale_uses_stale_mode` |
| a1-no-kind-filter | 拆掉 `kind != "chapter"` | **绿**（整套 660 passed / 1 skipped） | 冗余闸门，见下「CONTROL 定的几处」 |
| c2-force-semantic | `find_style_examples_tool` 的 mode 恒为 `semantic` | 红（门槛命令绿） | `test_find_style_examples_unavailable_is_empty` |
| c2-drop-stale | 拆掉 stale 那一支（过期也标 `semantic`） | **绿**（整套 660 passed / 1 skipped） | 没有测试，见问题 6 |
| c2-drop-unavailable-clear | 拆掉「unavailable 时清空命中」 | 绿（整套 660 passed / 1 skipped） | 冗余：核心不可用时本来就不回命中，不算缺测试 |
| c2-no-kind-filter | 拆掉 `kind != "chapter"` | 绿（整套同上） | 冗余闸门，与 CONTROL 跑的一致；见「CONTROL 定的几处」 |
| c2-no-viewpoint-filter | 拆掉视角筛选 | 红（门槛命令绿） | `test_find_style_examples_filters_by_viewpoint_card` |
| a2-time-filter-reversed | `chapter_rank > selected_rank` → `<` | 红（门槛命令绿） | `…lists_future_with_status_without_latest`、`…every_occurrence_in_story_time_order_and_alias_excerpt` |
| a2-no-after-now | status 恒为 `before_now` | 红（门槛命令绿） | `…lists_future_with_status_without_latest` |
| a2-at-default-not-now | 不传 `at` 时不再取此刻 | 红（门槛命令绿） | `…omitted_at_uses_and_records_current_time` 等 2 条 |
| a2-first-latest-over-all | first / latest 在全部命中里取 | 红（门槛命令绿） | `…lists_future_with_status_without_latest` |
| a2-first-occurrence-only | 每章只取第一处 | 红（门槛命令绿） | `…every_occurrence_in_story_time_order_and_alias_excerpt` |
| a2-storage-order | 去掉按故事时间排序 | 红（门槛命令绿） | 同上 |
| a2-excerpt-title-width | 摘录宽度改回按标题长度（`len(terms[0])`） | **绿**（整套 660 passed / 1 skipped） | 测试形同虚设，见问题 7 |
| a2-origin-literal | `selected_time = at`（不再把 `origin` 换成 `None`） | 绿（整套同上） | 等价变异：`ranks.get("origin", -1)` 本来就是 -1，不算缺测试 |

### 首轮 9 条逐条

| # | 结论 | 依据 |
| --- | --- | --- |
| 1 T1 提示没钉住 | 闭合 | 首轮点名的三个变异（t1-del-read-context、t1-del-no-claim、t1-cap-4）都红 |
| 2 新工具时机、降级写进提示 | 闭合 | 提示逐个写了三个工具的名字和时机。降级句按 T-r4c / T-r5b 改成「mode 不是 semantic 时照实说」：降级由工具自己做，提示只要求照实转述。t1-del-tool-timing、t1-del-mode-honesty 红。工具自己的说明只写了做什么、怎么标，「什么时候用」靠提示那一句补上，可以收 |
| 3 自检句 | 闭合 | 改成「有自检工具时先调」，t1-selfcheck-back 红 |
| 4 三个新工具的行为测试和变异 | 大部分闭合 | 首轮点名的三类变异落在 A1、A2 上都红；C2 的 stale 分支没人守（问题 6）；门槛命令的洞见上 |
| 5 `read_appearances` 缺省按此刻 | 闭合 | 样书探针：此刻 t2、不传 `at`，tool call 记下 `at: "t2"`，「北衙」在 c3 的三处都标 `after_now`，不带 first / latest；此刻为初始时同样。变异见上表 A2 那几行 |
| 6 `read_appearances` 的形状 | 修法对；**别名摘录宽度没人守（问题 7）** | 每一处出现都列、按故事时间排、first / latest、名次只算一次（`point_ranks` 一次），都有变异会红。按别名命中时摘录宽度改成按别名算（`len(term)`），代码对，但守它的断言拆了也不红 |
| 7 `semantic_search` 口径与形状 | 字段、`chapter_ids`、四种 mode 都对了；**新问题 1–4** | `design.md:28` 的字段与 `chapter_ids` 都有、有测试；但命中换算成段落那一步有错，诚实口径有一处不实 |
| 8 `find_style_examples` 只回正文 | 设定卡、计划节点确实筛掉了，`viewpoint_card_id` 有测试；**新问题 1–3、5、6** | 同一段换算代码；另有先截 3 条再筛 |
| 9 前端最小登记 | 闭合 | 两个前端测试文件 220 passed，`npm run verify` 全绿；三个中文名、三句摘要、`PARAM_NOT_IN_SENTENCE` 各带理由。像样的摘要留给 T7 |

### CONTROL 专门要查的那一处：跨段的命中会不会被悄悄丢掉

- **跨段本身不会发生。** 向量索引切块用的就是 `agent_tools._paragraphs`（`backend/vector_index.py:74`），和工具换算段落用的是同一个函数。所以一块永远就是一段，摘录（`semantic_search.py:65` 的前 80 字）永远是某一段的开头。
- 探针 F：第一段 91 字、第二段段内有单换行，两段都换算得对。
- **但同一处换算确实会丢、会错，只是原因不是跨段。** 两个工具都拿「摘录去掉省略号之后是某一段的子串」来认段（`backend/agent.py:136`、`:199`），这个判据：
  - 段落改过开头，就认不出来，悄悄丢掉（问题 2）；
  - 前面有一段碰巧包含这段的字，就认错段（问题 1）；
  - 章的标题、章纲那几块也能认进正文（问题 3）。
- 探针的原始输出在 `awtr-probe-r.log`。样例是造的：真 embedder 下，打分分布不同，但这几条判据上的错与打分无关。

### 问题

#### 1. 短段被认成前面那段：段号和摘录都给错

- **位置**：`backend/agent.py:136`（`semantic_search_tool`）、`:199`（`find_style_examples_tool`）：`next(i for i, p in enumerate(paragraphs) if excerpt.rstrip("…") in p)`，取的是第一个**包含**摘录的段落。
- **探针 A**：c1 第 0 段「老吏提灯走过，嘴里念着寻灯。又问一遍。」，第 1 段「寻灯。」。
  - 核心搜索命中的是第 1 段（score 1.0）；
  - 两个工具都报 `paragraph_start: 0`，`excerpt` 给的是第 0 段整段。第 0 段自己的相似度是 0。
- **后果**：小说里短段极常见（一句对白、一个动作），碰上前文出现过同样的字就指错位置。AI 拿着错的段号去 `read_chapter`、或者照着错的摘录写，作者看不出来。
- **怎么验**：
  - 换算改成认段落开头（`p.startswith(prefix)`），更稳的做法是索引里记下这一块是第几段；
  - 加测试：前一段包含后一段全文、后一段是真命中，断言 `paragraph_start` 指后一段、摘录是后一段；
  - 把判据改回「包含」必须红。

#### 2. 索引过期后，改过开头的那一段悄悄消失，也不降级

- **位置**：同上两处；`semantic_search_tool` 判 mode 在换算之前（`:109-120`），换算丢光之后不回头。
- **探针 C**：索引建好后，把「巡夜的更鼓敲了三下。」改成「……四下。」。
  - 核心搜索照样返回这一条（`stale: true`，界面上的搜索框看得到）；
  - `semantic_search_tool` 回 `mode: "stale"`、`hits: []`，reason 是「以下结果来自旧索引」；
  - `find_style_examples_tool` 回 `found: false`。
- **后果**：
  - 这正是 CONTROL 定的「过期时照样返回旧索引的结果」没有做到的地方：旧索引里的这一条被丢了。
  - `hits` 为空时也不走关键词降级，AI 得到的是「过期、没有」，会当成书里没有。作者刚改过的那几段偏偏最容易被问到。
- **怎么验**：
  - 认不出段落的命中不能丢：保留旧摘录并标位置未知或已变，或者 stale 且换算后为空时走关键词降级、reason 照实写；
  - 加测试：建索引后改一个字，stale 模式下这一条仍在或者降级了，不能是空的；
  - 恢复「认不出就 `continue`」必须红。

#### 3. 章标题、章纲那几块被当成正文命中

- **位置**：两个工具只筛 `kind == "chapter"`（`:127`、`:193`），不看 `field`。索引里一章有 `title`、`text`、`outline` 三种块（`backend/search.py:12`）。
- **探针 B**：c2 标题「灯市」这一块命中（score 1.0），正文第 1 段「灯市上人很多。」自己的相似度是 0。两个工具都把第 1 段当成语义命中返回，分数是标题的 1.0。
- **后果**：
  - A1 要的是「几段正文」，这里给的是一段只是提到了章名的正文，还带着别人的分数；
  - C2 会把它当成「作者写过的同类场面」。
  - 这也说明「只要正文」光靠结构保证不住。拆掉 `kind` 筛选确实不红：id 对不上章就落空。但 `field` 这道门是**缺的**，不是冗余的。
- **怎么验**：
  - 只收 `field == "text"` 的块；
  - 加测试：标题块命中、正文里恰好有这个词，断言不返回；
  - 拆掉 `field` 判据必须红。

#### 4. 索引好好的、只是没有意思相近的，工具却说「语义索引不可用」

- **位置**：`backend/agent.py:109-120`。核心搜索 `available: true`、`hits: []`（reason「没有和这句话意思相近的内容」）时落进 else，写死的 reason 是：
  - 「语义索引不可用，改用关键词搜索」；
  - 或者 mode `unavailable`，「语义索引不可用，关键词搜索也没有命中」。
- **探针 D**：同一个新鲜、已校准的索引，查「其余」得到 `keyword_fallback` 加上面第一句 reason；查「毫无」得到 `unavailable` 加第二句。
- **后果**：
  - 提示要求 AI 照实转述 mode（「mode 不是 semantic 时，照实告诉作者实际使用的是哪一种」），于是 AI 会告诉作者「语义索引不可用」，而作者明明配好了、建好了。
  - A1 的「如实说」（`prd.md:61`）反过来说谎。`design.md:28` 的 `unavailable` 也不是这个意思。
- **怎么验**：
  - 区分「不可用」和「可用但没找到」。后者要么 `mode: semantic` 加空命中、reason 用核心那句，要么降级到关键词，但 reason 写「按意思没找到相近的，改用关键词」；
  - 加测试：`available: true, hits: []` 时 reason 里不许出现「不可用」，mode 不是 `unavailable`。

#### 5. 找文风样本先截 3 条再筛正文，正文段被设定卡挤掉

- **位置**：`backend/agent.py:186` 只向核心要 `min(limit, 3)` 条，之后才筛 `kind` 和视角。
- **探针 E**：三张设定卡的描述 score 1.0，正文一段 0.8。
  - `find_style_examples_tool` 回 `found: false`、reason「使用语义索引」；
  - 同一个查询，`semantic_search_tool` 能找到那一段正文。
- **后果**：
  - C2 要的是两三段正文（`prd.md:86`）。设定卡描述、快照、计划节点常常和查询更像（首轮探针查「北衙」前 8 条里正文只有 1 条），先截后筛多半一段都剩不下；
  - 作者会看到「找了样本」却什么都没给。视角筛选同理，筛之前只有 3 条。
  - `semantic_search_tool` 同样是先截 `limit` 再筛，程度轻一些。它的 `truncated` 按筛后的条数算，也不反映核心那一侧的截断。
- **怎么验**：
  - 先向核心多要（例如 20 条），筛完正文和视角再截到 `limit`；
  - 加测试：前 3 条都是设定卡、第 4 条是正文，断言返回那一段正文；
  - 把请求条数改回 3 必须红。

#### 6. `find_style_examples` 的 stale 分支没人守

- **位置**：`backend/agent.py:187` 的 `mode = "stale" if … else …`。`test_agent.py` 里 C2 只有 semantic、unavailable、视角三条。
- **变异 c2-drop-stale**（过期也标 `semantic`）：门槛命令、`test_agent.py`、整套都绿。
- 首轮 #4 与 `implement.md` §2 T2 要求「移除 stale / unavailable 分支须红」。A1 的 stale 有人守，C2 的没有。
- **怎么验**：
  - 加测试：核心回 `stale: true` 时 `mode == "stale"`，reason 带过期；
  - c2-drop-stale 必须红。

#### 7. 别名摘录宽度的断言形同虚设

- **位置**：`backend/tests/test_agent.py` 的 `test_read_appearances_returns_every_occurrence_in_story_time_order_and_alias_excerpt`：最后一句断言摘录等于 `late_text[pos-40 : pos+len("玄司府")+40]`。
- **变异 a2-excerpt-title-width**：摘录宽度改回按标题长度 `len(terms[0])`，也就是首轮 #6 说的那个错。门槛命令、`test_agent.py`、整套都绿。
- **为什么**：
  - 那一章正文只有 35 字，别名从第 15 个字开始；
  - 右端 `pos+3+40` 和 `pos+2+40` 都越过了正文末尾，切出来一样；
  - 左端 `pos-40` 也被夹到 0。两种宽度得到同一串字。
- **怎么验**：
  - 别名前后各留 40 字以上的正文，而且别名和标题不等长；
  - 断言摘录恰好包住整个别名、两侧各 40 字；
  - 变异 a2-excerpt-title-width 必须红。

### CONTROL 定下的几处，核的结果

- **「此刻之后」列出并标 `after_now`，first / latest 只在 `before_now` 里取**：做对了。
  - `design.md:29` 要 status，这样既不丢信息，又不会把后文当已发生；
  - `test_read_appearances_lists_future_with_status_without_latest` 钉着，a2-first-latest-over-all 红。
- **索引过期时 `mode="stale"`，照样返回旧索引的结果，reason 写明「索引过期」**：
  - 段落没改过时做对了（a1-drop-stale-branch、a1-stale-no-reason 红）；
  - 段落改过开头时，旧结果被丢掉（问题 2）；
  - C2 那一侧没有测试（问题 6）。
- **A1 不可用时 `find_style_examples` 照实返回空**：做对了。不拿关键词结果冒充文风样本，这是对的：关键词命中不是「相近场面」。c2-force-semantic 红。
- **#9 只做最小登记**：可以收。前端 verify 全绿，像样的摘要留给 T7。
- **`find_style_examples` 的「只要正文」按结构保证收下**：
  - 对设定卡、计划节点、资料可以这么收。拆 `kind` 不红，因为 id 对不上章节就落空，这是冗余，不算缺测试；
  - **对章自己的标题、章纲收不住**（问题 3）：这几块 `kind` 也是 `chapter`、id 也对得上，摘录又常常是正文的子串。缺的是 `field` 那一道，补上之后要有变异会红的测试；
  - 建议 `kind` 那一行留着，当作意图说明。

### 其余核对（不计入问题）

- **核心搜索每章只留最好的一段**（`semantic_search.py:108-109` 按 `(kind, id, field)` 去重）：
  - 所以 `semantic_search_tool` 每章最多给一段；「一章里好几段都相关」时 AI 只看得到一段；
  - 这是 T2 之前就有的核心行为，界面搜索框也这样。记一笔，要不要改由 CONTROL 定。
- **`read_appearances` 去重是逐条线性比**（`any(... for existing in hits)`）：一张卡在长书里出现几百次时是平方级。现在不慢，记一笔。
- **标题与别名重叠在不同偏移**（例如别名「老北衙」包住标题「北衙」）：同一处出现会记两次。样书里没有这种别名，记一笔。
- **A1 与 HTTP 搜索共用同一份索引、工具路径没有自 HTTP**：仍然成立。`semantic_search_tool` 调的是 `backend.semantic_search.semantic_search`，关键词降级调的是同进程的 `search_text`。

### 原始输出（返修复审）

在前端 agent 会话临时目录 `…/scratchpad/`：

- `awtr-base.sh`、`awtr-base.log`，以及 `awtr-t1.log`、`awtr-t2.log`、`awtr-full.log`、`awtr-fe.log`：门槛命令基线；
- `awtr-verify.log`：前端 `npm run verify`；
- `awtr-mut.py`、`awtr-mut.log`，以及 `awtr-mut-<名>-{gate,agent,full}.log`：变异；
- `awtr-probe.py`、`awtr-probe-r.log`：探针 A–F 与 #5 回归。

## 第二轮复审 b4acc43

结论：**需返修**，问题 2 条，都是这一轮新打出来的。上一轮 7 条全部闭合，门槛命令的洞也补上了。

- **基线：** 分支 `ai-writing-tools` 的 `b4acc43`，对照上一轮报告 `b233764`。
  - 上一轮 7 条的返修在 `ead059a`、`6ec683b`、`35215ea`、`de0c2f8`、`a4d2771`、`e8e4021`、`3b87b2b`，只改了 `backend/agent.py` 和 `backend/tests/test_agent.py`；
  - `ead059a` 另把 T2 门槛命令补上了 `test_agent.py`（`implement.md:34`）。
- **评审树：** `git worktree add --detach <会话临时目录>/awt-review b4acc43`，在里面开 `awt-fe-batch-review`，只读；前端 `node_modules` 从主检出软链。变异在 rsync 副本里做，探针只写临时目录。
- **隔离：**
  - `HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`、`XDG_CONFIG_HOME` 指到 `/tmp/awtb-*`，`PYTHONUSERBASE=/Users/froyo/.local`；
  - 探针用真索引（`rebuild_index`）加假 embedder，没有外呼；
  - 没读作者设置，没碰真书，没开浏览器；
  - 事后隔离目录里只有探针自己建的那个包。

### 跑门槛命令

| 命令（评审树，隔离） | 结果 |
| --- | --- |
| T1：`pytest backend/tests/test_agent.py -q` | 73 passed |
| T2：`pytest backend/tests/test_agent_tools.py backend/tests/test_semantic_search.py backend/tests/test_agent.py -q` | 156 passed |
| 整套后端 `pytest backend/tests -q` | 692 passed |
| 前端 `npm run verify` | typecheck 红 2 处，都是 CONTROL 列过的已知项：`ChangeListPanel.tsx:461` 缺 `reverted`；`contract.ts:64`。typecheck 一红，后面就不跑了，所以单跑：`test:run` 89 个文件 2506 条全过，`vite build` 通过。已知的两处之外没有红 |

### 变异（全部自己重跑）

每个变异先跑 T2 门槛命令（已含 `test_agent.py`），绿的再跑整套。

| 变异 | 改哪儿（`backend/agent.py`） | 结果 | 红在哪 |
| --- | --- | --- | --- |
| r1-contains | 认段从「以摘录开头」改回「包含摘录」 | 红 | `test_tools_resolve_contained_excerpt_to_exact_paragraph_and_ignore_title` |
| r1-first-of-many | 有多段对得上时取第一段（不再要求唯一） | **绿**（整套 691 passed / 1 skipped） | 没有测试，见问题 1 |
| r2-a1-drop-changed | `semantic_search_tool` 拆掉「过期时认不出段落的正文命中照样留下」 | 红 | `test_stale_changed_paragraph_is_not_silently_dropped[semantic]` |
| r2-c2-drop-changed | `find_style_examples_tool` 拆掉同一支 | 红 | 同上 `[style]`，以及 `…filters_stale_changed_hits_by_viewpoint` |
| r2-c2-changed-no-viewpoint | 过期留下的命中不再按视角筛 | 红 | `test_find_style_examples_filters_stale_changed_hits_by_viewpoint` |
| r3-no-field-gate | 拆掉 `field != "text"` 那一道 | 红 | `test_tools_resolve_contained_excerpt_to_exact_paragraph_and_ignore_title` |
| r4-a1-empty-unavailable | 可用又没命中时改回走「不可用」那一支 | 红 | `test_available_empty_semantic_index_is_not_unavailable[semantic]` |
| r4-c2-no-empty-reason | C2 的「没有和这句话意思相近的内容」去掉 | **绿**（整套同上） | 见「其余核对」 |
| r5-a1-no-headroom | A1 向核心要的条数改回 `min(limit, 20)` | 红 | `test_search_tools_request_headroom_before_filtering` |
| r5-c2-no-headroom | C2 改回 `min(limit, 3)` | 红 | 同上 |
| r5-multiplier-1 | `SEMANTIC_CORE_LIMIT_MULTIPLIER` 5 → 1 | **绿**（整套同上） | 见「其余核对」 |
| r6-c2-drop-stale | C2 过期也标 `semantic` | 红 | `test_find_style_examples_stale_mode_is_explicit` 等 3 条 |
| r7-excerpt-title-width | 摘录宽度改回按标题长度 | 红 | `test_read_appearances_returns_every_occurrence_in_story_time_order_and_alias_excerpt` |

### 上一轮 7 条逐条

| # | 结论 | 依据 |
| --- | --- | --- |
| 1 短段被认成前面那段 | 闭合 | 认段改成「以摘录开头，而且只有一段对得上」（`agent.py:112`）。真索引探针 A 报第 1 段、摘录「寻灯。」；r1-contains 红。**唯一**那半句带出了新问题 1 |
| 2 过期后改过开头的那段被丢掉 | 闭合 | 过期时认不出段落的正文命中留下，标 `position: "changed"`。探针 C 两个工具都把「巡夜的更鼓敲了三下。」留下了；r2 那两条红，C2 那一支也按视角筛过 |
| 3 标题、章纲被当成正文 | 闭合 | `_hit_paragraph` 先挡掉 `field` 不是 `text` 的块；探针 B 的标题块命中不再返回；r3 红 |
| 4 可用但没找到时说「不可用」 | 闭合 | 可用又没过期时一律 `semantic`，没命中就写核心那句。探针 D 两问都是 `semantic` 加「没有和这句话意思相近的内容」；r4-a1 红。C2 那半边的说法没有测试守，见「其余核对」 |
| 5 先截后筛 | 闭合 | 向核心要 `max(20, limit×5)` 条；探针 E（前三条都是设定卡）两个工具都找到了正文那一段；r5 两条红 |
| 6 C2 的 stale 分支没人守 | 闭合 | r6 红 3 条 |
| 7 别名摘录断言形同虚设 | 闭合 | 测试样例改成别名前后各 45 字、别名与标题不等长；r7 红 |
| 上一轮请 CONTROL 定的门槛命令的洞 | 已补 | T2 命令含 `test_agent.py`，上表全在门槛命令里红 |

### 问题

#### 1. 两段一模一样的短段：索引新鲜时这一处命中被悄悄丢掉，过期时又被错标成「位置已变」

- **位置：**
  - `backend/agent.py:120`：`return matches[0] if len(matches) == 1 else None`；
  - 两个工具认不出段落时，新鲜索引下直接 `continue`，`find_style_examples_tool` 在 `:241` 同样。
- **探针 G**：c1 正文三段，「「是。」」「沈砚点头。」「「是。」」，核心命中「「是。」」这一块：
  - `semantic_search_tool`：mode `semantic`、reason「使用新鲜的语义索引」、`hits: []`；
  - `find_style_examples_tool`：`found: false`；
  - 索引过期时，这一条倒是留下了，但标 `position: "changed"`、段号为 null，可那一段根本没改过。
- **后果：**
  - 小说里一模一样的短对白（「是。」「……」「嗯。」）很常见，命中恰好落在它们身上时，AI 拿到的是「按意思找过，没有」，和「不装作找过」正好反着来；
  - 过期时那句「位置已变」也是错话；
  - r1-first-of-many 在门槛和整套里都是绿的：这一路没有测试。
- **怎么验：**
  - 认不出唯一一段时不能丢。可以让索引记下这一块是第几段：向量索引切块本来就用 `_paragraphs`，按序号记下即可。`_hit_paragraph` 里读 `paragraph_start` 的那一支（`:115`）现在永远走不到，正好接上；
  - 或者把开头相同的几段都列出来，并说明这一处对应哪几段；
  - 加测试：两段相同的短段、核心命中其中一块，新鲜索引下这一条要在；过期时不许标 `changed`。

#### 2. `truncated` 只照抄核心那一侧，工具自己截断了也报没截断

- **位置：** `backend/agent.py:164`：`"truncated": bool(result.get("truncated"))`。返修前是 `len(hits) > limit`。
- **探针 H**：5 段正文都命中，`limit=2`，工具回了 2 段，`truncated: false`。核心那一侧要了 20 条，自己没截。
- **后果：** AI 会以为相关的就这两段，不会再去要更多。design 里没写 `truncated`，但既然返回了，就得是真的。
- **怎么验：**
  - `truncated` = 核心截断，或者筛完之后多于 `limit`；
  - 加测试：5 段命中、`limit=2` 时 `truncated` 为真；
  - 改回只照抄核心，必须红。

### 其余核对（不计入问题）

- **C2 的「没找到」说法：** 可用又没命中时写「没有和这句话意思相近的内容」，说法对。但没有测试守（r4-c2-no-empty-reason 门槛与整套都绿）：`test_available_empty_semantic_index_is_not_unavailable[style]` 只断言 reason 里不含「不可用」，旧的「使用语义索引」也满足。
- **倍数 5 没人守**（r5-multiplier-1 绿）：测试用的是 `limit=1`，只量得出下限 20。缺省 `limit=8` 时本该要 40 条，改成 1 就只要 20 条。
- **按意思没找到时不再降级到关键词：** 探针 D 里「其余」按关键词能搜到，工具只回了 `semantic` 的空结果。这是问题 4 两种修法里的前一种，reason 如实；A1 要求「改用关键词」本来也只针对不可用和过期两种情况。记一笔。
- 上一轮「其余核对」里那三条这一轮没动，照旧：核心每章只留一块、`read_appearances` 线性去重、别名与标题重叠。
- A1 与 HTTP 搜索共用同一份索引、工具路径上没有自调 HTTP：仍然成立。

### 原始输出（第二轮）

在前端 agent 会话临时目录 `…/scratchpad/`：

- `awtb-base.sh`、`awtb-base.log`，以及 `awtb-t1.log`、`awtb-t2.log`、`awtb-full.log`、`awtb-verify.log`、`awtb-fe-test.log`、`awtb-fe-build.log`：门槛与前端；
- `awtb-mut.py`、`awtb-mut.log`，以及 `awtb-mut-<名>-{gate,full}.log`：变异（和 T3 / T4 同一份脚本）；
- `awtr-probe.py` → `awtb-probe-old.log`：上一轮探针 A–F 与 #5 在新代码上重跑；
- `awtb-probe.py` → `awtb-probe.log`：探针 G、H。
