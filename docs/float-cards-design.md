# 浮窗里放什么——设计（卡片化）

> fe，2026-09-29。只出设计，不写代码。依据：单子 `order-fe-float-content-design.md`（含作者追加的「卡片化」方向）；现状由四路只读调查 + 我自己核的几处（类型字段、写入函数签名、`landAt` 没暴露、浮窗外壳）得来，文件行号以 main `42321b9` 为准。

---

## 0. 主线：浮窗里只有一种东西——卡片

作者追加的原话：「把浮窗中所有的这些内容都简化成卡片类型，卡片可以有一些 section 和 field，可以双向链接，这样就把 item 转化成了一个卡片模板和渲染问题」。

**CONTROL 的理解我核过，照它走**，补四处边界：

1. **一个渲染器 + 一张模板表 + 每类一个适配器**：浮窗里的标签页只放「一张卡」；卡按模板渲染；模板由 section → field 组成；每类条目一个适配器：**读**＝从 `session`（`planWork` + `drafts` 等）取字段值，**写**＝调现有的 session 写入函数（`updateNode`、`writeCardText`……），不另造存储、不迁移数据模型。
2. **有两类 field 做不成通用的**，要专门的渲染器：**章节正文**（输入法、段距占位、节拍标签——只能复用 `PlainTextManuscript`）和**设定 / 关系卡「按时刻的描述」**（初始 + 各时刻快照，要一条版本条）。其余全是通用 field。
3. **结构不是 field**：卷的顺序、章挪卷、节拍的范围和顺序、计划节点在树里的位置——卡片上只**显示成链接**（只读），改结构留在主界面。卡片改的是「这一条的内容」，不是「它在树里哪」。
4. **不是条目的不做成卡**：全书存档点、本章历史、协作脉络 / 对话、提议（变更条目）——前两样是整部作品的快照（还原会换掉整部书），后两样是协作运行时的对象（协作格全应用只挂一份，`CollabDock.tsx:22-40`）。它们不进目录。

「编辑用和主界面同一套编辑器」（CONTROL 已定）在卡片模型里落成：**正文 field 用同一个 `PlainTextManuscript`**；其余 field 用通用输入框，但**走和主界面同一个 session 写入函数**——同步靠的是「同一个唯一来源 + 同一条写入队列」，不靠同一个大组件（主界面那几个大组件本身塞不进小窗，见 §4）。

---

## 1. 条目盘点

**现状**：`GET /work` 一次读全书（`api/client.ts:147` → `backend/app.py:1418`，`storage.py:930-940` 拼），前端各类存成 session 里各自的 state，`planWork` 把它们拼回一份 `Work`（`session.tsx:2844-2893`）。**章节正文例外**：屏幕上的字是 `drafts[id] ?? chapter.text`（`session.tsx:7664`），`planWork.chapters[].text` 不含草稿。写入全走一条队列（`api/writeQueue.ts`，`session.tsx:3153-3170`）。

| 条目 | 类型 · 主体字段 | 数据来源 | 主界面显示 / 编辑（组件 · session 写入） | 进卡片？ |
|---|---|---|---|---|
| 章节正文 | `Chapter`（`types.ts:97`）`title`、`text`、`wordCount`、`volumeId`、`timePointId` | `work.chapters`；正文写 `PUT /chapters/{id}/text` | 结构树 `StructureTree`（`VariantAWrite.tsx:468`）· 正文 `WriteSurface`（`:5101`）里的 `PlainTextManuscript` → `setDraftText`；改名 `renameChapter` | ✓ `chapter` |
| 章纲 | `Chapter.outline`（空串 = 没写） | `work.chapters`；`PUT /chapters/{id}/outline` | 大纲页 `VolumesSurface`（`VolumesWorkbench.tsx:95`）textarea / 单编 `DocumentEditorMode` → `setOutlineText("chapter",…)` | ✓ `chapterOutline`（与 `chapter` 同 id、不同类） |
| 卷 / 卷纲 | `Volume`（`types.ts:130`）`title`、`outline` | `work.volumes`；`PUT /volumes/{id}/outline` | 同上 → `setOutlineText("volume",…)`；改名 `renameVolume` 只在采纳提议时被调（主界面没有作者入口） | ✓ `volume` |
| 节拍 | `Beat`（`types.ts:57`）`title`、`range`、`color`，**没有正文字段**（内容 = 章正文 `range` 那一截） | `work.chapters[].beats` / `session.beatsByChapter` | 结构树只列当前章的节拍 · 树里改名 `renameBeat`、取色 `setBeatColor`；范围靠正文节拍模式 | ✓ `beat` |
| 计划线（故事线） | `StoryLine`（`types.ts:359`）`title`、`color`，没正文 | `work.lines` | 故事计划页左栏 `PlanWorkbench`（`VariantA.tsx:1737`）· 改名 `renameStoryLine` 只在采纳提议时被调 | ✓ `line` |
| 计划节点 | `PlanNode`（`types.ts:345`）`title`、`body`、`lineId`、`parentId`、`textRefs[]`、`timePointId` | `work.nodes` | `NodeTree` / `NodeChain` · 详情 `PlanDetails`（`VariantA.tsx:1273-1453`）→ `updateNode`、`addTextRef` / `updateTextRef` / `removeTextRef` | ✓ `planNode` |
| 时间轴节点 | `TimeNode`（`types.ts:41`）`title`、`description`、`kind: point\|folder`、`parentId` | `work.timeNodes` | `TimelineSurface`（`TimelineWorkbench.tsx:970`）· 详情 `TimelineDetail`（`:754`）→ `updateTimeNode` | ✓ `timeNode` |
| 概念卡（设定卡） | `Concept`（`types.ts:387`）`title`、`type`、`aliases`、`addressForms` + `Tensed`（`description` 初始、`snapshots` 按时刻、`existsFrom/Until`） | `work.concepts`（`backend/cards.py:364`） | 世界观页 `SettingList` / `ConceptCard`（`VariantA.tsx:1814`）→ `TensedEditor`（`TensedEditor.tsx:283`）：`updateConcept`、`writeCardText`、`writeCardAliases`、`writeCardAddressForms`、`setCardExistence` | ✓ `concept` |
| 关系卡 | `Relation`（`types.ts:395`）`aId`、`bId`、`type`、`directed`、`aliases` + `Tensed`，**没有 title** | `work.relations` | 同页 `RelationCard`（`VariantA.tsx:2213`）→ `updateRelation`、`writeCardText` | ✓ `relation` |
| 参考资料 | `Material`（`types.ts:404`）`title`、`useWhen`、`body` | `work.materials` | 世界观页 `MaterialCard`（`VariantA.tsx:2400`）→ `updateMaterial` | ✓ `material` |
| 写作守则 | `WritingRule`（`types.ts:487`）`text`、`enabled`，没 title | `work.writingRules` | 设置框里的 `WritingRulesPanel`（`settings/WritingRulesPanel.tsx:35`）→ `updateWritingRule` | ✓ `writingRule`（作者没点名，但「条目化的都合并到这里」） |
| 对应正文（计划节点的子项） | `TextRef`（`types.ts:333`）`from/to: {chapterId, beatId}` | 嵌在 `node.textRefs` | `PlanDetails` 里 | ✗ 做成计划节点卡里的一个链接列表 field |
| 全书存档点 | `HistoryVersion`（`api/writes.ts:715`） | `GET /history` | `HistoryPanel` 整屏模态 | ✗ 还原会换掉整部作品 |
| 本章历史 | `ChapterHistoryEntry`（`api/writes.ts:882`） | `GET /chapters/{id}/history` | `ChapterHistoryPanel` 抽屉 | ✗（章卡上放一个「本章历史 ↗」按钮打开主界面那一个，可选） |
| 协作脉络 / 提议 | `AgentThreadSummary` / `ChangeItemView` | `/agent/threads`、`/change-sets` | 协作栏 | ✗ 运行时对象，协作格只挂一份 |

