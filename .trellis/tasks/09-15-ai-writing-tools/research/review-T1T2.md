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
