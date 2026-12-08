# T7-a：AI 工具现状、低频观察与合并建议

> 只做设计清单，不改工具代码。基线：`collab-sidebar-d`，盘点时间 **2026-09-18 21:52:28 +0800**。
>
> 题面与 `implement.md` §8 写的是 **41 个工具**；当前代码现场已经因 T8 新增 `offer_directions` 变成 **42 个**。本文以 `backend/agent.py::_register_tools` 的注册现场为准，不把 42 硬写回 41。

## 1. 统计口径与结论先行

### 1.1 代码口径

- 注册入口：`backend/agent.py:107` 的 `_register_tools`。
- 逐条注册：`backend/agent.py:116-147`。
- 当前注册工具数：**42**。
- 建议合并后：**22**。
- 原则：创作页仍可使用世界观与故事计划能力；不按页面砍族，而是减少同族工具名、统一参数形状。

### 1.2 真实调用口径

只读统计对象：

- 作品包：`./data/巡夜录.navelstar`
- 数据库：`./data/巡夜录.navelstar/collab.sqlite3`
- 表：`tool_call`
- SQL：`SELECT tool_name, COUNT(*) FROM tool_call GROUP BY tool_name`
- 打开方式：Python `sqlite3` URI `mode=ro`；没有调用项目连接器、迁移或建表。
- 统计时间：**2026-09-18 21:52:28 +0800**。
- 当时数据库：172032 bytes；SHA-256 `4d8c73d8e8edac568f87d33715985a4d333711ab9589614b0aa74cdcae8d1175`；无 `-wal` / `-shm` 文件。
- 总调用数：**8**；没有已落库但不在当前 42 个注册名里的历史工具名。

实测非零：

| 工具 | 次数 |
|---|---:|
| `read_plan_node` | 4 |
| `read_timeline` | 1 |
| `read_chapter` | 1 |
| `read_context_list` | 1 |
| `propose_text_change` | 1 |

因此：

- **一次都没调过：37 个**：`offer_directions`、`search_text`、`read_setting_card`、`read_material`、`read_card_versions`、`read_writing_rules`、`check_draft`、`semantic_search`、`read_appearances`、`read_aliases_terms`、`find_style_examples`、`propose_writing_rule`、`propose_material_add`、`propose_chapter_rename`、`propose_chapter_move`、`propose_chapter_add`、`propose_chapter_remove`、`propose_chapter_split`、`propose_chapter_merge`、`propose_beat_add`、`propose_beat_remove`、`propose_beat_split`、`propose_beat_merge`、`propose_beat_move`、`propose_beat_range`、`propose_material_edit`、`propose_description_change`、`propose_time_point_add`、`propose_time_point_move`、`propose_time_point_rename`、`propose_time_point_remove`、`propose_card_existence`、`propose_plan_node_add`、`propose_plan_node_remove`、`propose_plan_node_move`、`propose_relation_add`、`propose_relation_remove`。
- **调用次数个位数且非零：5 个**：`read_plan_node`（4）、`read_timeline`（1）、`read_chapter`（1）、`read_context_list`（1）、`propose_text_change`（1）。

> 这个样本只有 8 次调用，足以说明“作者这本书截至该时点实际发生过什么”，**不足以单独证明某工具应该删除**。尤其新增工具和结构提议工具的 0 次包含“功能刚落地 / 尚未触发”的时间偏差。以下合并建议主要依据参数与领域契约，不用低频数字替代产品判断。

## 2. 当前 42 个工具：用途、参数、代码位置

参数按模型实际看见的 wrapper 签名记录；`ctx` 不列。

### 2.1 方向、搜索与读取（15 个）

