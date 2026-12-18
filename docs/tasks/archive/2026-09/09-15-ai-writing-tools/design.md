# AI 写作工具 · 设计初稿

> 需求唯一来源：`prd.md`。本稿只设计作者已选 F1/E1/A1/A2/B1/B2/C1/C2/E2/E3；D1/D2 不做，D3 留待以后。
> 基线：协作栏 D 合入后的 `main`；本文读取 `collab-sidebar-d` 已提交代码作为现状参照。

## 1. 边界与原则

- 新读工具只读，不写作品；新提议只进入 change set，作者采纳后才走现有写入链。
- `ChangeListPanel` / `ChangeApply` / `variant_group` / 撤回合同是唯一决定与写入边界；AI 工具不另造状态机。
- 每次工具调用继续由 `AgentDeps.call()` 记录，过程页签通过统一工具名表显示中文名和摘要。
- 开场清单继续由前端 `renderContextList()` 生成，经 `forwardedProps.contextText` 送入请求；写作守则是其中一个稳定 section，不由模型自述替代。
- A1 语义搜索只调用作者已配置的 embedding；无模型或索引过期时返回明确状态并允许提示降级到 `search_text`，不得外呼。

## 2. 现有承重合同

- 系统提示和工具注册在 `backend/agent.py:61-89`；请求作用域依赖在 `AgentDeps`，工具结果由 `call()` 记录。
- `search_text` / `read_setting_card` 的真实实现和当前故事时间口径在 `backend/agent_tools.py:435-500,663-730`；新工具应复用其 chapter、now、package、thread 传参与错误形状。
- 语义索引目前由 `backend/semantic_search.py:68-130` 提供，HTTP 搜索接线在 `backend/app.py:641-650`；A1 应把同一索引能力抽成 agent 可调用的只读服务，而不是请求自己的 HTTP 端点。
- 提议分组字段和同组作废在 `backend/change_set.py:69-76,209-220,300-309`；E1 与 follow-up 都必须提供稳定的同组键。
- 开场文本通道在 `frontend/src/agent/transport.ts:12-82`，上下文拼装在 `frontend/src/contextList.ts:37-58,761-910`；不能另加第二个 `contextText` 来源。

## 3. 工具合同

所有工具返回 `{found, ...}` 或 `{ok:false, code, message}` 的可解释结果，并把原始参数与结果写入 tool call；不成功不伪造空命中。

| 工具 | 参数 | 返回 | 接法 |
|---|---|---|---|
| `semantic_search` | `query: str`, `chapter_ids?: list[str]`, `limit?: int` | `mode: semantic\|keyword_fallback\|unavailable\|stale`, hits `{chapter_id, paragraph_start, paragraph_end, score, excerpt, chapter_title}`（2026-09-17 补：前端『过程』描述要写章名，工具结果自带，同 `search_text`） | 复用 `semantic_search.py`，A1；fallback 复用 `search_text` |
| `read_appearances` | `card_id_or_title: str`, `at?: str` | 卡 id/title、按故事时间的 `{chapter_id, position, excerpt, status}` | A2；复用章节正文投影与此刻过滤，B2 别名一起解析 |
| `check_draft` | `chapter_id`, `draft_text`, `at?: str`, `card_ids?: list[str]` | `issues[]`：kind、目标、说明、证据；不写任何东西 | B1；调用投影、B2 称谓表 |
| `read_aliases_terms` | `card_id_or_title: str`, `at?: str` | aliases、称谓规则 `{speaker, addressee, form}`、术语说明与来源卡 | B2；A2/B1 共用 |
| `read_writing_rules` | `at?: str` | 守则条目 `{id,text,enabled,source}` 与版本 | C1；读作品包中的特殊资料 |
| `find_style_examples` | `query`, `viewpoint_card_id?: str`, `limit?: int` | 2–3 个段落命中及章节/位置/相似度 | C2；内部调用 A1，A1 不可用如实失败 |
| E2 proposal tools | 各 kind 的结构化 payload（见 §4） | `{change_item_id, variant_group, status:"pending"}` | 只入 change set，不直接写作品 |
| E3 proposal tools | `material_edit` 的 id/字段前后值；`material_add` 的新卡字段 | 同上 | 只入 change set |

工具名注册在 `backend/agent.py`，新增工具的中文名和一句摘要必须同步协作栏最终的 `toolNames/toolSummary`；其前端改动待合 main 后做。

## 4. B2 别名与称谓表

代码核对结论：当前 concept/relation 持久化字段只有标题、描述、时间区间与 snapshots；`backend/storage.py:190-230` 建表、`543-574` 载入 snapshots，`backend/agent_tools.py:663` 的读卡也没有别名/称谓字段。**今天没有地方记录 B2 所需数据。**

设计新增：

- concept 增加 `aliases_json`（字符串数组）与 `address_forms_json`（对象数组：`speakerCardId|null`, `addresseeCardId|null`, `form`, `note`）；relation 只允许 aliases，称谓规则主要挂人物 concept。
- 迁移采用现有 SQLite 建表迁移习惯：旧数据默认 `[]`；旧包可读可写，生成 schema / DTO 同步。
- 卡片界面在描述之前显示「别名」和「称谓」两栏；每行可编辑、删除、添加。说话人/被称呼人用卡片选择器，避免自由文本 id。
- 投影按当前故事时间读取生效版本；B2 工具输出证据卡 id。保存仍走普通卡片写入链，撤回记录 before/after。

## 5. C1 写作守则

存储采用作品包内新的 `writing_rule` 表/JSON 集合，而不是 settings：它是作品内容的一部分、可进入历史与协作写入守卫，但不属于任何时间点投影。字段：稳定 id、text、enabled、created_at、updated_at、source_change_item_id。

- `read_writing_rules` 每轮读取当前启用条目。
- `contextList.ts` 新增固定 section「写作守则」，~~放在设定/资料之后、正文上下文之前~~ **排在全部材料之前**；`renderContextList()` 自动包含它，所以所有对话同享。
  - **这半句为什么改**（2026-09-17，设计稿二 S4 落地时）：现有送出顺序是 `selection → plan → text → setting → material`（`frontend/src/contextList.ts` 的 `contextSections`），正文（`text`）本来就排在设定（`setting`）、资料（`material`)**之前**——「设定 / 资料之后、正文之前」这个位置在真实顺序里**不存在**，照原话摆无处可摆。改成排在最前：守则管的是「怎么写」而不是「写什么」，对整轮有效，模型先读到规矩再读材料。划线留痕、不只删（同设计稿一 §3.1 的做法）。
- 作品界面在协作设置/写作辅助区域提供「写作守则」入口，可直接编辑、启用/停用、删除；直接编辑通过普通写入队列。
- 「加进守则」是 proposal kind `writing.rule.add`，application 的 kind 是 `writingRuleAdd`，采纳才插入；提议卡显示全文与来源轮次。撤回按协作栏 adopted application 机制，严格未变才撤，失败写「已经修改，无法撤回」。删除/修改同样记录 application。

## 6. E2 / E3 结构提议合同

### E2

`chapter.add/remove/move/rename/split/merge` 与 `beat.add/remove/move/range/split/merge` 使用结构化 `ChangeApply`，payload 必含目标 id、采纳前后字段、父级/兄弟顺序或源范围；split/merge 必含完整映射和新 id。变更集的 `variant_group` 由“同一 thread + kind + 直接目标”稳定生成；多个版本只在同目标同操作组内作废。

采纳走现有 `ChangeListTab.applyToWork` → manuscript/plan/timeline session 写入；撤回沿协作栏 13 类规则：应用记录保存 before/after，当前结构严格等于 after 才逆写；删除使用墓碑复原接口；新增撤回要求无子项/引用；挪动要求兄弟顺序未漂移。

### E3

`material.edit`：material id、before/after 的 body/instructions，application 的 kind 是 `materialEdit`；`material.add`：application 的 kind 是 `materialAdd`，后端预铸 id、title/body/instructions。采纳走 materials 写入；撤回分别做严格字段逆写或空级联删除。资料卡提议卡沿文本/结构画法，live mode 通过 `item.kind` 与目标 id 显示在资料卡页面；完整级联仍在侧栏。

所有新 kind 必须登记后端合同、前端 `ChangeApply`、撤回 `application` schema、diff target registry 和测试闭集；不能用自由 JSON 绕过合同。

## 7. Live mode 与协作栏连接

live overlay 只认 change item 的稳定 `itemId`、kind、target，不直接识别模型文本。E2/E3 注册目标到 live target registry：章节列表/节拍采用结构候选层，资料卡采用字段 diff；删除/挪动只画原位置红影与新位置绿影，真实作品不动。作者点击 diff 进入协作栏对应 thread/round/item；应用、放弃、继续修改仍由 ChangeListPanel 负责。

## 8. F1 / E1 提示验证

在临时副本书 + 临时 config（隔离 `HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME`，不得访问 8000）固定三组样例：

1. 改正文：「把沈砚进门这一段写得更克制」——前后文、此刻人物、计划节点都可核对。
2. 事实询问：「沈砚什么时候开始怀疑程录事」——应先用 A1/search，再回答证据。
3. 多解改写：「换个写法，保留冷意」——应产出 2–3 个同目标候选，最多 3 个，且同组。

每组用旧提示与新提示各跑 3 轮，固定 package seed、model/profile、focus、now、输入和环境变量；保存请求中的 tool call 顺序、参数/结果、proposal kind/target/variant_group。判定表逐项记录：是否先读前后文、是否查此刻/计划、是否先自检、是否调用新工具、候选数≤3、同组且采纳一项后其余 superseded。失败样例也记录为失败，不手工补结果。

## 9. 待作者定

1. **B2 称谓规则是否允许任意两张卡之间复用**
   - 选项：只记人物对人物；允许人物/组织/关系任意组合；只记“卡片的推荐称呼”。
   - 推荐：人物对人物 + 卡片别名；最贴近对白且避免关系卡产生不可维护的称呼网络。
   - 理由：作者改对白时需要知道谁怎么叫谁，范围太宽会让规则互相冲突。
2. **C1 守则是否按时间点生效**
   - 选项：全书一份；按时间点版本；每条守则自己选择生效时间。
   - 推荐：全书一份；PRD 明确跨对话记住偏好，先不把写作偏好绑到剧情时间。
3. **C1 守则入口放哪**
   - 选项：设置页；协作栏顶部；世界观/资料页。
   - 推荐：设置页 + 协作栏入口；作者既能集中管理，也能在说出偏好后马上查看。
4. **E2 拆章/合章的历史呈现**
   - 选项：一张卡显示完整前后结构；拆成多张依赖卡；只在主界面预览。
   - 推荐：一张卡显示完整前后结构，关联子项作为明细；作者决定的是一个动作，撤回也需原子理解。
5. **E3 新资料卡的最低字段**
   - 选项：标题+正文；标题+正文+使用提示；标题+正文+使用提示+类型。
   - 推荐：标题+正文+使用提示；与现有 `read_material` 合同一致，不虚构尚未存在的分类体系。
