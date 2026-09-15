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
| `semantic_search` | `query: str`, `chapter_ids?: list[str]`, `limit?: int` | `mode: semantic\|keyword_fallback\|unavailable\|stale`, hits `{chapter_id, paragraph_start, paragraph_end, score, excerpt}` | 复用 `semantic_search.py`，A1；fallback 复用 `search_text` |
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
- `contextList.ts` 新增固定 section「写作守则」，放在设定/资料之后、正文上下文之前；`renderContextList()` 自动包含它，所以所有对话同享。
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
- variant group 由稳定的 thread/kind/direct-target 派生；follow-up 必须继承原 group，`derivedFromItemId` 只追溯。
- C1 不进 settings，不随时间投影；它是作品包中的可撤回内容。
- 新 kind 不允许绕过撤回 application / tombstone / history guard；没有安全逆操作就不能标记可撤回。
- 每个新工具都要有 toolSummary；缺摘要在测试中失败，不允许显示“未登记的工具”。

### 6.1 E2 后端合同细则

本节是 T5 后端与 T10 前端之间的合同。提议 kind 与 application kind 是两个闭集，不能混用：前者用于 `change_item.kind`、分组和提议路由，后者用于 `application.kind`、`_validate_application` 与 `APPLICATION_TO_PROPOSAL_KIND`。采纳时既校验 application 形状，也校验 application 中代表提议内容的字段与当前 item payload；`before` 是采纳时从作品读取的真实值，不参与该内容一致性比较。

| 提议 kind / 工具 | 参数与 payload | application schema | variant_group | 采纳写入口 | 撤回 / 墓碑 |
|---|---|---|---|---|---|
| `chapter.rename` / `propose_chapter_rename` | `chapter_id,title,rationale`; `{chapterId,before:{title},after:{title}}` | `{kind:"chapterRename",chapterId:string,before:{title:string},after:{title:string}}` | 章 id | `PATCH /chapters/{id}` | 严格校验 title=after 后写 before，随后 `/revert`；无墓碑 |
| `chapter.move` / `propose_chapter_move` | `chapter_id,volume_id,after_id,rationale`; `{chapterId,before:{volumeId,afterId},after:{volumeId,afterId}}` | `{kind:"chapterMove",chapterId:string,before:{volumeId:string|null,afterId:string|null},after:{volumeId:string|null,afterId:string|null}}` | 章 id | 章节排序写入口 | 严格校验卷与兄弟序列后移回；无墓碑 |
| `chapter.add` / `propose_chapter_add` | `volume_id,title,text,outline,after_id,rationale`; 后端预铸 `chapterId`，payload 含完整字段 | `{kind:"chapterAdd",chapterId,volumeId:string|null,title,text,outline:string,afterId:string|null}` | 卷 id + 规范化标题 | `POST /chapters`，使用提议 chapterId | 空级联才删；无墓碑 |
| `chapter.remove` / `propose_chapter_remove` | `chapter_id,rationale`; payload 含 chapterId 与删除前字段 | `{kind:"chapterRemove",chapterId:string,tombstoneId:string}` | 章 id | `DELETE /chapters/{id}?tombstone=1` | `restore-removed`；章节墓碑 |
| `chapter.split` / `propose_chapter_split` | `chapter_id,offset,new_title,new_id,beat_mapping,rationale`; new chapter id 后端预铸 | `{kind:"chapterSplit",chapterId,newChapterId:string,offset:number,beatMapping:object,before:object,after:object}` | 被拆章 id | `POST /chapters/{id}/split` | 现状严格等于 after 才调用合回复原入口；无墓碑 |
| `chapter.merge` / `propose_chapter_merge` | `chapter_ids,keep_id,rationale`; payload 按顺序保存 ids 与 before/after | `{kind:"chapterMerge",chapterIds:string[],keepChapterId:string,before:object,after:object}` | 按顺序排列的章 id 组 | `POST /chapters/merge` | 现状严格等于 after 才按 before 拆回；无墓碑 |
| `beat.add` / `propose_beat_add` | `chapter_id,title,body,after_id,rationale`; 后端预铸 beatId | `{kind:"beatAdd",beatId,chapterId,title,body,afterId:string|null}` | 章 id + 规范化标题 | `POST /beats`，使用提议 beatId | 空子引用才删；无墓碑 |
| `beat.remove` / `propose_beat_remove` | `beat_id,rationale`; payload 含删除前 beat | `{kind:"beatRemove",beatId:string,tombstoneId:string}` | beat id | `DELETE /beats/{id}?tombstone=1` | `restore-removed`；节拍墓碑 |
| `beat.move` / `propose_beat_move` | `beat_id,chapter_id,after_id,rationale`; payload before/after sibling order | `{kind:"beatMove",beatId,chapterId:string,before:{afterId:string|null},after:{afterId:string|null}}` | beat id | beat 排序写入口 | 严格兄弟序列后移回；无墓碑 |
| `beat.range` / `propose_beat_range` | `beat_id,start,end,rationale`; payload before/after range | `{kind:"beatRange",beatId,before:{start:number,end:number},after:{start:number,end:number}}` | beat id | `PATCH /beats/{id}` | 严格值相等后写 before；无墓碑 |
| `beat.split` / `propose_beat_split` | `beat_id,offset,new_id,rationale`; new beat id 后端预铸 | `{kind:"beatSplit",beatId,newBeatId:string,offset:number,before:object,after:object}` | 被拆 beat id | `POST /beats/{id}/split` | 现状严格等于 after 才合回复原；无墓碑 |
| `beat.merge` / `propose_beat_merge` | `beat_ids,keep_id,rationale`; payload 按顺序保存 ids 与 before/after | `{kind:"beatMerge",beatIds:string[],keepBeatId:string,before:object,after:object}` | 按顺序排列的 beat id 组 | `POST /beats/merge` | 现状严格等于 after 才按 before 拆回；无墓碑 |

