# L0 前端基线盘点（live mode 开工前）

> 前端 2026-09-17。只读盘点，不改代码。
>
> - **代码基线**：`collab-sidebar-d` 上的 `2325cb5`（`9bf2265` 合进 main 之后 + `d3ebbf7` 计划入库 + 本单删原型）。下文 `file:line` 一律指这个 sha 的 `frontend/src/` 下（另写路径的除外）。
> - **计划基线**：`prd.md` / `design.md` / `implement.md` 按 **`d3ebbf7`** 那一版对（行号也指那一版）。写报告期间 CONTROL 在 `27cbc3a` 提交了 `prd.md` 的「作者补定（2026-09-17）」「底部协作栏」两节（只改了 prd），第 4、5 节涉及的地方另外注明。
> - 每条主张都是读代码读出来的，没有从测试夹具推断。**注释里的话不算数**：用到注释的地方都回代码核过；核不了的标「只有注释 / 未实测」。
> - 本单不涉及后端；后端工具怎么映射到 kind、`variant_group` 怎么继承，是 `l0-backend-baseline.md` 的事。

---

## 0. 先看这几条

1. **现在协作栏能出 29 类提议**（`changeList.ts:3700-3982` 的 `CHANGE_KINDS`），采纳时有 28 种写法（`ChangeApply`，`changeList.ts:261-479`；`text.replace` 和 `text.insert` 共用 `chapter`）。计划里写的「13 类」过时了。
2. **落点**：29 类里 24 类落在 prd 的七个界面内；5 类在七个之外——关系卡 2 类、资料卡 2 类、写作守则 1 类。**没有一类提议改章纲 / 卷纲**：只有 `chapter.add` 的 payload 里带一个 `outline`（`changeList.ts:379-387`，`agent/toolNames.ts:51-77` 里没有改纲目的工具）。**关系卡不在作者 09-17 补定的九个界面里。**
3. **定位**：只有 `text.replace` 靠文本定位（`target.anchor` 原文在整章里精确命中恰好一次，`changeList.ts:691-735`）。其余全部按 id 定位。节拍范围、拆分点是正文里的 UTF-16 偏移（`types.ts:43`、`changeList.ts:3346`），正文一改就会漂，但不是文本搜索。
4. **普通模式的「点提议 → 正文上看 diff」今天只有 `text.replace` / `text.insert`**，而且只在判定为 ready / drifted 时有（`ChangeListPanel.tsx:855-857`）。其余 27 类点卡片什么都不发生。
5. **协作格每页各挂一份，换页时整页卸掉**（`variants/VariantA.tsx:2428-2431`）。AG-UI runtime 和输入框里的字（`agent/CollabThread.tsx:377`）都在这一格里。live 的跨页自动跳转会在 AI 还在回答时换页，按注释的说法会把正在跑的那一轮一起卸掉（`CollabThread.tsx:104-107`）。**这一点只有注释，没有测试跑过。**「三页都有底部协作栏」要动的也是同一处（第 6 节）。
6. **协作栏不会把 itemId 往上报**：`CollabThread` 往上只抛一个无参的 `onCollabActivity`（`CollabThread.tsx:722-733`），宿主只在 `renderProposedItem(itemId)` 这个回调里见得到 id（`variants/VariantAWrite.tsx:2100`）。卡片上没有按 itemId 定位的锚点，导航条只能按轮跳（`agent/JumpRail.tsx:404-419`）；`CollabRound` 的 `flashing` 属性没有任何调用方在传（`CollabRound.tsx:68,133,185`）。
7. **候选组没有「并排」的画法**：同组的几版各自挂在提出它的那一轮下面。界面代码不读 `variantGroup` / `variantIndex`（只在注释里出现）。采纳其中一版后，其余几版由后端置成 `superseded`，卡上显示「已被同组另一条顶掉」（`ChangeListPanel.tsx:569`）。
8. **已有两样可以直接接的东西**：
   - 会话层的「冻结」闸：拆 / 合进行中时不收正文、章纲、节拍的写入（`session.tsx:4456-4477`；`setDraftText` 等在 `:5287,:5416,:5526,:5585,:5702` 开头都会先检查），正文同时切成只读（`VariantAWrite.tsx:4993`，`PlainTextManuscript.tsx:1313,1318`）。L9 的 `isLiveLocked` 可以照这个先例做。
   - 设置里已经有「协作」分类（`settings/panel.ts:98-103`），读写的是跟人走的全局设置 `/settings/collaboration`（`api/settings.ts:649-707`），live 开关放这里最顺。

---

## 1. 提议类别全表

### 1.1 所有类共用的部分

- **卡挂在哪**：每次调用 `propose_*` 之后，卡挂在那一轮回复里、工具调用的位置上（`agent/CollabRound.tsx:377-388` → `VariantAWrite.tsx:2100` `ChangeListTab onlyItemId` → `ChangeListPanel.tsx:2137-2164`）。这一路**不做合并显示**（`ChangeListPanel.tsx:2122-2136`）。整份清单那一路（`foldRows` / `SetRows`）在生产代码里没有调用方（`ChangeListTab` 的 `onlyItemId` 是必填，`VariantAWrite.tsx:2116-2141`）。
- **采纳**：所有写法都走宿主的 `applyToWork`（`VariantAWrite.tsx:2617-2969`），里面只调 `session.*`。
- **找不到时卡上的话**：抬头统一是「目标已经找不到」（`ChangeListPanel.tsx:247-248`）。写作工具那 15 类的抬头让给了「〈类名〉 · 〈对象名〉」，这句话挪到抬头下面（`ChangeListPanel.tsx:881,921-926`）。正文区显示什么分三族：
  - 文本族：只摆**提议原文**（`:1000-1004`）；
  - 拆 / 合 4 类：只摆「改完之后」那一栏（`:1005-1011`）；
  - 其余：只摆「改完之后」那几行字段（`:1012-1014`）。
  
  另有三档：
  - `ambiguous`（只有 `text.replace` 会出）：「目标不止一处」，列出每一处，每处一颗「就用这一处」（`:250,1017-1044`）；
  - `unrecognised`：「这一条我暂时不认识」（`:256`）；
  - 叠在别的提议后面等轮到它（只在整份清单那一路有，生产代码走不到）：`stackedHeadline`（`:270-274`）。
- **普通模式正文预览**：条件是 `place === undefined && apply.to === "chapter"`（`ChangeListPanel.tsx:855-857`）。点整张卡切换预览（`:900`）；长改动另有一颗「在正文里看」（`agent/changeText.tsx:285-296`）。

### 1.2 逐类

图例：🔴 靠文本搜索定位　🟡 按偏移定位（正文改了会漂）　「七个之外」= 不在 prd 已提交版那七个界面里。