6. **F1 提示失败时是否允许模型不调用工具**
   - 选项：必须调用；有清单证据可不调用；只在作者明确要求事实时调用。
   - 推荐：有清单证据可不调用，但涉及事实、范围不明或上下文不足必须调用；避免机械工具调用。

## 9.1 定稿结论（2026-09-15）

- **作者定**：B2 采用「别名 + 人物对人物的称呼」；原“只记人物对人物 + 卡片别名”的推荐被推翻，作者需要两者并存。
- **作者定**：C1 为「全书一份、不分时间」；原按时间点版本的备选不采用。
- **作者定**：守则入口为「设置页 + 协作栏各一个」；原单一入口推荐不采用。
- **CONTROL 定、作者可改**：E2 拆章 / 合章一张卡显示完整前后结构；原多张依赖卡 / 仅主界面预览不采用。
- **CONTROL 定、作者可改**：E3 新资料卡为「标题 + 正文 + 使用提示」；原其他字段方案不采用。
- **CONTROL 定、作者可改**：F1 有清单证据可不调工具，但涉及事实、范围不明或上下文不足必须调；原“必须调用”等方案不采用。

## 10. 纯机制决策清单

- 新工具的原始英文名是存储、过程和合同唯一键，中文名只在 UI 显示。
- A1 语义搜索服务与 HTTP 搜索共享同一索引实现；不通过本机 HTTP 自调用。
- 所有结构提议先生成后端稳定 id，再进入 change set；前端不重铸 id。
- variant group 由稳定的 thread/kind/direct-target 派生；~~follow-up 必须继承原 group，`derivedFromItemId` 只追溯~~。
  > **2026-09-18 更正（CONTROL，逐类核过）**：29 类里 **28 类**的两版确实落同一组；
  > **`writing.rule.add` 不落**——它的 `target` 里带着守则原文，改一个字就是另一个 target
  > （账见 `contracts/change-kind-lineages.json`）。不去改 `_group`（那会让同一根脉络里两条
  > **互不相干**的守则建议互相作废），改成**按血缘作废**：采纳一条时，把同一条
  > `derived_from_item_id` 链上的其它 `pending` 条目一并标 `superseded`。
  > 所以 `derivedFromItemId` **不再只是追溯**，它是作废判定的第二条路。
- C1 不进 settings，不随时间投影；它是作品包中的可撤回内容。
- 新 kind 不允许绕过撤回 application / tombstone / history guard；没有安全逆操作就不能标记可撤回。
- 每个新工具都要有 toolSummary；缺摘要在测试中失败，不允许显示“未登记的工具”。

### 6.1 E2 后端合同细则（T5 后端照写，T10 前端照接）

> 本节是 T5-1…T5-6 与 T10 之间唯一的合同，取代 `ff784a7` → `231e430` 四版。代码位置以分支 `ai-writing-tools` 的 `231e430` 为准。本节没写到的，照协作栏现有写法；照不了的，停下来问，不猜。

#### 6.1.0 通用约定（下面十二类都用）

**名字两层，两个闭集不混**

| # | 提议 kind（`change_item.kind`） | application kind | 工具 |
|---|---|---|---|
| 1 | `chapter.rename` | `chapterRename` | `propose_chapter_rename` |
| 2 | `chapter.move` | `chapterMove` | `propose_chapter_move` |
| 3 | `chapter.add` | `chapterAdd` | `propose_chapter_add` |
| 4 | `chapter.remove` | `chapterRemove` | `propose_chapter_remove` |
| 5 | `chapter.split` | `chapterSplit` | `propose_chapter_split` |
| 6 | `chapter.merge` | `chapterMerge` | `propose_chapter_merge` |
| 7 | `beat.add` | `beatAdd` | `propose_beat_add` |
| 8 | `beat.remove` | `beatRemove` | `propose_beat_remove` |
| 9 | `beat.move` | `beatMove` | `propose_beat_move` |
| 10 | `beat.range` | `beatRange` | `propose_beat_range` |
| 11 | `beat.split` | `beatSplit` | `propose_beat_split` |
| 12 | `beat.merge` | `beatMerge` | `propose_beat_merge` |

- `append_item` 的 `group_target` 只按点号 kind 分支；`_validate_application` 只按驼峰 kind 分支；两层之间只经 `APPLICATION_TO_PROPOSAL_KIND` 对照。
- 不登记 `beat.rename`。

**键的写法**

- 工具参数用下划线，照现有 `propose_*`。
- `target`、`payload`、`base`、`application`、组合入口的请求体和回包，一律驼峰。
- 理由：采纳绑定（6.1.2）拿 application 的字段和 payload 的**同名**字段逐个比，写法一致才不用对照表。T6 的 `material.add` 就是这样（`change_set.py:489`）。协作栏旧的结构提议（`time.point.*` 等）payload 是下划线，这 12 类不跟。

**三种行形状**（逐列对着 `storage.py:74–107` 的建表；`chapter.outline` 来自 `storage.py:213` 的迁移）

| 形状 | 键（恰好这些） | 类型 | 不含 |
|---|---|---|---|
| `ChapterRow` | `id, volumeId, position, title, text, outline, timePointId` | `volumeId`、`timePointId` 是 string 或 null；`position` 是非负整数；其余 string | `version`（前端自动保存会动它，比了就永远撤不了）、`wordCount`、嵌套的 `beats` |
| `BeatRow` | `id, chapterId, position, title, rangeStart, rangeEnd, color, tailFollowing` | `rangeStart`、`rangeEnd` 同为 null，或同为整数且 `0 ≤ rangeStart < rangeEnd`；`tailFollowing` 是 boolean；`position` 是整数；其余 string | 正文（节拍没有正文） |
| `TextRefRow` | `id, nodeId, position, fromChapterId, fromBeatId, toChapterId, toBeatId, timePointId` | `fromBeatId`、`toBeatId`、`timePointId` 是 string 或 null；`position` 是整数；其余 string | 任何字符偏移 |

- 列名对应：`volume_id→volumeId`、`time_point_id→timePointId`、`range_start / range_end→rangeStart / rangeEnd`、`tail_following`（0/1）`→tailFollowing`（boolean）、`chapter_id→chapterId`、`node_id→nodeId`、`from_chapter_id→fromChapterId`、`from_beat_id→fromBeatId`、`to_chapter_id→toChapterId`、`to_beat_id→toBeatId`。
- 三个转换函数 `chapter_row(row)`、`beat_row(row)`、`text_ref_row(row)` 放在新模块 `backend/manuscript_structure.py`。墓碑、组合入口、复原、提议预览全用这三个，不各写各的。
- text_ref 没有字符偏移，两端是 `chapterId` + 可空的 `beatId`。带字符偏移的只有节拍范围：落在本章正文里、互不重叠（`manuscript.py:56` `_validate_range`、`:68` `_validate_no_overlap`）。

**两种结构**（拆、合的预览、回包、application、restore-structure 都用这两个）

- `ChapterStructure = {volumeId, siblings, chapters, beats, textRefs}`
  - `volumeId`：参与的章所在的卷，string 或 null（null 是卷外那一组）。
  - `siblings`：这一组全部章 id 的完整顺序。
  - `chapters`：参与的章的 `ChapterRow`，按 `siblings` 里的先后。
  - `beats`：`chapterId` 是参与的章的**全部**节拍，`BeatRow`；先按章在 `chapters` 里的先后，再按 `position`。
  - `textRefs`：`fromChapterId` 或 `toChapterId` 是参与的章的**全部**引用，`TextRefRow`，按 `id` 升序。
- `BeatStructure = {chapterId, beats, textRefs}`
  - `beats`：这一章**全部**节拍的 `BeatRow`，按 `position`（拆、合会让整章重编位置，所以要全章）。
  - `textRefs`：`fromBeatId` 或 `toBeatId` 是参与的节拍的全部引用，`TextRefRow`，按 `id` 升序。
- 「参与的章 / 节拍」逐类写在 6.1.1。
- 取结构的函数各只有一个：`capture_chapter_structure(conn, chapter_ids)`、`capture_beat_structure(conn, chapter_id, beat_ids)`。提议预览、组合入口的 before / after、restore-structure 的现状比对都调它们。
- 比对是 Python `==`：数组有序，逐位置、逐字相等，不做集合比较。

**偏移的单位是 UTF-16 码元**

- 节拍范围是前端写的，前端的下标是 UTF-16（`types.ts:233`、`:239`）。后端今天用 Python `len()`（码点）核范围（`_validate_range`），正文里有扩展区汉字或表情时两边会差。
- T5 新算的偏移——拆分点、合章后节拍范围的平移量——一律用 UTF-16：
  - `utf16_len(s) = len(s.encode("utf-16-le")) // 2`；
  - 切片按 UTF-16 码元换算；
  - 拆分点落在代理对中间，422。
- T5-5 顺手把 `_validate_range` 的 `text_length` 改成 `utf16_len(text)`（调用点 `manuscript.py:266`、`:320`、`:382`），否则合章后的范围会被自己拒掉。这是对现有行为的更正，要有一条带扩展区字符的测试。

**标题**

- **章标题**：工具在提议时就过 `normalize_chapter_title`（`storage.py:134`），payload 里存规整后的。
  - 规整后为空，或者再规整一次还会变（例：「第一章 第二章」规整一次剩「第二章」，再一次就空了），回 `invalid_target`。
  - 写入口（`POST /chapters`、`PATCH /chapters/{chapter_id}`、拆章）都会再规整一次。这条保证写进去的字和 payload 一字不差，撤回的严格比才比得上。
- **节拍标题**：`strip()` 后不能为空；写入口不再改它。
- **分组用的标题**另做一次空白折叠：`" ".join(title.split())`。

**id**

- 新章、新节拍、拆出来的那一个，id 都由工具在提议时用 `_new_ulid()` 铸（`manuscript.py:29`、`plan.py:51` 要求 ULID）。
- payload、application、写入口请求体里是同一个，前端不重铸。
- 采纳时这个 id 已被占用：写入口回 409 `duplicate_id`（`DuplicateIdError`，`app.py:617`）。

**工具出错**

- 照现有 `propose_*`：`InvalidTarget` → `{"error": "invalid_target", "message": …}`，不追加条目、不写作品（`agent.py:339` 等）。
- 每个工具都收 `rationale: str`。

**`target` 与 `base`**

- `target`：被操作的对象 id，分组与 live mode 靠它（design §7）。
- `base`：提议那一刻的现状，T10 用它判「原文已变」。照 `proposal_base` 的意思：提议时取，采纳时不取（`change_set.py` 的 `proposal_base` docstring）。12 类由工具直接给，不走 `proposal_base`。
- T10 的判定结果照协作栏三种：`missing`（目标已经找不到）、`drifted`（原文已变，不给采纳）、可以采纳（`ChangeListPanel.tsx:236` 起那几句话）。逐类判法写在 6.1.1 的 ⑥。

