# 「过程」里新工具的描述 · 写作守则页 · 设定卡上的别名与称谓 —— 前端设计稿

> 只写设计，不写代码。接 `design-proposal-cards.md`（`07f6ae5`）§6「不在这一份里」的三块：T7、T8（C1）、T9（B2）。
> 基线：分支 `collab-sidebar-d`，HEAD `07f6ae5`。合同正文：`design.md` §3（工具合同）、§4（B2）、§5（C1）；需求 `prd.md` 的 B2 / C1 与「不变的规矩」。
> 开工顺序由 CONTROL 跟作者确认。

---

## 0. 一句话

三块做完，作者会看到：**「过程」**里点开「按意思找正文」「查出场」「检查草稿」这几步，底下是几行人话（哪一章、哪一段、查出什么问题），不再是一整段 JSON；**设置页**多一栏「写作守则」，能加、能改、能停用、能删，AI 每一轮都会带上它；**设定卡**上在描述上面多两栏「别名」和「称谓」，能写「北衙门」是「北衙」的别名、伍长当面叫沈砚「沈大人」。

---

## 1. 现状

### 1.1 「过程」描述（T7）

一步底下那一行描述由 `frontend/src/agent/stepDescription.ts` 出。它的分岔（`:126` `stepDescription`）：

| 情形 | 行为 | 行 |
| --- | --- | --- |
| `propose_*` | 不写（那张卡在「回复」里） | `:128` |
| 结果不是 JSON | 原样 | `:133` |
| **认不出的工具** | **缩进后的原文，不藏** | `:136–139` |
| `found === false` | `missedLines`：`result.message` +（有的话）「候选：…」，最多 8 个 | `:141`、`:42–48` |
| 认得的读工具 | 那一行 `READERS` 挑字段 | `:142` |

`READERS`（`:50–123`）**只有 8 个**：`read_chapter`、`search_text`、`read_setting_card`、`read_card_versions`、`read_plan_node`、`read_material`、`read_timeline`、`read_context_list`。

本分支注册在跑的工具有 14 个读工具（`backend/agent.py:101–114`），**新的 6 个一个都不在 `READERS` 里**：`semantic_search`、`read_appearances`、`read_aliases_terms`、`find_style_examples`、`read_writing_rules`、`check_draft`。所以 AI 一用它们，「过程」那一步底下就是 `JSON.stringify(…, null, 2)` 的一整段。中文名（`toolNames.ts:36–42`）和摘要句（`toolSummary.ts`）都有——**缺的只有描述这一层**。

**两个今天就存在的坑**（写 `READERS` 之前要先治）：

1. **`missedLines` 读 `message`，新工具写的是 `reason`。** `read_appearances`（`agent.py` 包装里那句 `{"found": False, "reason": "找不到这张设定卡"}`）、`read_aliases_terms`（`agent_tools.py:668`）、`check_draft`（`agent_tools.py:691`）找不到时给的都是 `reason`。照今天这条路，屏幕上只会是 `missedLines` 的兜底「没找到」，真正的原因被丢掉。
2. **`read_appearances` 的 `found` 是 `bool(hits)`**（`agent.py` 包装末尾）。卡在、但正文里一次都没出现时也回 `found: false`，而且**连 `reason` 都没有**——那时候 `card_id` / `title` 是有的。这两种「没找到」是两件事，要分开说。

### 1.2 写作守则（T8 / C1）

**核实结论：采纳过的守则今天进不了 AI 的开场清单。** 逐处核过：

- `frontend/src/contextList.ts` 里「守则」「writingRule」**0 处**；`ContextSectionId`（`:46`）与 `contextSections`（`:54–59`）是写死的五节：当前选区 / 计划 / 关联正文 / 关联设定与关系 / 关联资料。
- 开场清单**只有一条通道**：`forwardedProps.contextText`（`transport.ts:12` 那句写死了「只有一条」，`:82` 是发出去的地方）。后端把它原样放进 instructions（`agent.py:696`「本轮开场上下文清单（作者已确认，原文如下）」）。这条通道上没有守则。
- 后端唯一读守则的是 `read_writing_rules`（`agent_tools.py:741`），那是**一个要模型自己调的工具**；系统提示只是叮嘱一句「动笔之前先查全书写作守则」（`agent.py:81`）。

所以合同 `design.md §5`「`contextList.ts` 新增固定 section『写作守则』……所以所有对话同享」与 PRD C1「每轮自动放进 AI 读的开场清单，所有对话都照做」**今天都没有实现**；现在靠的是模型自觉调工具。这一块正是要补的。

其余现状：