| # | kind（注册表行） | 判定函数 → `ChangeApply.to` | 落在哪个界面 | 目标怎么唯一定位 | 采纳写入（`VariantAWrite.tsx`） | 普通模式正文预览 | 什么时候判「找不到」 |
|---|---|---|---|---|---|---|---|
| 1 | `text.replace`（`changeList.ts:3702`） | `assessTextReplace` `:714` → `chapter` | 正文 | 🔴 `target.chapter_id` + `target.anchor` 原文在**当前整章**里精确命中恰好 1 次（`:720-735`、`landTextReplace` `:691-697`）。命中 ≥2 次判 `ambiguous`，由作者指一处（`applyAtOccurrence` `:4148`） | `session.setDraftText` `:2630` | **有**（ready / drifted；ambiguous 没有） | 章不在，或锚点命中 0 次（`:728,732`） |
| 2 | `text.insert`（`:3706`） | `assessTextInsert` `:769` → `chapter` | 正文（章末） | `target.chapter_id`；落点固定在章末（`:761-784`） | `setDraftText` `:2630` | **有** | 章不在（`:782`） |
| 3 | `plan.node.body`（`:3710`） | `assessNodeBody` `:797` → `node` | 故事计划节点 | `target.id` | `updateNode` `:2634` | 无 | 节点不在（`:810`） |
| 4 | `card.description`（`:3714`） | `assessCardDescription` `:856` → `card` | 卡面版本 | `base.kind` + `base.id` + `base.at`（不读 target，`:824-878`） | `writeCardText` `:2646` | 无 | 卡不在，或那一刻取不到（`:875-876`） |
| 5 | `time.point.rename`（`:3726`） | `:1458` → `timePointEdit` | 时间轴 | `target.id` | `updateTimeNode` `:2670` | 无 | 时刻不在 |
| 6 | `time.point.move`（`:3736`） | `:1503` → `timePointMove` | 时间轴 | `target.id`；落点是 `parentId` + `afterId` | `relocateTimeNode` `:2693` | 无 | 时刻不在 |
| 7 | `time.point.remove`（`:3746`） | `:1546` → `timePointRemove` | 时间轴 | `target.id` | `deleteTimeNode`（带墓碑）`:2674` | 无 | 时刻不在 |
| 8 | `card.existence`（`:3756`） | `:1585` → `cardExistence` | 卡面版本（登场 / 退场区间） | `base.kind` + `base.id` | `existenceGate` → `setCardExistence` `:2688`（`variants/ExistenceHost.tsx:104,112`） | 无 | 卡不在 |
| 9 | `time.point.add`（`:3770`） | `:1652` → `timePointAdd` | 时间轴 | 落点 `target.parent_id` / `after_id`；新 id 在 payload（可空） | `insertTimeNode` + `updateTimeNode` `:2707-2716` | 无 | 上级或前一个兄弟不在（`landingExists`） |
| 10 | `plan.node.add`（`:3780`） | `:1696` → `planNodeAdd` | 故事计划节点 | 落点 `target.line_id` / `parent_id` / `after_id`；新 id `payload.id` | `insertPlanNode` + `updateNode` `:2728-2734` | 无 | 脉络、上级或前一个兄弟不在（`planLandingExists`） |
| 11 | `plan.node.remove`（`:3790`） | `:1741` → `planNodeRemove` | 故事计划节点 | `target.id` | `deletePlanNode`（带墓碑）`:2742` | 无 | 节点不在 |
| 12 | `plan.node.move`（`:3800`） | `:1777` → `planNodeMove` | 故事计划节点 | `target.id`；落点那一层读节点**现在的**脉络与上级（`:2748-2761`） | `reorderPlanNode` `:2758` | 无 | 节点不在 |
| 13 | `relation.add`（`:3812`） | `:1826` → `relationAdd` | **七个之外**：世界观页·设定卡（关系卡） | 两端 `target.a_id` / `b_id`；新 id `payload.id` | `insertRelation` + `updateRelation` + `writeCardText` `:2958-2963` | 无 | 任一端的概念卡不在（`conceptExists`） |
| 14 | `relation.remove`（`:3822`） | `:1871` → `relationRemove` | **七个之外**：同上 | `target.id` | `deleteRelation`（带墓碑）`:2967` | 无 | 关系不在 |
| 15 | `chapter.rename`（`:3832`） | `:2369` → `chapterRename` | 章节列表（创作页章树的章行、正文抬头的章标题、大纲页的章行） | `payload.chapterId` | `renameChapter` `:2770` | 无 | 章不在 |
| 16 | `material.edit`（`:3842`） | `:2450` → `materialEdit` | **七个之外**：资料卡 | `payload.materialId` | `updateMaterial` `:2777` | 无 | 卡不在 |
| 17 | `writing.rule.add`（`:3852`） | `:2520` → `writingRuleAdd` | **七个之外**：写作守则（设置框） | 新 `payload.ruleId`，没有落点 | `insertWritingRule` `:2784` | 无 | **不会判找不到**，只会判「不认识」（`:2500-2548`） |
| 18 | `chapter.add`（`:3863`） | `:2581` → `chapterAdd` | 章节列表（新章行）。它的章纲在大纲页、正文在创作页 | 落点 `payload.volumeId` + `afterId`；新 id `payload.chapterId` | `addChapter` `:2806` | 无 | 卷不在，或 `afterId` 不在这一卷那一组里 |
| 19 | `material.add`（`:3874`） | `:2669` → `materialAdd` | **七个之外**：资料卡 | 落点 `payload.afterId`；新 id `payload.materialId` | `insertMaterial` `:2825` | 无 | `afterId` 那张卡不在 |
| 20 | `beat.add`（`:3884`） | `:2823` → `beatAdd` | 节拍 | 落点 `payload.chapterId` + `afterId`；🟡 范围 `rangeStart` / `rangeEnd`（字符半开区间，`types.ts:43`）；新 id `payload.beatId` | `insertBeat` `:2875` | 无 | 章不在，或 `afterId` 不在本章；范围落不进正文判「原文已变」 |
| 21 | `beat.range`（`:3894`） | `:2924` → `beatRange` | 节拍 | `payload.beatId`；🟡 范围 | `setBeatRange` `:2887` | 无 | 节拍不在 |
| 22 | `chapter.move`（`:3904`） | `:3016` → `chapterMove` | 章节列表 | `payload.chapterId` + 落点 `volumeId` / `afterId` | `relocateChapter` `:2902` | 无 | 章不在，或 `afterId` 不在目标组里 |
| 23 | `beat.move`（`:3914`） | `:3079` → `beatMove` | 节拍 | `payload.beatId` + `chapterId` + `afterId` | `reorderBeats` `:2910` | 无 | 章 / 节拍不在，或 `afterId` 不在本章 |
| 24 | `chapter.remove`（`:3924`） | `:3176` → `chapterRemove` | 章节列表 | `payload.chapterId` | `deleteChapter`（带墓碑，并弹删章影响确认框）`:2850-2860` | 无 | 章不在 |
| 25 | `beat.remove`（`:3934`） | `:3198` → `beatRemove` | 节拍 | `payload.beatId` | `deleteBeat`（带墓碑）`:2893` | 无 | 节拍不在 |
| 26 | `chapter.split`（`:3943`） | `:3401` → `chapterSplit` | 章节列表（外加正文里的切点） | `payload.chapterId`；🟡 `offset`（UTF-16，`:3346`）；新 id | `splitChapter` `:2923` | 无 | 章不在；结构 ≠ base 时判「原文已变」且**不给采纳**（`:592-597`） |
| 27 | `beat.split`（`:3953`） | `:3450` → `beatSplit` | 节拍 | `payload.beatId`；🟡 `offset` | `splitBeat` `:2930` | 无 | 节拍不在；同上不给采纳 |
| 28 | `chapter.merge`（`:3963`） | `:3554` → `chapterMerge` | 章节列表 | `payload.chapterIds`（有序）+ `keepChapterId` | `mergeChapters` `:2941` | 无 | 任一章不在；同上不给采纳 |
| 29 | `beat.merge`（`:3973`） | `:3607` → `beatMerge` | 节拍 | `payload.beatIds`（有序）+ `keepBeatId` | `mergeBeats` `:2947` | 无 | 任一节拍不在；同上不给采纳 |