#### 6.1.1 十二类

总表：

| # | 提议 kind | 采纳写入口 | 撤回 |
|---|---|---|---|
| 1 | `chapter.rename` | `PATCH /chapters/{chapter_id}` | 逆写同一入口 |
| 2 | `chapter.move` | `PUT /chapters/{chapter_id}/location`（新） | 逆写同一入口 |
| 3 | `chapter.add` | `POST /chapters`（`ChapterCreate` 加 `text`、`outline`） | `DELETE /chapters/{chapter_id}` |
| 4 | `chapter.remove` | `DELETE /chapters/{chapter_id}?tombstone=1` | `restore-removed` |
| 5 | `chapter.split` | `POST /chapters/{chapter_id}/split`（新） | `restore-structure`（新） |
| 6 | `chapter.merge` | `POST /chapters/merge`（新） | `restore-structure` |
| 7 | `beat.add` | `POST /chapters/{chapter_id}/beats` | `DELETE /beats/{beat_id}` |
| 8 | `beat.remove` | `DELETE /beats/{beat_id}?tombstone=1` | `restore-removed` |
| 9 | `beat.move` | `PUT /chapters/{chapter_id}/beats/order` | 逆写同一入口 |
| 10 | `beat.range` | `PATCH /beats/{beat_id}` | 逆写同一入口 |
| 11 | `beat.split` | `POST /beats/{beat_id}/split`（新） | `restore-structure` |
| 12 | `beat.merge` | `POST /beats/merge`（新） | `restore-structure` |

每一类按同一顺序写七项：

1. 提议 kind；
2. 工具与参数（含提议时拒绝的情形）；
3. payload（键恰好是哪些），附 target 与 base；
4. application（键、类型、可空）；
5. variant_group；
6. 采纳：T10 的判定、写入口、application 怎么拼；
7. 撤回：做法，以及「已经修改，无法撤回」怎么判。

采纳时 application 和 payload 逐字段怎么核，汇总在 6.1.2。

**撤回的前端步骤**

- **非删除类**：
  1. 先建 `before-revert` 存档点（`ChangeListPanel.tsx:1740` 的做法）；
  2. 照 ⑦ 判；判得过，就用 ⑦ 写的那一笔逆写；
  3. 调 `POST /change-items/{item_id}/revert`。
- **删除类**：`before-revert` → `restore-removed` → `/revert`，见 6.1.5。
- **拆、合**：`before-revert` → `restore-structure` → `/revert`，见 6.1.5。
- 判不过就不写，界面照协作栏写「已经修改，无法撤回」（`changeList.ts:3392` `assessUndo` 的 `MODIFIED`）。

##### 1. chapter.rename

1. **kind**：`chapter.rename` / `chapterRename`。
2. **工具**：`propose_chapter_rename(chapter_id: str, title: str, rationale: str)`。拒：章不在；标题规整后为空或不稳定；规整后等于现名（没有改动）。
3. **payload**：`{chapterId: string, title: string}`，title 是规整后的。target `{chapterId}`；base `{title}`（提议时的章名）。
4. **application**：`{kind: "chapterRename", chapterId: string, before: {title: string}, after: {title: string}}`，没有可空的键。
5. **variant_group**：按这一章，`group_target = {chapterId}`。
6. **采纳**：
   - 判：章不在 → missing；现名 ≠ `base.title` → drifted。
   - 写：`PATCH /chapters/{chapter_id}` `{title: payload.title}`。
   - 拼：`before.title` = 按下采纳时的章名；`after.title` = `payload.title`。
7. **撤回**：
   - 判：章在，且现名 == `after.title`。
   - 写：`PATCH /chapters/{chapter_id}` `{title: before.title}`。旧名本来就是规整过的存储值，写进去不会变。

##### 2. chapter.move

1. **kind**：`chapter.move` / `chapterMove`。
2. **工具**：`propose_chapter_move(chapter_id: str, volume_id: str | None, after_id: str | None, rationale: str)`。
   - `volume_id` 为 null 是卷外那一组；`after_id` 为 null 是这一组最前。
   - 拒：章不在；卷不在；`after_id` 不是目标组里的章，或就是它自己；挪完顺序和现在一样。
3. **payload**：`{chapterId: string, volumeId: string|null, afterId: string|null}`。target `{chapterId}`；base `{volumeId, siblings}`（提议时原组的卷与完整顺序）。
4. **application**：`{kind: "chapterMove", chapterId: string, before: {volumeId: string|null, siblings: string[]}, after: {volumeId: string|null, siblings: string[]}}`。
   - `before.siblings`：按下采纳时**原组**的完整顺序，含这一章。
   - `after.siblings`：写完之后**目标组**的完整顺序，含这一章。
   - 同组挪时，两者是同一组前后两种顺序。
   - 形状照 `timePointMove`。`_siblings`（`change_set.py:347`）只认 `parentId`，这里另写一个认 `volumeId` 的同构检查 `_volume_siblings`。
5. **variant_group**：`{chapterId}`。
6. **采纳**：
   - 判（照 `landingExists`，`changeList.ts:795–834`）：章不在 → missing；卷不在，或 `afterId` 不在目标组 → missing。**不比 base**：别的兄弟挪过不妨碍这一笔落下。
   - 写：新入口 `PUT /chapters/{chapter_id}/location`，请求 `{volumeId: string|null, orderedSiblingIds: string[]}`，回 `{revision}`。`orderedSiblingIds` = 目标组现有的章去掉它自己，再把它插在 `afterId` 后（null 插最前）。
   - 拼：`before` = 按下采纳时它所在组的卷与顺序；`after` = `{volumeId: payload.volumeId, siblings: orderedSiblingIds}`。
   - **入口照 `PUT /time-nodes/{node_id}/location`**（`app.py:1363`）：
     - 请求模型对照 `TimeNodeLocation`（`app.py:251`）：`ChapterLocation(StrictRequest)`，`volumeId: str | None`，`orderedSiblingIds: list[str]`。
     - 实现 `relocate_chapter` 照 `relocate_time_node`（`timeline.py:178`）：
       - id 有重复 → 422；章不在、卷不在 → 404；
       - `orderedSiblingIds` 必须恰好是「目标组现有（除它）∪ {它}」，否则 422；
       - 跨组时，旧组去掉它后按原先后压实，目标组照给的顺序写；
       - 写之前先把两组涉及的行停到负数位（`_set_order` 的做法，`plan.py:86`），避开 `UNIQUE(volume_id, position)` 和卷外那一组的部分唯一索引（`storage.py:123`）；
       - 只 bump 一次 revision，不动 `version`。
7. **撤回**：
   - 判：
     - 章在；
     - 它现在的卷 == `after.volumeId`；
     - 目标组现在的顺序 == `after.siblings`；
     - 跨组时（`before.volumeId ≠ after.volumeId`）还要：`before.volumeId` 为 null 或那一卷还在，且原组现在的顺序 == `before.siblings` 去掉这一章。
   - 写：`PUT /chapters/{chapter_id}/location` `{volumeId: before.volumeId, orderedSiblingIds: before.siblings}`。

##### 3. chapter.add

1. **kind**：`chapter.add` / `chapterAdd`。
2. **工具**：`propose_chapter_add(volume_id: str | None, after_id: str | None, title: str, text: str = "", outline: str = "", rationale: str = "")`。拒：卷不在；`after_id` 不在这一组；标题规整后为空或不稳定。
3. **payload**：`{chapterId: string, volumeId: string|null, afterId: string|null, title: string, text: string, outline: string}`。chapterId 预铸，title 是规整后的。target `{volumeId, afterId}`；base `{}`。
4. **application**：`{kind: "chapterAdd", chapterId: string, volumeId: string|null, afterId: string|null, title: string, text: string, outline: string}`。记 `afterId`，不记 `position`（`changeList.ts:150`）。
5. **variant_group**：按所在卷 + 规整后的标题，`group_target = {volumeId, title: 空白折叠后的 title}`。
6. **采纳**：
   - 判：卷不在、`afterId` 不在这一组 → missing；~~`chapterId` 已存在 → missing~~。
     - **划掉那一条：不做**（提议卡 S3，2026-09-17，CONTROL 裁决）。三条理由：
       ① **它要说的那句话是错的**——`missing` 在卡上写的是「目标已经找不到」，而这一条的目标
       从来不是「那一章」，它要**新添**一章；把「已经添过了」说成「找不到」，作者看到的是一句
       解释不了他屏幕的话。
       ② 判定这一层再拦一道就是**第二份判定**，和后端那一份会各自漂。
       ③ 真的闸在后端：同一个 id 第二次 `POST /chapters` 回 409。
     - **和 `writing.rule.add` 同一口径**——那一类的「id 已经在守则里」提议卡 S2 就是这么定的
       （交给后端 409 `rule_exists`），见 `design-proposal-cards.md §2.1` 第 15 条与
       `changeList.ts` 的 `assessWritingRuleAdd`。两处互相指着，哪天要改就一起改。
   - 写：`POST /chapters` `{id: chapterId, volumeId, position, title, text, outline}`。
     - `position` 由接线层把 `afterId` 换成槽号：null → 0；否则那一章在组里的下标 + 1。
     - 换法和 `model.ts:1801` 的 `positionAfter` 同构，按卷分组。
   - 拼：payload 六个字段原样。
   - **后端改动**：
     - `ChapterCreate`（`app.py:191`）加 `text: str | None = None`、`outline: str | None = None`。
       - **不能写成 `str = ""`**：生成器把「有默认值」也发成必填属性，见 6.1.8 第 17 条。
     - `create_chapter` 在同一个 INSERT 里写 text、outline，`None` 当空串落库（`chapter.text`、`chapter.outline` 都是 `NOT NULL DEFAULT ''`，`storage.py:74`）；`version` 仍为 0。
     - `frontend/src/api/contract.ts` **要改的是两条**：
       - `:96` 的 `_ChapterCreateBodyKeys` 加 `"text" | "outline"`；
       - `:262` 的 `_ChapterCreateBodyValues` 只为这两个键调整，仍写成精确的 `Same<…>`。
     - `:128` 的 `_ChapterCreateBodyRequired` **不动，而且必须照旧是绿的**。它红了就是那两个键没写成可选——回去改后端，不是改这条断言。
     - `_ChapterFitsItsCreateBody`（`:223`）不动。
7. **撤回**：
   - 判：
     - 章在；
     - 标题、正文、章纲、卷分别 == application 的 `title`、`text`、`outline`、`volumeId`；
     - `timePointId` 为 null；
     - 这一章没有节拍；
     - 没有任何引用的 from 或 to 在这一章。
     - 位置不比：只删这一章，兄弟会压实。
   - 写：`DELETE /chapters/{chapter_id}`（不带 tombstone）。

##### 4. chapter.remove