| # | 工具 | 一句话用途 | 当前参数 | 代码位置 |
|---:|---|---|---|---|
| 1 | `offer_directions` | 给作者 2–3 个短方向，不进变更清单 | `directions: [{id,title,note}]` | 注册 `backend/agent.py:116`；`offer_directions_tool` (`backend/agent.py:152`) |
| 2 | `search_text` | 按关键词搜索正文 | `keyword: str, chapter_ids: list[str] \| null = null` | 注册 `backend/agent.py:117`；`search_text_tool` (`backend/agent.py:327`) |
| 3 | `read_timeline` | 读完整时间轴或一个时刻 | `at: str \| null = null` | 注册 `backend/agent.py:118`；`read_timeline_tool` (`backend/agent.py:315`) |
| 4 | `read_chapter` | 按半开段落区间读章节 | `chapter_id: str, paragraph_start: int \| null = null, paragraph_end: int \| null = null` | 注册 `backend/agent.py:119`；`read_chapter_tool` (`backend/agent.py:333`) |
| 5 | `read_setting_card` | 读当前故事时间投影后的设定卡 | `title_or_id: str` | 注册 `backend/agent.py:120`；`read_setting_card_tool` (`backend/agent.py:345`) |
| 6 | `read_plan_node` | 读计划节点及其相对当前进度 | `title_or_id: str` | 注册 `backend/agent.py:121`；`read_plan_node_tool` (`backend/agent.py:365`) |
| 7 | `read_material` | 读资料卡正文与使用提示 | `title_or_id: str` | 注册 `backend/agent.py:122`；`read_material_tool` (`backend/agent.py:371`) |
| 8 | `read_card_versions` | 读设定卡在若干时刻的版本 | `title_or_id: str, at_ids: list[str] \| null = null` | 注册 `backend/agent.py:123`；`read_card_versions_tool` (`backend/agent.py:351`) |
| 9 | `read_context_list` | 按章节/节拍/选择区/时刻重算上下文清单 | `chapter_id: str, beat_id: str \| null = null, selection: str \| null = null, at: str \| null = null` | 注册 `backend/agent.py:124`；`read_context_list_tool` (`backend/agent.py:358`) |
| 10 | `read_writing_rules` | 读全书写作守则 | `at: str \| null = null`（当前 `at` 不参与筛选） | 注册 `backend/agent.py:125`；`read_writing_rules_tool` (`backend/agent.py:230`) |
| 11 | `check_draft` | 检查草稿中的出场时间与称谓风险 | `chapter_id: str, draft_text: str, at: str \| null = null, card_ids: list[str] \| null = null` | 注册 `backend/agent.py:126`；`check_draft_tool` (`backend/agent.py:224`) |
| 12 | `semantic_search` | 按语义搜索正文，索引不可用时回退关键词 | `query: str, chapter_ids: list[str] \| null = null, limit: int = 8` | 注册 `backend/agent.py:127`；`semantic_search_tool` (`backend/agent.py:180`) |
| 13 | `read_appearances` | 按故事时间列出设定卡正文出场 | `card_id_or_title: str, at: str \| null = null` | 注册 `backend/agent.py:128`；`read_appearances_tool` (`backend/agent.py:236`) |
| 14 | `read_aliases_terms` | 读设定卡别名与正反向称谓 | `card_id_or_title: str, at: str \| null = null` | 注册 `backend/agent.py:129`；`read_aliases_terms_tool` (`backend/agent.py:276`) |
| 15 | `find_style_examples` | 按语义找正文风格样例，可按视角卡筛选 | `query: str, viewpoint_card_id: str \| null = null, limit: int = 3` | 注册 `backend/agent.py:130`；`find_style_examples_tool` (`backend/agent.py:281`) |

### 2.2 正文、规则、资料、章节与节拍提议（17 个）