- 后端齐：`POST` / `PATCH` / `DELETE /writing-rules`（`app.py:1215` / `:1219` / `:1223`），`create_writing_rule` / `update_writing_rule`（收 `text` / `enabled`）/ `delete_writing_rule`（`writing_rules.py`），`Work.writingRules`（`response_models.py:519`）。
- 前端读那一半有类型没有值：`types.ts:414` `WritingRule`、`:436` `Work.writingRules`；但**全仓 `writingRules` 只出现在 `types.ts` / `schema.ts` / `fixture.ts`**——`session.tsx` 里 0 处，`writes.ts` 里 0 处。`planWork`（`session.tsx:1364`）是 `{...work, …}`，`writingRules` 不在被覆盖的那几个键里，所以它是**载入时那一份、不随写入更新**。
- 设置页三栏由数组驱动：`SettingsCategoryId = "model" | "works" | "collab"`（`settings/panel.ts:41`）、`SETTINGS_CATEGORIES`（`:70–74`）、`SettingsModal` 右半边按 `active` 分岔（`SettingsModal.tsx:148–154`）。`scope`（`"work"` / `"home"`）今天只传给 `ModelPanel`；「跟着书走」的东西在主页上不画，这条规矩写在 `panel.ts:35` 的 `BOOK_BOUND_ON_HOME` 上。**「协作」那两项跟着人走**（`panel.ts:64` 的注释与后端守卫），守则跟着**书**走，不是一回事。
- 协作栏里现在离「这一轮会带上什么」最近的是**「上下文」卡**（`VariantAWrite.tsx:2576` 起的 `NextRoundCard`）。**不叫「下一轮会带上」了**：作者 2026-09-16 第二轮验收第 4 条改名「上下文 · N 项」、挪到所有记录最前、默认折叠，折叠态按 `contextSections` 一系一行。

### 1.3 设定卡上的别名 / 称谓（T9 / B2）

**类型和后端都齐了，界面一处都没有。**

- 类型：`types.ts:307` `AddressForm { speakerCardId, addresseeCardId, form, note }`、`:315–316` `Concept.aliases` / `Concept.addressForms`、`:323` `Relation.aliases`（关系卡**只有别名**）。
- 后端：`ConceptPatch` 收 `aliases` / `addressForms`（`app.py:361–362`），`RelationPatch` 只收 `aliases`（`:379`）；`cards.py:168–194` 校验（别名去首尾空白、非空、去重；`addressForms` 一支单独校验）；`storage.py:185` 建的是 `aliases_json` / `address_forms_json` 两列；读回在 `cards.py:378–379`、`:396`。
- 生成的请求体已经带上了：`schema.ts:1921` / `:1923`（concept patch）、`:2401`（relation patch）。
- 前端界面：**0 处**。全仓只有 `session.tsx:1740`（建概念卡给 `aliases: []`、`addressForms: []`）、`:1848`（建关系卡给 `aliases: []`）和 `fixture.ts` 的空数组。
- 卡片界面：概念卡 `ConceptCard`（`VariantA.tsx:1713`）与关系卡 `RelationCard`（`:2063`）**渲染的是同一个 `TensedEditor`**（`variants/TensedEditor.tsx:19`），只有 `heading` 那一格各给各的。描述那个 `<textarea aria-label="描述">` 在 `TensedEditor.tsx:161`，它上面是「登场时间 → 退场时间」那一行（`:87–121`）。
- 写法不够：`session.updateConcept` 的补丁类型是 `Partial<Pick<Concept, "title" | "type">>`，`updateRelation` 只收 `type` / `directed`——**这两格今天传不进去**。
- 卡片选择器现成：`usePicker()` 的 `kind: "concept"` 一支（`PickerHost.tsx:54–59`，`:117–121` 接 `conceptPickerRows`），带 `exclude`。`RelationSection.tsx:33–43` 就是它的用法样板。

---

## 2. 「过程」描述：6 个工具

写法照 `research/b8-step-descriptions.md`（B8-2 那份）与 `stepDescription.ts` 抬头四条：**不印空壳**（认得的工具一个字段都挑不出来就不写）、**认不出不藏**、**`propose_*` 不写**、长度由「想了想」那个折叠件截住。

下面每一行的「结果」都引到真实出处。

### 2.0 先补两处共用的（不然下面 6 个都说不准话）

- **`missedLines` 多读一个键**（`stepDescription.ts:47`）：`message` 读不到就读 `reason`，都没有才兜底「没找到」。`message` 仍排第一——老的 8 个工具用的是它。
- **加一张 `MISSES` 表**，和 `READERS` 并排，只在 `found === false` 那一支先查（`:141`）：某个工具对「没找到」有自己的话就用它，没有才落回 `missedLines`。目前只有 `read_appearances` 要用（见下）。这样「卡不在」和「卡在、但没出场」这两件事才分得开，而不是在 `missedLines` 里塞一个 if。