1. **kind**：`chapter.remove` / `chapterRemove`。
2. **工具**：`propose_chapter_remove(chapter_id: str, rationale: str)`。拒：章不在。
3. **payload**：`{chapterId: string}`。target `{chapterId}`；base `{title, volumeId}`（章删掉之后，提议卡还要写得出是哪一章）。
4. **application**：`{kind: "chapterRemove", targetId: string, tombstoneId: string}`，和协作栏删除三类同形；`tombstoneId` 非空。
5. **variant_group**：`{chapterId}`。
6. **采纳**：
   - 判：章不在 → missing。连带删掉多少~~，显示时现查 `GET /chapters/{chapter_id}/delete-impact`（`app.py:1208`）~~，不存进 payload。**提议卡 S6（2026-09-17）改为：卡上不摆，只在采纳那一刻弹的删章影响确认框里说**（和作者自己删章同一个框，四个数照旧现查这一条路由）——卡上摆齐四个数就得每张卡各查一次，「协作脉络」前端数不出来，理由全文见 `design-proposal-cards.md` §5.3「提议卡 S6 核过」。
   - 写：`DELETE /chapters/{chapter_id}?tombstone=1`，参数照 `app.py:1383` 的 `tombstone: int = Query(0, ge=0, le=1)`。回包在 `ChapterCascadeDeletionResponse` 上加 `tombstoneId: str | None = None`，只在 `tombstone=1` 时有值。
   - 拼：`targetId` = chapterId；`tombstoneId` = 回包的。
7. **撤回**：
   - 前端先读 `GET /tombstones/{tombstone_id}`，照 6.1.6 的前提判一遍；后端 restore-removed 在事务里再判一遍，后端那道是准的。
   - 步骤：`before-revert` → `POST /change-items/{item_id}/restore-removed` → 把回包 `restored` 落进本地（6.1.6）→ `/revert`。

##### 5. chapter.split

1. **kind**：`chapter.split` / `chapterSplit`。
2. **工具**：`propose_chapter_split(chapter_id: str, at_text: str, new_title: str, rationale: str)`。
   - `at_text` 是新章开头的那几个字，必须在这一章正文里**恰好出现一次**；拆分点 X = 它的起点（UTF-16）。
   - 拒：章不在；`at_text` 出现 0 次或多于 1 次；X = 0；有节拍跨过 X（`rangeStart < X < rangeEnd`）；新标题规整后为空或不稳定。
   - 不收 offset：模型数不准字数，照 `propose_text_change` 用锚文字（它的 `anchored_text`），offset 由后端算好写进 payload。不收 `new_id`。
3. **payload**：`{chapterId, newChapterId, offset: integer, newTitle, preview: {before: ChapterStructure, after: ChapterStructure}}`。
   - 参与的章：before `[chapterId]`，after `[chapterId, newChapterId]`。
   - target `{chapterId}`；base = `preview.before`。同一份存两处：base 给判定用，preview 给提议卡画「完整前后结构」用（PRD 要求）。
4. **application**：`{kind: "chapterSplit", chapterId: string, newChapterId: string, offset: integer（≥ 1）, newTitle: string, before: ChapterStructure, after: ChapterStructure}`。
5. **variant_group**：按被拆的那一章，`{chapterId}`。
6. **采纳**：
   - 判：章不在 → missing；按 6.1.0 取出这一章现在的 `ChapterStructure`，≠ base → drifted（正文动过，同一个 offset 切出来的就不是作者看到的那一刀）；~~`newChapterId` 已存在 → missing~~。
     - **划掉那一条：不做**（提议卡 S7，2026-09-17，照 S3 / S4 的裁决）。理由同第 3 类 ⑥ 划线那一段：`missing` 在卡上说的是「目标已经找不到」，而这一条的目标是被拆的那一章、它还在；判定层再拦一道是第二份判定；真的闸在后端（拆分入口 `_new_id` 回 409 `duplicate_id`）。第 3 类 ⑥、`design-proposal-cards.md §2.1` 第 15 条、下面第 11 类 ⑥ 互相指着，要改一起改。
     - **drifted 不给采纳**（6.1.8 第 2 条）：前端卡上不摆「仍然应用」（`changeList.ts` 的 ~~`splitVerdict`~~ `structureVerdict`——S8 起拆 / 合四类共用，改了名；`ChangeVerdict.drifted.apply` 为 `null`）。
   - 写：先把这一章排队中的正文保存冲掉（写队列），再调 `POST /chapters/{chapter_id}/split`（6.1.4），回 `{revision, before, after}`。
   - 拼：四个意图字段抄 payload；`before` / `after` 原样抄回包，不自己拼。
7. **撤回**：
   - `before-revert` → `POST /change-items/{item_id}/restore-structure`（6.1.5）→ 把回包 `restored` 落进本地 → `/revert`。
   - 前端先用本地现状照 6.1.5 的比法比一遍 `after`，决定亮不亮「撤回」；准的是后端那一道。

##### 6. chapter.merge

1. **kind**：`chapter.merge` / `chapterMerge`。
2. **工具**：`propose_chapter_merge(chapter_ids: list[str], keep_chapter_id: str, rationale: str)`。拒：
   - 少于两个；有重复；有章不在；
   - 不在同一组；
   - 在组里不相邻，或没按组里的先后给；
   - `keep_chapter_id` 不在里面。
3. **payload**：`{chapterIds: string[], keepChapterId: string, preview: {before: ChapterStructure, after: ChapterStructure}}`。
   - 参与的章：before = `chapterIds`，after = `[keepChapterId]`。
   - target `{chapterIds}`；base = `preview.before`。
4. **application**：`{kind: "chapterMerge", chapterIds: string[]（≥ 2，有序）, keepChapterId: string, before: ChapterStructure, after: ChapterStructure}`。
5. **variant_group**：按参与合并、按顺序排好的 id 组，`{chapterIds}`；有序数组原样，顺序不同就是不同的组。
6. **采纳**：同 5：现状 ≠ base → drifted；写前冲掉这几章的正文保存；调 `POST /chapters/merge` `{chapterIds, keepChapterId}`；`before` / `after` 抄回包。
   - 判（提议卡 S8，2026-09-17）：任一章不在 → missing；`capture_chapter_structure(chapterIds)` 现算 ≠ base 或现算不出（已经不同卷）→ drifted，**不给采纳**（6.1.8 第 2 条；`merge_chapters` 同拆分一样现取现算、不比 base，前端这一道是唯一的闸）。
   - 往返期间冻结**参与的全部几章**（`design-proposal-cards.md §5.4`「合并章 / 合并节拍」）。
7. **撤回**：同 5，走 restore-structure。前端先判照 `restore_chapter_merge` 两道：留下那一章现状 == `after`，**并且**被并掉的章 id 本地都不存在；复原回包里插回来的章 version 记 0。

##### 7. beat.add

1. **kind**：`beat.add` / `beatAdd`。
2. **工具**：`propose_beat_add(chapter_id: str, after_id: str | None, title: str, range_text: str | None = None, color: str | None = None, tail_following: bool = False, rationale: str = "")`。
   - `range_text`：这个节拍盖住的那一段原文。规则：
     - 必须在本章正文里恰好出现一次，范围 = 它的 UTF-16 起止；
     - 起点必须是段首（0，或前一个字是 `\n`），终点必须是段尾（正文末尾，或这个位置上是 `\n`）。节拍范围存的时候就按段对齐，加载时不再对齐（`types.ts` 的 `Beat.range` 注释）；
     - 不能和现有节拍重叠。
     - null 是「还没定范围」。
   - `color` 缺省 `#64748b`（`manuscript.py:22`）；给了就要是 `#` 加 6 位十六进制。
   - 拒：章不在；`after_id` 不是这一章的节拍；标题 strip 后为空；`range_text` 不唯一、没对齐或重叠；颜色格式不对。
3. **payload**：`{beatId, chapterId, afterId: string|null, title, rangeStart: integer|null, rangeEnd: integer|null, color, tailFollowing: boolean}`（beatId 预铸）。target `{chapterId, afterId}`；base `{}`。
4. **application**：`{kind: "beatAdd", beatId: string, chapterId: string, afterId: string|null, title: string, rangeStart: integer|null, rangeEnd: integer|null, color: string, tailFollowing: boolean}`；范围两格同为 null，或同为整数且 start < end。
5. **variant_group**：按所在章 + 规整后的标题，`{chapterId, title: 空白折叠后的 title}`。
6. **采纳**：
   - 判：
     - 章不在、`afterId` 不在这一章 → missing；
     - ~~`beatId` 已存在 → missing~~；
       - **划掉那一条：不做**（提议卡 S4，2026-09-17）。理由和第 3 类 ⑥ 划掉「`chapterId` 已存在」那三条一字不差：
         `missing` 在卡上说的是「目标已经找不到」，而这一条要的是**新添**一个节拍；判定层再拦一道是第二份判定；
         真的闸在后端（`create_beat` 同一个 id 第二次回 409）。CONTROL 给 S4 的判据里就没有这一条，这里补上留痕。
         三处（守则、新添一章、新添节拍）同一口径，哪天要改就一起改。
     - 范围不为空时，它得还落在本章当前正文里、且不和当前节拍重叠，否则 drifted。
   - 写：`POST /chapters/{chapter_id}/beats`，请求体就是 `BeatBody`（`app.py:208`）：`{id: beatId, position, title, range: null 或 {start: rangeStart, end: rangeEnd}, color, tailFollowing}`。`position` 由接线层按 `afterId` 在本章节拍里换槽号。
   - 拼：payload 八个字段原样。
   - **T5-2 要改 `create_beat` 的插入语义**：
     - 今天它按给的 `position` 直接 INSERT（`manuscript.py:268–283`），插在中间会撞 `UNIQUE(chapter_id, position)`，回 422。
     - 改成和建章一样的「插入并顺延」：`0 ≤ position ≤ 本章节拍数`，之后的顺延一位（停车位做法照 `_insert_at`，`plan.py:109`）；超出范围 422。
     - 追加到末尾的现有调用不受影响。
7. **撤回**：
   - 判：
     - 节拍在，且还在 `chapterId` 这一章；
     - 标题、范围两格、颜色、`tailFollowing` 都 == application；
     - 没有任何引用的 `fromBeatId` 或 `toBeatId` 是它（`delete_beat` 不动引用，`manuscript.py:418`；不查就会留下指向空处的引用）。
   - 写：`DELETE /beats/{beat_id}`（不带 tombstone）。

##### 8. beat.remove

1. **kind**：`beat.remove` / `beatRemove`。
2. **工具**：`propose_beat_remove(beat_id: str, rationale: str)`。拒：节拍不在。
3. **payload**：`{beatId: string}`。target `{beatId}`；base `{chapterId, title}`。
4. **application**：`{kind: "beatRemove", targetId: string, tombstoneId: string}`。
5. **variant_group**：`{beatId}`。
6. **采纳**：
   - 判：节拍不在 → missing。
   - 写：`DELETE /beats/{beat_id}?tombstone=1`。回包从 `DeletionResponse` 换成新的 `BeatDeletionResponse(DeletionResponse)`，多一格 `tombstoneId: str | None = None`（照 `RelationDeletionResponse`，`response_models.py:443`）。
   - 指向它的引用照旧不动，墓碑也不带引用。
   - 拼：`targetId` = beatId；`tombstoneId` = 回包的。
