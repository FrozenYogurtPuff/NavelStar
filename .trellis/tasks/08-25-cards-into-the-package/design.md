# 设计：卡片进包，与清单的第三轮打磨

## 第 0 节　这一轮不重新决定的事

地基已经在 `main` 上。**照它建，不要建第二套。**交接物：
`.trellis/tasks/08-23-work-package-and-read/research/handoff-to-08-15.md`。

从那份文档里直接继承、本设计不再讨论的：

| 事 | 结论 |
| --- | --- |
| 包布局 | 目录 `X.navelstar/`，`work.sqlite3` 权威 + `derived/` 可重建 |
| 表放哪 | **能否只从 `work.sqlite3` 重建？**能就进 `derived/`。卡片快照与存在区间是作者写的，属权威表 |
| 打开 vs 新建 | 两个不同操作，不许合并；包路径永远是参数，不许有模块级「当前包」单例 |
| 迁移 | `backend/storage.py` 的 `CURRENT_SCHEMA_VERSION` + `MIGRATIONS`。**两棵树共用一条版本序列**，谁先落地谁占号 |
| 级联 | 往 `backend.aggregate.cascade_registry` 注册；**在自己模块 import 时注册**，跑在调用方的事务里，不许自己 commit、不许另开连接 |
| 聚合 | 往 `aggregate_assembler` 注册 loader；**后注册的覆盖同名键**，`concepts` / `relations` 的占位不许删 |
| `time_node` | 归 `08-23`。**只读，不写。** |

两条会咬人的 schema 规则（`spec/backend/database-guidelines.md`）：SQLite 认为 NULL 互不相同，
所以 `UNIQUE(parent_id, position)` **管不住根层**，可空父的排序要另配一条 `… WHERE parent_id IS NULL` 的偏索引；
同级重排走一个事务内的临时负数区间，**不许为了让重排通过而摘掉约束**。

---

## 第 1 节　卡片后端

### 1.1 表

沿用上一轮 `design.md` 第 7 节已经写死的形状（那一节当时标为「草案，等地基」，现在生效）：

```
concept:  id, title, type,                description, exists_from, exists_until
relation: id, a_id, b_id, type, directed, description, exists_from, exists_until
card_snapshot: card_id, card_kind, time_point_id, text        ← 「某一刻的整份描述」
```

- `description` 是 **初始**，不绑定任何时点，逻辑上早于全部时刻。
- 一行 `card_snapshot` = 某张卡在某一时点的**整份描述**，覆盖写不是 patch。
- `a_id` / `b_id` 外键指向 `concept`，**级联删除**——只剩一端的关系不是关系。
- `time_point_id` 指向 `08-23` 拥有的 `time_node`。**不设外键**，清理走级联钩子（1.3）。

**快照单独一张表，不内嵌 JSON。**理由是「删时点清快照」变成一条 `DELETE WHERE`，
而「这个时点上有哪些卡在变」是索引查询而不是全表扫 + JSON 解析。

### 1.2 概念与关系共用一条时态写入路径

不是两套 CRUD 各写一遍。产品承诺是「作者学一次即会用两种卡」，前端 `TensedEditor` 已经是这个形状，
后端若分叉，前端就得写两套逻辑来对齐，那句承诺随即失效。

### 1.3 级联：删时点时清什么

按交接文档 §3 注册两个 action：

- 删掉 `card_snapshot` 里 `time_point_id` 命中的行
- 把 `concept` / `relation` 的 `exists_from` / `exists_until` 里命中的置空

**初始描述永不动。**它不属于任何时点，这正是 `versionAt()` 用它兜底的理由。

同时把 `backend/timeline.py:time_node_impact` 里硬编码的 `cards: 0` 填成真实数字——那个键已经预留好了。

### 1.4 删概念的连带

关系表的外键级联负责删。但**「删之前会连带几条」是一个独立查询**，前端确认框要用。
前端现在自己算（`confirmDeleteConcept()`），后端必须能独立回答——两侧算法一旦分叉，
作者看到的数字与实际删掉的条数会不一致。

### 1.5 投影与清单：留在前端，不搬

`project()` / `projectCard()` / `buildContextList()` **本轮不搬到后端**。

上一轮 `design.md` 7.6 写过「两侧都有、权威在后端」，那是为 `08-21-agent-context-retrieval` 准备的——
**那个任务还没排期**。现在搬过去就是造一份没有调用方的第二实现，而两份投影语义分叉正是本系列要防的事。
本轮只做持久化；等 `08-21` 真的开工时再按 7.5 的共享用例表建后端那一份。

> 这是对上一轮 7.6 的**收窄**，不是推翻：结论仍然是「将来后端要有」，只是「现在不建」。

### 1.6 种子

`backend/seed/sample_work.json` 补上 fixture 的 5 个概念与 2 条关系。补完之后，
样例作品与 `frontend/src/fixture.ts` 描述的是同一部《巡夜录》。