**合计**：29 类。七个界面内 24 类：正文 2、故事计划节点 4、卡面版本 2、时间轴 4、章节列表 6、节拍 6、**章纲 / 卷纲 0**。七个之外 5 类：关系卡 2、资料卡 2、写作守则 1。

**撤回**另有自己的写法 `UndoApply`（`changeList.ts:5951`），多出 `cardSnapshotRemove`、`restoreRemoved`、`restoreStructure`、`writingRuleRemove`、`materialRemove`（`VariantAWrite.tsx:2651-2663,2792-2795,2862-2865`）。live 本身不做撤回，但撤回之后主界面的 diff 要跟着熄。

---

## 2. 各界面的现状

「怎么跳过去」列的是会话上现成的导航入口（`session.tsx:224` 起的 `Session` 类型）。「写入口」为 L9 的锁定审计先列出来：凡是会改作品的都算，纯导航和看的不算。

### 2.1 正文（创作页）

- **入口组件**：`WriteSurface`（`VariantAWrite.tsx:4312`）→ `PlainTextManuscript`（`:4990-5039`）。
- **怎么跳过去**：`setSurface("write")` + `setChapterId`，定位到某一段用 `openWritingAt`（`writingTarget`，`:5002-5007`）。
- **写入口**：
  - `contentEditable` 打字 → `setDraftText`（`PlainTextManuscript.tsx:1313`；`VariantAWrite.tsx:5009`）
  - ⌘Z / ⌘Y 撤销重做（document 上的 keydown，`VariantAWrite.tsx:4491-4531`）→ `setDraftText`（`:4428`）
  - 工具条「粘贴」→ `pasteAtCaret` → `setDraftText`（`:4966,4600-4607`）
  - 查找替换 `FindReplaceBar` → `setDraftText`（`:4972-4983`）
  - 章标题 `<input aria-label="章标题">` → `renameChapter`（`:4762-4775,4678`）
  - 正文里的节拍范围拖拽（pointerdown，`PlainTextManuscript.tsx:1321,1362,1426,1460,1504`）→ `setBeatRanges` / `setBeatTailFollowing`（`VariantAWrite.tsx:5010-5024`）
  - 本章历史「拿回来」→ `reloadWork`（`:5141-5166`）
- **现成的只读渲染**：
  - `PreviewManuscript`：整块替换，不可编辑（`VariantAWrite.tsx:4985-4988`，`variants/PreviewManuscript.tsx:19-43`）；
  - `PlainTextManuscript` 的 `readOnly` 属性（`:142,303,1313,1318`），今天由冻结状态驱动（`VariantAWrite.tsx:4993`）；
  - 预览时工具条和查找栏不画（`:4947,4972`）。

### 2.2 章节列表（创作页左栏；故事计划页·大纲是第二个落点）

- **入口组件**：`StructureTree`（`VariantAWrite.tsx:425`，挂在 `:4549` 空包那一支和 `:4683`）。大纲页 `VolumesSurface`（`variants/VolumesWorkbench.tsx:21`）按卷列章行。
- **怎么跳过去**：`setSurface("write")` + `setChapterId`；大纲页用 `setSurface("plan")` + `setPlanPane("volumes")` / `openOutlineAt`。
- **写入口**（`StructureTree`）：
  - 「＋ 添加章」输入框回车 → `createChapter`（`AddRowField` `:327-424`，`:599-603`）
  - 新建卷对话框 → `createVolume`（`:1173-1180`）
  - 章行上的 × → `deleteChapter` + 确认框（`:911-916`）
  - **没有拖拽挪章**：全前端只有采纳提议时调 `relocateChapter`（`:2902`）
- **现成的只读渲染**：无。有 `dimmed` 属性（节拍模式时变淡，`:4684`）。

### 2.3 节拍（创作页：左栏节拍行 + 正文色带）

- **入口组件**：`StructureTree` 的节拍行，以及正文里的 `beatBands` / 节拍模式（`VariantAWrite.tsx:5000-5031`）。
- **怎么跳过去**：`setChapterId` + `setBeatId`。
- **写入口**：
  - 节拍名 input（`:999`）→ `renameBeat`（`:565`）
  - 加节拍 → `addBeat`（`:570-577`）
  - 颜色（预设 `:1098` / 自定义 input `:1110-1112`）→ `setBeatColor`（`:1102,1115`）
  - 正文里拖范围（同 2.1）
  - 节拍模式里的「完成 / 取消」、Esc（`:5110-5139`；`PlainTextManuscript.tsx:1218-1232`）
  - **没有删节拍、挪节拍的界面入口**：`deleteBeat` / `reorderBeats` 只在采纳时调（`:2893,2910`）
- **现成的只读渲染**：无。会话层有 `beatFrozen` 闸（`session.tsx:4466-4468`）。

### 2.4 章纲 / 卷纲（故事计划页·大纲）

- **入口组件**：`VolumesSurface`（`VolumesWorkbench.tsx:21`）。创作页章树上只有章纲第一行的预览 `OutlinePreview`（`VariantAWrite.tsx:128-136`），加一颗跳到大纲的 `OutlineJump`（`:208-225`，只导航）。
- **怎么跳过去**：`openOutlineAt({scope, id})`。
- **写入口**：卷纲 textarea（`VolumesWorkbench.tsx:348-357`）和章纲 textarea（`:415-422`）→ `setOutlineText`，失焦时 `flushOutlineWrites`。冻结闸在 `session.tsx:3485`。
- **现成的只读渲染**：`OutlinePreview`（一行）。
- **注意**：这一页没有节点、子树、拖拽、插入槽；**没有任何提议改纲目**（第 0 节第 2 条）。