7. **撤回**：同 4：`before-revert` → restore-removed → 落 `restored` → `/revert`。

##### 9. beat.move

1. **kind**：`beat.move` / `beatMove`。只在同一章里挪（节拍范围落在本章正文里，跨章没有意义）。
2. **工具**：`propose_beat_move(beat_id: str, after_id: str | None, rationale: str)`。拒：节拍不在；`after_id` 不是同一章的节拍，或就是它自己；挪完和现在一样。
3. **payload**：`{beatId, chapterId, afterId: string|null}`（chapterId 由工具从节拍查出）。target `{beatId}`；base `{chapterId, siblings}`。
4. **application**：`{kind: "beatMove", beatId: string, chapterId: string, before: {siblings: string[]}, after: {siblings: string[]}}`。照 `planNodeMove`；`siblings` 是这一章全部节拍的完整顺序。
5. **variant_group**：`{beatId}`。
6. **采纳**：
   - 判：节拍不在、已经不在 `chapterId`、`afterId` 不在这一章 → missing。
   - 写：`PUT /chapters/{chapter_id}/beats/order` `{beatIds}`（`BeatOrder`，`app.py:224`；`reorder_beats` 要求恰好是本章全部节拍，`manuscript.py:440`）。`beatIds` = 现有顺序去掉它，再插在 `afterId` 后。
   - 拼：`before.siblings` = 写之前的顺序；`after.siblings` = 发出去的 `beatIds`。
7. **撤回**：
   - 判：章在，且这一章现在的节拍顺序 == `after.siblings`。
   - 写：同一入口，`{beatIds: before.siblings}`。

##### 10. beat.range

1. **kind**：`beat.range` / `beatRange`。
2. **工具**：`propose_beat_range(beat_id: str, range_text: str | None, rationale: str)`。
   - `range_text` 的规则同 7；null 是清掉范围。
   - 拒：节拍不在；`range_text` 不唯一或没对齐；和本章别的节拍重叠；和现在一样。
3. **payload**：`{beatId, rangeStart: integer|null, rangeEnd: integer|null}`。target `{beatId}`；base `{chapterId, rangeStart, rangeEnd}`。
4. **application**：`{kind: "beatRange", beatId: string, before: {rangeStart: integer|null, rangeEnd: integer|null}, after: {rangeStart: integer|null, rangeEnd: integer|null}}`。不带 `chapterId`，理由见 6.1.8 第 1 条。
5. **variant_group**：`{beatId}`。
6. **采纳**：
   - 判：
     - 节拍不在 → missing；
     - 现在的范围 ≠ base 的两格 → drifted；
     - 新范围不为空时，要还落在本章当前正文里、不和当前别的节拍重叠，否则 drifted。
   - 写：`PATCH /beats/{beat_id}` `{range: null 或 {start, end}}`（`BeatPatch`，`app.py:217`；`update_beat` 会按正文长度和别的节拍核，`manuscript.py:380–383`）。
   - 拼：`before` = 写之前的范围；`after` = payload 的两格。
7. **撤回**：
   - 判：节拍在；现在的范围 == `after`；`before` 不为空时，它落在本章当前正文里、且不和本章当前别的节拍重叠。
   - 写：`PATCH /beats/{beat_id}` `{range: before}`。

##### 11. beat.split

1. **kind**：`beat.split` / `beatSplit`。
2. **工具**：`propose_beat_split(beat_id: str, at_text: str, new_title: str, rationale: str)`。
   - `at_text` 在本章正文里恰好出现一次，X = 它的起点。
   - 拒：
     - 节拍不在；没有范围；
     - X 不满足 `rangeStart < X < rangeEnd`；
     - X 不在段首（前一个字不是 `\n`）：拆出来的新节拍起点也得按段对齐；
     - 新标题 strip 后为空。
3. **payload**：`{beatId, newBeatId, offset: integer, newTitle, preview: {before: BeatStructure, after: BeatStructure}}`。参与的节拍：before `[beatId]`，after `[beatId, newBeatId]`。target `{beatId}`；base = `preview.before`。
4. **application**：`{kind: "beatSplit", beatId: string, newBeatId: string, offset: integer, newTitle: string, before: BeatStructure, after: BeatStructure}`（照 chapterSplit 带 offset、newTitle）。
5. **variant_group**：按被拆的那一个，`{beatId}`。
6. **采纳**：
   - 判：节拍不在 → missing；这一章现在的 `BeatStructure`（参与节拍 `[beatId]`）≠ base → drifted；~~`newBeatId` 已存在 → missing~~。
     - **划掉那一条：不做**（提议卡 S7，2026-09-17），理由与上面第 5 类 ⑥ 一字不差（后端 `split_beat` 的 `_new_id` 回 409 `duplicate_id`）。drifted 同样不给采纳。
   - 写：先冲掉这一章的正文保存，再调 `POST /beats/{beat_id}/split` `{newBeatId, offset, newTitle}`；`before` / `after` 抄回包。
7. **撤回**：restore-structure，同 5。

##### 12. beat.merge

1. **kind**：`beat.merge` / `beatMerge`。
2. **工具**：`propose_beat_merge(beat_ids: list[str], keep_beat_id: str, rationale: str)`。拒：
   - 少于两个；有重复；有节拍不在；不在同一章；
   - 按 `position` 不相邻，或没按先后给；
   - 有一个没范围；
   - 范围没有按先后递增（前一个的 end ≤ 后一个的 start）；
   - 合并后的范围 `[第一个 start, 最后一个 end)` 和组外节拍重叠；
   - `keep_beat_id` 不在里面。
3. **payload**：`{beatIds: string[], keepBeatId: string, preview: {before: BeatStructure, after: BeatStructure}}`。参与的节拍：before = `beatIds`，after = `[keepBeatId]`。target `{beatIds}`；base = `preview.before`。
4. **application**：`{kind: "beatMerge", beatIds: string[]（≥ 2，有序）, keepBeatId: string, before: BeatStructure, after: BeatStructure}`。
5. **variant_group**：`{beatIds}`（有序）。
6. **采纳**：现状 ≠ base → drifted；调 `POST /beats/merge` `{beatIds, keepBeatId}`；`before` / `after` 抄回包。
   - 判（提议卡 S8）：所在章照后端取法，`beatIds[0]` 现在在哪一章；它或任一节拍不在 → missing；那一章的 `BeatStructure`（参与 `beatIds`）≠ base 或现算不出 → drifted，不给采纳。写前冲掉这一章的正文保存、往返期间冻结这一章。
7. **撤回**：restore-structure。前端先判照 `restore_beat_merge` 两道：`after.chapterId` 里 `[keepBeatId]` 的现状 == `after`，并且被并掉的节拍 id 本地都不存在。

#### 6.1.2 采纳一致性（`change_set.py`）

**闭集**：`_APPLICATION_KINDS`（`:320`）加 12 个；`_validate_application` 的 `fields`（`:370`）加 12 条。键集合恰好是：

| application kind | 键 |
|---|---|
| `chapterRename` | `kind, chapterId, before, after` |
| `chapterMove` | `kind, chapterId, before, after` |
| `chapterAdd` | `kind, chapterId, volumeId, afterId, title, text, outline` |
| `chapterRemove` | `kind, targetId, tombstoneId` |
| `chapterSplit` | `kind, chapterId, newChapterId, offset, newTitle, before, after` |
| `chapterMerge` | `kind, chapterIds, keepChapterId, before, after` |
| `beatAdd` | `kind, beatId, chapterId, afterId, title, rangeStart, rangeEnd, color, tailFollowing` |
| `beatRemove` | `kind, targetId, tombstoneId` |
| `beatMove` | `kind, beatId, chapterId, before, after` |
| `beatRange` | `kind, beatId, before, after` |
| `beatSplit` | `kind, beatId, newBeatId, offset, newTitle, before, after` |
| `beatMerge` | `kind, beatIds, keepBeatId, before, after` |

**逐类的类型检查**（都在 `_validate_application` 里，只按驼峰 kind 分支）：

- **公共字符串检查**（`:391`）的豁免集合加上 `volumeId`、`offset`、`rangeStart`、`rangeEnd`、`tailFollowing`、`chapterIds`、`beatIds`；可空字符串那道（`:414`）加上 `volumeId`。整数一律 `isinstance(x, int) and not isinstance(x, bool)`。
- **`chapterRename`**：before、after 的键恰好 `{title}`，值是 string。
- **`chapterMove`**：before、after 的键恰好 `{volumeId, siblings}`；`volumeId` 是 string 或 null；`siblings` 是无重复的 string 数组，且含 `chapterId`。
- **`chapterAdd`**：`volumeId`、`afterId` 是 string 或 null；`title` strip 后非空。
- **`chapterRemove`、`beatRemove`**：`tombstoneId` 非空，并进现有那一支（`:451`）。
- **`chapterSplit`**：
  - `offset` 是整数且 ≥ 1；
  - before、after 都过 `_chapter_structure`（见下）；
  - `before.chapters` 的 id 恰好 `[chapterId]`；`after.chapters` 的 id 恰好 `[chapterId, newChapterId]`。
- **`chapterMerge`**：
  - `chapterIds` 是 ≥ 2 个、无重复的 string；`keepChapterId` 在里面；
  - `before.chapters` 的 id 恰好 == `chapterIds`；`after.chapters` 的 id 恰好 `[keepChapterId]`。
- **`beatAdd`**：范围两格同为 null，或同为整数且 `0 ≤ rangeStart < rangeEnd`；`tailFollowing` 是 boolean；`afterId` 是 string 或 null；`title` strip 后非空。
- **`beatMove`**：before、after 的键恰好 `{siblings}`；无重复的 string 数组，且含 `beatId`。
- **`beatRange`**：before、after 的键恰好 `{rangeStart, rangeEnd}`，同上的成对规则。
- **`beatSplit`**：
  - `offset` 是整数且 ≥ 1；
  - before、after 都过 `_beat_structure`；
  - `before.beats` 含 `beatId`、不含 `newBeatId`；`after.beats` 两个都含。
- **`beatMerge`**：
  - `beatIds` 是 ≥ 2 个、无重复的 string；`keepBeatId` 在里面；
  - `before.beats` 含全部 `beatIds`；`after.beats` 含 `keepBeatId`，不含其余任何一个。
