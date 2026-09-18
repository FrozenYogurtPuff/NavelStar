# 工具缩减与合并：请你过目的一页

> CONTROL 2026-09-18，据 be 的盘点（`research/t7-tool-inventory.md`，逐条带代码位置）整理。
> **这一页是给作者看的，没有代码术语。你点头之后才动手。**

## 一句话

AI 现在有 **42 件工具**可用，建议合并成 **22 件**。合并的是「同一件事被拆成好几个工具」的那些，
不砍能力——你说的「创作页也要能用世界观和故事计划」照旧成立。

## 为什么要合

同一族的动作现在各占一个工具：加一章、挪一章、删一章、改章名、拆章、合章——六个。
节拍、时刻、计划节点、关系卡也都是这个样子。后果是：

- 模型每次都要在四十多个名字里挑，挑错的机会随数量涨；
- 同一族里参数写法还不一致（有的能传名字、有的只认编号；「排在谁后面」留空的含义在好几处各讲一遍）。

## 合成什么样

| 现在 | 合并后 | 怎么合 |
|---|---|---|
| 三种搜索（找原文、按意思找、找文风样例） | 2 件 | 前两种合成一件；**文风样例单独留着**——它只给你写过的正文，不拿设定说明凑数，混进通用搜索容易丢掉这条约定 |
| 章的六种动作 | 2 件 | 加 / 挪 / 删 / 改名合成一件；**拆章、合章单独一件**（它们要认唯一原文、要处理相邻和保留哪一章，塞在一起会多出一堆「这种情况下不许填这一格」） |
| 节拍的六种动作 | 2 件 | 同上 |
| 时刻的四种 | 1 件 | |
| 计划节点的四种 | 1 件 | |
| 关系卡的两种、资料卡的两种 | 各 1 件 | |
| 改正文 | 仍是 1 件 | 但把「插入 / 替换 / 删除」收成一个动作参数，模型不能再同时给两种 |

读取那一侧基本不动（章、卡、计划节点、资料卡各自的读法差别太大，硬合会变成一个什么都能塞的口袋）。

## 完整对照表

下面把现有 42 个逐个列全。这里的“并入”只合并入口，不删除能力。

### 读取

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `search_text` | 并入 `search_manuscript` | 关键词与语义搜索改用一个 `mode` 参数选择。 |
| `semantic_search` | 并入 `search_manuscript` | 不再在两个相似搜索名之间猜。 |
| `find_style_examples` | 保持不变 | 文风样例仍只从作者正文中找。 |
| `read_timeline` | 保持不变 | 仍读时间轴，但必须明确给出时刻。 |
| `read_chapter` | 保持不变 | 仍按章和段落区间读取。 |
| `read_setting_card` | 并入 `read_card` | 卡片当前状态改由 `include` 选择。 |
| `read_card_versions` | 并入 `read_card` | 卡片历史版本与当前状态共用一个入口。 |
| `read_appearances` | 并入 `read_card` | 正文出场记录改由 `include` 选择。 |
| `read_aliases_terms` | 并入 `read_card` | 别名与称谓改由 `include` 选择。 |
| `read_plan_node` | 保持不变 | 仍单独读取故事计划节点。 |
| `read_material` | 保持不变 | 仍单独读取资料卡。 |
| `read_context_list` | 保持不变 | 仍重算当前写作上下文清单。 |
| `read_writing_rules` | 保持不变 | 仍读取全书守则，并删掉无效时刻参数。 |

### 正文

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_text_change` | 保持不变 | 插入、替换、删除改用一个 `action`，不能同时填多种动作。 |

### 章

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_chapter_add` | 并入 `propose_chapter` | 加、改名、移动、删除合成一个 `action` 参数。 |
| `propose_chapter_rename` | 并入 `propose_chapter` | 改章名不再占一个独立工具名。 |
| `propose_chapter_move` | 并入 `propose_chapter` | 换卷和排序由同一章工具处理。 |
| `propose_chapter_remove` | 并入 `propose_chapter` | 删除由同一章工具的 `remove` 动作表达。 |
| `propose_chapter_split` | 并入 `propose_chapter_structure` | 拆章与合章保留为专门的结构手术入口。 |
| `propose_chapter_merge` | 并入 `propose_chapter_structure` | 多章相邻和保留哪章仍单独校验。 |

### 节拍

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_beat_add` | 并入 `propose_beat` | 加、移动、改范围、删除合成一个 `action` 参数。 |
| `propose_beat_move` | 并入 `propose_beat` | 排序改由同一节拍工具处理。 |
| `propose_beat_range` | 并入 `propose_beat` | 正文范围改由 `set_range` 动作表达。 |
| `propose_beat_remove` | 并入 `propose_beat` | 删除由同一节拍工具处理。 |
| `propose_beat_split` | 并入 `propose_beat_structure` | 拆节拍与合节拍保留专门入口。 |
| `propose_beat_merge` | 并入 `propose_beat_structure` | 多节拍相邻和保留哪项仍单独校验。 |

### 时刻

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_time_point_add` | 并入 `propose_time_point` | 四个动作合成一个 `action` 参数。 |
| `propose_time_point_move` | 并入 `propose_time_point` | 父级和同级排序在一个入口里明确填写。 |
| `propose_time_point_rename` | 并入 `propose_time_point` | 标题、描述编辑由 `edit` 动作表达。 |
| `propose_time_point_remove` | 并入 `propose_time_point` | 删除由同一时刻工具处理。 |

