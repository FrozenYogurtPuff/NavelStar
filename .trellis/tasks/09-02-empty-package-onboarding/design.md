# 波1 设计：空包开工引导 + 新建章接线

本文只写**设计岔路**和**边界/契约/数据流**。判据在 `prd.md`，执行清单在 `implement.md`。

## 裁定（2026-09-02，全部已定，下面各节的「推荐」一律读作「已选中」）

| 岔路 | 结果 | 谁定的 |
| --- | --- | --- |
| A　`Session.lineId` 收窄在哪一步堵 | **A-乙**：第 3 步（`session.tsx:671`）不转换，类型放宽成 `string \| null` | CONTROL（协调者权限内）。A-甲 被派工单第 4 条排除——那等于把一条已作废的理由再续一期 |
| B　第一章挂不挂卷 | **B-甲**：`volumeId: null` + 侧栏「未分卷」桶 | **作者** |
| C　空态引导长什么样 | **C-甲**：常驻能力，不做模态向导 | **作者** |
| E　空包上那个插入位 | **E-甲**：照旧渲染，按下去不发请求，引导去建线 | CONTROL |
| F　三笔新写入走不走共用写入链 | **F-甲**：照 `planNodes` 各开一槽 | CONTROL——只是回滚粒度，没有作者级取舍 |

**下面各节的选项表原样保留**，是为了让实现者看得见被排除的那些臂长什么样、为什么被排除；
不是还没定。**没有任何一条需要再回来问。**

---

## 1　岔路 A：`null → ""` 在哪一步堵，`Session.lineId` 要不要恢复成 `string | null`

### 先把爆炸半径量出来（这是本轮最有决定性的一个事实）

`session.lineId` 在**非测试代码里只被读 4 处**，`setLineId` 只被 4 处调用且**全都传一个真 id**，
**整套测试里只有 1 行断言它**：

| 位置 | 读法 | 放宽成 `string \| null` 之后要做什么 |
| --- | --- | --- |
| `ChronologyWorkbench.tsx:493` | `lines.find(l => l.id === session.lineId)` | **什么都不用做**，`find` 对 null 返回 `undefined`，后面已经处理 |
| `ChronologyWorkbench.tsx:499` | `<select value={session.lineId}>` | `?? ""` —— **渲染边界**，空 `value` 正好就是「没选」 |
| `ChronologyWorkbench.tsx:554` | `lineId={session.lineId}` 传给 `:110 lineId: string` | 子组件跟着放宽，或 `?? ""` |
| `VariantA.tsx:722` | `useState(session.lineId)` → `lineFilter` → `activeLineId` | **写入边界**，要一次硬判空（见下） |
| `session.test.tsx:518` | `expect(session.lineId).toBe(work.lines[0].id)` | 非空包这条不变；空包补一条断 `null` |

`session.tsx:174 setLineId: (id: string) => void` **不用动**：四个调用点传的都是 `node.lineId`。

### 三个选项

| | 做法 | 代价 | 收益 |
| --- | --- | --- | --- |
| **A-甲** | 类型不动，只在 `VariantA.tsx:746 insert` 上加守卫 | `""` 活着。下一个把 `session.lineId` 接到写入的人**原样再踩一次**——而波 2 会让空态在运行时可达（切到一个空包），不再只是启动时 | diff 最小（1 处） |
| **A-乙**（推荐） | 在**第 3 步**（`session.tsx:671`）就不转换：`useState<string \| null>(initial.lineId)`，`Session.lineId` 跟着放宽成 `string \| null` | 约 8 行，散在 5 个文件；集成树同期在动 `session.tsx` / `VariantA*.tsx` | 类型系统**替所有未来的消费者记住**这件事；「渲染边界 `?? ""`」和「写入边界判空」从此是两件不同的事 |
| **A-丙** | 换一个哨兵值代替 `""` | 同样的谎、换一个拼法 | 无 |

### 推荐 A-乙 的理由（一句话）

**`""` 不是包里可能存在的值** —— 后端 `_validate_id` 直接拒。
一个类型如果容纳了领域禁止的值，缺陷就在类型上，不在某个消费者上。
今天这段代码分不清「渲染时没选中」和「写入时没有 id」，**因为两者都是 `""`**；
A-乙 让类型把它们分开，A-甲 让它们继续粘着、靠每个后来者自己记得。