### 2.5 时间轴（故事计划页·时间轴）

- **入口组件**：`TimelineSurface`（`variants/TimelineWorkbench.tsx:891`）= `TimelineList`（`:111`）+ `TimelineDetail`（`:691`）。另一格「时序图」`ChronologySurface`（`variants/ChronologyWorkbench.tsx:429`）只读、没有写入口。
- **怎么跳过去**：`setSurface("plan")` + `setPlanPane("timeline")` + `setTimeNodeId`。
- **写入口**：
  - 行可拖（`draggable` `:249`）+ 两处放下（`:280,560`）→ `relocateTimeNode`（`:217,226,236`）
  - 插入 → `insertTimeNode`（`:596,610`）
  - 删 + 确认框（`:418-422`）
  - 详情页删 / 解散文件夹（`:739-740,756,766-770`）
  - 标题 input（`:789`）/ 描述 textarea（`:797`）→ `updateTimeNode`（`:793,801`）
  - 任何时间选择器里「新建时间点」→ `insertTimeNode` + `updateTimeNode`（`variants/PickerHost.tsx:201-202`）
  - 左栏 `筛选时间点` 输入框（`:367`）只是筛选，不算写
- **现成的只读渲染**：时序图 `Chart`（`ChronologyWorkbench.tsx:101`）；详情里「登场 / 改变 / 退场」的卡片分组 `CardGroup`（`TimelineWorkbench.tsx:632`，只导航）。

### 2.6 卡面版本（世界观页·设定卡）

- **入口组件**：`WorldWorkbench`（`VariantA.tsx:2283`）→ `SettingList`（`:1785`）/ `ConceptCard`（`:1713`）/ `RelationCard`（`:2065`）→ `TensedEditor`（`variants/TensedEditor.tsx:252`）。
- **怎么跳过去**：`setSurface("world")` + `setWorldPane("setting")` + `setSettingView` / `setConceptId` / `setRelationId` + `setWorldTimeId`（对到 `at` 那一刻）。
- **写入口**：
  - 描述 textarea（`TensedEditor.tsx:411`）→ `writeCardText`（`:416`）
  - 「更新当前版本」（`:439`）；「删除当前版本」→ `clearCardVersion`（`:456`）
  - 别名 → `writeCardAliases`（`:41,78`）；称谓 → `writeCardAddressForms`（`:132,213,231`）
  - 登场 / 退场 → `existenceGate` → `setCardExistence`（`:336,350`；`ExistenceHost.tsx:104,112`）
  - 概念卡标题 input → `updateConcept`（`VariantA.tsx:1735-1747`）；关系卡 input → `updateRelation`（`:2087-2099`）
  - 新建关系 → `insertRelation`（`variants/RelationSection.tsx:40`）
  - 删卡：`SettingList` `:1817,1823`、`WorldWorkbench` `:2303-2308`；新建概念 `:2341`
  - `VersionRail` 上拖动只切换看哪一刻，不写（`variants/VersionRail.tsx:18-30` 的 `onView`）
- **现成的只读渲染**：
  - `VersionDiff`：这一版和上一版的逐字 diff（`variants/VersionDiff.tsx:14-73`，同样用 `diffChars` + `markClass`）；
  - 沿用上一刻版本时 textarea `readOnly`（`TensedEditor.tsx:413`）；
  - 投影只从 `versionAt` / `project` 取（`TensedEditor.tsx:279-283`）。

### 2.7 故事计划节点（故事计划页·故事线）

- **入口组件**：`PlanWorkbench`（`VariantA.tsx:1498`）= 左栏 `NodeTree`（`:1008`）+ 中栏 `NodeChain`（`:1208`）/ `NodeCard`（`:1142`）/ `InsertSlot`（`:1108`）+ 右栏 `PlanDetails`（`:1277`）。
- **怎么跳过去**：`setSurface("plan")` + `setPlanPane("tree")` + `setLineId` / `setPlanFocus` / `setNodeId`。
- **写入口**：
  - `NodeCard` 可拖（`:1177`）+ `InsertSlot` 放下 → `reorderPlanNode`（`:1601`）
  - 插入位 → `insertPlanNode`（`:1599`）
  - 删节点 + 确认框（`:1565`）
  - 钻进下一层 `ensureChildAndDrill`（`:1591,1655`，会建子节点）
  - 标题 input / 正文 textarea → `updateNode`（`:1345-1346`）
  - 对应正文 `addTextRef` / `updateTextRef`（`:1371,1379,1430`）
  - 删线 `deleteStoryLine`（`:1576`）；新建线 `createStoryLine`（`variants/Onboarding.tsx:97`）
- **现成的只读渲染**：祖先层用 `NodeChain context` 画，不可拖、不可插（`:1655` 的 `layers.map`）。

### 2.8 资料卡（世界观页·参考资料）——七个之外

- **入口组件**：`WORLD_PANES` 的 `material`（`VariantA.tsx:364-367`）→ `MaterialCard`（`:2229`）。
- **怎么跳过去**：`setSurface("world")` + `setWorldPane("material")` + `setMaterialId`。
- **写入口**：
  - 标题 input（`:2238`）、何时参考 input（`:2256`）、正文 textarea（`:2267`）→ `updateMaterial`（`:2242,2260,2271`）
  - 删 + 确认框（`:2313-2314`）；新建 `insertMaterial`（`:2355`）
- **现成的只读渲染**：无。

### 2.9 写作守则（设置框「写作守则」一栏）——七个之外

- **入口组件**：`WritingRulesPanel`（`settings/WritingRulesPanel.tsx:33`）在 `SettingsModal` 里（`settings/SettingsModal.tsx:47`，portal 到 body）。
- **怎么跳过去**：**会话上没有入口**。设置框开没开是两处组件各自的局部状态：顶栏 `VariantA.tsx:414,914`，上下文卡守则那一行 `VariantAWrite.tsx:3255-3261`（`initialCategory="rules"`）。
- **写入口**：
  - 新增 textarea（`:130`）→ `insertWritingRule`（`:56`）
  - 编辑 textarea（`:74`）→ `updateWritingRule`（`:80`）
  - 启用 checkbox（`:90`）→ `updateWritingRule`（`:95`）
  - 删除 → `deleteWritingRule`（`:110`）
- **现成的只读渲染**：无。

### 2.10 跨页的整本写入口（L9 同样要锁）

- 顶栏导入包 / 还原 → `reloadWork`（`VariantA.tsx:538-634`）
- 作品级历史还原（`history/HistoryPanel.tsx:210`，挂在 `VariantA.tsx:884`）
- TXT 导入（`VariantA.tsx:906`）
- 书名 `setWorkTitle`（`variants/Onboarding.tsx:47`）

### 2.11 共享 diff 这一层现在有什么