| # | 工具 | 一句话用途 | 当前参数 | 代码位置 |
|---:|---|---|---|---|
| 16 | `propose_text_change` | 插入/替换/删除正文或做唯一锚点小改 | `chapter_id, anchored_text, new_text, rationale, after_paragraph?, replace_from?, replace_to?, delete_from?, delete_to?, head?` | 注册 `backend/agent.py:131`；`propose_text_change_tool` (`backend/agent.py:526`) |
| 17 | `propose_writing_rule` | 新增全书写作守则 | `text: str, rationale: str` | 注册 `backend/agent.py:132`；`propose_writing_rule_tool` (`backend/agent.py:378`) |
| 18 | `propose_material_add` | 新增资料卡 | `title, body, use_when, after_id? = null, rationale = ""` | 注册 `backend/agent.py:133`；`propose_material_add_tool` (`backend/agent.py:503`) |
| 19 | `propose_chapter_rename` | 章节改名 | `chapter_id, title, rationale` | 注册 `backend/agent.py:134`；`propose_chapter_rename_tool` (`backend/agent.py:384`) |
| 20 | `propose_chapter_move` | 章节换卷或排序 | `chapter_id, volume_id, after_id, rationale` | 注册 `backend/agent.py:135`；`propose_chapter_move_tool` (`backend/agent.py:491`) |
| 21 | `propose_chapter_add` | 新增章节 | `volume_id, after_id, title, text = "", outline = "", rationale = ""` | 注册 `backend/agent.py:136`；`propose_chapter_add_tool` (`backend/agent.py:457`) |
| 22 | `propose_chapter_remove` | 删除章节 | `chapter_id, rationale` | 注册 `backend/agent.py:137`；`propose_chapter_remove_tool` (`backend/agent.py:437`) |
| 23 | `propose_chapter_split` | 从唯一正文文字处拆章 | `chapter_id, at_text, new_title, rationale` | 注册 `backend/agent.py:138`；`propose_chapter_split_tool` (`backend/agent.py:397`) |
| 24 | `propose_chapter_merge` | 合并相邻章节并保留指定 id | `chapter_ids, keep_chapter_id, rationale` | 注册 `backend/agent.py:139`；`propose_chapter_merge_tool` (`backend/agent.py:417`) |
| 25 | `propose_beat_add` | 在章节里新增节拍 | `chapter_id, after_id, title, range_text? = null, color? = null, tail_following = false, rationale = ""` | 注册 `backend/agent.py:140`；`propose_beat_add_tool` (`backend/agent.py:467`) |
| 26 | `propose_beat_remove` | 删除节拍 | `beat_id, rationale` | 注册 `backend/agent.py:141`；`propose_beat_remove_tool` (`backend/agent.py:447`) |
| 27 | `propose_beat_split` | 从唯一段首拆节拍 | `beat_id, at_text, new_title, rationale` | 注册 `backend/agent.py:142`；`propose_beat_split_tool` (`backend/agent.py:407`) |
| 28 | `propose_beat_merge` | 合并相邻节拍并保留指定 id | `beat_ids, keep_beat_id, rationale` | 注册 `backend/agent.py:143`；`propose_beat_merge_tool` (`backend/agent.py:427`) |
| 29 | `propose_beat_move` | 在同章内调整节拍顺序 | `beat_id, after_id, rationale` | 注册 `backend/agent.py:144`；`propose_beat_move_tool` (`backend/agent.py:477`) |
| 30 | `propose_beat_range` | 修改或清除节拍正文范围 | `beat_id, range_text: str \| null, rationale` | 注册 `backend/agent.py:145`；`propose_beat_range_tool` (`backend/agent.py:484`) |
| 31 | `propose_material_edit` | 修改资料卡正文或使用提示 | `id, body? = null, use_when? = null, rationale = ""` | 注册 `backend/agent.py:146`；`propose_material_edit_tool` (`backend/agent.py:516`) |
| 32 | `propose_description_change` | 修改设定卡或计划节点描述 | `target: {id, kind?/type?}, new_description, rationale, at? = null` | 注册 `backend/agent.py:147`；`propose_description_change_tool` (`backend/agent.py:554`) |

### 2.3 时刻、卡片、计划节点、关系提议（10 个）

这 10 个由 `backend/agent.py:148-149` 的注册循环加入。