- **`_chapter_structure(v)`**：
  - 键恰好 `{volumeId, siblings, chapters, beats, textRefs}`；
  - `siblings` 是无重复的 string 数组；
  - `chapters` 每一项过 `ChapterRow`（键恰好、类型对），id 都在 `siblings` 里，`volumeId` 都 == 结构的 `volumeId`；
  - `beats` 每一项过 `BeatRow`，`chapterId` 都是 `chapters` 里的；
  - `textRefs` 每一项过 `TextRefRow`。
- **`_beat_structure(v)`**：键恰好 `{chapterId, beats, textRefs}`；`beats` 每一项过 `BeatRow`，且 `chapterId` 都 == 结构的 `chapterId`；`textRefs` 每一项过 `TextRefRow`。

**`APPLICATION_TO_PROPOSAL_KIND`**（`:458`）加 12 对：

`"chapterRename": "chapter.rename"`、`"chapterMove": "chapter.move"`、`"chapterAdd": "chapter.add"`、`"chapterRemove": "chapter.remove"`、`"chapterSplit": "chapter.split"`、`"chapterMerge": "chapter.merge"`、`"beatAdd": "beat.add"`、`"beatRemove": "beat.remove"`、`"beatMove": "beat.move"`、`"beatRange": "beat.range"`、`"beatSplit": "beat.split"`、`"beatMerge": "beat.merge"`。

现有两道 kind 对照（`:480–484`）查的就是这张表，加上之后自然管到 12 类：点号提议配错驼峰 application、驼峰 application 配错提议，都 422。

**采纳绑定**（`update_status`，`:478` 起）：

- application 的下列字段必须等于该条目**当前** payload 的同名字段；不等 → 422 `bad_application`，条目仍是 pending。
- 采纳时从作品读到的真实 before，一律不比。

| kind | 比 | 不比 |
|---|---|---|
| `chapterRename` | `chapterId`；`after.title` == `payload.title` | `before` |
| `chapterMove` | `chapterId`；`after.volumeId` == `payload.volumeId`；`after.siblings` 里 `chapterId` 紧跟在 `payload.afterId` 之后（afterId 为 null 时它排第一） | `before`；`after.siblings` 里别的章 |
| `chapterAdd` | `chapterId`、`volumeId`、`afterId`、`title`、`text`、`outline` 全等 | — |
| `chapterRemove` | `targetId` == `payload.chapterId`；照 `:497` 核墓碑存在、kind 与 targetId 对得上（那一处的集合加 `chapterRemove`、`beatRemove`） | — |
| `chapterSplit` | `chapterId`、`newChapterId`、`offset`、`newTitle` | `before`、`after`（6.1.8 第 2 条） |
| `chapterMerge` | `chapterIds`（有序全等）、`keepChapterId` | `before`、`after` |
| `beatAdd` | `beatId`、`chapterId`、`afterId`、`title`、`rangeStart`、`rangeEnd`、`color`、`tailFollowing` 全等 | — |
| `beatRemove` | `targetId` == `payload.beatId`；墓碑核对同上 | — |
| `beatMove` | `beatId`、`chapterId`；`after.siblings` 里 `beatId` 紧跟在 `payload.afterId` 之后 | `before` |
| `beatRange` | `beatId`；`after.rangeStart`、`after.rangeEnd` 都 == payload | `before` |
| `beatSplit` | `beatId`、`newBeatId`、`offset`、`newTitle` | `before`、`after` |
| `beatMerge` | `beatIds`（有序全等）、`keepBeatId` | `before`、`after` |

**分组**（`append_item`，`:224` 起）只按点号 kind 加分支：

| 提议 kind | `group_target` |
|---|---|
| `chapter.rename`、`chapter.move`、`chapter.remove`、`chapter.split` | `{"chapterId": …}` |
| `chapter.add` | `{"volumeId": …, "title": 空白折叠后的标题}` |
| `chapter.merge` | `{"chapterIds": [...]}`（有序） |
| `beat.remove`、`beat.move`、`beat.range`、`beat.split` | `{"beatId": …}` |
| `beat.add` | `{"chapterId": …, "title": 空白折叠后的标题}` |
| `beat.merge` | `{"beatIds": [...]}`（有序） |

- 有几类的 target 恰好就是分组键，默认 `group_target = target` 也会得到一样的结果。仍然每类写显式分支。
- 理由：target 以后加一个键，分组不会跟着悄悄变。T6 的 e4b 就是这种等价变异。

**照旧能采纳**：协作栏 13 类（`chapter` … `relationRemove`）和 T6 三类（`writingRuleAdd`、`materialEdit`、`materialAdd`）的采纳、校验、绑定一行不改；每一步都跑跨层回归（implement 2.1）。

**payload 不给改**：

- `PATCH /change-items/{item_id}/payload`（作者「改一改」）对这 12 类回 422。
- 理由：拆、合的预览是按提议时的作品算的，改了意图字段预览就不对了；其余 10 类要改，重新提议就行。
- T10 不给这 12 类开「改一改」。

#### 6.1.3 拆、合的规则

规划和执行分两层：

- **规划**：`plan_chapter_split(structure, offset, new_chapter_id, new_title)`、`plan_chapter_merge(structure, chapter_ids, keep_id)`、`plan_beat_split(structure, text, offset, new_beat_id, new_title)`、`plan_beat_merge(structure, beat_ids, keep_id)`。都是纯函数：吃 6.1.0 的结构，吐 after 结构，规则不满足抛 `StructureRuleError`（`PlanConstraintError` 的子类）。
- **执行**：工具拿它算预览，组合入口拿它算要写的行。同一个函数、同一个输入，得同一个输出（6.1.8 第 2 条）。
- 所有偏移、长度按 UTF-16。

**拆章**（章 c，所在组 v，位置 p，正文 T，拆分点 X，新章 id n，新标题 t）

- 前提：`0 < X < utf16_len(T)`，X 不在代理对中间；没有节拍 `rangeStart < X < rangeEnd`；t 规整后非空且稳定；n 不存在（存在 → 409）。
- **正文**：c 留 `T[:X]`，n 得 `T[X:]`，不删不补。c 的 `version` + 1；n 的 `version` = 0。
- **新章**：`volumeId` = v；`timePointId` = c 的；标题 = 规整后的 t；章纲 = ""。n 紧跟 c，组里 c 之后的兄弟顺延一位（`siblings` 在 c 后插入 n）。
- **节拍**：
  - 范围不为空且 `rangeStart ≥ X` 的挪进 n：`chapterId` = n，范围两格各减 X；
  - 范围不为空且 `rangeEnd ≤ X` 的留下；
  - 没有范围的留在 c；
  - 挪走的节拍 id、标题、颜色、`tailFollowing` 不变；
  - c 和 n 各自按原先后重编 `position` 为 0, 1, 2…
- **引用**：逐条、逐端看：这一端的 `beatId` 是挪走的节拍 → 这一端的 `chapterId` 改成 n；否则这一端不动，只锚章的那一端留在 c。

**合章**（组里相邻的 c1…ck，k ≥ 2，保留 K）

- 前提：都在（缺一个 → 404）；同一组；在组里相邻且照组里先后给；无重复；K 在里面。否则 422。
- **正文**：K 的正文 = `T1 + T2 + … + Tk`，直接拼接，不加分隔；标题、章纲、钉点用 K 的；`version` + 1。
- **位置**：组的最终顺序 = 原 `siblings` 里把 c1…ck 这一段换成 K 一个。K 占 c1 原来的槽，之后的兄弟前移。
- **节拍**：
  - ci 的每个节拍 `chapterId` 改成 K；
  - 范围不为空的，两格各加 `off_i = utf16_len(T1) + … + utf16_len(T(i-1))`；
  - `position` 按「c1 的节拍按原先后，再 c2 的……」重编为 0, 1, 2…
- **引用**：两端 `chapterId` 是被并章的，改成 K；`beatId` 不变（节拍连 id 一起过来了）。
- **删除**：删掉 K 之外的章（此时它们名下已无节拍、无引用，不会级联删到东西）。

**拆节拍**（节拍 b，章 c，范围 [s, e)，位置 q，拆分点 X，新节拍 id nb，新标题 t）

- 前提：b 有范围；`s < X < e`；X 在段首（X 前一个 UTF-16 码元是 `\n`）；X 不在代理对中间；t strip 后非空；nb 不存在（存在 → 409）。
- **结果**：
  - b 的范围改成 [s, X)，`tailFollowing` 改成 false；
  - nb：`chapterId` = c，`position` = q + 1，标题 = t，范围 [X, e)，颜色 = b 的，`tailFollowing` = b 原来的；
  - c 里 q 之后的节拍顺延一位。
- **引用**：`toBeatId` 是 b 的，改成 nb；`fromBeatId` 是 b 的不动（一段引用的结尾落在后半截）。

**合节拍**（同一章里按 position 相邻的 b1…bk，k ≥ 2，保留 K）

- 前提：
  - 都在（缺一个 → 404）；同一章；按 position 相邻且照先后给；无重复；
  - 都有范围；范围递增（`b(i).rangeEnd ≤ b(i+1).rangeStart`）；
  - 合并后的范围 `[b1.rangeStart, bk.rangeEnd)` 不和组外节拍重叠；
  - K 在里面。
  - 否则 422。
- **结果**：K 的范围 = `[b1.rangeStart, bk.rangeEnd)`；标题、颜色、`tailFollowing` 用 K 的；K 之外的删掉。
- **位置**：本章按原先后重编，K 占 b1 原来的槽。
- **引用**：`fromBeatId` 或 `toBeatId` 是被并节拍的，改成 K（`chapterId` 不变）。

#### 6.1.4 四个组合入口

四个入口只管采纳。共同的规矩：

- 路由写在 `app.py`，路径参数写 `{chapter_id}`、`{beat_id}`；照现有写法 `response_model=None, responses={200: {"model": …}}`，好让 `schema.ts` 生成类型。
- 请求模型都是 `StrictRequest`，多一个键就 422 `invalid_request`。
- **一个 `BEGIN IMMEDIATE` 事务**：
  1. `before` = capture（参与的章 / 节拍，按 before）；
  2. 调 6.1.3 的规划，照结果写库；
  3. `after` = capture（按 after 的参与者**从库里回读**，不拿规划结果顶替）；
  4. bump 一次 revision；
  5. commit。
  - 任何一步抛错，整体 rollback：作品不动，revision 不变。
- 照常过 generation 守卫和每日 `history_write_guard`（`app.py:517`），不另建版本。
- **错误**：
  - id 不存在：`NotFoundError` → 404 `{"error": "not_found"}`（`app.py:613`）；
  - 规则不满足：新的 `StructureRuleError(PlanConstraintError)` → 422 `{"error": "constraint_violated", "detail": 原因码}`（`app.py:631`）；
  - 预铸 id 已被占：`DuplicateIdError` → 409 `duplicate_id`（`app.py:617`）。
- 回包里的 `before`、`after` 就是 application 里的那两个，前端原样抄，不自己拼。