### 2.1 逐个

| 工具 | 结果长什么样（出处） | 描述写哪几行 | 没找到 / 不可用 / 降级 |
| --- | --- | --- | --- |
| `semantic_search` | 包装在 `agent.py:150–190`：`{...base, mode, reason, hits, truncated}`；`base` 来自 `semantic_search.py:77`（`query` / `available` / `calibrated` / `stale` / `reason` / `truncated` / `hits`）。`hits[]` 是 `{chapter_id, paragraph_start, paragraph_end, score, excerpt}`；旧索引里定不到段的那几条是 `{…, paragraph_start: null, position: "changed"}` | 第一行：`mode` 那句人话（见下）。之后每个命中一行「{章名}：{excerpt}」；`position === "changed"` 的那几条行尾加「（这一段之后改过）」；`truncated` 时末尾「……还有更多命中」 | `mode` 四支：`semantic` 不写第一行（正常路）；`stale` 写「索引过期，下面是旧索引里的结果」；`keyword_fallback` 写「按意思找不可用，改用了关键词搜索」；`unavailable` 写「按意思找不可用」。**没有 `found` 这个键**，所以永远走不到 `found === false` 那一支；0 条命中时只有第一行（`reason` 里那句），不是空壳 |
| `read_appearances` | 包装在 `agent.py`（`read_appearances_tool`）：`{found, card_id, title, hits[]}`；`hits[]` 是 `{chapter_id, chapter_title, position, occurrence, term, status, excerpt}`，`status` ∈ `before_now` / `after_now`，首末两条另有 `first` / `latest` | 第一行 `title`；每次出场一行「{chapter_title}：{excerpt}」；`first` 的行首「最早 · 」、`latest` 的行首「最近 · 」；**`status === "after_now"` 的行首「（此刻之后）」**——合同 §3 与系统提示都要求此刻之后的不许当成已发生 | 两种「没找到」要分开（1.1 第 2 条）：有 `reason` 的是卡不在，写那句；**没有 `reason` 但有 `title` 的是卡在、正文里一次都没出现**，写「「{title}」在正文里一次都没出现」。这一条就是 `MISSES` 存在的理由 |
| `read_aliases_terms` | `agent_tools.py:663–686`：`{…now, found, card_id, title, kind, aliases[], terms[], state, message?}`；`terms[]` 是 `{speaker: {id,title}\|null, addressee: {id,title}\|null, form, note, source_card_id}`；`message` 是「此刻尚未出现」/「此刻已经结束」 | 第一行 `title`；有 `message` 就一行；「别名：甲、乙」（`aliases` 非空时）；每条称谓一行「{speaker.title 或「任何人」} 叫 {addressee.title 或「任何人」}：{form}」，`note` 非空时行尾「（{note}）」 | `found: false` 带 `reason`「找不到这张设定卡」→ 经 2.0 那一改写出来。别名与称谓都空时只剩标题（和可能的 `message`），仍写——标题本身就是「查到了这张卡」 |
| `check_draft` | `agent_tools.py:688–740`：`{chapter_id, at, issues[]}`；`issues[]` 是 `{kind, target: {id,name}, message, evidence{…}}`，`kind` 三种：`not_yet_present`、`already_gone`、`address_mismatch`（`evidence` 另带 `speaker` / `addressee` / `expected`） | 每条问题一行「{target.name} · {message}：「{evidence.text}」」。**`issues` 为空时写一行「自检没有查出问题」**——这不是空壳：自检跑过了本身就是作者要看的事（§8「CONTROL 定」第 2 条） | `found: false` 带 `reason`「找不到章「…」」→ 同上。**注意成功时结果里没有 `found` 这个键**，走的是 `READERS` 那一支 |
| `read_writing_rules` | `agent_tools.py:741–748`：`{rules[], at, version}`；`rules[]` 是 `{id, text, enabled, source, updated_at}`，只收 `enabled` 的 | 每条守则一行 `text`；`rules` 为空时写一行「还没有写作守则」 | 没有 `found` 键，不会走 `found === false`。空清单那一行同上，不是空壳 |
| `find_style_examples` | `agent.py`（`find_style_examples_tool`）末尾：`{found, mode, hits[], reason}`；`hits[]` 同 `semantic_search`；`mode` ∈ `semantic` / `stale` / `unavailable`（**没有 `keyword_fallback`**——PRD C2 要的是「A1 不可用时如实说」，不偷偷降级） | 同 `semantic_search`：第一行 `mode` 那句，之后每个样本一行「{章名}：{excerpt}」 | `mode === "unavailable"` 时 `hits` 被清空、`found: false` 且**没有 `reason` 以外的话**：写 `reason`（「按意思搜索不可用」）。`semantic` 但 0 条时 `reason` 是「没有和这句话意思相近的内容」 |