而 `session.tsx:116-123` 写下的那条理由（「计划页本来就渲染得出空线」）**只对读成立**，
写这一半在 wtw 把 insert 接上真请求之后就不成立了 —— 这正是 CONTROL 点名要一并处理的那处。
选 A-甲 就等于**把这条已经作废的理由再续一期**。

**反对 A-乙 的唯一一条**：约束 3 要求 diff 收紧、集成树同期在动这两个文件。
量出来是 8 行、5 个文件，我判断在「收紧」的范围内 —— 但这条**是作者的账**，不是我的。

---

## 2　岔路 B：第一章挂不挂卷

**这条派工单里没有，是本轮查出来的。** 空包里一个卷都没有，而：

- `chapter` 表：`volume_id TEXT REFERENCES volume(id) ON DELETE SET NULL` —— **可空**；
- `VariantAWrite.tsx:124-136`：只遍历 `volumes.map` 再按 `volumeId === volume.id` 过滤，
  **卷外的章一行都不渲染**；
- `pickers.ts:126-129`：反过来，明确写着「Chapters outside any known volume stay reachable
  rather than vanish」，卷外的章照列。

**同一个包里两处对「卷外的章」给了相反的答案。** 建章之前必须先把它统一。

| | 做法 | 代价 |
| --- | --- | --- |
| **B-甲**（推荐） | 第一章挂 `volumeId: null`，**侧栏补一个「未分卷」桶**，与 `pickers.ts` 已有的决定对齐 | `chapter` 表的 `UNIQUE(volume_id, position)` 在 SQLite 里对 NULL 不生效（NULL 互不相等），**但 schema 另有一条 partial index 兜住**：`storage.py:116-117 ux_chapter_no_volume_position ON chapter(position) WHERE volume_id IS NULL`，自 `b3286a4` 就在，`test_schema.py:42` 一直盯着。插入逻辑仍须自己保证顺序，但**不是「没有 schema 级保护」**。后端仍要自己保证顺序 |
| **B-乙** | 建章时顺手建一个默认「第一卷」 | 给作者塞一个他没要的卷；波 1 范围从「建章」变成「建卷 + 建章」，后端要两个端点 |
| **B-丙** | 引导里先让作者建卷，三步变四步 | 作者只想写第一章，却先被要求想一个卷名 |

**非空包里 `+新建章` 的落点规则**（B-甲 之下）：建在**当前章所在的卷**里，位置接在它后面；
当前章没有卷（或没有当前章）就建到卷外。

**卷外那一半的位置口径**（2026-09-02 补写，AC10 已按此实现、已有测试）：落在**卷外那一组的
末尾**，不是「接在当前章后面」。两半在这里**故意不对称**——卷外不是一卷，是侧栏那个「未分卷」
收容桶（B-甲 那一行），桶里没有作者排过的顺序可以接上去。空包下两种读法本来就等价（卷外
一章都没有），差别只在「包里已经有卷外章、当前章又正好是其中一章」时才看得见。
**这条已裁，复评不必再报。** 若日后作者觉得该对称，改的是这一行加 AC10 后半句，不是实现的锅。

---

## 3　岔路 F：三笔新写入走不走那条共用的写入链

波 1-4 的核心成果是「`session.tsx` 里**只剩一份**写入机制」。但既有的四个槽
（`chapterTexts` / `beats` / `planNodes` / `timeNodes` / `chapterTimePoints`）
**没有一个装 `work.lines`、`work.chapters` 或 `work.title`** —— 这三片今天只活在 `work` state 里，
从来没有人写过它们。

| | 做法 | 代价 |
| --- | --- | --- |
| **F-甲**（推荐） | 照 `planNodes` 的样子各开一槽：`storyLines` / `chapters` / `workTitle` | 三个新切片 + 三份 `read`/`restore`/`initial` + `planWork`（`session.tsx:798`）的合并加三处 |
| **F-乙** | 一个 `structure` 槽同时装三片 | 回滚粒度变粗：建线失败会把建章一起回滚掉 |
| **F-丙** | 不进队列，写完直接 `reloadWork()` | **明确不推荐**：等于在「只剩一份写入机制」旁边开第二条路径，把波 1-4 的收编成果撤掉一半。列在这里是为了说明它被排除过、以及为什么 |