上表的 12 行为 `chapter.add/remove/move/rename/split/merge` 与 `beat.add/remove/move/range/split/merge`；实施时不得登记任何 `beat.rename` kind。每个新增或 split 产生的 id 必须由后端在提议时预铸并贯穿 payload、application、写入口和回包，前端不得重铸。

#### 6.1 修订：严格 schema、历史守卫与组合撤回

以下规则覆盖上表中原先写作 `object`、只记 `afterId` 或“调用合回复原入口”的简写。

- `chapterSplit` 的 application 顶层键**恰好**为 `kind, chapterId, newChapterId, offset, beatMapping, before, after`；`chapterId/newChapterId` 为 string，`offset` 为非负 integer，`beatMapping` 为数组且每项顶层键恰好为 `oldBeatId,newBeatId,oldChapterId,newChapterId,oldOffset,newOffset`，其中四个 id 为 string、`newChapterId` 可为 null、偏移为非负 integer；`before/after` 顶层键恰好为 `chapter, volumeId, timePointId, position, text, outline, beats, textRefs`。两者均为对象：`chapter` 是 string，`volumeId/timePointId` 可为 string 或 null，`position` 为 integer，`text/outline` 为 string，`beats/textRefs` 为完整数组；每个 beat 和 text_ref 的键集合、字段类型按对应持久化 DTO 闭集定义。`after` 还必须含新章 id、切分后的 beat 列表和引用归属。
- `chapterMerge` 的 application 顶层键恰好为 `kind, chapterIds, keepChapterId, before, after`；`chapterIds` 为至少两个、顺序不可变的 string 数组，`keepChapterId` 为其中一个 string；`before/after` 顶层键均恰好为 `chapters, beats, textRefs, order`，四项均为完整数组，其中 `order` 为 string id 数组。`before` 保存每章整行、所有 beats、所有 text_refs 与兄弟顺序；`after` 保存合并后保留章整行、删除章 id、重映射后的 beats/text_refs 与顺序。
- `beatSplit` 的 application 顶层键恰好为 `kind, beatId, newBeatId, offset, before, after`；id 为 string，offset 为非负 integer；`before/after` 顶层键恰好为 `beat, chapterId, position, textRefs`，`chapterId` 为 string，position 为 integer，`beat` 为完整 beat 行，`textRefs` 为完整 text_ref 数组；`after` 必须包含原 beat 与新 beat 的完整行及引用归属。
- `beatMerge` 的 application 顶层键恰好为 `kind, beatIds, keepBeatId, before, after`；`beatIds` 为至少两个、顺序不可变的 string 数组，`keepBeatId` 为其中一个 string；`before/after` 顶层键均恰好为 `beats, chapterId, textRefs, order`，均为完整数组/字段，`order` 为 string id 数组；`before` 保存所有原 beat 与引用，`after` 保存保留 beat、被移除 id、合并正文与重映射引用。
- `chapterMove` application 改为 `{kind,chapterId,before:{volumeId:string|null,siblings:string[]},after:{volumeId:string|null,siblings:string[]}}`；`beatMove` 改为 `{kind,beatId,before:{chapterId:string,siblings:string[]},after:{chapterId:string,siblings:string[]}}`。这两个列表是完整同容器兄弟 id 顺序，不是单一 `afterId`；若产品允许跨章移动，before/after 的 `chapterId` 分别保存原章与新章。
- `chapterRemove` 与 `beatRemove` application 统一为 `{kind,targetId:string,tombstoneId:string}`。`restore-removed` 用 `targetId` 与墓碑 `targetId`、kind 三方核对；`tombstone.py` 的 `capture`、`validate`、`restore` 增加 `chapterRemove` 与 `beatRemove` 分派。章节墓碑继续保存章节整行、全部 beat、级联 text_ref 与删除后兄弟顺序；节拍墓碑保存节拍整行与删除后兄弟顺序。复原条件逐条为：目标 id 仍不存在；所属卷/章仍存在；兄弟顺序完全等于墓碑的 `siblingsAfter`；章节墓碑每个 text_ref 仍不存在且另一端章节存在、其所属计划节点也存在；没有同 id 重建对象。任一不满足均 409 `already_modified`，不写作品、不留历史版本。