另：作品名（`PATCH /work`）、`work.revisions / context / candidates / analysis / thread` 是没人读的死字段（`storage.py:912-927`），不做。

---

## 2. 卡片模型（模板 · field · 适配器 · 链接）

### 2.1 模板写在哪、长什么样

**一张前端声明式的表**，纯 TS、不带 React：`frontend/src/cardTemplates.ts`（放在 `src/` 下而不是新开目录——5174 起着的时候新建目录里的 Tailwind 类生成不出来，见记忆 tailwind-new-dir；渲染器放 `src/variants/FloatCard.tsx`）。

```ts
type CardKind = "chapter" | "chapterOutline" | "volume" | "beat" | "line" | "planNode"
              | "timeNode" | "concept" | "relation" | "material" | "writingRule";
type CardRef = { kind: CardKind; id: string };          // 标签页里记的就是它

type CardSource = { work: Work; drafts: Record<string, string>; nowTimeId: string | null };

type FieldSpec = {
  key: string;
  label: string;
  type: FieldType;                                       // 见 2.2
  read: (entity, src: CardSource) => FieldValue;
  write?: (writers: CardWriters, entity, value) => WriteRefusal | undefined;  // 没有 = 只读
  hint?: string;                                          // 只读时说明「在哪改」
};
type SectionSpec = { key: string; title?: string; fields: FieldSpec[]; collapsed?: boolean };
type CardTemplate<E> = {
  kind: CardKind;
  typeLabel: string;                                      // 「章」「章纲」「设定卡」…（和提议卡的类型小签同一套词）
  glyph: string;                                          // ui.tsx 里已有的：write / outline / plan / clock / card / storyline / beat / book / rule
  all: (src) => E[];                                      // 侧栏目录
  get: (src, id) => E | undefined;                        // 卡被删了 → undefined → 标签页显示占位
  title: (e, src) => string;                              // 标签名、链接小签、侧栏行名
  parent?: (e, src) => CardRef | null;                    // 侧栏里挂在谁底下（卷 → 章 → 节拍、线 → 节点、文件夹 → 时间点）
  sections: SectionSpec[];
  links: (e, src) => CardLink[];                          // 从现有数据推出来的「我链到谁」，见 2.4
  context?: (e) => ContextAddition | null;                // 进协作上下文用哪个条目 id，见 §7
};
```

`CardWriters` = `Session` 里那几个写入函数的一个子集（`Pick<Session, "setDraftText" | "renameChapter" | …>`），不是新接口——适配器只是把「这一格」接到「那个函数」上。

### 2.2 field 类型

| 类型 | 用在 | 渲染 / 编辑 |
|---|---|---|
| `title` | 各类的名字 | 单行大字输入框，受控，改一个字写一次（同主界面） |
| `text` | 关系类型、设定卡类型、资料「用于…」 | 单行输入框 |
| `longText` | 计划节点正文、章纲、卷纲、时间点说明、资料正文、写作守则 | 自动长高的 textarea（同主界面那几处 textarea 的写法，不写死高度） |
| `manuscript` | **章节正文**（专用） | 复用 `PlainTextManuscript`（嵌入模式，见 §5） |
| `tensed` | **设定 / 关系卡的描述**（专用） | 一条时刻条（「初始」+ 有快照的各时刻）+ 下面一框该时刻的正文；复用 `VersionRail` 那一套，时刻是**这张卡自己的**，不改世界观页全局的 `worldTimeId` |
| `excerpt` | 节拍的内容 | 只读，取所在章正文 `range` 那一截（草稿优先） |
| `enum` | 关系有向 / 无向 | 两三个选项的分段按钮 |
| `toggle` | 写作守则启用 | 开关 |
| `color` | 节拍色、故事线色 | 复用树里那个取色弹层 |
| `time` | 计划节点时间、登场 / 退场 | 显示时间点名（可点，开那张时间点卡）；改走现有 `usePicker` 的时间选择器（它是整屏模态，盖在浮窗上，v1 接受） |
| `refs` | 对应正文（计划节点）、别名、称谓 | 一串小签；可编辑的走现有写入（`addTextRef` / `removeTextRef` / `writeCardAliases`） |
| `readonly` | 字数、路径（「卷一 · 第 3 章」）、段数 | 纯文字 |

**链接不是 field**，每张卡底部固定两段：「链到」「被链到」（2.4），由渲染器统一画，模板只交 `links()`。

### 2.3 每类的模板（section / field · 读自 · 写经）