| # | 工具 | 一句话用途 | 当前参数 | 工具函数位置 |
|---:|---|---|---|---|
| 33 | `propose_time_point_add` | 新增时刻 | `parent_id, after_id, title, description? = null, rationale = ""` | `propose_time_point_add_tool` (`backend/agent.py:581`) |
| 34 | `propose_time_point_move` | 移动时刻及其同级位置 | `id, parent_id, after_id, rationale` | `propose_time_point_move_tool` (`backend/agent.py:591`) |
| 35 | `propose_time_point_rename` | 修改时刻标题或描述 | `id, title? = null, description? = null, rationale = ""` | `propose_time_point_rename_tool` (`backend/agent.py:598`) |
| 36 | `propose_time_point_remove` | 删除时刻 | `id, rationale` | `propose_time_point_remove_tool` (`backend/agent.py:616`) |
| 37 | `propose_card_existence` | 修改设定卡存在时间范围 | `id, exists_from? = null, exists_until? = null, rationale = ""` | `propose_card_existence_tool` (`backend/agent.py:623`) |
| 38 | `propose_plan_node_add` | 新增计划节点 | `line_id, parent_id, after_id, title, body, rationale` | `propose_plan_node_add_tool` (`backend/agent.py:647`) |
| 39 | `propose_plan_node_remove` | 删除计划节点整棵子树 | `id, rationale` | `propose_plan_node_remove_tool` (`backend/agent.py:656`) |
| 40 | `propose_plan_node_move` | 同父节点/故事线内移动计划节点 | `id, after_id, rationale` | `propose_plan_node_move_tool` (`backend/agent.py:662`) |
| 41 | `propose_relation_add` | 在两个概念卡 id 间新增关系 | `a_id, b_id, type, description, rationale, directed = false` | `propose_relation_add_tool` (`backend/agent.py:668`) |
| 42 | `propose_relation_remove` | 删除关系卡 | `id, rationale` | `propose_relation_remove_tool` (`backend/agent.py:681`) |

## 3. 建议的合并后清单：42 → 22

### 3.1 建议保留的读取/交互工具（11 个）

#### A. 原样保留 8 个

1. `offer_directions(directions: list[{id: str, title: str, note: str}])`
2. `read_timeline(at: TimeId)`
3. `read_chapter(chapter_id: Id, paragraph_start: int | null = null, paragraph_end: int | null = null)`
4. `read_plan_node(id: Id)`
5. `read_material(id: Id)`
6. `read_context_list(chapter_id: Id, beat_id: Id | null, selection: str | null, at: TimeId)`
7. `read_writing_rules()`
8. `check_draft(chapter_id: Id, draft_text: str, at: TimeId, card_ids: list[Id] | null = null)`

其中 `read_writing_rules` 删除无效的 `at`；其余时间相关读取把 `at` 变为显式必填。

#### B. 5 个搜索类合成 2 个

当前来源：`search_text`、`semantic_search`、`find_style_examples`（`backend/agent.py:180,281,327`）。建议：

```text
search_manuscript(
  query: str,
  mode: "keyword" | "semantic",
  chapter_ids: list[Id] | null = null,
  limit: int = 8,
)

find_style_examples(
  query: str,
  viewpoint_card_id: Id | null = null,
  limit: int = 3,
)
```

- `search_text` + `semantic_search` 合成 `search_manuscript`；`mode` 明示，避免模型靠两个相似名字猜差别。
- `find_style_examples` **不并入**普通搜索：它只返回正文段落、视角筛选不足时宁可少给，是写作样例契约，不只是搜索模式。

#### C. 4 个卡片读取合成 1 个

当前来源：`read_setting_card`、`read_card_versions`、`read_appearances`、`read_aliases_terms`（`backend/agent.py:236,276,345,351`）。建议：

```text
read_card(
  id: Id,
  at: TimeId,
  include: list["current" | "versions" | "appearances" | "aliases_terms"] = ["current"],
  version_at_ids: list[TimeId] | null = null,
)
```

必须限制 `include` 最多 2–3 项，防止它退化成“把整张卡所有历史一次塞满上下文”的大口袋。

合计：8 原样/轻改 + 2 搜索 + 1 卡片读取 = **11 个**。

### 3.2 建议保留的提议工具（11 个）

#### 1. 正文：保留专用工具

```text
propose_text_change(
  chapter_id: Id,
  action: "insert_after" | "replace_range" | "delete_range" | "replace_exact",
  new_text: str,
  rationale: str,
  after_paragraph: int | null = null,
  from_paragraph: int | null = null,
  to_paragraph: int | null = null,
  head: str | null = null,
  exact_text: str | null = null,
)
```

对应当前 `backend/agent.py:526`。这里不是只改名：用单个 `action` 代替三组互斥字段，减少“同时给 insert 和 replace”这一类错误。

#### 2. 写作守则：保留

```text
propose_writing_rule(text: str, rationale: str)
```