| 入口 | 请求体（恰好这些键） | 回包 | 404 | 422 的原因码 |
|---|---|---|---|---|
| `POST /chapters/{chapter_id}/split` | `ChapterSplitBody {newChapterId: str, offset: int, newTitle: str}` | `ChapterStructureChange {revision: int, before: ChapterStructure, after: ChapterStructure}` | 章 | `offset_out_of_range`、`offset_splits_surrogate`、`beat_crosses_offset`、`title_blank`、`title_unstable`、`invalid_id` |
| `POST /chapters/merge` | `ChapterMergeBody {chapterIds: list[str], keepChapterId: str}` | `ChapterStructureChange` | 任一章 | `too_few`、`duplicate_ids`、`not_same_group`、`not_adjacent_in_order`、`keep_not_in_group` |
| `POST /beats/{beat_id}/split` | `BeatSplitBody {newBeatId: str, offset: int, newTitle: str}` | `BeatStructureChange {revision: int, before: BeatStructure, after: BeatStructure}` | 节拍 | `no_range`、`offset_out_of_range`、`offset_splits_surrogate`、`not_paragraph_start`、`title_blank`、`invalid_id` |
| `POST /beats/merge` | `BeatMergeBody {beatIds: list[str], keepBeatId: str}` | `BeatStructureChange` | 任一节拍 | `too_few`、`duplicate_ids`、`not_same_chapter`、`not_adjacent_in_order`、`missing_range`、`ranges_not_ascending`、`range_overlap`、`keep_not_in_group` |

- 各入口的「参与者」：拆章 before `[chapter_id]`，after `[chapter_id, newChapterId]`；合章 before `chapterIds`，after `[keepChapterId]`；拆节拍 before `[beat_id]`，after `[beat_id, newBeatId]`；合节拍 before `beatIds`，after `[keepBeatId]`。
- `ChapterStructure`、`BeatStructure`、三种行形状都写成 `response_models.py` 里的模型，名字就叫这几个。

#### 6.1.5 撤回

**每一类前端的步骤**

| 类 | 步骤 |
|---|---|
| rename、move、add（章与节拍）、`beat.range` | `before-revert` 存档点 → 照 6.1.1 ⑦ 判 → 用采纳时的写入口逆写 → `POST /change-items/{item_id}/revert` |
| `chapter.remove`、`beat.remove` | `before-revert` → `POST /change-items/{item_id}/restore-removed` → 落 `restored` → `/revert` |
| `chapter.split`、`chapter.merge`、`beat.split`、`beat.merge` | `before-revert` → `POST /change-items/{item_id}/restore-structure` → 落 `restored` → `/revert` |

- restore-removed 和 restore-structure 都不改条目状态，前端落定之后再调 `/revert`（`writes.ts:1852` 的写法）。
- `before-revert` 存档点由前端在调这些入口之前先建；这两个入口和 `/revert` 都在 `history_write_guard` 的跳过列表里。

**`POST /change-items/{item_id}/restore-structure`**（新；无请求体；服务端只读这条已采纳条目上的 application，不收前端交来的 before）

前置判定依次是（照 restore-removed，`app.py:1059–1101`）：

1. 条目不在 → 404 `change item not found`；
2. `status == "reverted"` → 409 `{"error": "already_reverted"}`；
3. `status != "adopted"` → 409 `not_adopted`；
4. application 不是 dict → 409 `no_application`；
5. `kind` 不在 `{chapterSplit, chapterMerge, beatSplit, beatMerge}` → 409 `unsupported_kind`；
6. 进一个 `BEGIN IMMEDIATE` 事务，按 `application.after` 的参与者取现状结构，和 `application.after` 逐字比：
   - 章类取 `capture_chapter_structure(after.chapters 的 id)`；
   - 节拍类取 `capture_beat_structure(after.chapterId, after 里参与的节拍)`。
   - 另外查：只在 before 里出现的 id（合并删掉的章 / 节拍）现在都不存在。
   - 任一不等 → rollback → 409 `{"error": "already_modified", "detail": [原因…]}`，作品不动。
7. 按 `application.before` 写回，顺序是：
   - 把涉及的章（按组）和节拍（按章）停到负数位；
   - 只在 before 里的章（合章撤回）照 before 行 INSERT；
   - 两边都有的章照 before 行 UPDATE：`text`、`title`、`outline`、`time_point_id`、`volume_id`；正文变了 `version` + 1；
   - 节拍：两边都有的照 before 行 UPDATE；只在 before 里的 INSERT（合节拍撤回）；只在 after 里的 DELETE（拆节拍撤回）；
   - 引用两端照 before 行 UPDATE；
   - DELETE 只在 after 里的章（拆章撤回）。删前断言它名下已无节拍、无引用；
   - 组的顺序照 `before.siblings` 写，节拍位置照 before 行写。
8. 写完按 before 的参与者回读，必须 == `application.before`；不等视为内部错误，rollback，回 500。
9. bump 一次 revision，commit。

回包：`RestoreStructureResponse {revision: int, restored: ChapterStructure 或 BeatStructure}`，`restored` 就是第 8 步回读的结构。

路由加进跳过列表：`app.py:524` 的 `endswith(("/restore-removed", "/revert"))` 加上 `"/restore-structure"`。

**前端把结构落进本地 state**（采纳时落回包的 `after`，撤回时落 `restored`）

- 章按 id 覆盖：`wordCount` 由前端按正文数（前端本来就一律数正文）；`version` 后端不回传，照旧。
- 节拍按章整组覆盖：`rangeStart`、`rangeEnd` 换回 `range: null 或 {start, end}`。
- 引用按 id 覆盖到 `nodeId` 那个计划节点下。
- 采纳时 before 有、after 没有的章 / 节拍，从本地删掉；撤回时反过来（application.after 有、restored 没有的删掉）。
- 组里的顺序照 `siblings`。

#### 6.1.6 墓碑

**删除入口**

- `DELETE /chapters/{chapter_id}?tombstone=1`：`delete_chapter(package, chapter_id, *, tombstone=False)`。回包 `ChapterCascadeDeletionResponse` 加 `tombstoneId: str | None = None`。
- `DELETE /beats/{beat_id}?tombstone=1`：`delete_beat(package, beat_id, *, tombstone=False)`。回包换成 `BeatDeletionResponse`。
- 两个都照 `delete_time_node`（`timeline.py:274–308`）：在同一个写事务里、删之前 capture；commit 之后用 collab 连接 `save`；回包带 `tombstoneId`。不带参数的删除，回包和行为都不变。

**payload**（行用 6.1.0 的三种形状，驼峰；现有三类墓碑存的是原始库行、下划线，这两类不跟）

- `chapterRemove`：`{v: 1, chapter: ChapterRow, beats: BeatRow[], textRefs: TextRefRow[], siblingsAfter: string[]}`
  - `beats`：这一章全部节拍，按 `position`。
  - `textRefs`：from 或 to 在这一章的全部引用，按 id。`delete_chapter` 会删掉它们（`manuscript.py:187`），而且**不会**重编同一计划节点下剩下的引用的 `position`，空位留着。
  - `siblingsAfter`：删掉之后同组的顺序。
- `beatRemove`：`{v: 1, beat: BeatRow, siblingsAfter: string[]}`
  - `siblingsAfter`：删掉之后这一章的节拍顺序。
  - 不带引用：`delete_beat` 不动引用（`manuscript.py:418`）。

**复原前提**（`tombstone.validate` 按 kind 分派；任一不满足 → 409 `already_modified`，作品不动）

- `chapterRemove`：
  1. 章 id 现在不存在；
  2. `chapter.volumeId` 为 null，或那一卷在；
  3. 那一组现在的顺序 == `siblingsAfter`；
  4. `chapter.timePointId` 为 null，或那个时刻在；
  5. 墓碑里每个节拍 id 现在都不存在；
  6. 墓碑里每条引用：
     - id 现在不存在；
     - 所属计划节点 `nodeId` 在；
     - 不在这一章的那一端：章在，`beatId`（若有）在那一章；
     - `timePointId` 为 null 或在；
     - `(nodeId, position)` 现在空着。
  7. 以上合起来就是「没有同 id 重建」。
- `beatRemove`：
  1. 节拍 id 现在不存在；
  2. 所属章在；
  3. 这一章现在的节拍顺序 == `siblingsAfter`；
  4. 范围不为空时，它落在这一章当前正文里（UTF-16），且不和现有节拍重叠。

复原用 `_insert_rows` 原样插，不补这几条就会插出悬空的 id，或违反范围规则的行。

**复原写法**

- 章：按 `chapter.position` 插回它的组（`siblingsAfter` 在该处插入它，整组重编），再原样插节拍、引用。
- 节拍：按 `beat.position` 插回，本章重编。
- 各 bump 一次 revision。

**restore-removed 与采纳的改动**

- `app.py:1076` 的白名单加 `chapterRemove`、`beatRemove`。取墓碑、核 kind 与 targetId 那一段照旧。
- `change_set.py:497` 采纳时核墓碑的集合加这两类。
- 回包 `restored`（`RestoredRows`，`response_models.py:410`）原有六格不变，加三格；别的 kind 这三格回空数组：
  - `chapters: Chapter[]`：GET /work 章的形状，带 `text` 和嵌套 `beats`；复原的那一章。
  - `beats: RestoredBeat[]`：`{chapterId, id, position, title, range, color, tailFollowing}`；beatRemove 复原的那一个。
  - `textRefs: RestoredTextRef[]`：`{nodeId, id, position, from: {chapterId, beatId}, to: {chapterId, beatId}, timePointId}`。
- 前端（T10）要改的两处：
  - `writes.ts` 的 `isRestoreRemovedResponse` 认这三格；
  - `session.tsx:3779` 的 `applyRestored`：
    - 章插回它的组，放在 `position` 处，组内重编（照它对时刻的那一段）；
    - 节拍插回它的章，同理；
    - 引用挂回 `nodeId` 那个计划节点的 refs，按 `position` 放，不重编。

#### 6.1.7 工具登记与摘要

- 每一步登记工具时，同一个提交里同步四处：
  - `agent.py` 的 `_register_tools`；
  - `contracts/agent-tools.json`（参数名单照 6.1.1 ②）；
  - `frontend/src/agent/toolNames.ts` 的中文名；
  - `frontend/src/agent/toolSummary.ts` 的句子。
- 少一处，`npm run verify` 里「合同里的每一个工具都查得到中文名」和摘要「甲 / 乙」就会红。T6 的先例：`e73d105` 同一个提交里带了这两个前端文件。
- 句子照现有结构提议的规矩：只说**动的是哪一个、落到哪儿**，不印新名字、新正文。理由见 `toolSummary.ts:1133` 起那段：提议还没落地，印新名字作者在屏幕上找不到它。
  - 内容参数进 `PARAM_NOT_IN_SENTENCE`，一个参数一条理由。
  - `rationale` 照同文件里 `propose_time_point_move` 那一条的处理原样照抄。