### 卡面

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_card_existence` | 并入 `propose_card` | 存在时间与描述修改共用一个卡片入口。 |
| `propose_description_change` | 按目标并入 `propose_card` / `propose_plan_node` | 不再用一张开放目标表同时猜卡片和计划节点。 |

### 故事计划

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_plan_node_add` | 并入 `propose_plan_node` | 新增、改正文、移动、删除合成一个 `action` 参数。 |
| `propose_plan_node_move` | 并入 `propose_plan_node` | 仍只允许在同一组兄弟节点间排序。 |
| `propose_plan_node_remove` | 并入 `propose_plan_node` | 删除仍按整棵子树处理。 |

### 关系

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_relation_add` | 并入 `propose_relation` | 新增和删除用一个 `action` 参数区分。 |
| `propose_relation_remove` | 并入 `propose_relation` | 删除只需给关系 id。 |

### 资料

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_material_add` | 并入 `propose_material` | 新增和编辑合成一个 `action` 参数。 |
| `propose_material_edit` | 并入 `propose_material` | 编辑时只填 id 和要改的字段。 |

### 守则

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `propose_writing_rule` | 保持不变 | 守则只有新增，原样保留专用入口。 |

### 方向与检查

| 现在的工具名 | 合并后的工具名 | 对模型意味着什么 |
|---|---|---|
| `offer_directions` | 保持不变 | 仍只给方向，不写入变更清单。 |
| `check_draft` | 保持不变 | 仍只检查草稿，不提出或采纳改动。 |

### 合并后的 22 个工具及参数

以下签名与详细盘点稿一致；`Id` 表示对象编号，`TimeId` 表示明确的故事时刻编号。

```text
offer_directions(directions: list[{id: str, title: str, note: str}])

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

read_timeline(at: TimeId)
read_chapter(chapter_id: Id, paragraph_start: int | null = null, paragraph_end: int | null = null)

read_card(
  id: Id,
  at: TimeId,
  include: list["current" | "versions" | "appearances" | "aliases_terms"] = ["current"],
  version_at_ids: list[TimeId] | null = null,
)

read_plan_node(id: Id)
read_material(id: Id)
read_context_list(chapter_id: Id, beat_id: Id | null, selection: str | null, at: TimeId)
read_writing_rules()
check_draft(chapter_id: Id, draft_text: str, at: TimeId, card_ids: list[Id] | null = null)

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

propose_writing_rule(text: str, rationale: str)

propose_material(
  action: "add" | "edit",
  id: Id | null,
  title: str | null,
  body: str | null,
  use_when: str | null,
  after_id: Id | null,
  rationale: str,
)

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

propose_chapter_structure(
  action: "split" | "merge",
  ids: list[Id],
  split_at_text: str | null,
  new_title: str | null,
  keep_id: Id | null,
  rationale: str,
)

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

propose_beat_structure(
  action: "split" | "merge",
  ids: list[Id],
  split_at_text: str | null,
  new_title: str | null,
  keep_id: Id | null,
  rationale: str,
)

propose_time_point(
  action: "add" | "move" | "edit" | "remove",
  id: Id | null,
  parent_id: Id | null,
  after_id: Id | null,
  title: str | null,
  description: str | null,
  rationale: str,
)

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

propose_card(
  action: "set_description" | "set_existence",
  id: Id,
  at: TimeId,
  description: str | null,
  exists_from: TimeBoundary | "unchanged" | null,
  exists_until: TimeBoundary | "unchanged" | null,
  rationale: str,
)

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

## 顺带修掉的三处不一致

1. **一律认编号，不认名字**——今天有几处两样都收，重名时会挑错对象。
2. **「排在谁后面」留空是什么意思，只讲一次**（= 放在最前）。
3. **时刻一律明写**——今天有些工具不写就按「当前」猜，而「当前」随你在时间轴上停在哪儿变。

## 三件要你定的

1. **这份合并做不做**？做的话我按上表派活，一族一族来，每族做完你都能在 5174 上试。
2. **有没有你常用、不想动的工具**？说出来我在合并时单独保留原样。
3. **要不要顺手砍掉几件**？我的建议是**先不砍**——你这本书里工具总共只被调用过 8 次（大多数功能是这两天刚做出来的），这个数字不足以证明谁没用。合并之后再看一段时间。

（附：真实调用统计只读了 `./data` 那本书的记录，没有改动它。）