### 2.2 一处要后端补的：命中里没有章名

`semantic_search` 和 `find_style_examples` 的 `hits[]` **只有 `chapter_id`，没有 `chapter_title`**（`search_text` 的命中是有的，见 `b8-step-descriptions.md` 那张表）。而 `stepDescription` 是**纯函数，只拿得到结果**——它没有 `work`，翻不出章名。

两条路：① 描述里直接印 `chapter_id`；② 后端在这两个工具的命中里补 `chapter_title`，和 `search_text` 一致。

**定：② ，由 be 做，排在 S1 之前（S0）。** 理由：作者不认识 `c1`（这和 `changeList.ts:664` `renderValue`「id 翻成名字」是同一条），而把 `work` 递进 `stepDescription` 会把一个纯函数变成要整棵作品树的函数——`b8-step-descriptions.md` 里那 8 个工具全是靠结果自带的字段写出来的，这条界线不该为这两个工具破。

---

## 3. 写作守则页

### 3.1 放哪

**设置页一栏 + 协作栏一颗**（作者 2026-09-15 定「设置页 + 协作栏各一个」，`prd.md`「作者补答」）。

- **设置页**：`SettingsCategoryId` 加 `"rules"`，`SETTINGS_CATEGORIES` 加 `{ id: "rules", label: "写作守则" }`，`SettingsModal` 右半边加一支 `active === "rules" && <WritingRulesPanel />`。加一项是加数据、不是改结构——这是 `panel.ts:38` 与 `SettingsModal.tsx:24` 两处都写着的规矩。
- **跟着书走**：守则存在作品包里，主页上没有打开的书。给 `SettingsCategory` 加一格 `bookBound?: true`，`scope === "home"` 时把这一类**整类滤掉**。今天 `scope` 只传给 `ModelPanel`（`SettingsModal.tsx:148`），左边那一列还没按 scope 过滤过——这是新加的一小段。不沿用 `BOOK_BOUND_ON_HOME` 那种「画出来但说一句」：那句话是为「向量检索」那一**节**写的，而这里整栏都没有意义。
- **协作栏**：落在**「上下文」卡里「写作守则」那一系的标题右边**一颗「管理」，点开设置页的那一栏。理由写在 §8「CONTROL 定」第 4 条——不塞 `CollabPane` 抬头（`CollabPane.tsx:201`，那一行已经是「‹ 历史 · 章名 / 第一句 · ＋ 新对话」，再加一颗就挤）。

### 3.2 长什么样

一栏里从上到下：一句说明「全书一份，每一轮都会带给 AI」；「＋ 新增一条」；下面按 `createdAt` 排的列表，每行：

- 一个多行输入框（守则正文，打字走合并器，同改名那样）；
- 一个「启用 / 停用」开关；
- 一颗「删除」。

停用的那一行**灰着留在原处**，不挪到最后（§8「待作者定」第 2 条给作者改）。空的时候一句「还没有写作守则。作者在对话里说出偏好时，AI 会提议加进来。」

**条数多了怎么办**：守则页原样全列（它是规矩，不是材料，不做相关性裁剪，也不分页）；开场清单那一节**只带 `enabled` 的**，也全带；「上下文」卡折叠态那一行按现有写法收成省略号（`NextRoundCard` 折叠态那一段已经是这么做的）。

### 3.3 增删改走哪条写法

前端今天一处都没有（1.2），三样都要新加，**都走写入队列**（合同 `design.md §5`「直接编辑通过普通写入队列」）：

| 动作 | `writes.ts` 新增 | `session.tsx` 新增 | 后端 |
| --- | --- | --- | --- |
| 新增 | `createWritingRule(body)` | `insertWritingRule(text)`（前端铸 id，同 `insertMaterial` 的形状） | `POST /writing-rules` |
| 改正文 / 启停 | `patchWritingRule(id, patch)` | `updateWritingRule(id, patch)`（走合并器 `patch`，同 `updateMaterial`） | `PATCH /writing-rules/{id}` |
| 删 | `deleteWritingRule(id)` | `deleteWritingRule(id)`（先 `queue.flush()`，同 `deleteMaterial` 的理由：压着的编辑不先发，删除那一笔回来是 404） | `DELETE /writing-rules/{id}` |