对应当前 `backend/agent.py:378`。它不是一般 CRUD：只有新增，没有 id、位置或时间。

#### 3. 资料卡：2 合 1

当前 `propose_material_add` + `propose_material_edit`（`backend/agent.py:503,516`）：

```text
propose_material(
  action: "add" | "edit",
  id: Id | null,
  title: str | null,
  body: str | null,
  use_when: str | null,
  after_id: Id | null,
  rationale: str,
)
```

约束：`add` 时 `id=null`、`title/body/use_when` 必填；`edit` 时 `id` 必填且至少给 `body/use_when` 一项。`after_id=null` 统一表示放到目标同级组最前。

#### 4–5. 章节：6 合 2

普通 CRUD/排序（当前 `backend/agent.py:384,437,457,491`）：

```text
propose_chapter(
  action: "add" | "rename" | "move" | "remove",
  id: Id | null,
  volume_id: Id | null,
  after_id: Id | null,
  title: str | null,
  text: str | null,
  outline: str | null,
  rationale: str,
)
```

结构手术（当前 `backend/agent.py:397,417`）：

```text
propose_chapter_structure(
  action: "split" | "merge",
  ids: list[Id],
  split_at_text: str | null,
  new_title: str | null,
  keep_id: Id | null,
  rationale: str,
)
```

不把 split/merge 塞进普通 CRUD：它们有“唯一文本锚点 / 相邻复数对象 / 保留身份”的特殊契约。

#### 6–7. 节拍：6 合 2

普通编辑（当前 `backend/agent.py:447,467,477,484`）：

```text
propose_beat(
  action: "add" | "move" | "set_range" | "remove",
  id: Id | null,
  chapter_id: Id | null,
  after_id: Id | null,
  title: str | null,
  range_text: str | null,
  color: str | null,
  tail_following: bool | null,
  rationale: str,
)
```

结构手术（当前 `backend/agent.py:407,427`）：

```text
propose_beat_structure(
  action: "split" | "merge",
  ids: list[Id],
  split_at_text: str | null,
  new_title: str | null,
  keep_id: Id | null,
  rationale: str,
)
```

#### 8. 时刻：4 合 1

当前 `backend/agent.py:581,591,598,616`：

```text
propose_time_point(
  action: "add" | "move" | "edit" | "remove",
  id: Id | null,
  parent_id: Id | null,
  after_id: Id | null,
  title: str | null,
  description: str | null,
  rationale: str,
)
```

这里的 `parent_id=null` 表示顶层，`after_id=null` 表示该父级最前；两种 null 语义必须分别写在共享参数说明里，不能混成一句“null 表示默认”。

#### 9. 计划节点：3 个结构工具 + description 的计划分支合成 1 个

当前 `backend/agent.py:554,647,656,662`：

```text
propose_plan_node(
  action: "add" | "edit_body" | "move" | "remove",
  id: Id | null,
  line_id: Id | null,
  parent_id: Id | null,
  after_id: Id | null,
  title: str | null,
  body: str | null,
  rationale: str,
)
```

`move` 仍只允许同一 `(line_id,parent_id)` 兄弟组内移动；工具不提供系统做不到的跨父级移动。

#### 10. 设定卡：description + existence 合成 1 个

当前 `propose_description_change` 的卡片分支 + `propose_card_existence`（`backend/agent.py:554,623`）：

```text
propose_card(
  action: "set_description" | "set_existence",
  id: Id,
  at: TimeId,
  description: str | null,
  exists_from: TimeBoundary | "unchanged" | null,
  exists_until: TimeBoundary | "unchanged" | null,
  rationale: str,
)
```

- `set_description`：`at` 必填。
- `set_existence`：`at` 仍显式传入“作者当前判断时点”；边界本身用 `origin`、真实时刻 id、`forever` 或 `unchanged`，不再让省略同时承担“没传”和“这头不改”两种含义。

#### 11. 关系：2 合 1

当前 `backend/agent.py:668,681`：

```text
propose_relation(
  action: "add" | "remove",
  id: Id | null,
  a_id: Id | null,
  b_id: Id | null,
  relation_type: str | null,
  description: str | null,
  directed: bool | null,
  rationale: str,
)
```