| 卡 | section → field（类型 · 读 · 写） |
|---|---|
| `chapter` 章 | **抬头**：章名（title · `chapter.title` · `renameChapter`）、位置（readonly · 卷名 + 第 N 章，`chapterLabel`）、字数（readonly · 按 `manuscriptCharacterCount` 算草稿）、故事时间（time · `chapter.timePointId` · **只读**，今天只有当前章能改，经 `setTimeOverride`）。**正文**：正文（manuscript · `drafts[id] ?? text` · `setDraftText`） |
| `chapterOutline` 章纲 | 章纲（longText · `chapter.outline` · `setOutlineText("chapter",id,…)`）；抬头只读显示「第 N 章 · 章名」 |
| `volume` 卷 | 卷名（title · `volume.title` · `renameVolume`——主界面没有作者入口，浮窗是第一个，见 §10 我定的）、卷纲（longText · `volume.outline` · `setOutlineText("volume",…)`） |
| `beat` 节拍 | 名（title · `beat.title` · `renameBeat`）、颜色（color · `setBeatColor`）、这一拍的正文（excerpt · 所在章草稿的 `range` 段 · 只读，改正文去章卡）、段数 / 字数（readonly）。**范围不在卡上改**（要正文节拍模式） |
| `line` 计划线 | 名（title · `renameStoryLine`，同卷名）、颜色（color · 只读，今天没有写入函数）、节点（readonly 列表，由链接那一段给） |
| `planNode` 计划节点 | 标题（title · `updateNode`）、正文（longText · `node.body` · `updateNode`）、时间（time · `node.timePointId` · `updateNode`）、对应正文（refs · `textRefs` · `addTextRef` / `removeTextRef`；每处可点开那一章 / 那一拍） |
| `timeNode` 时间点 / 文件夹 | 标题（title · `updateTimeNode`）、说明（longText · `description` · `updateTimeNode`）、种类（readonly） |
| `concept` 设定卡 | 标题（title · `updateConcept`）、类型（text · `updateConcept`）、别名（refs · `writeCardAliases`）、描述（tensed · `description` / `snapshots` · `writeCardText(kind,id,timeId,…)`）、登场 / 退场（time · 只读 v1——改它要过 `ExistenceHost` 那道「收窄登场区间」的门，v1 不在卡上开）、称谓（readonly v1） |
| `relation` 关系卡 | 抬头 = 「A →/— B」（readonly，A、B 是链接）、类型（text · `updateRelation`）、有向（enum · `updateRelation`）、描述（tensed · `writeCardText`）、登场 / 退场（time · 只读 v1） |
| `material` 参考资料 | 标题（title · `updateMaterial`）、用于…（text · `updateMaterial`）、正文（longText · `updateMaterial`） |
| `writingRule` 写作守则 | 正文（longText · `updateWritingRule`）、启用（toggle · `updateWritingRule`）；标题 = 「第 N 条写作守则」+ 正文首行 |

**卡上不做的结构操作**（新建 / 删除 / 排序 / 挪位置）：留在主界面。卡片右上角一个「在主界面打开 ↗」（§4）。

### 2.4 双向链接

**现状**：数据里已经有很多外键，但没有一处把它们当「链接」统一画出来；各页各自跳（`jumpToCard` / `jumpToPlan`（`VariantAWrite.tsx:4560`）、`jumpToHit`（`search.ts:344`）、时间轴里的 `openCard`），最全的一份 `landAt(place)`（`session.tsx:1881`）只给 live 内部用、没挂到 `Session` 上。

**从现有数据推出来的链接（这一版就做）**，每条都带一个说法（小签上印的词）：

| 从 | 说法 | 到 | 依据 |
|---|---|---|---|
| 章 | 在卷 | 卷 | `chapter.volumeId` |
| 章 | 章纲 | 章纲 | 同 id |
| 章 | 节拍 | 节拍 ×n | `chapter.beats` |
| 章 | 故事时间 | 时间点 | `chapter.timePointId` |
| 节拍 | 在章 | 章 | 所在章 |
| 计划节点 | 在线 | 计划线 | `node.lineId` |
| 计划节点 | 上一层 | 计划节点 | `node.parentId` |
| 计划节点 | 对应正文 | 章 / 节拍 ×n | `textRefs[].from/to` |
| 计划节点 | 时间 | 时间点 | `node.timePointId`、`textRefs[].timePointId` |
| 时间点 | 在文件夹 | 时间点 | `timeNode.parentId` |
| 设定 / 关系卡 | 登场 / 退场 | 时间点 | `existsFrom` / `existsUntil` |
| 设定 / 关系卡 | 描述有更新 | 时间点 ×n | `snapshots` 的键 |
| 关系卡 | 连着 | 设定卡 ×2 | `aId`、`bId` |
| 设定卡 | 称谓涉及 | 设定卡 | `addressForms[].speakerCardId / addresseeCardId` |

**反向链接**：对全书所有卡跑一遍 `links()`，倒过来建一张索引（`backlinks(ref) → CardLink[]`），按 `planWork` 的身份记一份（`useMemo`，work 一变重建）。于是：**时间点卡**能看到「这一刻：第 3、5 章，计划节点 ×4，登场 2 张、退场 1 张、有变化 3 张」——写作时最常要翻的就是这个；**设定卡**能看到「连着它的关系卡 ×3」「称谓里提到它的 ×2」；**卷卡**看到它的章；**计划线卡**看到它的节点。

卡片底部两段：「链到」（按说法分组）/「被链到」（按说法分组，每组可折叠，超过 8 条先收起）。点一条 = 在当前标签页打开那张卡（手势同 §4）。

**判据怎么守**：对称性——对样例书，每一条「A 链到 B」，B 的「被链到」里必有 A（性质测试遍历全书）；砍掉任何一种推导，这条红。

**作者手动在任意两张卡之间加的链接**：要新存储，列为要作者拍板的第 1 条（§10）。推荐第一批**不做**。

（「正文里提到了谁」——按设定卡标题 / 别名在章正文里找——也是一种推导链接，很有用，但要扫全书正文，放到后面单独一单，不在 v1。）

### 2.5 新增一类条目要改几处

1. `cardTemplates.ts` 加一项（`CardKind` 联合里加一个、模板表里加一行：`all / get / title / parent / sections / links`）——**必改，就这一处**；侧栏、标签页、链接、反向链接、渲染全从表里来。
2. 要进协作上下文：模板的 `context()` 给出条目 id；如果是上下文里还没有的一种，`session.tsx` 的 `manualEntry` 加一支建条目的分支。
3. 有新的 field 类型才动 `FloatCard.tsx` 的渲染器。

---

## 3. 侧栏（汉堡菜单 · 目录）

**现状**：
- 「搜索全书 ⌘K」（`SearchLayer.tsx`）：打开入口只有左栏那颗按钮（`VariantAWrite.tsx:700-706`），**「⌘ K」只是标签，没有绑键**；**服务端逐字搜**（`GET /search`，`backend/search.py`：每敲一个字整部 `load_work` 再线性扫），**空查询什么都不回**，覆盖 6 类（章、卷、计划节点、设定、关系、资料），**没有节拍、故事线、时间点、守则**；命中是「字段级」的（一章能出三行）；外壳写死 `absolute inset-0 z-40` + `w-[560px]` 模态。另有语义搜索 `GET /search/semantic`，要配嵌入模型，离线时回「未配置」。
- 选择器 `TreePicker`（`variants/TreePicker.tsx`）：分组可折叠、按标签过滤并保留祖先、单选多选——**但它只能当模态用**（`absolute inset-0 z-50` + `w-[520px]` + `document` 上的 Esc）。行生成器是纯函数（`pickers.ts`：`chapterPickerRows` 卷 → 章 → 节拍、`timePickerRows`、`conceptPickerRows`）；上下文「＋添加」那个 `AddPicker`（`VariantAWrite.tsx:4870-5102`）里还内联了计划（线 → 节点）、大纲（卷 → 章）、资料、设定 / 关系四组。