- **纯函数**都在 `diff.ts`：`diffChars`（`:17`）、`markClass`（`:89`），以及原型 D 时期定下的逐字 / 对照判据和长改动判据（`diffLayout` / `diffShape` / `isLongChange` / `foldUnchanged`，`:132-311`），测试在 `diff.test.ts`。
- **渲染**有三份，各用一份：侧栏「前→后」`agent/changeText.tsx`（`Faces`）、正文预览 `PreviewManuscript.tsx`、卡面版本 `VersionDiff.tsx`。
- **结构类的前后**：`ChangeListPanel.tsx` 里的 `FieldRows`（`:305`）和 `StructureRows`（`:394`）。

---

## 3. 协作栏 D 的最终接口（live 要挂的点）

### 3.1 提议到达

- 轮次段上的 id：`ToolTrace.proposedItemId`（`agent/rounds.ts:51`），从工具返回的 `result.item.id` 按形状取（`:240-251`）。三条造段的路都写这个字段（`:297,422,464`）。
- 画卡：`CollabRound` 遇到带 `proposedItemId` 的段就调 `renderProposedItem(itemId)`（`CollabRound.tsx:377-388`）→ 宿主 `ChangeListTab onlyItemId`（`VariantAWrite.tsx:2100`）。
- 往上报的信号：`CollabThread` 在「又有一次工具调用回来」或「这一轮跑完」时调 `onCollabActivity()`，**不带参数**（`CollabThread.tsx:707-733`）→ `session.noteCollabActivity`（`session.tsx:5161`）→ 卡片重读（`ChangeListPanel.tsx:174-180`）和导航条的状态重读（`agent/useThreadProposals.ts`，`CollabThread.tsx:760-764`）。
- 条目读取：`listChangeSets(threadId)` / `listChangeItems(setId)`（`api/writes.ts:1845,1858`）。
- **缺口**：没有「第 N 条提议到了，id 是 X」这种往上报的事件。design §3.3 的第 1 阶段要新加一个带 itemId 的上抛。不能拿 `renderProposedItem` 被调用当信号——那是渲染，会重复调用。

### 3.2 点卡定位 / 高亮

- 导航条按**轮**跳：`useRoundJumps().jump(index)` 找 `[data-round-index]`、滚过去、闪一下（`JumpRail.tsx:404-419`，`flash` `:313-319`，Web Animations，不用定时器）。点小卡上的「过程」会切到过程页签（`CollabThread.tsx:962-966`）。
- 协作格的落点：`CollabPane` 的 `landing`（`land` / `bottom` / `top`，`agent/CollabPane.tsx:42-46,139-175`）；作者自己动手就放手（`:177-203`）。
- **缺口**：
  - 卡片（`<li data-fold-block>`，`ChangeListPanel.tsx:896`）上没有 itemId 属性；
  - 没有「滚到某一条提议」的函数；
  - `CollabRound` 的 `flashing` 属性（`:68,133,185`）没有调用方。
  
  live 要的「点 diff → 侧栏卡」要新加三样：按 itemId 找卡、滚过去、高亮。

### 3.3 应用 / 放弃 / 撤回的入口

- **组件与动作**：`ChangeListPanel`（`:1399`）→ `Item`（`:775`），动作表 `ItemActions`（`:624`）。
  - `adopt`（`:1709`）：落盘之后才记已采纳。
  - `discard`（`:1785`）。
  - `undo`（`:1876`）：只有「已采纳」的卡有「撤回」（`:791-806`）。
- **卡上的按钮**：应用（`:1062`）、改一改（`:1080`）、仍然应用（`:1100`）、让 agent 按新原文重出（`:1117`，→ `onAskAgain` → `session.askAgainAt`，`VariantAWrite.tsx:2991`，`session.tsx:5150`）、连同依赖一起采纳（`:1131`）、放弃（`:1140`）。
- **没有「在此基础上继续修改」**。最接近的是「让 agent 按新原文重出」：它拟一句话交给对话，不带 parent 关系。前端条目类型里也没有 `derivedFromItemId`（`api/writes.ts:1826-1843` 逐字段校验的那几格）。
- **普通模式预览**：
  - 合同 `ChangePreview`（`ChangeListPanel.tsx:77-84`）；
  - 会话状态 `changePreview: ChangePreviewTarget | null`（`types.ts:184-189`；`toggleChangePreview` / `clearChangePreview` 在 `session.tsx:5109-5130`）；
  - 换章自动熄（`session.tsx:3811-3819`）；
  - 条目收口自动熄（`ChangeListPanel.tsx:1988-2023`）；
  - 横幅 `ChangePreviewBanner`（`VariantAWrite.tsx:3375-3388`），挂在创作页侧栏抬头（`:1433`）和世界观页侧栏抬头（`VariantA.tsx:2402`）；**故事计划页没有**（`VariantA.tsx:1662-1670`），那一页退出预览靠再点一下亮着的卡。

### 3.4 候选组（variant group）

- 条目上有 `variantGroup` / `variantIndex`（`api/writes.ts:1837-1838`），**界面代码不读**：`agent/`、`variants/`、`session.tsx` 里这两个名字只出现在注释中。
- 在界面上：同组的几版各自挂在提出它的那一轮下面，不并排、不互指。采纳一版后重读（`ChangeListPanel.tsx:1515`），其余几版变成终态卡「已被同组另一条顶掉」（`:569`，`Item` 非待定那一支 `:790-830`），正在预览的那一版随之熄灭（`:1988-2023`）。
- `foldChanges` 在同组 ≥2 条待定时整组不叠（`changeList.ts:4859-4880`），但那条路在生产代码里没有调用方（3.1）。

### 3.5 历史

只读历史那一层 **09-16 已经整层删掉**：目录里点一行就是进那条对话，进去以后能说话、能采纳、能撤回（`agent/CollabHistory.tsx:31-37`；`CollabPane.tsx:12`）。剩下的隔离只有一条：`CollabHistory.tsx` 自己不 import `Composer`、不建 runtime（imports `:1-21`；注释 `:56-61`）。

---

## 4. 计划过时清单

以 `d3ebbf7` 的三份为准。「prd 已由 `27cbc3a` 处理」指 CONTROL 补的那两节；那个提交只改了 prd，design / implement 没跟着改。