还要在 `session` 里**加一份 `writingRules` 状态**并让 `planWork` 用它覆盖——今天 `planWork.writingRules` 是载入时那一份、不随写入更新（1.2 核过）。形状照 `materials` 那一槽原样。

### 3.4 和「加进写作守则」那张提议卡的关系

第一份 `design-proposal-cards.md` §2 第 15 行：`writing.rule.add` 采纳 = `POST /writing-rules` `{text: payload.text, id: payload.ruleId, sourceChangeItemId: item.id}`；撤回 = `DELETE /writing-rules/{id}`。

**两条路写的是同一张表**：采纳之后这一条立刻出现在守则页里、也立刻进下一轮的开场清单；作者在守则页把它删掉，那张卡的撤回判定（「守则在、正文折空白后相等、仍启用」）就不成立，卡上写「已经修改，无法撤回」——这是自洽的，不必另做联动。
`sourceChangeItemId` 那一格留着：守则页上那一行可以标一句「来自 AI 提议」（本份不做，写进 §5）。

### 3.5 开场清单那一节

合同 `design.md §5` 要「`renderContextList()` 自动包含它，所以所有对话同享」。要动的是 `contextList.ts` 这几处：

1. `ContextSectionId`（`:46`）加 `"rule"`；
2. `contextSections`（`:54`）加 `{ id: "rule", title: "写作守则" }`；
3. `EntryDetail`（`:84–108` 那个联合）加一支 `{ kind: "rule"; ruleId: string; text: string }`；
4. `sendHeading`（`:854`）加 `rule: "【写作守则 —— 全书通用，每一条都要照做】"`；
5. `renderEntry`（`:890` 之后那个 `switch`）加一支：一行 `{ruleId} · {text}`（每一行都带 id，理由见 `renderContextList` 抬头那段：模型除了 id 没有别的抓手）；
6. `buildContextList`（`:427`）加一节：从 `work.writingRules` 里取 `enabled` 的，`included` 默认 `true`、`available` 恒 `true`、`pinned` 为 `false`、`reason` 写「全书写作守则」。

**摆在最前，不是合同写的那个位置。** 合同 §5 原话是「放在设定 / 资料之后、正文上下文之前」，可现有顺序是 `selection → plan → text → setting → material`（`:54–59`），**根本没有「设定 / 资料之后、正文之前」这个位置**。守则管的是「怎么写」，不是「写什么」，它对整轮有效——摆在最前，模型先读到规矩再读材料。
**这一笔同时改 `design.md §5` 那半句**：原句划线保留，后面写清改成「排在全部材料之前」、为什么（顺序对不上）。**不许只删不留痕**（同第一份 §3.1 的做法）。

作者那一头不用另做：「上下文」卡的折叠态本来就按 `contextSections` 一系一行（`VariantAWrite.tsx:2576` 那段抬头写着），加一节之后自动多一行「写作守则（N 条）：…」；每条也照旧勾得掉——作者是决定者。

---

## 4. 设定卡上的别名 / 称谓

### 4.1 挂在哪

**挂在共用的 `TensedEditor` 里**，摆在「登场时间 → 退场时间」那一行（`TensedEditor.tsx:87–121`）之后、描述 `<textarea>`（`:161`）之前——也就是合同 §4 要的「在描述之前」。

**不挂进各自的 `heading`**：`ConceptCard`（`VariantA.tsx:1713`）与 `RelationCard`（`:2063`）渲染的是同一个 `TensedEditor`，而 `heading` 是唯一按卡种分岔的那一格。两边各画一份别名栏，就是两份会各自漂——`TensedEditor.tsx:14–17` 那段注释说的正是这件事（「learn it once and know both」，靠的是结构上不可能分岔，不是记得别分岔）。

`TensedEditor` 今天收的是 `card: Tensed`，而 `aliases` / `addressForms` 在 `Concept` / `Relation` 上。把这一格放宽成 `card: Concept | Relation`，按已有的 `kind` 分岔：

- `kind === "concept"`：画「别名」和「称谓」两栏；
- `kind === "relation"`：**只画「别名」**（合同 §4；后端字段表也只给 relation `aliases`，`cards.py:170`）。

### 4.2 两栏的画法

照 `RelationSection.tsx`（同一张卡上已经有的那个形状）：小标题 + 计数 + 右边一颗「＋」+ 列表 / 空态。作者不用学第二种样子。

**别名**：每行一个输入框 + 一颗「删除」；底下「＋ 新增别名」。空态一行「还没有别名。」