**打算**：
- **不复用 ⌘K 那一套**做目录：形状不对（空查询无结果、缺四类、每键一次整书加载、模态）。
- **把 `TreePicker` 拆成「列表体」+「模态外壳」**：列表体（搜索框、折叠、过滤、行）变成一个能内联的 `TreeList`；现在的模态选择器改成「外壳 + TreeList」，行为一个字不变（它们的测试原样过）。
- **行由模板表生成**：每类一个类型抬头行（depth 0，可折叠）→ 用模板的 `parent()` 挂出树：正文（卷 → 章 → 节拍）、大纲（卷纲 → 章纲）、计划（线 → 节点树）、时间轴（文件夹 → 时间点）、设定卡（按类型）、关系卡、参考资料、写作守则。行 id 带类前缀（`chapter:c1` 和 `chapterOutline:c1` 是两行），`AddPicker` 里那几组生成器顺手挪进 `pickers.ts`（上下文的「＋添加」也用同一份）。
- **类型筛选**：一排小签（全部 / 正文 / 大纲 / 计划 / 时间轴 / 设定 / 关系 / 资料 / 守则），多选，选了哪些就只出哪些组。
- **搜索**：**前端按标题搜**（设定卡连别名），即时、覆盖全部类型、零请求——就是 `TreeList` 现成的「按标签过滤、保留祖先」。另给一个「连正文一起搜」的开关：打开时调 `GET /search`（有防抖），结果单列一段「正文命中」，一张卡只出一行（把字段级命中按卡合并）；这一段只覆盖服务端那 6 类，说明写在那一段抬头上。**⌘K 本身不在这一单里修**（顺带发现里记一笔）。
- **三道杠**：卡片区左上角一颗 ☰（不放进标签条——标签条在最小宽度下已经满了）。收起时整栏只剩这一颗；点开出侧栏。
- **小窗怎么放**：窗口宽 ≥ 520px 时侧栏**贴在左边挤内容**（固定，宽 200px，打开卡之后不收）；< 520px 时**盖在内容上**（抽屉，带投影），点开一张卡就自动收起。开 / 收记在窗口上（§8），每个窗口各记各的。

---

## 4. 打开

**推荐**：
- **点一下 = 在当前标签页打开**（同浏览器点书签 / 点链接：换掉这一页）；**⌘ / Ctrl 点、或中键 = 新开一个标签页，在后台**（同 Chrome；只有当前那个标签页进上下文，后台开的不会悄悄多塞一条进去）。侧栏的行、卡上的链接、反向链接都是这一套手势。
  - 理由：浮窗很小，默认「每点一下多一个标签」几下就把标签条挤满；想并排参考的作者用 ⌘ 点。空白标签页（「新标签页」）点一下就是填进去。
- **标签名 = 卡的标题，实时的**：改了名标签跟着变；模板 `title()` 给，空名照各处兜底（「未命名节点」「未命名参考资料」……），关系卡是「A —类型→ B」，写作守则是「守则 · 首行」。标签前面加类的小图标（`glyph`），同名的卡分得清。
- **标签页内前进 / 后退**：点链接是在标签页里跳，给一颗「←」（每个标签页一小摞，最多 20 步，不存盘）。跟着链接跳几下能回来，作者不会怕点。
- **空白标签页显示什么**：侧栏直接展开，右边一行字「从左边挑一张卡打开」，下面列「最近打开的」（窗口里最近关掉 / 换掉的几张卡，存在布局里）。
- **在主界面打开 ↗**（卡片右上角）：把 `landAt` 那一套挂到 `Session` 上（`revealCard(ref)`），各类跳到主界面对应的地方。~~**注意**：浮窗层只挂在创作页上（`VariantAWrite.tsx:6053`），跳去故事计划页 / 世界观页时浮窗整层卸掉，回创作页再出来（布局在模块级 store 里，一样不丢）。~~ 作者 09-29：「action button 跨页面，在其他页面也应该显示按钮和浮窗，就像AI协作按钮一样」——浮窗那一层挪到三页外面（和协作栏同一层，`VariantA` 的 `Workbench`），跳过去浮窗照样在。

---

## 5. 显示和编辑

**现状**：主界面的大组件都塞不进小窗——`WriteSurface` 只认 `session.chapterId`（`useChapter`，`session.tsx:7629`）、带结构树和整页监听；`VolumesSurface` 左栏 `w-[232px]`；`ConceptCard` 写死世界观页全局的 `worldTimeId`、标题 `text-[38px]`；`MaterialCard` 要一个 `documentMode` 控制器；`PlanDetails` / `TimelineDetail` 接口干净（只收 `(work, 条目)`），但也有「点一下切页」的副作用；`WritingRulesPanel` 是整张列表。

**打算**：**一个都不搬**，卡片用通用 field 渲染器 + 两个专用渲染器（§2.2），写入走同一批 session 函数。主界面组件一行不改。

**外壳要改的两处**（上一单留下的）：
1. `keepFocus`（`FloatWindows.tsx:100-102`）现在只放过 `<input>`——**卡片区里的 textarea、可编辑正文点不进去**。改成：标签条 / 边框 / 按钮照旧不抢焦点；**卡片区里的输入元素（input、textarea、`[contenteditable]`、select）放行**。
2. 标签页 `FloatTab` 加 `card: CardRef | null`（§8）。

**章节正文**（`manuscript` 渲染器）：复用 `PlainTextManuscript`，它是纯 props 驱动的（不读 session），`DocumentEditorMode` 已经把它用在大纲 / 资料上过（`DocumentEditorMode.tsx:285-296`），先例在。嵌入模式要加的 props：窄边距（现在写死 `px-14 pb-52 pt-7`，288 宽时正文只剩 176px）；不接节拍模式（节拍标签照画，只读，点了不进调整）；不接 `writingTarget` / `formalLanding` / `reveal`；**`onSelectionChange` 不接到 `session.setSelection`**（协作的「当前选区」只认主界面的正文，否则浮窗里一选字就换掉作者要问的那一段）。

同一章在两处的规则——**一章同一时刻只有一个地方能写**：

| 情况 | 浮窗里的章卡 |
|---|---|
| 浮窗开的是**别的章**（主界面在写第 5 章，浮窗开第 4 章） | **能写**。自己一摞撤销（`useDraftHistory` 挂在卡片渲染器里，按这一章），⌘Z / ⇧⌘Z 只在焦点在这个浮窗正文里时接（同主界面「只认这一列」那条口径），`preventDefault` 掉浏览器自带的那一份 |
| 浮窗开的是**主界面正在写的这一章** | **只读镜像**：跟着主界面实时变（都读 `drafts`），自己能滚；顶上一行「这一章正在正文里写，这里只看」 |
| 两个浮窗开**同一章**（不是主界面那章） | 最后点进去的那一个能写，另一个自动变只读镜像（模块级登记「这一章谁在写」，焦点一进就认领） |
| live 正画着 diff（`session.liveLocked`） | **所有浮窗卡一律只读**，顶上一行说为什么；v1 **不在浮窗里画 diff** |
| 章被冻结（拆 / 合在路上，`frozenChapters`） | 只读，同主界面 |