| # | 计划原句（位置） | 现状 | 依据 |
|---|---|---|---|
| 1 | 「13 类实际写法由 `frontend/src/changeList.ts:138-216` 描述」（design.md:21）；「核对 `ChangeApply` 13 类」（implement.md:38）；「13 类 `ChangeApply` 至少各有一条目标映射测试」（implement.md:62） | `ChangeApply` 28 种写法，注册表 29 类，外加撤回的 `UndoApply` | `changeList.ts:261-479,3700-3982,5951` |
| 2 | 「节拍单独提议本期不做；节拍跟着正文改动显示……挪到 E2」（prd.md:45）；「本期不做节拍独立提议」（design.md:80,165,186-193）；「节拍独立提议移至 E2」（implement.md:5）；L5「不做独立节拍提议」「不新增节拍 proposal kind……本块不实现」（implement.md:28,90） | E2 已交：`beat.add` / `range` / `move` / `remove` / `split` / `merge` 六类在注册表里。作者 09-17 补定「节拍界面也要画」。prd 部分已由 `27cbc3a` 处理 | `changeList.ts:3884,3894,3914,3934,3953,3973` |
| 3 | 「本期全部纳入：正文、章节列表、节拍、章纲 / 卷纲、时间轴、卡面版本、故事计划节点」（prd.md:39）；「七个界面均有对应 diff」（prd.md:49）；「第一版覆盖七类界面」（design.md:13,166）；「七个界面本期全部交付」（implement.md:5） | 七个之外还有 5 类提议：资料卡 2、写作守则 1、**关系卡 2**。prd 在 `27cbc3a` 改成了九个，但关系卡不在那九个里 | `changeList.ts:3812,3822,3842,3852,3874` |
| 4 | 章纲 / 卷纲要有 diff（prd.md:39；design.md:82-84；implement.md:26,80） | 没有任何一类提议改章纲 / 卷纲。能碰到大纲页的只有 `chapter.add` 的 `outline` 字段，以及章行本身的改名 / 挪 / 删 / 拆 / 合 | `agent/toolNames.ts:51-77`；`changeList.ts:379-387`；`VolumesWorkbench.tsx:353,420` 是作者手写的入口 |
| 5 | §4.4 章纲 / 卷纲「新增节点显示在候选插入槽的绿卡；删除显示原节点和受影响子树的红幽灵……锁定 textarea、拖拽、插入、删除、节点编辑面板」（design.md:84） | 大纲页是「卷 → 卷纲 textarea + 章行 → 章纲 textarea」，没有节点、子树、插入槽、拖拽。这一段写的是故事线的计划树 | `VolumesWorkbench.tsx:330-422`；计划树在 `VariantA.tsx:1108-1275` |
| 6 | 「历史只读仍是结构隔离……只读历史打开的卡不启动 live、不提供应用或继续修改」（design.md:23）；「历史只读对话不提供写按钮」（design.md:131）；「只读历史不启动 live 写链……」（design.md:258）；「历史只读组件不得引入 live 写链」（implement.md:14）；「确认历史只读 import 边界」（implement.md:40）；「活对话可写、历史只读不可写」（implement.md:122）；「不破坏协作 D 的只读结构隔离」（implement.md:126）；「历史只读不获得写能力」（implement.md:168） | 只读历史 09-16 整层删掉，目录里点一行就是进那条对话、能写。剩下的约束只有「目录这一片不 import Composer / 不建 runtime」 | `CollabHistory.tsx:31-37,56-61`；`CollabPane.tsx:12` |
| 7 | `LiveTarget` 七种：`chapterText` / `chapterList` / `beat` / `outlineNode` / `timePoint` / `cardVersion` / `planNode`（design.md:43-51） | 缺节拍独立提议（id + 字符偏移，不是 `TextAnchor`）、资料卡（`materialId`）、写作守则（`ruleId`，在设置框里）、关系卡（`a_id` / `b_id` / relation id）、拆 / 合的前后结构（`preview.before/after`）；`outlineNode` 没有对应的提议 | 第 1 节表第 13-29 行 |
| 8 | 「`TextAnchor` 必须由 proposal 的章节 / 节拍身份与稳定上下文构成」（design.md:54）；「段落锚点由章节 id、提议记录的前后文和唯一匹配组成」（design.md:72） | 正文提议的目标只有 `chapter_id` + `anchor` 原文（`text.insert` 只有 `chapter_id`）。没有节拍身份，也没有「提议时记下的前后文」字段；前后文是拿**当前**正文现算的 | `changeList.ts:252-258,635-655,720-735,775-784` |
| 9 | 「协作 D 的轮次会保留 `proposedItemId`……live 监听提议到达即可」（design.md:22）；「AG-UI 工具结果 / 当前 round segment 出现 `proposedItemId`：建立 `waiting`」（design.md:62） | id 只在段上，`CollabThread` 往上只抛无参的 `onCollabActivity`，宿主只在 `renderProposedItem` 里见到 id。「监听即可」不成立，要新加一个带 itemId 的上抛 | `CollabThread.tsx:707-733`；`VariantAWrite.tsx:2073,2100` |
| 10 | 「跳转使用现有跨页导航 / 统一滚动容器」（design.md:125） | (a) 换页是整页卸掉再挂上另一页，协作格每页一份（`VariantAWrite.tsx:1436`、`VariantA.tsx:1676,2407`），runtime 和输入框的字跟着卸（`CollabThread.tsx:377`；「会把 runtime 连同正在跑的那一轮一起卸掉」只有注释 `:104-107`，**未实测**）。(b) 侧栏不再是单一滚动容器：协作格里有 `context` 和 `live` 两个滚动区 | `VariantA.tsx:2428-2431`；`CollabPane.tsx:274-296` |
| 11 | 章节列表「锁定导航点击、折叠、拖动与删除按钮」（design.md:76） | 创作页章树没有拖动，挪章只能靠采纳提议；要锁的是新建章 / 卷、删章、节拍改名 / 添加 / 颜色（2.2、2.3） | `VariantAWrite.tsx:2902`（全前端唯一的 `relocateChapter` 调用）；`:565,572,601,913,1102,1115,1178` |
| 12 | 设置「位置在设置页的“协作 / 显示”，沿用 `frontend/src/settings/SettingsModal.tsx:33-44,147`、`settings/store.ts`」（design.md:146） | 「协作」分类**已经在**（`panel.ts:101`）。它读写的是 `collabStore.ts` + `/settings/collaboration`（跟人走、不跟书走）；`settings/store.ts` 是模型那一份。`SettingsModal.tsx:33-44` 现在是 props 注释 | `settings/panel.ts:98-103`；`settings/CollabPanel.tsx:1-40`；`settings/collabStore.ts:1-50`；`api/settings.ts:649-707` |
| 13 | 行号：「`toggleChangePreview` / `clearChangePreview` 在 `session.tsx:3904-3947`」「横幅在 `UnifiedSidebar.tsx:228-240`」（design.md:19）；「`ChangeListPanel.tsx:105-126,687-725,849-927`」（design.md:20）；「`api/writes.ts:1585-1598`」（design.md:66） | `session.tsx:5109-5130`；`UnifiedSidebar.tsx` 只有 204 行，横幅是 `VariantAWrite.tsx:3375-3388`，挂在 `:1433` 和 `VariantA.tsx:2402`；`ChangeListPanel` 的 props `:105`、`Item` `:775-1145`、`adopt` / `discard` / `undo` `:1709/1785/1876`；`listChangeSets` / `listChangeItems` `writes.ts:1845/1858` | 同左 |
| 14 | 「live mode 不在协作栏未验收、原型未删前接入」（design.md:5）；「B7 删除 A/B/C 与 `/proto`」（design.md:155）；「原型 A/B/C 未删除前开工」（implement.md:3） | 原型是 A / B / C / D 四个，连同 `/proto/collab-history` 路由已在 `2325cb5` 删掉。前提已满足 | `git show --stat 2325cb5` |
| 15 | L10「协作栏新增 session 开关」（implement.md:140） | 和 prd.md:35、design.md:148「同一个全局开关，不是两套状态」矛盾（计划文内矛盾，不是代码） | prd.md:35；design.md:39,144,148 |
| 16 | L10 变异门槛「默认值反转、**退出误写全局关闭**……必须红」（implement.md:144） | 已定口径正好相反：「点『退出』就是关闭这个开关」。照这条写变异，守的会是被推翻的方案 | design.md:39,144；implement.md:5 |