**称谓**（只有概念卡）：每行是一句话的形状 ——

> 〔说话人▾〕 叫 〔被称呼人▾〕：〔称呼输入框〕（〔备注输入框〕） 〔删除〕

- 两个〔▾〕是按钮，点开 `usePicker()` 的 `kind: "concept"`（`PickerHost.tsx:54–59`），`exclude` 给自己这张卡，用法照 `RelationSection.tsx:33–43`。**不许自由文本 id**（合同 §4）。
- `null` 显示成**「任何人」**——`AddressForm` 的两端都可空（`types.ts:307`），空的意思是「不限这一头」。
- 空态一行「还没有称谓。比如：伍长当面叫沈砚「沈大人」。」

### 4.3 写法与校验

- `session.updateConcept` 的补丁类型从 `Partial<Pick<Concept, "title" | "type">>` 放宽到再收 `aliases` / `addressForms`；`updateRelation` 再收 `aliases`。两者本来就走 `cards.patch`（合并器）→ `patchConcept` / `patchRelation`（`writes.ts:553` / `:568`），请求体类型已经带这两格（`schema.ts:1921`、`:1923`、`:2401`），**`writes.ts` 一个字不用改**。
- 打字走合并器，和改卡名同一条路（一个字一次 `PATCH` 是三十次写入）。
- **前端先挡两样**（挡不住的由后端兜）：别名去首尾空白后为空 → 那一行当作删除，不发；`form` 为空 → 不发，那一行边框标红 + 一行小字「称呼不能为空」。
- **后端拒了怎么说**：`cards.py` 的 `CardConstraintError` 经写入链回来，落在现有的失败横条上（`session.writeError` / `dismissWriteError`）。这一层**不另拼一句失败话**（规格 §4.1：措辞只在一处组装）。

### 4.4 撤回

**这一份不做。** 别名 / 称谓是作者手改，不是提议——AI 这一侧只有 `read_aliases_terms` 这个**只读**工具（`agent.py:113`），没有 `propose_*` 会改这两格，所以没有「已采纳」的条目可撤。合同 §4 末句「保存仍走普通卡片写入链，撤回记录 before / after」说的是将来有这类提议时的事；真有了，照第一份 `design-proposal-cards.md` §3 的机器加一行 kind 即可。写进 §5。

---

## 5. 不在这一份里

- **B2 的另外两件**：`read_appearances` / `check_draft` 拿别名一起找（后端已经这么做了，`agent.py` 包装里 `terms = [title] + aliases`），以及别名 / 称谓的**提议**（今天没有这类工具，见 §4.4）。
- **守则页上标「来自 AI 提议」**（`sourceChangeItemId` 已经存下来了，§3.4）。
- **守则按时间点生效**：作者定过「全书一份、不分时间」（`design.md §9.1`），不做。
- **「过程」里 `propose_*` 的描述**：合同就是不写（`stepDescription.ts:128`），那张卡在「回复」里。
- **live mode**：这三块都不直接喂它；守则那一节进开场清单之后，live mode 若要显示「这一轮带了哪些规矩」，从 `ContextList` 拿，不另开通道。

---

## 6. 测试与变异清单

测试名照本仓库前端写法 `it("中文描述")`（例 `continuation.test.ts:38`），每块一个固定前缀方便 grep：**过程描述** / **写作守则** / **别名称谓**。

### 6.1 测试

放 `frontend/src/agent/stepDescription.test.ts`（新）、`frontend/src/contextList.test.ts`、`frontend/src/variants/WorldWorkbench.test.tsx`、`frontend/src/settings/` 下对应文件。

- `it("过程描述 · 六个新工具都写得出描述，没有一个落回原样 JSON")` —— 六个工具各喂一份真实形状的结果，断言都不等于 `JSON.stringify(…, null, 2)`。这一条是「表少了一行」的唯一守卫。
- `it("过程描述 · 按意思找 · 索引过期时第一行说清是旧结果")`
- `it("过程描述 · 查出场 · 此刻之后的那几次标出来")`
- `it("过程描述 · 查出场 · 卡在但没出场，说的不是「没找到」")`
- `it("过程描述 · 检查草稿 · 没查出问题也写一行")`
- `it("过程描述 · 找不到时说的是后端那句原因，不是兜底的「没找到」")`
- `it("写作守则 · 每一轮的开场清单里都有它，换一条对话也在")`
- `it("写作守则 · 停用的那条不进开场清单")`
- `it("写作守则 · 采纳一条提议之后，守则页和上下文卡里都多一条")`
- `it("写作守则 · 主页上的设置里没有这一栏")`
- `it("别名称谓 · 概念卡上两栏都在，摆在描述上面")`
- `it("别名称谓 · 关系卡上只有别名，没有称谓")`
- `it("别名称谓 · 说话人和被称呼人只能从卡片里挑")`
- `it("别名称谓 · 称呼留空不发请求")`