为什么不让两处同时写同一章（要不要反过来，列在 §10 第 3 条）：`PlainTextManuscript` 发现字被外面改了就整段重铺并清掉**全局**选区（`PlainTextManuscript.tsx:778-786`、`1008-1023`）——两处同开，一边每敲一个字，另一边就把它的光标清掉；两摞撤销会互相记对方的改动，一边撤销成了另一边的新一步。只读镜像把这几件事都绕开了，代价是作者在浮窗里看到同一章时得回正文去改。

**其余 field**：受控输入，值从 session 读，改一个字调一次写入函数（和主界面同一口径）；`session.liveLocked` 时一律只读（live 的锁今天只做在各界面的处理器里，session 里不挡——`setDraftText` 只查冻结，`session.tsx:7064`——所以浮窗得自己守）。

---

## 6. 同步

**现状**：唯一来源是 session：各类是 session 里的 state（写的时候先写 ref 再写 state，同一拍里都读得到新值，`session.tsx:2802-2968`），`planWork` 从它们拼出来；正文是 `drafts`。写入全走一条队列：按「类 + id」合并、300ms 防抖、串行发、失败回滚到「已确认值」（`writeQueue.ts`）；保存状态、出错重试全局一份；任何可输入的框失焦都冲一次队列（`session.tsx:5206-5220`）。存档点在服务端（每天第一次改动前、手动、采纳前），和哪个组件写的无关。

**打算**（大部分是「本来就同步」）：
- **主界面 ↔ 浮窗、浮窗 ↔ 浮窗**：都从 session 读、都调同一个写入函数 → 改一边，另一边下一次渲染就是新的；两处改同一条，队列按 id 合并成一次发送。**不需要任何额外的同步机制**。唯一的例外是正文编辑器（它自己管 DOM），用 §5 那条「一章只一处能写」解决。
- **自动保存**：同一条队列，顶栏那个存盘点照样报；浮窗里不另画存盘状态。
- **存档点**：服务端的，浮窗写的和主界面写的一视同仁。
- **撤销 / 重做**：正文——每个能写的正文编辑器各一摞（主界面那一摞跟着主界面的章，浮窗的跟着浮窗那一章；因为同一章只一处能写，两摞不会记同一章）；其余 field——同主界面今天的做法，靠输入框自己的撤销（受控输入，浏览器那一份有限，这是现状，不在这一单改）。
- **live mode**：浮窗在 `liveLocked` 时只读、不画 diff（§5）。live 跳到的那一处照旧在主界面。
- **AI 提议被采纳**：采纳走的就是这些 session 写入函数（`applyToWork`，`VariantAWrite.tsx:3172-3640`：`setDraftText`、`updateNode`、`writeCardText`……）→ 浮窗里的卡**自动跟**。被提议删掉的条目 → 那个标签页变成「已经不在了」占位（§8）。
- **还原（`reloadWork`）**：整部换掉，浮窗照新数据画；找不到的 id 变占位。**已知的坑（现状，不是浮窗带来的）**：`reloadWork` 会丢掉所有草稿、清掉队列里还没发的写入（`session.tsx:6400-6415`）——浮窗里正打着的字在别处触发还原时会丢，和主界面今天一样；顺带发现里记一笔。

---

## 7. 进上下文

**现状**（整条链都在前端）：
- `useContextList`（`VariantAWrite.tsx:4091-4188`）每次渲染现算：合并草稿 → `buildContextList`（`contextList.ts:508`，自动的：守则、选区、计划链与纲目、当前章全文 + 往前 4000 字预算、相关设定 / 关系前 5、资料前 5）→ `buildWritingBrief`（光标前后原文、节拍进度、此刻在场）→ `applyContextOverrides(base, work, nowId, contextOverrides, contextAdditions)`（`session.tsx:7688-7722`，作者的勾选 / 说明 / 手动加的）。
- 手动加的只存 `{id, section}`（`ContextAddition`，`types.ts:461`，section 只有 plan / text / setting / material 四种），每次由 `manualEntry`（`session.tsx:7787`）按 id 从数据重建，`pinned: true`，行上一个 📌 和一个 ×；目标没了就悄悄不出。
- 去重按条目 id：手动加了的 id，自动那一条就不出（`session.tsx:7695-7709`）。
- 发送：`renderContextList(list)` 把勾着的渲成一整段字（`contextList.ts:1078`），放在 `forwardedProps.contextText` 里随每一句发（`agent/transport.ts:94-139`）；**后端原样贴进本轮说明，不截断**（`backend/agent.py:1561-1574`）。`backend/context_list.py` 不在聊天这条路上，只给模型那个 `read_context_list` 工具用。
- 右侧「上下文」卡：抬头「上下文 · N 项」、展开是 `ContextPanel`；只有 📌 的行有 ×。
- 规矩（`.trellis/spec/frontend/context-list.md`）：一样东西一条；屏幕上勾着的每一行必须一字不差出现在发出去的字里（`margin-panel.test.tsx` 守）。

**打算**：
- **来源**：`useFloatLayout()` → 所有窗口（**开着的和最小化的都算**）→ 各自**当前那个标签页**的卡 → 模板 `context()` 给出条目 id + section → 一份 `floatAdditions`。**不塞进 `session.contextAdditions`**，作为 `applyContextOverrides` 的**第三个来源**单独传进去，带来源标记 `"float"`。这样：不算「已手动改动 N 处」、重置不会清掉它们、关窗口就自然没了。
- **各类的条目**：

| 卡 | 条目 id · section | 建条目 |
|---|---|---|
| 章 | `text:<id>` · text | `manualEntry` 已有（全文） |
| 章纲 / 卷 | `plan:outline:chapter:<id>` / `plan:outline:volume:<id>` · plan | 已有 |
| 计划节点 | `plan:<id>` · plan | 已有 |
| 设定 / 关系卡 | `card:<id>` · setting | 已有（取「此刻」那一版，同手动加） |
| 参考资料 | `material:<id>` · material | 已有 |
| 写作守则 | —— | 启用的守则**本来就全在**「写作守则」那一段；浮窗开着它不再加一条 |
| 节拍 | 新：`beat:<chapterId>:<beatId>` · text | 新写：节拍名 + 所在章 + 这一拍那一截正文 |
| 计划线 | 新：`line:<id>` · plan | 新写：线名 + 这条线上各节点的标题（不带正文，正文要看开节点卡） |
| 时间点 | 新：`time:<id>` · plan | 新写：时间点名 + 说明 + 「这一刻」的反向链接摘要（哪几章、哪几个节点、谁登场 / 退场） |