`type` 改成 `relation_type`，避免与 schema/语言保留概念混淆；两端始终只收 id。

合计：正文 1 + 守则 1 + 资料 1 + 章节 2 + 节拍 2 + 时刻 1 + 计划 1 + 卡片 1 + 关系 1 = **11 个**。

最终总数：**11 个读取/交互 + 11 个提议 = 22 个工具**。

## 4. 参数统一：三条规则与当前不符合处

### 4.1 一律 id，不许把名字塞进 id 参数

统一类型名建议：

```text
type Id = string          # 后端验证它确实是对应对象 id
type TimeId = "origin" | string  # string 必须是真实时刻 id；不接受标题
type AfterId = Id | null  # null 的唯一含义：目标同级组最前
```

当前不符合：

| 工具 | 不符合处 | 代码位置 |
|---|---|---|
| `read_setting_card` | 参数叫 `title_or_id`，允许标题 | `read_setting_card_tool` (`backend/agent.py:345`) |
| `read_card_versions` | 参数叫 `title_or_id`，允许标题 | `read_card_versions_tool` (`backend/agent.py:351`) |
| `read_plan_node` | 参数叫 `title_or_id`，允许标题 | `read_plan_node_tool` (`backend/agent.py:365`) |
| `read_material` | 参数叫 `title_or_id`，允许标题 | `read_material_tool` (`backend/agent.py:371`) |
| `read_appearances` | 参数叫 `card_id_or_title`，允许标题 | `read_appearances_tool` (`backend/agent.py:236`) |
| `read_aliases_terms` | 参数叫 `card_id_or_title`，允许标题 | `read_aliases_terms_tool` (`backend/agent.py:276`) |
| `read_chapter` | 参数名虽为 `chapter_id`，docstring 仍承诺“给不出 id 时可用精确章名” | `read_chapter_tool` (`backend/agent.py:333`) |
| `read_context_list` | 参数名虽为 `chapter_id`，docstring 仍承诺标题 fallback | `read_context_list_tool` (`backend/agent.py:358`) |
| `propose_description_change` | 用开放 `target: dict` 包 id/kind/type，而不是稳定 `id + resource/action` | `propose_description_change_tool` (`backend/agent.py:554`) |

迁移建议：开场清单与搜索结果已返回 id；模型侧新签名只收 id。兼容旧名字应放在 UI/人工输入解析层，不留在模型工具 schema 中。

### 4.2 “排在谁后面”的空值只讲一次

共享定义：

> `after_id` 是**目标同级组内**前一个对象的 id；`null` 唯一表示“放到目标同级组最前”。它绝不表示末尾、保持原位或让后端猜。

当前涉及：

- `propose_material_add` (`backend/agent.py:503`)
- `propose_chapter_add` / `propose_chapter_move` (`backend/agent.py:457,491`)
- `propose_beat_add` / `propose_beat_move` (`backend/agent.py:467,477`)
- `propose_time_point_add` / `propose_time_point_move` (`backend/agent.py:581,591`)
- `propose_plan_node_add` / `propose_plan_node_move` (`backend/agent.py:647,662`)

已确认章节和节拍底层都把 `after_id is None` 实现为 index 0（`backend/agent_tools.py:1170,1194`）。不统一处不是主要在运行语义，而是说明散落、部分 docstring 根本没讲；合并后应由一个共享 schema 描述引用，族工具只讲“目标同级组”是什么。

### 4.3 时刻一律显式传

规则：只要结果或提议随故事时间变化，就必须显式传 `at: TimeId`；不再用“省略 = 作者当前时刻”。`now` 若保留，只作为请求别名，持久化与 tool_call 记录稳定 id。与时间无关的工具不要带假参数。

当前不符合：