共 16 条。

---

## 5. 要 CONTROL / 作者定的（范围）

### 5.0 已定（作者 2026-09-17 原话，照写）

> 节拍界面也要画。资料卡、写作守则的提议也要跳过去。拆 / 合章节这种大改，在主界面上画「原位置红影 + 新位置绿影」。

- **节拍**：节拍界面也画节拍自己的提议（第 1 节表第 20、21、23、25、27、29 行）。
- **资料卡、写作守则**：跳过去并画 diff（第 16、17、19 行）。
- **拆 / 合章、删章**：主界面画「原位置红影 + 新位置绿影」（第 24、26、28 行）。

下面每条都给建议，作者可改。

### 5.1 关系卡的增删（`relation.add` / `relation.remove`）跳不跳、画不画？

作者 09-17 列了资料卡、写作守则，没提关系卡。现在它们落在世界观页·设定卡（`SettingList` `VariantA.tsx:1785`，建关系在 `RelationSection.tsx:40`）。

**建议：纳入，归到「卡面」那一格。** 设定卡列表里画一行绿影 / 红影；两端概念卡打开时，关系那一段同样画。

理由：
- 它和卡面版本在同一页、是同一种卡。
- 作者 09-17 的口径是「提议都要跳过去」，漏掉它就是唯一一种「AI 提了、主界面没反应」的提议。
- 画法和「新资料卡」是同一种（列表行绿影），不用新造画法。

### 5.2 章纲 / 卷纲没有自己的提议，大纲页还算不算一个 diff 界面？

**建议：本期不为「改纲目」新增提议类型，大纲页当作章节列表的第二个落点。** 只画已有几类在章行上的影子：`chapter.add` 的新章行加章纲绿字，改名、挪、删、拆、合的红影绿影。

理由：
- 新增一类提议是 AI 工具的事（后端工具、判定、采纳、撤回一整套），不是 live 显示层该带进来的。
- 硬要在大纲页画「纲目 diff」，今天没有东西可画。

### 5.3 一条提议能落在两个以上界面时，自动跳到哪一个？

冲突的几类：
- `chapter.*`：创作页章树 / 大纲页章行 / 正文抬头；
- `chapter.split` / `merge`：章树 / 正文切点；
- `beat.*`：章树节拍行 / 正文色带；
- `card.existence`：设定卡登场行 / 时间轴的卡片分组；
- `chapter.add`：章树 / 大纲 / 正文。

**建议：每类只有一个自动跳转落点。**
- `chapter.*`、`beat.*` → 创作页（章树、节拍行、正文同屏，拆 / 合在正文里标切点）；
- `card.existence` → 设定卡那张卡的登场 / 退场行；
- 大纲页和时间轴的卡片分组只在作者**本来就停在那里**时就地画，不自动跳过去。

理由：自动跳每 5 秒就可能换一次页，同一条提议若还要在两页之间挑，跳转顺序就不可预期。创作页是作者停留最多的一页，章 / 节拍 / 正文三者同屏，一次能看全。

### 5.4 跨页自动跳转的前提：协作格要不要先提到「换页」之外？这一步排在哪？

今天换页会整页卸掉协作格（`VariantA.tsx:2428-2431`）：runtime、输入框的字（`CollabThread.tsx:377`），按注释还有正在跑的那一轮（`CollabThread.tsx:104-107`，**未实测**）。live 的自动跳页恰恰发生在 AI 还在回答的时候。

**建议：**
1. L1 先写一条探针测试：「回答中换页，这一轮还在不在、下一条提议还到不到」，让它真的发生，看红不红。
2. 如果红：在 L11（流式编排）之前单独加一块，把协作格挂到三页之外、共用一份；并且和第 6 节的底部协作栏合成**同一块**做。
3. 这一块落地之前，live 只在同一页里自动跳；跨页的那几条排队，等这一轮说完再跳。

理由：
- 底部协作栏三页都有，同样要求「换页不丢输入框的字」，两件事改的是同一处，分两次做会互相返工。
- 先探后改，免得为一个注释里的主张重排整个计划。

### 5.5 「在此基础上继续修改」的新一版挂在哪，主界面上同一处的两版怎么画？

prd 原话是「两版并排」。现状：D 的卡挂在提出它的那句话下面（`VariantAWrite.tsx:2100`），`onlyItemId` 那一路明写不合并（`ChangeListPanel.tsx:2122-2136`），也没有任何代码读 `variantGroup`。

**建议：**
- 新一版照 D 的形态挂在「继续修改」发出的那一轮下面，不把两张卡搬到一处物理并排。
- 两张卡各加一行互指：「由上一版改出 · 看上一版」/「已有新一版 · 看新一版」。
- 主界面同一处**同一时刻只画一版**，胶囊上写「第 2 / 2 版」可以切换。

理由：
- 物理并排要把两轮的卡挪到一处，和「在哪句话里收到就在那句话下面点头」的 D 规矩冲突。
- 同一段正文上叠两套红绿读不了。

**这和作者原话「并排」字面上不同，要作者点头。**

---

## 6. 底部协作栏

### 6.1 现状（`CollabPane.tsx:33-34` 那段注释回代码核过，和代码一致）