- **在右侧「上下文」怎么显示**：这些行打一个「浮窗」小签（窗口图标 + 读屏「来自浮窗」），**没有 ×**——要拿掉就关掉那个标签页 / 换一张卡；**可以取消勾选**（同自动那几条，勾选状态照旧存在 `contextOverrides` 里，按条目 id）。「重置」不动它们。抬头的数照旧只数勾着的。
- **去重**：按条目 id，一样东西一行。已经自动在的（比如主界面当前章 `text:c1`、自动挑中的前 5 张设定卡）→ 不多出一行，**在那一行上加「浮窗」小签**；自动那一行默认没勾的（比如预算外那一章）→ 浮窗开着就默认勾上（作者特意开出来看的，应当送）。已经手动加的 → 一行，📌 和「浮窗」两个小签都有。
- **长条目**：今天手动加一章就是整章全文、不设预算（`session.tsx:7864-7871`）。浮窗的章卡**照这一口径送全文**，行上字数小签照旧（「N 字」），抬头在总量超过一个数（比如 3 万字）时加一句「上下文很长」。要不要改成摘要 / 截断，列在 §10 第 2 条。
- **后端不用动**：条目走 `contextText`，后端原样贴。「屏幕上勾着的必须一字不差发出去」那条规矩自动覆盖新来的行（`margin-panel` 那条测试会把它们也数进去）。

---

## 8. 记忆

**现状**：`FloatTab = { id, title }`，整套布局存在 `localStorage` 的 `navelstar.floatWindows.v1` 一格，**全应用一份、不分书**（`floatLayout.ts`）。书在书架上按包名认（`packages/library.ts` 的 `samePackage`），`Work` 自己没有 id，只有 `packageName`。

**打算**：
- `FloatTab = { id, card: CardRef | null, title }`：`card` 是「哪一类的哪一条」；`title` 只是**最后一次看到的名字**，卡还在时标签名永远现取，卡没了才拿它来说「原来是哪一张」。窗口上加 `sidebar: { open: boolean }`、`recent: CardRef[]`（最近打开的，最多 10 张）。
- **按书分开存**：键改成 `navelstar.floatWindows.v2:<packageName>`。v1 那一份在第一次读 v2 时迁给当前这本书（位置、大小、透明度、标签页顺序都留着，标签页全是空的），然后删掉 v1。
- **卡被删了**（作者在主界面删、提议删、还原回去没有它）：标签页**不自动关**，显示占位：「这张卡已经不在了（原来是「青绫纸」）」+「关掉这个标签页」「从目录另挑一张」；标签名照旧（变淡、删除线）。不自动关的理由：窗口的样子不该在作者没碰它时变；删错了撤回来（还原）它又能认出来。
- **换书**：每本书各一份布局，换过去就是那本书的窗口；不会出现「上一本书的卡」。同一本书里 id 对不上（比如从包导入整本换掉）→ 占位，同上。
- 前进 / 后退那一小摞不存盘（刷新就没了，同浏览器关了再开）。

---

## 9. 拆单

六单，前五单只动前端，第六单要不要做等作者（§10 第 1 条）。每单都能单独验收；判据写成「让 X 坏掉，这条必须红」。

**F1 卡片骨架（只读）** —— 前提，其它都等它
- 做：`CardKind` / `CardRef` / 模板表（11 类，read 适配器、`title`、`parent`、`links`）/ 反向链接索引 / 只读渲染器（通用 field + `excerpt` + `tensed` 只读）/ `FloatTab.card` + 布局 v2（按书分开、v1 迁移）/ 被删了的占位 / 卡上点链接在本标签页打开 + ← 后退。
- 判据：让某一类的适配器读错一格（比如设定卡描述读成初始而不是「此刻」、节拍 excerpt 不用草稿）→ 那一类的渲染测试红；砍掉任一种推导链接 → 对称性测试红；键里不带包名 → 「换书各是各的」红；v1 迁移丢了窗口位置 → 红；卡被删 → 占位（让它自动关标签 → 红）。

**F2 侧栏** —— 依赖 F1
- 做：☰；`TreePicker` 拆成 `TreeList` + 模态外壳（现有选择器行为不变）；`AddPicker` 的行生成器挪进 `pickers.ts`；按类分组、折叠、类型筛选、按标题（含别名）搜；「连正文一起搜」开关（`GET /search`，按卡合并）；点 = 本页、⌘/Ctrl 点 / 中键 = 后台新标签；宽 ≥ 520 挤内容、< 520 盖内容并在打开后收起；空白标签页展开侧栏 + 最近打开；「在主界面打开 ↗」（`landAt` 挂上 `Session`）。
- 判据：漏掉任何一类的目录行 → 「十一类都在目录里」红；类型筛选不生效 / 搜索不保留祖先 → 红；⌘ 点也替换当前页 → 红；小窗下侧栏挤内容 → 红；现有选择器（`TreePicker` 那几份测试）一条都不许动。e2e：从目录打开一张卡、⌘ 点开第二张、标签名是卡名。

**F3 字段编辑（正文以外）** —— 依赖 F1
- 做：通用 field 的编辑态 + 写入接线（§2.3 那张表，含 `renameVolume` / `renameStoryLine`）；`tensed` 编辑（卡自己的时刻）；`keepFocus` 放行卡片区的输入元素；`liveLocked` / 冻结时只读。
- 判据：让浮窗写进一份本地副本而不是 session → 「浮窗里改、主界面组件同时显示新值」红（同一棵树里同时挂主界面那个组件和浮窗卡）；拆掉 `liveLocked` 那道闸 → 红；`keepFocus` 不放行 textarea → 「点得进去、打得进字」红（e2e，真浏览器）；改设定卡某一时刻 → 世界观页全局的 `worldTimeId` 不许变（让它变 → 红）。

**F4 正文 field** —— 依赖 F1、F3
- 做：`PlainTextManuscript` 嵌入模式（窄边距、节拍标签只读、不接选区 / 跳转 / 落点）；「一章只一处能写」（主界面那章 → 镜像；两个浮窗 → 最后点进去的写）；浮窗自己的撤销摞 + 只在它里面接的 ⌘Z；live / 冻结只读。
- 判据：主界面那一章在浮窗里也能写 → 红；浮窗里选字改了 `session.selection` → 红；浮窗里 ⌘Z 撤掉了主界面那一章的字（共用一摞）→ 红；两个浮窗同一章都能写 → 红。e2e：主界面第 5 章打字、浮窗开第 4 章打字，两边的字都存进各自那一章、主界面光标不丢。