- 卷名：`toolSummary` 今天没有查卷的 lookup。`VariantAWrite.tsx` 里的 `lookupChapterName` 多认一种 id：卷 id 回卷名。类型 `LookupChapterName` 不变，调用点不变；查不到退回 id。
- 下表记号：
  - {章}：`lookupChapterName(id)`，查不到用 id；
  - {节拍}：`lookupBeatTitle(id)`，查不到用 id；
  - {卷}：`lookupChapterName(volume_id)`，`volume_id` 为 null 写「卷外」；
  - 落点照 `placementClause`（`toolSummary.ts:1126` 那种写法）：`after_id` 为 null 写「排在最前」，否则「排在「{…}」之后」。

| 工具 | 中文名 | 句子 | 不进句子的参数（理由） |
|---|---|---|---|
| `propose_chapter_rename` | 提议改章名 | `提议改章名 · {章}` | `title`（内容） |
| `propose_chapter_move` | 提议挪章 | `提议挪章 · {章} · 到{卷} · {落点}` | — |
| `propose_chapter_add` | 提议新添一章 | `提议新添一章 · 到{卷} · {落点}` | `title`、`text`、`outline`（内容） |
| `propose_chapter_remove` | 提议删章 | `提议删章 · {章}` | — |
| `propose_chapter_split` | 提议拆章 | `提议拆章 · {章} · 从「{at_text 前 8 字}」起` | `new_title`（内容） |
| `propose_chapter_merge` | 提议合并章 | `提议合并章 · {章}、{章}… · 保留{章}` | — |
| `propose_beat_add` | 提议新添节拍 | ~~`提议新添节拍 · 在{章} · {落点} · {从「{range_text 前 8 字}」起，或「暂不定范围」}`~~ `提议新添节拍 · 在{章} · {落点} · {〈引文〉，或「还没定范围」}`（CONTROL 2026-09-17：〈引文〉= `从「首 8 字」到「尾 8 字」`，不超过 16 字整段引 `「…」`，换行折成空格；和提议卡「范围」那一行是同一个函数 `quoteBeatRange`。只引起点的话，只改末端的范围两侧逐字一样，作者看不出动了什么；「暂不定范围」改成卡上那一句） | `title`（内容）、`color`、`tail_following`（外观与尾随设置，变更清单完整显示） |
| `propose_beat_remove` | 提议删节拍 | `提议删节拍 · {节拍}` | — |
| `propose_beat_move` | 提议挪节拍 | `提议挪节拍 · {节拍} · {落点}` | — |
| `propose_beat_range` | 提议改节拍范围 | ~~`提议改节拍范围 · {节拍} · {从「{range_text 前 8 字}」起，或「清掉范围」}`~~ `提议改节拍范围 · {节拍} · {改为〈引文〉，或「清掉范围」}`（CONTROL 2026-09-17：〈引文〉同上一行、同一个函数；摘要说的是动作，所以带「改为」，卡上那一行说的是状态，不带。实现原先是 `改为「{前 12 字}」` / `清除范围`，和这一格、和卡上都对不上，一并改齐） | — |
| `propose_beat_split` | 提议拆节拍 | `提议拆节拍 · {节拍} · 从「{at_text 前 8 字}」起` | `new_title`（内容） |
| `propose_beat_merge` | 提议合并节拍 | `提议合并节拍 · {节拍}、{节拍}… · 保留{节拍}` | — |

#### 6.1.8 另定的几处（附理由）

1. **`beat.range` 的写入口用 `PATCH /beats/{beat_id}`，application 不带 `chapterId`。**
   - 一条提议只改一个节拍的范围。
   - `PUT /chapters/{chapter_id}/beat-ranges` 要求带齐本章**全部**节拍的范围（`manuscript.py:314`）。用它，前端就得把别的节拍的当前范围一起发：
     - 一次读改写，会覆盖别处对别的节拍的改动；
     - 撤回也变成整章的写。
   - 它存在是为了一批里挪相邻的边界（`manuscript.py:297` 的 docstring），单条提议用不上。
   - `PATCH` 会核「落在正文里、不和别的节拍重叠」（`manuscript.py:380–383`），正是这一条要的。
   - 不带 `chapterId`：`PATCH` 用不着它；撤回判定按 beatId 从当前作品查所属章。节拍换章只会经拆章 / 合章，那两种同时会改范围，严格比本来就过不了。
2. **拆、合的预览和采纳回包：同一个规划函数，采纳时只比意图字段。**
   - `payload.preview` 和采纳回包的 `before` / `after` 由同一个纯函数算（6.1.3），同一个输入就得同一个输出。
   - `preview.before` 是提议时的现状，也就是 base。T10 在采纳前拿现状和它逐字比，不等就 drifted，不给采纳；等了才调组合入口，这时回包的 before == `preview.before`、after == `preview.after`。
     - 前端落点：拆 / 合**四类**共用 `changeList.ts` 的 `structureVerdict`（S7 接拆分时写的是「只拆章 / 拆节拍两类」，S8 合并两类接上之后扩成四类；合并入口 `merge_chapters` / `merge_beats` 同样现取现算、不比 base）。
   - `update_status` 只比意图字段（id、`offset`、`newTitle`、有序的 id 组、keep），**不比 before / after**。
     - 理由：`update_status` 是在写入之后才被调的。这时再拒，只会留下一笔已经写进作品、却没有采纳记录（也就撤不了）的改动。
     - 拦截点只能在写入之前，也就是 T10 的 drifted 判定。
   - 回包的 before / after 是从库里回读的真实值，前端原样抄进 application。
3. **偏移用 UTF-16，并把 `_validate_range` 改成按 UTF-16 数**（6.1.0）。
4. **`create_beat` 改成「插入并顺延」**（6.1.1 的 7）。
5. **章标题在提议时规整，且要求规整稳定**（6.1.0）。
6. **删章 / 删节拍的回包加 `tombstoneId`；restore-removed 的 `restored` 加三格**（6.1.6）。不加，前端复原之后没东西可放。
7. **拆分和范围的工具参数用锚文字，不用 offset**（6.1.1 的 5、7、10、11）。
8. **范围与拆节拍的段落对齐**：`beat.add` / `beat.range` 的范围必须按段对齐；拆节拍的拆分点必须在段首。节拍范围的存储约定是「存的时候已按段对齐」。
9. **合节拍多两条前提：范围递增、合并后不和组外重叠**（6.1.1 的 12）。position 顺序和范围顺序今天没有约束绑在一起，只查「相邻、都有范围」会合出一段压住别的节拍的范围。
10. **12 类的 target、base，以及 T10 判 missing / drifted 的口径**（6.1.1 各类的 ③、⑥）。
11. **墓碑复原前提比派单多几条**（6.1.6）：章的钉点还在；引用另一端的节拍（若有）还在；引用所在的 `(nodeId, position)` 空着；节拍复原时范围仍落在正文里、不和现有节拍重叠。
12. **这 12 类的 payload 不给改**（6.1.2 末尾）。
13. **摘要要查卷名：扩 `lookupChapterName`**（6.1.7）。
14. **合并视图不收这 15 类。**
    - `contracts/structural-change-cases.json` 是叠加多条待定结构提议的规格，前后端共读（`backend/tests/test_structural_change.py`、`frontend/src/changeList.test.ts`），这 15 类不进这张表。
    - ~~T10 在 `CHANGE_KINDS`（`changeList.ts:1723`）登记这 12 行时新开 `family: "manuscript"`，`merge` 一律回 `{skip: "unrecognised"}`。~~ **2026-09-17（提议卡 S1）推翻，改成第三种 `shape: "record"`**（只有 `assess` / `locate`，没有 `merge`、没有 `family`）。
      - **为什么**：`family` 是 `StructuralKindSpec` 上的一格，所以「新开 `family: "manuscript"`」等于把这些行登记成 `shape: "structural"`；而结构族每加一行，`changeList.test.ts` 那道「covers every 结构族 row in the registry」就要求合同用例表里有它的用例。于是这一条自己的前半句（**这一族不进那张表**）和后半句（**登记成结构族**）互相打架：登记了就要补用例，补了就进了那张表，等于把这一族拖进前后端共读的另一套机器。
      - **意图三条仍然成立，而且是现成的路**：① `mergeChange` 本来就写着 `spec.shape !== "structural"` → `{skip: "unrecognised"}`，一个字不用改；② 那道结构族守卫只遍历 `shape === "structural"`，这一族不受它管，不必补合同用例；③ `locate` 的驱动分岔写的是 `spec.shape !== "structural"`，这一族的 `locate` 一律回 `null`，折叠层记一条 skip，不抛。
      - **代价**：这一族不能复用 `facesOf` / `renderValue` / `IdFamily` / `NAME_FIELD` 那套渲染（都拿 `structuralFamily(kind)` 分岔，对这一族回 `null`），所以它的 `assess` 自己拼 `Fields`，拼好之后仍然回 `StructuralDetail`——面板那一头一个字不用改。
      - 2026-09-17 在 `collab-sidebar-d` 上实跑过：`tsc --noEmit` 干净，`changeList.test.ts` 174 条全过，上面那两道守卫都没红。
    - **这一条原来写的是 12 类**（E2 那十二类）。这一稿管的是 **15 类**——多出 `material.edit`、`material.add`（E3）与 `writing.rule.add`（C1）。这三类同样不进合并视图、同样走第三种 `shape`，理由一样：payload 是几个字段一起说的一件事，叠加没有意义。
    - 章节结构提议的叠加画法留给 live mode 设计（design §7）。
15. **拆、合采纳前先冲掉相关章的正文保存**（6.1.1 的 5、6、11）。不然作者刚打的字可能在规划之后才落库，切在别处。
16. **payload、target、base、application 一律驼峰**（6.1.0）。
17. **生成器把「有默认值」的字段发成必填属性：要真可选，后端就得写 `| None`。**
    - `npm run api:generate` 对 `text: str = ""` 生成的是 `text: string`，只挂一句 `@default`。于是 `RequiredKeys<ChapterCreateBody>` 多出两个键，`Required<ChapterCreateBody>` 也比领域那一半宽。
    - CONTROL 2026-09-16 在游离树里实跑：照 `str = ""` 改完，`npm run verify` 红三处——`contract.ts:129` 的 `_ChapterCreateBodyRequired`、`contract.ts:263` 的 `_ChapterCreateBodyValues`，以及 `session.tsx:2598`（现有建章调用只传四个字段，typecheck 红）。
    - 写成 `str | None = None`，生成的是 `text?: string | null`（真可选）：`api:check` 过，`session.tsx` 一个字不用动，`_ChapterCreateBodyRequired` 照旧绿——它绿着，正好证明这两个键是可选的。
    - **T5 以后每加一个可选字段都照这条办**：后端写 `X | None = None`，落库时 `None` 当缺省值。`_ChapterCreateBodyRequired` 这类「今天哪几格必须发」的断言红了，先回头看后端是不是把可选写成了有默认值的必填，别去改断言。