| 页 | 输入框在哪 | 依据 |
|---|---|---|
| 创作页 | 正文那一列（`<main>`）的底部，浮在正文上：`absolute inset-x-0 bottom-0 z-30`，横向和正文同宽 `max-w-[760px] px-14`。`WriteSurface` 把这个挂点通过 `ComposerSlotProvider` 交给侧栏（`VariantAWrite.tsx:5107-5109`），`CollabPane` 读到外层挂点就用它、`floating=true`（`CollabPane.tsx:117,299`），`CollabThread` 再 `createPortal` 过去（`CollabThread.tsx:1017-1029`）。正文底部留白 `pb-52`，实测余量 121px（`VariantAWrite.tsx:5066-5083`） | `VariantAWrite.tsx:5094-5099` |
| 故事计划页（故事线 / 大纲 / 时间轴 / 时序图四格） | **右侧栏协作格的最底下**，不浮。没有外层挂点，`CollabPane` 自己留一个 `paneSlot`、`floating=false`（`:299,305-308`）；引用条不能点回正文（`CollabThread.tsx:1005-1016`） | `VariantA.tsx:1676`（`UnifiedSidebar pane={<CollabBody />}`），四格共用 `:1642` 那一列 |
| 世界观页（设定卡 / 参考资料） | 同故事计划页：侧栏协作格最底下。这一页侧栏上面还有自己的几段（操作、关系），协作格只占剩下的高度 | `VariantA.tsx:2399-2410`；`UnifiedSidebar.tsx:104-120` |
| 设置框（写作守则） | 没有输入框。模态框 portal 到 body，盖在当前那一页上面 | `SettingsModal.tsx:104` |

另外两点：
- 停用告示挂在协作格顶上（`CollabPane.tsx:213`，`CollabThread.tsx:1030-1043`），不在底栏里。
- **协作格每页各挂一份，换页整页卸载**（`VariantA.tsx:2428-2431`）。输入框里没发出去的字是 `CollabThread` 的局部状态（`CollabThread.tsx:377`），换页就没了。

### 6.2 要做到「三页底部都有、能收成浮动按钮、点了恢复」要动的地方

1. **挂点**：故事计划页的主列（`VariantA.tsx:1642`，四格共用）和世界观页的主列（`:2392`）各留一个底部挂点。或者在 `Workbench` 外壳（`:2428-2431`）留一个三页共用的。后者也解决第 5 条。
2. **把 `floating` 拆开**：今天这一个布尔同时表示「浮在页面底部」和「引用条能点回正文滚动」（`CollabPane.tsx:299`，`CollabThread.tsx:1023-1026`，`composerSlot.tsx:63-66`）。另两页浮起来之后没有正文可滚，这两件事得分开。
3. **侧栏里那个 `paneSlot`**（`CollabPane.tsx:305-308`）：三页都有外层挂点之后就不用了。单独挂协作格的测试还在用「没有挂点就画在原地」这条路（`CollabThread.tsx:1004-1016`），这条后备路要保留。
4. **收起 / 浮动按钮**：新的状态加新的按钮。**收起必须是藏，不能卸掉**：输入框的字在 `CollabThread` 里，卸了就没了；「协作折起来也不卸」是 09-12 定过的（`CollabThread.tsx:94-101`）。
5. **各页内容底部留白**：创作页的 `pb-52` 是量过的（`VariantAWrite.tsx:5066-5083`）。故事计划页四格、世界观页两格从来没有过底栏，最后一行 / 最后一个输入框会不会被盖住，要逐格实测，不能凭手感加留白。
6. **换页保留**：底栏三页都有之后，作者会预期换页时框里的字还在。今天做不到（`CollabThread.tsx:377`，整页卸载），要把协作格提到换页之外（见 5.4）。
7. **层级**：底栏 `z-30`（`VariantAWrite.tsx:5094`）；节拍模式顶部按钮 `z-40`（`:5118,5135`）；故事线拖拽预览 `fixed z-[100]`（`VariantA.tsx:1682`）；设置框和各种确认框 portal 到 body。浮动按钮的层级要排在拖拽预览之下、确认框之下。

### 6.3 要定的细节

**6.3-1 浮动按钮放哪？**
**建议：主列（不含右侧栏）的右下角，离底 24px（同今天底栏的 `pb-6`，`VariantAWrite.tsx:5097`），三页同一位置。**
理由：右侧栏里是对话，右边缘有导航条（`CollabThread.tsx:950-970`），按钮压在侧栏上会挡住它。主列右下角是今天底栏发送键所在的一侧，收起和恢复时眼睛不用挪。

**6.3-2 收起状态刷新后记不记？**
**建议：不跨刷新记。本次会话内三页共用同一个状态，刷新后回到展开。**
理由：收起是「这会儿碍事」，不是长期偏好。刷新后只剩一颗小按钮、找不到输入框，比多点一下收起更糟。作者要是想记住，放浏览器本地就够了，不值得进全局设置。

**6.3-3 live 跳页时底栏怎么办？**
**建议：保持作者当前的展开 / 收起，不自动收也不自动展开。**
- 跳转落点校正时把底栏高度算进可视区，diff 不许落在底栏下面；
- live 锁定期间底栏照样能用：锁的是改作品的入口，发问不改作品，而「在此基础上继续修改」本来就要在这里打字。

理由：自动收起会和作者手动收起打架。锁住底栏会把「继续修改」这条路也堵死。

**6.3-4 设置框里的写作守则算不算「页面」？**
**建议：不算。** 设置框是模态框（`SettingsModal.tsx:104` portal、带焦点陷阱），盖在三页上面；底栏不进设置框，框下面那一页的底栏照旧在。
- live 跳到守则 = 打开设置框、落到「写作守则」一栏、在那里画 diff。
- 点那里的 diff 要**先关框**再去定位侧栏的卡：框开着时焦点出不去。
- 需要在会话层新加一个「打开设置并落到某一栏」的入口：今天设置框开没开是顶栏（`VariantA.tsx:414,914`）和上下文卡（`VariantAWrite.tsx:3255-3261`）各自的局部状态，live 编排器够不着。

---

## 附：本单第一步（删原型）的核对记录

- **引用核对**：`git grep` 查 `prototypes` / `/proto/` / `collab-history/`，范围是 `frontend/`（`src/prototypes/**` 以外，含 `e2e/`）。只有 `frontend/src/App.tsx:7,14,16`。`agent/collab-history.test.tsx` 等处只是名字相同，没有 import 原型。
- **原型测试**：`diffLayout.test.ts`（16 条）、`longChange.test.ts`（15 条）测的是原型自己那份拷贝。正式代码 `diff.ts:132-311` 旁边的 `diff.test.ts` 已经逐条搬过：
  - 纯函数用例同名同断言；
  - 读夹具的那 5 条里，3 条的原文 / 改后原样抄进了 `diff.test.ts:287-331`；
  - 另 2 条（第 5 轮「北衙与南衙……」、第 3 轮「伍长应声下去」）的文字和纯函数用例「作者给的反例」「只换一个词」一字不差（原型 `fixture.ts:687,699` 对 `diff.test.ts:44,53`）。
  
  所以不用迁。`a/round.test.tsx`（2 条）测的是原型卡片组件，正式卡片的长改动行为在 `ChangeListPanel.test.tsx:2521-2600`。
- **verify**：删之前 109 份 / 3126 条，删之后 106 份 / 3093 条，都是 exit 0。原始输出在会话 scratchpad 的 `verify-before.log` / `verify-after.log`。