**F5 进上下文** —— 依赖 F1（F3、F4 不必）
- 做：`floatAdditions` 作为 `applyContextOverrides` 的第三个来源；节拍 / 计划线 / 时间点三种新条目；「浮窗」小签、没有 ×、能取消勾选、不算手动改动、重置不动；按 id 去重（自动那行加小签、预算外那章被浮窗打开就勾上）；抬头总量提醒。
- 判据：最小化的窗口不算 → 红；同一窗口没在显示的标签页也算 → 红；同一条出两行 → 红；浮窗行被算进「已手动改动」→ 红；屏幕上勾着的浮窗行没出现在发出去的字里 → `margin-panel` 那条红。后端不动。

**F6 手动链接**（作者拍板之后）—— **前后端都要动**
- 做：后端一张表（书里，`work.sqlite3`）+ 读写接口 + 合同；`/work` 带上链接；卡片底部「手动链接」一段（加 / 删，用 F2 的 `TreeList` 挑卡）；进反向链接索引。模型要不要看得见 / 能不能提议加链接，另议。
- 判据：刷新 / 换机器后手动链接还在（存在书里，不在 localStorage）；删一张卡，指着它的手动链接一起没（或变占位，按作者定）。

顺序：F1 → F2、F3、F5 可以并行 → F4 → F6。

---

## 10. 要作者拍板的（只这三条）

1. **作者手动在任意两张卡之间加链接，要不要做？**
   - 做：卡片之间多一种作者自己画的关系，写进书里（新表 + 接口 + 合同，前后端都动），AI 要不要看得见还得另定。
   - 不做：链接全部从现有数据推（章↔卷、节点↔章、关系↔设定、时间点↔各种……），这一版就有。
   - **推荐：第一批不做**，先用推导链接；作者用过之后还想「把这张资料卡链到那个人物」，再做 F6。

2. **浮窗里开着的长条目（整章正文）进上下文：送全文，还是只送摘要 / 结尾几段？**
   - 全文：作者特意开出来参考的，AI 看得最全；代价是长，开三四章就是几万字，费钱也可能稀释注意力。
   - 摘要 / 截断：省，但作者以为 AI 看见了的地方它其实没看见。
   - **推荐：送全文**，行上照旧显示「N 字」、能取消勾选，总量过 3 万字时抬头提醒一句。和今天「手动加一章就是全文」一个口径。

3. **同一章在正文和浮窗里同时开着：浮窗只读，还是两边都能写？**
   - 只读镜像：简单、不会丢光标、撤销不打架；作者要改得回正文。
   - 两边都能写：顺手，但要改正文编辑器「字被外面改了就重铺并清选区」的做法和撤销的归属，工作量和出错面大一截。
   - **推荐：只读镜像**。作者参考的多半是「别的章」，那种情况浮窗照样能写。

### 我自己定的（按作者原话的意图），理由写在各节里
- 点侧栏 = 替换当前标签页，⌘/Ctrl 点 = 后台新标签（§4）。
- 浮窗行在「上下文」里不给 ×、能取消勾选；关标签页就拿掉（§7）。
- 卷名、故事线名在卡上能改（session 里本来就有 `renameVolume` / `renameStoryLine`，只是主界面没入口）；节拍 / 卷 / 线的新建、删除、排序不在卡上做（§2.3）。
- 卡被删了不自动关标签页，显示占位（§8）。
- ~~浮窗仍然只在创作页（作者第一段就是「在正文界面再加一个浮窗」）；「在主界面打开」跳去别的页时浮窗暂时收起（§4）。~~ 作者 09-29 改成跨页：协作按钮在哪几页，浮窗就在哪几页，换页不卸（§4）。
- 写作守则可以开成卡，但不重复进上下文（启用的本来全在）。
- 目录搜索按标题前端即时搜，正文搜索做成一个开关（§3）。

---

## 11. 顺带发现（现状里的，不在这一单修，交给你排）

1. 「搜索全书」按钮上印着「⌘ K」和「Esc」，**两样都没接键**（`VariantAWrite.tsx:706`、`SearchLayer.tsx:151-153`）。
2. `GET /search` 每敲一个字整部 `load_work` 一次（`backend/search.py`，前端注释说是「内存里扫」，其实没缓存）。本地还快，书大了会慢。
3. `reloadWork` 不清大纲的覆盖层、也不给大纲那一格 commit（`session.tsx:6374-6457`）；它还会丢掉所有草稿、清掉没发出去的写入。
4. `ConceptCard` 的标题 / 类型两个输入框没挡 `liveLocked`（`VariantA.tsx:1836-1851`），`RelationCard` 挡了。
5. 主界面正文在 `liveLocked` 但画的不是这一章的 diff 时仍然能写（`VariantAWrite.tsx:5884` 只看冻结）。
6. 作者**没有任何界面**能改卷名 / 卷序 / 删卷、改故事线名 / 顺序、删节拍 / 节拍排序、给章换卷——只在采纳提议时发生（`api/writes.ts:63-67`）。浮窗卡会补上前两样改名（§10 我定的），其余仍然没有。
7. `TimelineDetail.openCard` 对关系卡只设时刻、切到世界观页，没设 `relationId` / `settingView`（`TimelineWorkbench.tsx:789-793`）——点了落不到那张关系卡。
8. `context-list.md` 的「前情提要」那一段过时（那一行 09-23 撤了，`includeRecap` 恒为 true），`transport.ts:41` 的注释同样过时。
9. `looksLikeWork` 查集合字段漏了 `writingRules`（`api/client.ts:129-143`）。
10. 搜索命中章纲时照样进正文，不进章纲（`search.ts:227`、`348-351`）。

---

## 12. 作者拍板（09-29，CONTROL 记；以这一节为准，和上面冲突时照这里）

作者原话：
1.「不需要支持，这些在界面中都已经设置过了。比如关系卡对应了两个概念卡，这个只用在下面字段显示就好。浮窗的主旨是只显示，仅允许修改最核心的正文（如果不方便比如有时间变化的情况这个甚至也可能不允许改），其它字段目前先不允许修改。用户想改可以去正式完整页面修改。」
2.「发给AI的是正文。」
3.「对。」