| 工具 | 当前问题 | 代码位置 |
|---|---|---|
| `read_timeline` | `at` 可省略 | `backend/agent.py:315` |
| `read_card_versions` | `at_ids` 可整体省略 | `backend/agent.py:351` |
| `read_context_list` | `at` 可省略 | `backend/agent.py:358` |
| `check_draft` | `at` 可省略 | `backend/agent.py:224` |
| `read_appearances` | `at` 可省略并取当前 | `backend/agent.py:236` |
| `read_aliases_terms` | `at` 可省略 | `backend/agent.py:276` |
| `propose_description_change` | 卡片描述要求时刻，但签名仍是 `at=None`；计划节点又不使用时刻，两个领域挤在一个参数里 | `backend/agent.py:554` |
| `propose_card_existence` | 两端省略同时表示“这次不改”，缺少显式判断时点；`now` 还会被隐式解析 | `backend/agent.py:623` |
| `read_writing_rules` | 反方向的不统一：带了 `at`，但实现声明它根本不参与筛选，应删除 | `backend/agent.py:230` |

另外，`read_setting_card` 没有 `at` 参数，却按 `ctx.deps.now_time_id` 投影；这是最隐蔽的一处，应在合并后的 `read_card(id, at, ...)` 中修正。

## 5. 建议不要合的项与风险

### 5.1 不把所有读取合成 `read_object`

不建议签名：`read_object(kind, id, options)`。

原因：章节的段落窗口、卡片的时态版本、计划节点的“计划/已发生”判定、资料卡的无时间属性完全不同。大一统会让 `options` 成为无类型杂物袋，模型更容易给出无意义组合。保留 `read_chapter` / `read_card` / `read_plan_node` / `read_material` 四个领域边界。

### 5.2 不把 `find_style_examples` 并入普通搜索

它有“只返回作者正文段落”“视角筛选不足时少给、不用设定说明凑数”的写作安全契约（`backend/agent.py:281`）。若只是 `search_manuscript(mode="style")` 的一个分支，模型和实现都更容易忘掉这个窄契约。

### 5.3 不把正文提议并入通用 CRUD

`propose_text_change` 有段号、校验头、范围互斥、旧锚点唯一性等提交当下校验（`backend/agent.py:526`）。它不是 `propose_object(action="edit")` 能安全表达的普通字段更新。只建议在工具内部用 `action` 收紧互斥形状。

### 5.4 章节/节拍的 split、merge 不和普通 add/move/remove 合

split/merge 涉及唯一文本锚点、相邻性、复数 id 和保留身份；普通 CRUD 是单目标。若六种动作塞进一个工具，必然出现大量“此 action 下禁止字段”，模型错误面反而扩大。因此每族保留一个普通工具 + 一个 structure 工具。

### 5.5 不把方向、检查、提议合并

- `offer_directions` 不写库（`backend/agent.py:152`）。
- `check_draft` 只读（`backend/agent.py:224`）。
- `propose_*` 写变更清单。

三者副作用边界不同；按“都是写作过程”合成一个工具会模糊最重要的持久化契约。

### 5.6 `action` 工具的共同风险与护栏

合并后一个工具承担多个动作，风险是模型同时填入多分支字段。建议护栏：

1. 后端对每个 `action` 做闭集字段校验：必填、禁止、至少一项三类规则；多填也报错，不静默忽略。
2. 返回可行动错误，例如“`action=remove` 只接受 `id,rationale`，不要传 `title`”。
3. 合同与测试对每个 action 至少一条成功、一条错字段；逐类脚本模型证明 29 个 proposal kind 一类不少。
4. 若模型在实测中频繁把某一工具分支弄混，优先把该高风险分支重新拆开，不为追求数字 22 硬合。

## 6. 建议的落地顺序（供下一单，不在本单实施）

1. 先统一共享类型与三条参数语义：`Id`、`TimeId`、`AfterId`。
2. 先合低风险同族：relation、material、time point。
3. 再合 chapter/beat，但 split/merge 保持独立 structure 工具。
4. 合 read_card；观察上下文体积，限制 `include`。
5. 最后收紧正文 action 与移除名字 fallback。
6. 每一步同时保留旧工具别名一个过渡版本；调用日志确认旧名归零后再删，避免现有模型提示/历史续轮突然失效。

作者需要先裁决的核心不是“22 是否越少越好”，而是：

- 是否接受 proposal 工具统一使用 `action`；
- 是否接受模型工具彻底禁止按名字读取；
- 是否接受时间相关读取全部显式 `at`；
- `read_card(include=...)` 是否仍太宽，需要拆成 current / history 两个工具。