### 6.2 变异（12 条）

做法照 `implement.md §2.1`：副本里改一处，锚点恰好命中一次；先跑本步测试，绿了再跑全量；每条记「改哪一处 → 改成什么 → 红在哪条测试」。判据一律写成「让 X 发生，测试必须红」。

| # | 步 | 改哪一处 → 改成什么 | 必须红 |
| --- | --- | --- | --- |
| w1-1 | S1 | `READERS` 里 `semantic_search` 那一行删掉 | 「过程描述 · 六个新工具都写得出描述，没有一个落回原样 JSON」 |
| w1-2 | S1 | `semantic_search` 的 reader 里 `mode` 那一行永远不写 | 「过程描述 · 按意思找 · 索引过期时第一行说清是旧结果」 |
| w1-3 | S1 | `read_appearances` 的 reader 里 `status === "after_now"` 那一段删掉 | 「过程描述 · 查出场 · 此刻之后的那几次标出来」 |
| w1-4 | S1 | `MISSES` 里 `read_appearances` 那一条删掉 | 「过程描述 · 查出场 · 卡在但没出场，说的不是「没找到」」 |
| w1-5 | S1 | `missedLines` 里读 `reason` 那一半删掉 | 「过程描述 · 找不到时说的是后端那句原因，不是兜底的「没找到」」 |
| w1-6 | S1 | `check_draft` 的 reader 里 `issues` 为空那一支回 `null` | 「过程描述 · 检查草稿 · 没查出问题也写一行」 |
| w2-1 | S2 | `TensedEditor` 里两栏挪到描述 `<textarea>` 之后 | 「别名称谓 · 概念卡上两栏都在，摆在描述上面」 |
| w2-2 | S2 | 关系卡那一支也画称谓栏 | 「别名称谓 · 关系卡上只有别名，没有称谓」 |
| w2-3 | S2 | 说话人那颗按钮换成自由文本输入框 | 「别名称谓 · 说话人和被称呼人只能从卡片里挑」 |
| w3-1 | S3 | `SETTINGS_CATEGORIES` 按 scope 过滤那一句删掉 | 「写作守则 · 主页上的设置里没有这一栏」 |
| w4-1 | S4 | `buildContextList` 里守则那一节只收当前这一条对话（按 threadId 过滤） | 「写作守则 · 每一轮的开场清单里都有它，换一条对话也在」 |
| w4-2 | S4 | 守则那一节不过滤 `enabled` | 「写作守则 · 停用的那条不进开场清单」 |

---

## 7. 小步拆分

一步一个提交。**每步门槛**：`cd frontend && npm run verify` 全绿 + 这一步的变异全红。
（`npm run verify` 满负载时组件测试会假红——红在没碰过的文件上，先单跑那几个文件、再复跑一次全量，两次都红才算真的；报告里两次都写。）

| 步 | 做什么 | 依赖 | 做完之后 5174 上会看到什么 |
| --- | --- | --- | --- |
| **S0**（后端，be 做） | `semantic_search` 与 `find_style_examples` 的 `hits[]` 补 `chapter_title`，和 `search_text` 一致（§2.2） | 无 | 界面无变化（这一步不动前端） |
| **S1** | §2 全部：`missedLines` 多读 `reason`、加 `MISSES`、6 个 reader | S0（章名要从结果里拿） | 问「沈砚什么时候开始怀疑程录事」：「过程」里「按意思找正文」那一步底下是几行「章名：那一段」，不再是 JSON；续写时「检查草稿」底下写出查到的问题或「自检没有查出问题」 |
| **S2** | §4 全部：`TensedEditor` 两栏、`updateConcept` / `updateRelation` 放宽 | 无（类型、后端、选择器都现成） | 打开一张人物卡，描述上面多两栏；给沈砚加别名「沈大人」，加一条「伍长 叫 沈砚：沈大人」；关系卡上只有别名 |
| **S3** | §3.1–§3.4：session 的 `writingRules` 状态与三个写法、`writes.ts` 三个函数、设置页那一栏（含按 scope 滤掉） | 无（后端已在本分支） | 设置页多一栏「写作守则」，能加、能改、能停用、能删；主页的「设置」里没有这一栏 |
| **S4** | §3.5：开场清单加「写作守则」一节；同一笔改 `design.md §5` 那半句（划线留痕） | S3（要有状态才有内容） | 「上下文 · N 项」卡里多一行「写作守则（N 条）：…」；另开一条对话，AI 照样照做；在守则里停用一条，下一轮就不带了 |