落到设计上：
- **§10 第 1 条：手动链接不做**，F6 取消。链接只用推导出来的，在卡片下面当字段显示（关系卡「连着」那两张设定卡就是下面一行字段）；点了照样在浮窗里打开那张卡（导航，不是编辑）。
- **浮窗的主旨是只显示**。**只有每张卡「最核心的正文」能改**，其余字段（标题、类型、颜色、时间、别名、有向、启用……）一律只读，卡上给一句「去完整页面改」+「在主界面打开 ↗」。CONTROL 定每类的「正文」是哪一格：
  | 卡 | 能改的那一格 | 备注 |
  |---|---|---|
  | 章 | 章正文（`manuscript`） | 同一章主界面正开着 → 浮窗只读镜像（第 3 条） |
  | 章纲 | 章纲 | |
  | 卷 | 卷纲 | 卷名只读（~~§10「我定的」里卷名 / 故事线名能改~~ 撤回） |
  | 计划节点 | 节点正文 `body` | |
  | 时间点 | 说明 `description` | |
  | 参考资料 | 资料正文 `body` | |
  | 写作守则 | 守则正文 `text` | |
  | 设定卡 / 关系卡 | **不能改** | 描述是按时刻变化的（`tensed`），作者说这种情况可以不让改 |
  | 节拍 | **不能改** | 它的「正文」是章正文的一截，去章卡改 |
  | 计划线 | 没有正文 | |
- **§10 第 2 条：发给 AI 的是正文**——浮窗卡进上下文时送的是它那一格正文的全文（章 = 整章），不送摘要；行上字数、能取消勾选、总量过 3 万字提醒照原设计。
- **§10 第 3 条：同一章主界面正开着 → 浮窗只读镜像**，照原设计。
- **拆单改为**：F1 骨架（只读，已在做）→ F2 侧栏、F3′ 正文编辑（原 F3 + F4 合并、缩成上表那几格：通用 longText 的编辑 + 章正文的 `PlainTextManuscript` 嵌入与「一章只一处能写」）、F5 进上下文（送正文全文）可以并行。~~F3 通用字段编辑~~、~~F6 手动链接~~ 取消。

### 12.1 笔记卡（作者 09-29 追加）

作者原话：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，参考 Apple Notes，目前只显示在浮窗里」。

- 第 12 类卡 `note`：**整张卡就是一段正文**，这一类整张都能改（它的「最核心的正文」就是全部）。首行非空的字当标题（同 Apple Notes），空笔记显示「新笔记」。
- 只在浮窗里：侧栏一组「笔记」，按最后修改时间倒序；组头一颗~~「＋ 新建笔记」~~「＋ 新建」（笔记文件夹那一单起是一个下拉：新建笔记 / 新建文件夹，§12.2）（新建笔记后直接在当前标签页打开、光标落进正文）；卡上可删（和其他条目一样的删除 / 撤回）。
- 存储：~~每本书一个草稿本，存在包里单独的 `notes.sqlite3`；不进 `work.sqlite3`、不建存档点、第一次新建才建文件~~（CONTROL 先定的，作者否了：「笔记感觉和现在的其它类型的存储一个设计就行，没必要单独存放。如果其它类型有单独存放的话，那笔记也单独存放。否则没必要单独设计。」）→ **和参考资料一个设计**：`work.sqlite3` 里一张 `note` 表（schema 8 → 9），随 `GET /work` 出来，写入建存档点、删除 / 撤回、导出导入、还原存档点都和其他条目一个口径；每本书各自一份。
- 进上下文：同其他卡——浮窗里当前显示的那张笔记，送它的全文。
- 拆单：N1 后端（be，照 material 做，含 v8 → v9 迁移——合并前 CONTROL 先备份真书）；N2 前端笔记卡（等 F1、F2 合进来，和 F3′ 的正文编辑共用 longText 编辑器）。v1 纯文本，不做粗体 / 清单之类的格式。

### 12.2 笔记文件夹（作者 09-29 追加；后端 `92db209`，界面 fe-note-folders-ui）

作者原话：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次嵌套，可以拖动文件进行组织。」

- 存储：`work.sqlite3` 一张 `note_folder` 表 + `note.folder_id`（schema 10）；没有位置。**同一层文件夹在前（按名字，规则钉在
  `contracts/note-folder-order-cases.json`，前端本地排序照它写、拿它测）、笔记在后（按最后修改时间）**；拖动只改「在哪个文件夹」，
  不手排先后（CONTROL 定，照 Apple Notes）。
- 目录：文件夹是目录里的一种行，**不是卡**（点它 = 折 / 展，不开标签页；不进标签页、不进上下文）。模板多一格 `folders`，笔记的
  `parent()` 交回 `{ folder }`，`cardDirectory` 照模板挂树。文件夹默认折着，当前开着的那张笔记在哪一层就摊开到它。卡上不印所在文件夹（这一版）。
- 「＋ 新建」下拉建在最外层；每个文件夹行悬停出一颗「＋」（同一个下拉，建在这个文件夹里）和一颗「···」（改名 / 移到… / 删除）。新建文件夹那一行
  直接进改名（「新建文件夹」全选，回车定名、Esc = 保留默认名）。每张笔记那一行悬停也出一颗「···」（移到… / 删除），样子、位置同文件夹行那颗。
- **「移到…」**（不用拖的挪法——触控板不好拖、键盘挪不了；照 Apple Notes 右键菜单里那一项）：弹选择框（`PickerHost` 那一把「现成的行」），
  一棵文件夹树、最上面一行「笔记（最外层）」；挪文件夹时它自己和它下面的灰掉（同 `canMoveNoteFolder`）；它现在在的那一层标「现在在这里」，
  选了等于不动（不发请求）。选中走和拖动同一条写入路（`session.moveNote` / `moveNoteFolder`），落位照排序规则，挪的是当前开着的那张就摊开到它。
  键盘走得完：Tab 到「···」、回车 / ↓ 开下拉、↑ ↓ + 回车选、选择框里 ↑ ↓ + 回车；选完那一行跟着挪进了折着的文件夹，焦点落在那个文件夹行上。
- 拖：笔记、文件夹都能拖（挪过 4px 才算拖，点一下仍是打开 / 折展；Esc 取消）；拖到文件夹行 = 放进去（那一行亮，悬停 600ms 折着的自己摊开）；
  拖到「笔记」组头 / 最外层的笔记上 = 挪回最外层；文件夹拖不进它自己或它下面的文件夹（不亮、松手无效）。
- 删文件夹连里面一起删：先弹确认，说清几条笔记、几个文件夹（空的一句「删除空文件夹「X」？」）；后端删之前存一份「删除文件夹「X」前」，
  在「历史版本」里找得回。开着那些笔记的标签页照 F1 变占位。
- 删笔记（卡上「删除」、笔记行「···」→ 删除）用同一个页面上的确认框（`ConfirmDeleteDialog`：遮罩、420 宽白卡、焦点默认在「取消」、Esc /
  点遮罩取消），~~`window.confirm`~~；话照旧是模板 `remove.confirm` 那一句。
- live 正画着 diff 时新建 / 改名 / 删 / 拖 / 移到… 一律灰掉。
- 上下文「＋ 添加笔记」那把框自己就是这棵树：文件夹行只是分组，挑的是笔记。