提议工具 `propose_chapter_split` 和 `propose_beat_split` 不接受 `new_id`；后端在提议阶段铸造 `newChapterId/newBeatId`，模型只提供切分位置与内容，两个 id 进入 payload、application 和组合入口请求体。拆章的新章继承原章的 `volumeId`、`timePointId`，插在原章之后；切分点之后的 beats 与 text_refs 归新章，text_ref 的章内偏移减去切分偏移。合章按 `chapterIds` 顺序把被并章的 text_refs 迁到保留章，偏移加上各前置章正文长度；before/after 必须记录卷、钉点、位置、正文、章纲、beats、text_refs 与映射。

四个组合入口的 split/merge 请求增加 `mode`：正常采纳用 `mode:"apply"`，撤回用 `mode:"restore"` 并携带完整 `before`。撤回先在同一事务内严格比较当前作品逐字段等于 application 的 `after`，再按 `before` 原样恢复原 id、位置、正文、章纲、beats、text_refs 与引用归属，只 bump 一次 revision；回包统一为 `{revision,mode,restored,chapters,beats,textRefs}`。失败 rollback，返回 409 `already_modified`。

组合入口是正常作品写入，照常经过 generation guard 与 history guard，一个组合动作只存一个历史版本。`POST /change-items/{id}/revert` 与 `/restore-removed` 按 `app.py` 当前路径跳过自动存档；“撤回变更前”存档由前端调用撤回接口前以 `source:"before-revert"` 先建。非删除类写回后调用 `/revert`；删除类调用 `/restore-removed`，成功后再调用 `/revert`。

#### application 闭集与逐类采纳一致性

`_APPLICATION_KINDS` 新增 `chapterAdd`、`chapterRemove`、`chapterMove`、`chapterRename`、`chapterSplit`、`chapterMerge`、`beatAdd`、`beatRemove`、`beatMove`、`beatRange`、`beatSplit`、`beatMerge`。`APPLICATION_TO_PROPOSAL_KIND` 必须逐项映射到上表点号 kind。`_validate_application` 的分支只看驼峰 application kind；`append_item` 的 `group_target` 只看点号 proposal kind。每一类都必须有“点号提议 + 驼峰 application”采纳回归，且协作栏既有 13 类仍能采纳。

#### 墓碑合同

`chapterRemove` 的 `tombstoneId` 指向 `kind=chapterRemove,targetId=chapterId` 的墓碑。payload 版本为 `{v:1, chapter, beats:[...], textRefs:[...], siblingsAfter:[...]}`：`chapter` 是删除前整行（正文、章纲、钉的时刻、卷 id、position 及所有持久化列），`beats` 是该章全部 beat 整行，`textRefs` 是 from 或 to 在该章的全部整行，`siblingsAfter` 是删除后的同卷兄弟 id 顺序。

`beatRemove` 的 payload 为 `{v:1, beat, siblingsAfter:[...]}`，其中 `beat` 是整行，`siblingsAfter` 是删除后的同章兄弟顺序。复原接口先校验后写、一个事务内完成：

- 章节 id 当前不存在；所在卷（若非空）存在；当前同卷兄弟顺序严格等于 `siblingsAfter`；墓碑中每个 text_ref id 当前不存在；每个 text_ref 另一端的章存在，且其所属计划节点仍存在；墓碑中的 beat、chapter、引用目标没有被同 id 重建；任一条件失败均 409 `already_modified`，作品与历史均不变。
- 节拍 id 当前不存在；所属章存在；当前同章兄弟顺序严格等于 `siblingsAfter`；不存在同 id 重建对象；所有墓碑字段可按原值写回。任一条件失败均 409 `already_modified`，作品与历史均不变。

删除路由只在 `tombstone=1` 时捕获完整墓碑并在回包返回 `tombstoneId`；不带参数的旧删除回包保持不变。`restore-removed` 通过既有 generation/history guard，校验必须发生在可见历史快照之前或失败时撤销空快照。

#### 四个组合入口

- `POST /chapters/{chapter_id}/split`：`{offset:number,newChapterId:string,newTitle:string,beatMapping:{oldBeatId:string,newBeatId:string|null}[],newBeats:[{id,title,body,afterId}]}`；回 `{revision,chapterId,newChapterId,chapters:[...],beats:[...]}`。
- `POST /chapters/merge`：`{chapterIds:string[],keepChapterId:string}`；回 `{revision,keepChapterId,removedChapterIds:string[],chapter:...,beats:[...],textRefs:[...]}`。
- `POST /beats/{beat_id}/split`：`{offset:number,newBeatId:string,newTitle:string,newBody:string}`；回 `{revision,beatId,newBeatId,beats:[...]}`。
- `POST /beats/merge`：`{beatIds:string[],keepBeatId:string}`；回 `{revision,keepBeatId,removedBeatIds:string[],beat:...}`。

四个入口均先验证所有 id、顺序、切分位置、引用和 generation，再在同一作品库事务中写入并 bump 一次 revision；任一校验失败 rollback，不能留下半个章/节拍或历史版本。成功后历史守卫只产生一个组合动作的版本。application 保存完整 before/after、映射和顺序，撤回时严格比较当前结构；不满足就显示「已经修改，无法撤回」。