---

## 第 2 节　空包不再白屏

`session.tsx` 里一批 fixture 年代写死的初始选中 id：

```
chapterId "c3"    lineId "l1"    nodeId "n3"
conceptId "k1"    materialId "m2"    relationId "rel1"
```

空包里 `chapterOf(planWork, "c3")` 返回 `undefined`，下一行 `{...loadedChapter}` 展开 undefined，
读 `loadedChapter.id` 当场崩（`session.tsx:1407`）。

**修法不是给每个读取点加 `?.`**——那会把一个结构问题摊成十几处补丁。
初始选中应当**从加载到的作品推导**（有第一章就选第一章，没有就是「没有选中」），
并让「没有选中」成为各页都渲染得出来的**合法状态**，而不是一个需要处处防御的意外。

这一条不依赖后端，可以与卡片后端并行做。

---

## 第 3 节　作者第三轮 review（11 条）

前 8 条在创作页右栏「正在参考」（`VariantAWrite.tsx`），⑨⑩ 在计划页节点详情（`VariantA.tsx`），⑪ 在页边面板底部。

| # | 改什么 |
| --- | --- |
| ① | 面板顶部说明 → **「基于当前选区自动计算」** |
| ② | **「加入」通篇改「添加」**。作者只点了「＋ 加入计划节点」，但同批还有正文 / 设定 / 资料 / 大纲四处，这是通篇口径。**实现时复核有无例外** |
| ③ | ✎ 按钮加文字：有说明「**编辑说明文本**」/ 无说明「**添加说明文本**」 |
| ④ | 「换版本」→ **「选取时间节点」** |
| ⑤⑥⑦⑧ | 四个 picker 里**已添加的项禁止再选** |
| ⑨ | 正文越界提示 → 「提示：子节点 xxx 范围包含正文 xx 章（或 xx 节拍），超出当前节点范围」 |
| ⑩ | 时间越界提示 → 「提示：子节点 xxx 范围包含时间节点 xx，超出当前节点范围」 |
| ⑪ | 去掉页边面板底部「当前故事时间来源：X」那条横条 |

### 3.5–3.8　四个 picker 的禁用样式：统一成一种

作者对这四条分别说了「变灰 / 变黑 / 变暗」。**这是同一个意图的三种随口表达，不是三种视觉。**

**决定：统一用一种禁用样式**（降低不透明度 + `cursor-not-allowed` + `aria-disabled`，并在行上说明为什么不能选）。
做出三套会让「已添加」这件事在四个地方长得不一样，作者反而要各学一遍。

机制只有一处：`TreePicker` 已有 `selectable` 的概念，四个 picker 的调用方把「已添加的 id 集合」传进去即可，
**不要在四个调用点各写一遍禁用逻辑**。

### 3.9–3.10　两条越界提示：这不是改文案，要改模型层

现在的两个判定**只回答「有没有」，不回答「谁、什么」**：

| 函数 | 现在返回 | 新措辞需要 |
| --- | --- | --- |
| `subtreeOutsideOwn(work, nodeId)` | `NarrativeSpan[]`——越界的正文段，**不带是哪个子节点** | 子节点名 + 越界的章 / 节拍 |
| `subtreeTimeDiffersFromOwn(work, nodeId)` | **`boolean`** | 子节点名 + 时间节点名 |

所以这两条要动 `model.ts`，把返回形状从「是否」改成「谁越界、越了什么」，组件再照着写句子。
**`model.ts` 是 `08-23` 也改过的文件**，改动要小而准，别顺手重构。

### 3.11　⑪ 与一条 design 要求的冲突

上一轮 `design.md:600` 写过：

> 顶栏「此刻」推出「南市火后」，**写明来自本章钉住的时间点**

「写明来源」是设计要求过的，只是实现时落在了页边面板底部而不是顶栏。

**已查清的事实**（`VariantAWrite.tsx` 三处渲染 `source`）：

| 位置 | 是什么 | 删 `:787` 后 |
| --- | --- | --- |
| `:513` | **故事时间选择器内部**的 `derived.source` | 还在，但**要点开那个控件才看得见** |
| `:787` | 页边面板底部的常驻横条 | ← 要删的就是它 |
| `:1498` | 修订历史里的 `item.source` | 与故事时间**无关**，不是出口 |

**结论：删掉之后信息不会彻底消失，但会从「一眼可见」变成「点开才见」。**

**这一条需要作者裁决，不替他推断**——他说的是「这个地方有点多余」，可能是嫌这个位置冗余（那么 `:513` 足够），
也可能是根本不想要来源信息（那么 `:513` 也该一并处理）。两种读法导致的工作量与结果都不同。

裁决之后按 Q3 先例回写 `design.md:600`：**保留被推翻的原文与日期，写明现在的决定，不要直接抹掉。**