F-甲 之下，乐观更新 / 回滚 / 失败横条 / epoch 全部白拿，**一行新机制都不用写**。

---

## 4　边界与契约

### 4.1　新端点（后端 Pi）

```
POST /chapters            body: { id, volumeId: string | null, position: int, title: str }
                          → { revision: int }
```

**同形依据**：与 `POST /story-lines`（`app.py:385`）、`POST /plan-nodes` 一样是
「顶层 POST + body 里带父 id」，而不是 `POST /volumes/{id}/chapters` —— 后者表达不了卷外的章，
与 B-甲 冲突。

口径逐条对齐 `plan.py`：

- id 走 `_validate_id`，空 id 拒；
- 位置走 `_insert_at` 的既有口径 —— **越界拒绝，不夹**。前端已经按这条办了
  （`session.tsx:1573-1580` 那段注释：夹的规则只该有一份，所以前端发的是**落定之后**的 position）；
  建章照抄这个形状；
- 一个事务，末尾 `_bump(conn)` 返回 revision；
- 作用域谓词是 `volume_id IS ?`（不是 `=`），**否则卷外的章一条都匹配不上**。
  这一条配合 B-甲 那个 NULL 唯一性缺口，是后端最容易写错的地方。

### 4.2　新的前端包装（`writes.ts`）

`createStoryLine` / `patchWork` / `createChapter`。三个都不存在，都要新写。
`writes.ts` 的 `request()`（`:142`）是**唯一的请求收口点**，三个包装都从 `send()` 走，
不另开 fetch。

**同时删掉 `writes.ts:45-46` 台账里的那两行** —— 台账自己写了
「Whoever adds one of these surfaces wires its write in the same PR」。

### 4.3　建线要带颜色

`create_story_line` 要 `title` 和 `color` 两个必填。第一条线的颜色取
`VariantAWrite.tsx:296-305` 那组预设的第一个，不新造一套调色板。

---

## 5　岔路 C：空态引导长什么样

| | 做法 | 代价 |
| --- | --- | --- |
| **C-甲**（推荐） | **不做向导**：三件事都做成常驻能力，空包时把它们摆到显眼处 + 一句引导文案 | 空态和非空态共用同一套入口，样式要两边都成立 |
| **C-乙** | 模态三步向导 | 多一份**只在空包存在**的实现；而且向导一旦被跳过就回不来，作者回到白屏 —— 那正是这一波要治的病 |

`+新建章` 本来就是常驻按钮（`VariantAWrite.tsx:372`），起名和建线做成向导专属就会出现
「非空包里改不了名」这种新洞。C-甲 少写一份实现，也少一个洞。

---

## 6　岔路 E：空包上那个插入位

`VariantA.tsx:539` 的 `<InsertSlot edge position={0} …/>` 无条件渲染，是 404 的入口。

- **E-甲（推荐）**：**照旧渲染**，按下去不发请求，改成引导去建线。
- **E-乙**：空包上不渲染它。代价：中栏彻底空白，退回「白着」；而且 `InsertSlot` 是共用组件，
  为空态给它塞一个特例，是把特例放进了通用件里。

守卫落在 `VariantA.tsx:746` 的 `insert` **一处**（E-甲 之下它是唯一出口），
这也让 AC1 的红法只有一个落点、好写好验。

---

## 7　回滚形状

四段各自独立、各自可回滚，且**顺序上后端先行**：

1. 后端建章端点（Pi）—— 独立，回滚 = revert 一笔后端提交，前端不受影响；
2. `writes.ts` 三个包装 —— 无调用点时是死代码，但台账那两行同笔删除；
3. 三个写入槽（F-甲）—— 与既有四槽同构，回滚不影响它们；
4. 界面（空态引导 + `+新建章` + 侧栏未分卷桶 + `insert` 守卫）。

**每跑绿一条判据提交一次**，所以回滚点就是提交点，不需要另设。