**回退点**：四步互不相关，各自可单独 revert。S4 依赖 S3 的状态，所以退 S3 要连 S4 一起退。

---

## 8. 待作者定（0 条）

这一份没有要作者先拿主意的；下面 8.1 的几条都等作者在浏览器里看到再改。

### 8.1 CONTROL 定、作者可改（8 条）

这几条各有现成依据，不占作者一次回话：

1. **「上下文」卡里的写作守则，作者能临时把某一条勾掉（这一轮不带给 AI）**（§3.5）。
   依据：这一栏里每一条本来都勾得掉（§3.5 末段「作者是决定者」），守则单独不给勾就成了例外；作者偶尔想让 AI 破一次例，勾掉比去设置里停用再改回来轻。
2. **停用的守则在守则页里灰着留在原处，不挪到最下面**（§3.2）。
   依据：停用多半是暂时的，位置不动才找得回来。这是纯摆法，作者在浏览器里看到再改。
3. **设定卡上「别名」「称谓」两栏：有内容就展开，空的收成一行「＋ 别名」「＋ 称谓」**（§4.2）。
   依据：多数卡没有这两样，全展开会把描述挤下去；有内容的卡正是要一眼看到的。
4. **称谓的说话人 / 被称呼人可以留空，屏幕上写「任何人」**（§4.2）。
   依据：合同 `design.md §4` 的字段本来就是 `speakerCardId | null`、`addresseeCardId | null`，后端也收 null（`cards.py:177–187`）；这里只是给 null 起一个屏幕上的名字，不是新增一种状态。
5. **开场清单里「写作守则」排在全部材料之前**（§3.5）。
   依据：合同 `design.md §5` 写的位置（「设定 / 资料之后、正文上下文之前」）在现有顺序（`contextList.ts:54–59`）里**不存在**；守则管「怎么写」而不是「写什么」，先给规矩再给材料。改合同那半句时划线留痕。
6. **`check_draft` 没查出问题也写一行「自检没有查出问题」**（§2.1）。
   依据：`stepDescription.ts:10` 的「不印空壳」说的是「一个字段都挑不出来」；`issues: []` 不是挑不出字段，它本身就是结论。作者的验收清单里有「提议之前有一次自检」（`prd.md`），看不见就等于没跑。
7. **别名 / 称谓两栏加在共用的 `TensedEditor` 里，不加进各自的 `heading`**（§4.1）。
   依据：`TensedEditor.tsx:14–17` 那段注释——两种卡「学一次会两个」靠的是结构上不可能分岔。
8. **协作栏那个入口落在「上下文」卡里守则那一系的标题旁，不塞进 `CollabPane` 抬头**（§3.1）。
   依据：抬头那一行已经是「‹ 历史 · 章名 / 第一句 · ＋ 新对话」（`CollabPane.tsx:201`、`:217–226`，作者 2026-09-12 选定的那一屏），再加一颗会挤；而作者正是在「上下文」卡里看到守则被带上，就近给入口。

---

## 9. 未核实的主张（4 条）

没读到代码、凭签名或注释推的，开工前自己核，不许当事实用。

1. **「上下文」卡会自动认出新加的那一节。** 依据是 `NextRoundCard` 抬头那段注释（`VariantAWrite.tsx:2576` 起）写着折叠态「按 `contextSections` 的固定顺序，每一系一行」。但 `sectionSummaries` 与 `changedEntries` 两个函数**我没读函数体**，它们有没有在别处写死五节的名单，要 S4 开工时先看。
2. **`buildContextList` 加一节的具体插法。** 我读了它的签名位置（`contextList.ts:427`）、`renderEntry` 与 `sendHeading`，**没读 `buildContextList` 的函数体**——新一节怎么构造条目、`id` 怎么取（要「跨重建稳定」，`ContextEntry.id` 的注释这么要求）没有实读。
3. **`cards.py` 对 `addressForms` 的逐项校验细则。** 我读到的是 grep 出来的那几行（`:177–187`：speaker / addressee 要是现有 concept 或 null、`form` 非空），**没读完整函数体**，有没有别的约束（条数上限、重复判定）不知道。§4.3「前端先挡两样」要按真实校验对一遍。
4. **左边那一列按 `scope` 过滤分类是新写的一小段。** 今天 `scope` 只走到 `ModelPanel`（`SettingsModal.tsx:148`），**我没读 `ModelPanel` 里怎么用它**；照它的用法写才不会出现两套 scope 判断。
