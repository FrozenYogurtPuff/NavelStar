# 复核报告 · `2786a62` 投影下沉 + 批 1 只读工具

被评审：分支 `tap-be-w1-projection-tools` 的 `2786a62`（`backend/projection.py`、`backend/agent_tools.py`、两份测试、`contracts/projection-golden.json`）
评审人：`tap-be-w1-projection-tools-review`（Reviewer，未改动任何代码；`git status` 全程干净）
基准：`frontend/src/model.ts` §`project`/`versionAt`/`buildTimeOrder`（`08-15-relation-cards-injection/design.md` §7.5 定为权威）、`08-25-agent-conversation-tools/prd.md`、`08-14` PRD:255、`.trellis/spec/guides/can-this-check-fail.md`

验证命令（仓库根）：`ruff check backend` → `[]`；`mypy backend` → `No issues found`；`python3 -m pytest backend/tests -q` → `135 passed`。

---

## 0 · 守卫缺口一览（先看这张表）

变异全部通过 pytest 插件在**运行时**打补丁完成（`-p` 插件在测试模块 `from ... import` 之前替换 `backend.agent_tools` / `backend.projection` 的属性），仓库文件一个字没动。

| # | 变异 | 结果 | 对应条目 |
| --- | --- | --- | --- |
| M1 | 删掉 `read_chapter` 里 `start < 0 or end < start` 的整个守卫 | **135 passed** | P5 |
| M2 | `read_setting_card` 往返回里塞 `snapshots` + `existsFrom` | **135 passed** | P2 |
| M3 | 四个工具（除 `search_text`）全部去掉 `now_time_id` / `此刻时间点` | **135 passed** | P3 |
| M5 | `read_setting_card` 对 `ended` 的卡泄露正文 | **135 passed** | P9 |
| M6 | `_beat_for_paragraph` 恒返回 `None` | **135 passed** | 观察 O3 |
| M7 | `search_text` 忽略 `chapter_ids` 过滤 | **135 passed** | 观察 O3 |
| M8 | `_now` 去掉中文键 `此刻时间点` | **135 passed** | 观察 O3 |
| M9 | 删掉 `_time_nodes` 的孤儿回收整段循环 | **135 passed** | P1 |
| M11 | 兄弟排序去掉 `id` 次序打破 | **135 passed** | N4 |
| M4 | 把计划节点标注改成「计划节点」（对照组） | **1 failed** ✅ | N2 |
| M10 | 未知 id 的 `point_rank` 由 `-inf` 改 `+inf`（对照组） | **1 failed** ✅ | — |

M4/M10 两个对照组会红，说明这套变异手法本身有效——上面九个绿的不是手法失灵。

---

## 1 · 投影语义与前端是否真的同一套

### 问题 P1（严重）· 孤儿时间点被丢弃，前端承诺的是追加到末尾

`backend/projection.py:31-33` 的回收循环写错了：

```python
for node in nodes:
    if str(node["id"]) not in seen:
        visit(str(node["id"]))          # visit(parent) 遍历的是 parent 的**子节点**
```

`visit(x)` 迭代的是 `children[x]`，**从不把 `x` 自己 append 进 `ordered`**，也从不把 `x` 放进 `seen`。所以一个 `parentId` 指向已不存在节点的时间点，永远进不了 `point_ranks`。

TS 侧写得很明白（`model.ts:58` 上方注释）：

> Nodes whose parent is missing, or that sit in a cycle, are appended at the end rather than dropped, so the order stays total and deterministic.

而且有一条正面测试盯着它——`frontend/src/model.test.ts:1015` `"appends an orphaned node instead of dropping it from the order"`，断言 `ids.at(-1) === "t-orphan"`。

**什么输入下它会出错**：`timeNodes` 里加一个 `{"id":"t-orphan","parentId":"sf-gone","position":0,"kind":"point"}`。

| | TS `buildTimeOrder` | py `point_ranks` |
| --- | --- | --- |
| `t-orphan` 的 rank | 最后一位（实测断言 `.at(-1)`） | **不存在**，`point_rank` → `-inf` |
| 卡 `existsFrom:"t-orphan"` 在任意早于它的时刻 | `not-yet` | **`active`**（`now < -inf` 恒假） |
| 键在 `t-orphan` 上的快照 | 最后一刻读得到 | **永远读不到**（`snapshot_id in ranks` 恒假） |

实测（脚本已跑）：`point_ranks({"timeNodes": golden.timeNodes + [t-orphan]})` 的键为 `['t7','t0','t1','t2','t3','t4','t5']`，`'t-orphan' in ranks` → `False`；`project(card{existsFrom:"t-orphan"}, None)` → `{'state':'active', ...}`。

同一段代码对 2-环也给出不同答案：`fA←→fB` 两个互为父子的文件夹，py 得到 `{tX:0, tY:1}`，TS 得到的顺序取决于 `timeNodes` 数组序（`fA` 先则 `tX` 先）——碰巧对上，但不是同一条规则。

**可达性，说清楚**：`time_node.parent_id TEXT REFERENCES time_node(id) ON DELETE CASCADE`（`storage.py:82`）+ `PRAGMA foreign_keys=ON`（`storage.py:200`，全仓唯一的 `sqlite3.connect` 处）。所以**经 `load_work()` 装载的 work 造不出孤儿**，这不是当前的线上崩溃。它是契约不一致：`projection.py` 的公开签名吃 `Mapping`，黄金合同是一份手写 JSON，权威侧把「全序、不丢节点」写成了明文承诺加测试，本实现没有实现它。

**另一半**：M9 证明这段回收代码**整段删掉 135 全绿**。它既没被任何检查碰到，本身又是错的——`can-this-check-fail.md` 说的「不是错答案，是一个没有能力给出别的答案的检查」，这是本轮的第二处（第一处是 P2）。

要么修成 `ordered.append` + `seen.add` 后再递归（与 TS 对齐），要么在 `projection.py` 顶部写明「本实现不保证全序，孤儿被丢弃」并同步改 `model.ts` 的注释——但那是改两边，代价大得多。

### 问题 P8 · 关系卡的名字不是作者读的那个名字（当前数据即可复现）

TS `projectCard` 有一条专测：`model.test.ts:829` `"finds relations by id too, under the name the author reads"`，断言 `label === relationLabel(work, rel1)` = `「沈砚 →怀疑→ 程录事」`。

`agent_tools.py:104` 取的是 `card.get("title", card.get("type", ""))`，而 `cards.py:329` 装载关系时给出的字典键是 `id / aId / bId / type / directed / description / snapshots / existsFrom / existsUntil`——**没有 `title`**。

**什么输入下它会出错**（在种子包 `巡夜录.navelstar` 上实测）：

```
读设定卡("rel1", "t5")               → title: "怀疑"        ← 权威侧是「沈砚 →怀疑→ 程录事」
读设定卡("沈砚 →怀疑→ 程录事", "t5")  → found: False, 查不到  ← 作者读得到的名字查不到这张卡
```

后果有两层：模型拿到的关系卡叫「怀疑」，跨轮对话里无法把它和另一张「怀疑」区分；作者在正文里写的名字送进工具查不到。`relationLabel` 在 TS 侧还处理了「一端已删」的情形（`model.test.ts:900`），后端这条路径完全不存在。

### 误报 / 已核不成立

**N3 · 点节点带子节点的先序差异——不可达。** TS `walk`（`model.ts:70-83`）对 `kind === "point"` **不递归子节点**（只有 folder 分支调 `childrenOfParent`），Python `visit` 对所有节点一律递归。输入 `tA(point) ← tB(point)`、`tC(point)`：py 得 `{tA:0, tB:1, tC:2}`，TS 得 `{tA:0, tC:1, tB:2}`（tB 落到回收段）。**但 `timeline.py:116 _validate_parent` 明令 parent 必须是 folder**，API 建不出这种树，DB 里也没有。列为已核、不可达。

**N4 · 同 position 兄弟的次序打破——不可达。** TS `.sort((a,b) => a.position - b.position)` 是稳定排序，保 `work.timeNodes` 文档序；py `sort(key=(position, id))` 用 id 打破。输入 `[{id:"tz",pos:0},{id:"ta",pos:0}]` → py `ta` 在前，TS `tz` 在前。**但 `UNIQUE(parent_id, position)` + `ux_time_node_root_position`（`storage.py:85,112`）保证同 parent 下 position 唯一**，`types.ts:32` 也写明 "Unique and contiguous within one parent"。M11 顺带证实这个 tie-break 删掉全绿——它守的是不可能发生的事，留着无害。

**N5 · 空串 / NULL 的真值差异——不可达。** TS `if (card.existsFrom && ...)` 走真值，空串被跳过；py `if start is not None` 走 None 判定，`point_rank("")` → `-inf`，于是 `existsUntil == ""` 时**任何具名时间点都判 `ended`**（实测：`t0`/`t1` 均 `ended`，TS 均 `active`）。但 `cards.py:78 _require_time_point` 写入时要求必须命名一个真实 point，`cards.py:393-394` 在时间点被删时把两个字段置 NULL，`_load_cards` 只可能读出 NULL 或合法 id。同理 `description=None` 在 py 里会投影成字符串 `"None"`，但 `description TEXT NOT NULL DEFAULT ''`（`storage.py:133`）。两条都不可达。

**其余分支逐条对完，一致**：`project` 的三态分派、`standing_at` 的闭区间两端（`<` / `>`，端点在内）、`version_at` 的三条 filter（`in ranks` / `<= now` / `standing_at == "active"`）、取 `max`（TS `.sort().pop()`，rank 唯一无并列）、落空回退 `description` 且 `as_of = None`、`None`（初始）早于一切具名点、未知 id 也按最早处理。

---

## 2 · 黄金用例对照 TS 三个 describe

### 确认覆盖

`describe("project")` 8 条：not-yet / 初始最早 / 恰在 existsFrom 转 active / existsUntil 端点在内且其后 ended / 携带最近的更早快照（两个时刻）/ 首个快照之前回退初始 / 忽略指向已删时间点的快照 / 关系与概念同一套——golden `cases` 逐条对上。唯一少的是 TS 那条里附带的 `project(relation, "t1") === {state:"not-yet"}`，与 `range_from @ t1` 走同一分支，**不必补**。

`describe("projectCard")` 5 条：版本取此刻应采用的那一版（`k1 @ t5` → t3）✅；not-yet 不带 text（golden 用字典全等 + `test_agent_tools.py:41` `assert "text" not in result`）✅；「找不到这张卡」与「此刻不成立」可分（`read_setting_card(..., "no-card")["found"] is False`）✅；与 `project()` 完全一致（构造上成立）✅。**第 4 条 `label` 没有对应物**——见 P8。

`describe("narrowing the existence range")` 5 条：收窄静默 / 两端端点保留 / 全部静默回退初始 / 初始描述不绑时间点 / 与 `project` 同一个区间问题——前四条 golden 有 `narrow`、`only_outside`、`initial_only` 三张卡覆盖。

### 判断：协调端点名的那一条 **不必补进黄金**，理由两条

TS `versionAt(work, narrow, "t3") === {text:"退场那一刻", asOf:"t2"}`（`model.test.ts:1509`）：

1. **它已经在了**，只是不在黄金里——`backend/tests/test_projection.py:33` 一字不差地断言了同一件事：`assert version_at(work, narrow, "t3") == {"text": "退场那一刻", "as_of": "t2"}`。补进黄金是同一件事的第二份说法。
2. **它结构上放不进黄金**。`cases[].expected` 的形状是一个 `Projection`；`narrow @ t3` 的 `project()` 答案就是 `{"state":"ended"}`，`versionAt` 的「跳过被静默的 t3、回到 t2」在这个 schema 里无法表达。硬塞只能塞成一条撒谎的 `project` 期望。

**真正该做的是另一件事**，见下。

### 问题 P10 · 黄金用例目前只有一侧在断言

PRD 写的是：「共享黄金用例 `contracts/projection-golden.json`，**Python 与 TS 两侧各自断言**」。

```
grep -rn "projection-golden" frontend/ contracts/ package.json   → 无命中
```

TS 侧没有任何东西读这份 JSON。它现在的身份是「后端自测夹具」，不是共享合同——两边分叉的那天，没有任何检查会红。这也正是 P1 那类差异没被发现的原因。

若要让 TS 侧也拿到 `versionAt` 的合同，正确形状是给 golden 加一个独立的 `version_cases` 段（`{card, time, expected:{text, as_of}}`），连带把 P10 一起解决——而不是往 `cases` 里塞。

---

## 3 · 失效判定是否复用 `project()`

**确认，`standing_at` 是唯一的区间判定入口。**

- `version_at`（`projection.py:76`）里的 `ranks[snapshot_id] <= now` 是**时刻先后**比较，不是存在区间比较，与 TS `versionAt` 的第一个 filter 一一对应；失效判定走的是同一行的 `standing_at(work, card, snapshot_id) == "active"`，与 TS `.filter((id) => standingAt(...) === "active")` 同形。
- `project`（`projection.py:87`）直接 `state = standing_at(...)`，不成立就 `return {"state": state}`，没有第二套比较。
- `agent_tools.read_setting_card` 唯一的时间判断是 `project(work, card, now_time_id)`，没有内联区间。
- 全模块 `grep existsFrom|existsUntil|exists_from|exists_until` 只命中 `standing_at` 一处。

符合 `cards-into-the-package/design.md` §4.2。

**TS 那条 `standingAt(...) === project(...).state` 的等价测试（`model.test.ts:1556`）不必在 Python 补。** 两边 `project` 都是直接调 `standing_at` 并原样返回 `state`，这条断言在两边都**不可能红**——补上去就是再造一处装饰，正是本轮要避免的形状。

**附注（本次提交之外，但值得单独记一笔）**：`cards.py:84 _point_rank` 是**第三套故事顺序实现**——一段 SQL 递归 CTE，按 `printf('%08d', position)` 拼路径再字符串排序。对良构的树它和先序一致（`.` 的字节序小于 `0`，父节点必然排在子孙之前，实测与 golden 一致）；对孤儿它的答案是**抛 `CardConstraintError`**——三方各不相同（TS 追加到末尾 / `projection.py` 丢弃 / `cards.py` 抛错）。它只用于写入时校验 `from ≤ until`，不是失效判定，不在本格范围，但违反不变量一（一件事只有一份说法）。

---

## 4 · 五个只读工具的三条硬约定（逐个核）

### ① 每个返回都带「此刻是哪个时间点」

**实现确认：无例外。** 逐个数返回语句——`search_text` 2 处、`read_chapter` 3 处、`read_setting_card` 2 处、`read_plan_node` 2 处、`read_material` 2 处，全部经 `_now(...)` 或 `_not_found(...)`（后者内部也带 `_now`）。

**问题 P3 · 但只有 1/5 有守卫。** M3 变异：`read_chapter` / `read_setting_card` / `read_plan_node` / `read_material` 四个的返回里**同时删掉** `now_time_id` 和 `此刻时间点` → **135 passed**。全部断言集中在 `test_agent_tools.py:20,28` 两行，都打在 `search_text` 上。`read_chapter` / `read_setting_card` / `read_plan_node` / `read_material` 的测试一行都没查过这个字段。

**问题 P4 · 此刻 = 初始时，这个字段答的是 `null`，不是「初始」。**
输入：`read_setting_card(work, "k1", None)` → `{'now_time_id': None, '此刻时间点': None, ...}`（实测）。
对模型而言 `null` 读作「这个字段没有 / 未知」，不是「故事时间在初始层」。TS 侧有 `timeTitle(work, null) === "初始"` 且专门测了它不对未知 id 静默回退（`model.test.ts:912-919`）。
同一处还有第二层：五个工具都只给时间点 **id**，不给标题。`t3` 对模型没有信息量；PRD 讲多版本措辞时明确要求「时间点名让它能跨卡对齐同一时刻」。

附带：`_now` 返回两个键携带**同一个值**（`now_time_id` 与 `此刻时间点`），且中文键无任何断言（M8 删掉全绿）。两份说法迟早分叉。

### ② 查不到返回明确的「查不到」，不返回近似项

**前半确认**：`_not_found` 统一给 `{found: False, message: "查不到：…"}`，五个工具的未命中路径都走它，都带 `_now`。`found` 是布尔，不是靠空列表暗示。

**问题 P7 · 后半不成立：两个工具会静默返回近似项。**

`read_plan_node`（`agent_tools.py:116`）与 `read_material`（`agent_tools.py:127`）都是**子串匹配 + `next()` 取第一个**：

```python
next((item for item in _items(work, "nodes")
      if item.get("id") == id_or_keyword or id_or_keyword in str(item.get("title", ""))), None)
```

**什么输入下它会出错**：种子里已有节点标题 `['沈砚入巡夜司','名册第三十七行','墨点是谁点的','青绫私信','南市放火','当众揭穿','北衙抄档旧事','核心诡计 · 青绫辨伪']`。调 `读计划节点("青绫", "t3")` 会命中「青绫私信」和「核心诡计 · 青绫辨伪」两条，工具**静默返回列表里的第一条**，返回结构里没有任何字段说明这是模糊命中、也没说还有别的候选。模型据此以为「青绫」只对应一个安排。

`read_setting_card` 用的是精确 `id` / `title` 相等，好一些——但 `concept.title` 没有 UNIQUE 约束（`storage.py:129-135`），两张同名概念卡同样是 `next()` 静默取第一张。

**问题 P9 · `ended` 的卡泄露正文不会红。** M5 变异：`read_setting_card` 对 `state == "ended"` 的卡把 `version_at` 的文本塞回返回 → **135 passed**。`not-yet` 那半有守卫（`test_agent_tools.py:41` `assert "text" not in result`），`ended` 那半一条都没有。实现本身是对的（`agent_tools.py:107-113` 的 if/elif/else 只在 active 分支加 text），但防剧透这件事目前只有一半被盯着。

### ③ 返回结构里不出现原始 `snapshots` 字典

**实现确认，五个逐条核过，都没有：**

| 工具 | 返回的键 | 卡数据怎么进来的 |
| --- | --- | --- |
| `search_text` | `now/found/keyword/hits[{chapter_id,chapter_title,beat,paragraph}]` | 完全不碰卡 |
| `read_chapter` | `now/found/chapter_id/chapter_title/paragraph_range/paragraphs` | 完全不碰卡 |
| `read_setting_card` | `now/found/id/kind/title/state` + active 时 `text/as_of` | 显式挑键，`text` 来自 `project()` |
| `read_plan_node` | `now/found/id/title/body/time_point_id/message` | 计划节点无 snapshots |
| `read_material` | `now/found/id/title/body/use_when` | 资料卡无 snapshots |

**问题 P2（严重）· 守着它的那条断言是装饰。**

`test_agent_tools.py:22`：

```python
result = search_text(work, "青绫", "t3")
...
assert "snapshots" not in result
```

`search_text` 的返回里**根本不可能出现卡**——它只读 `work["chapters"]` 的正文段落。这条断言在任何实现下都为真，它没有能力给出别的答案。而唯一持有卡的工具 `read_setting_card` 没有任何守卫。

M2 变异：`read_setting_card` 的返回里加 `snapshots`（整个原始字典）+ `existsFrom` → **135 passed**。

这就是任务书让我假定存在的第二处同形状缺口。它比第一处（先序 vs id 序）更贴近后果：`snapshots` 泄露等于把整张卡的**未来版本**交给模型，`read_setting_card` 对 not-yet 卡藏 text 的那道防剧透直接被绕过去。断言应该挂在 `read_setting_card` 上，而且要查嵌套值不只查顶层键。

---

## 5 · `读一章` 能否分段取

**基本能力确认。** `paragraph_range=(start, end)` 走 Python 半开切片 `paragraphs[start:end]`，返回里回带 `paragraph_range: {start, end}`。`test_read_chapter_supports_paragraph_range_and_missing` 的 `(1,2) → ["二"]` 是真守着的（切片改成 `[start:end+1]` 会红）。

### 问题 P5 · 越界静默返回「成功但空」，且没有总数

实测（种子包 `c1`，共 1 段）：

| 输入 | 返回 |
| --- | --- |
| `(900, 910)` | **`{found: True, paragraphs: [], paragraph_range: {start:900,end:910}}`** |
| `(5, 2)` 倒序 | `{found: False, message: "查不到：章节「c1」的段落区间"}` ✅ |
| `(-1, 2)` 负数 | `{found: False, ...}` ✅ |
| `(0, 10**9)` 超长 | `paragraphs` 全章，不报错（可接受） |

两个后果：

1. **越界与「这一段本来就是空的」在返回里长得一模一样**，与硬约定②（查不到就说查不到）冲突。模型看到 `found: True, paragraphs: []` 只能猜。
2. **返回里没有段落总数**，模型没有分页终止信号——它不知道该请求几段、请求到第几段算到头。要么加 `total`，要么在 `start >= len(paragraphs)` 时走 `_not_found`。

**而且倒序 / 负数那道守卫整个删掉也全绿**（M1 变异：去掉 `if start < 0 or end < start` 直接切片 → 135 passed）。表里那两行 ✅ 是我手跑出来的，不是测试跑出来的。

### 问题 P6（严重）· 分段用的段落切法和前端不是同一套

`read_chapter:71` 与 `search_text:38` 都用 `str(text).split("\n\n")`。前端权威是 `manuscript.ts:32`：

```ts
export function paragraphs(text: string): string[] {
  if (!text.trim()) return ["（这一章还没有正文。）"];
  return text.split(/\n\s*\n+/);
}
```

偏移侧是 `manuscriptParagraphRanges` 的 `/\n(?:[\t ]*\n)+/`——`backend/tests/conftest.py:39` 自己抄了这条正则当镜像，注释写着 "Mirror of `manuscriptParagraphRanges`"。**同一个仓库里已经有一份正确的后端镜像，`agent_tools` 没有用它。**

**什么输入下它会出错**：

| 章节正文 | 前端段数 / 内容 | `read_chapter` 段数 / 内容 |
| --- | --- | --- |
| `"一\n \n二"`（空行里一个空格） | 2：`["一","二"]` | **1**：`["一\n \n二"]` |
| `"一\n\n\n\n二"`（两个空行） | 2：`["一","二"]` | **3**：`["一","","二"]` |
| `"一\n\n\n二"` | 2：`["一","二"]` | 2：`["一","\n二"]`（第二段带前导换行） |

第一行：`读一章(work, c, now, (1,2))` 后端返回 `[]`，前端界面上的第 2 段是「二」。第二行：段号整体错位，模型读到的「第 2 段」是空串。

段号错位意味着**作者说的「第 3 段」和模型读到的第 3 段不是同一段**——这是一条会让整轮对话对不上的错，而不是排版瑕疵。连带 `_beat_for_paragraph`（`agent_tools.py:52`）用 `text.find(paragraph)` 算偏移再去撞 beat 的 `range`，切错的段落算出的偏移也跟着错，`search_text` 报的 beat 归属会歪。

`conftest.paragraph_ranges` 已经是现成的正确实现，但它在测试目录里——按不变量一，应该只有一份，放到 `backend/manuscript.py` 由两边共用。

---

## 6 · 计划节点是否标注「尚未在正文中发生的安排」

**确认，标着，而且这一格是真守着的。**

`agent_tools.py:121` 无条件带 `"message": "尚未在正文中发生的安排"`，与 `08-14` PRD:255 逐字一致：

> 计划节点进入清单时须标注为**尚未在正文中发生的安排**，不与已成立的事实混排。

PRD 没有给条件，所以**无条件**是对的——即便某个计划节点的 `timePointId` 早于此刻，它仍然是「安排」而不是「正文里已发生的事实」。这条不应该改成按时间点条件判断。

M4 对照变异（把 message 改成「计划节点」）→ **`test_plan_node_is_marked_as_future_arrangement` 红**。检查有效。

**一处形状观察（不是问题）**：这个标注放在 `message` 键里，而 `message` 同时也是 `_not_found` 的「查不到：…」和 `read_setting_card` 的「此刻尚未出现」/「此刻已经结束」用的键。一个键混装「查找状态」和「认识论状态」两类信息，模型侧要靠内容分辨。目前五个工具的语义还分得开，规模再大建议分键。

---

## 7 · 死代码的签名形状

**确认：可以被 loop 直接挂上，不需要每个工具再包一层。**

`work` 恒为第 1 位置参数，`now_time_id` 恒为第 3 位置参数且可按关键字绑定——两个都是环境注入、不该由模型提供。一行通用适配器就够：

```python
bind = lambda fn: functools.partial(fn, work, now_time_id=now)
```

实测 `partial(read_chapter, work, now_time_id="t3")("c1", paragraph_range=[0,1])` 正常返回，`chapter_id` 走位置、`paragraph_range` 走关键字都不冲突；五个工具形状一致。

**三条挂之前要处理的（都是注册层的事，不是签名要重构）**：

1. **中文别名对 `__name__` 不可见。** `搜正文.__name__ == "search_text"`（实测五个全是英文名）——`x = y` 不改函数的 `__name__`。任何靠 `func.__name__` 生成工具名的注册层拿到的是英文名，产品面的中文名等于没有。要么注册层显式给名字表，要么给函数加 `__name__` 覆盖。
2. **五个里四个没有 docstring。** 只有 `search_text` 有一行。靠 `__doc__` 生成工具描述的注册层会得到四个空描述——模型将不知道 `读设定卡` 和 `读资料卡` 的区别。这是 loop 挂上之前必须补的。
3. **`paragraph_range: tuple[int,int] | None` 在 JSON tool schema 里表达不了。** 模型发出来的是数组 `[1,2]`。运行时能吃（解包 + 切片都成立，实测通过），但类型标注写的是 `tuple`，mypy 视角下注册层传 list 是类型错误。要么声明成定长数组再显式转 `tuple`，要么把签名改成两个 `int`（配合 P5 的 `total`，`paragraph_start` + `paragraph_count` 更贴分页语义）。这是唯一一处「形状建议动」的地方。

**另一处观察**：模块 docstring 写「the agent loop will supply a flushed aggregate in a later wave」，PRD 也要求「发起一轮之前先 `flush()`」。签名上没有任何东西**强制**这件事——loop 可以传一个过期的 `work` 而五个工具全都照常返回，还带着一个看起来权威的「此刻时间点」。这条约束目前只活在注释里。

---

## 附 · 观察（不构成问题，记录备查）

- **O1** `读一章` 不传 `paragraph_range` 就是**整章**。分段能力有（要求达成），但默认无上限。一章 200 段的作品，模型不传区间就是一次调用吃全文。PRD 没写上限，不算违约。
- **O2** `search_text` 的 `hits` 无上限、无 `total`。关键词「的」会把全书每一段都装进返回。与 O1 同一类风险，但不在本格的验收口径里。
- **O3** 三处功能完全无守卫：`_beat_for_paragraph`（M6 恒返回 `None` → 全绿，整个 15 行的偏移 + 区间重叠逻辑零覆盖）、`chapter_ids` 过滤（M7 完全忽略 → 全绿）、中文键 `此刻时间点`（M8 删掉 → 全绿）。
- **O4** `_beat_for_paragraph` 用 `text.find(paragraph)` 取第一次出现的位置。同一章里两段文字完全相同时，两条 hit 都会归到第一处的 beat。
- **O5** `test_projection.py:35` 的 `assert narrow["snapshots"] == GOLDEN["cards"]["wide"]["snapshots"]` 断的是**夹具形状**不是代码行为。它在 TS 侧是纯装饰（`narrow` 由 `{...wide}` 展开而来，恒真）；在 Python 侧因为是两份独立的 JSON 字面量，反而真能红。保留合理。

---

## 结论

`ruff` / `mypy` / `pytest`（135 passed）全绿，投影核心语义（三态、闭区间两端、快照携带、静默失效、初始回退、未知 id 按最早）与 TS 逐条对得上，`standing_at` 确实是唯一的区间判定入口，计划节点标注到位且真被守着。

不能签的有两类：

**语义/契约层**——P1（孤儿时间点被丢弃，且回收代码本身写错，与 TS 明文承诺 + 测试相反）、P8（关系卡名字与权威侧不同，当前数据即可复现）、P6（段落切法与前端不是同一套，段号会错位）、P10（黄金合同只有一侧在断言）。

**守卫层**——P2（`snapshots` 泄露无守卫，现有那条挂在结构上不可能失败的地方）、P3（「此刻时间点」只守了 1/5）、P5（越界静默成功 + 守卫可删）、P9（ended 泄露无守卫）、P4（初始层答 `null`）、P7（模糊命中静默取第一条）。

九个变异保持全绿，两个对照组正常变红。

---
---

# 第二轮复审 · `4e509ea`

被评审：`git diff 2786a62..4e509ea`（`fix(backend): 对齐孤儿时间点与只读工具契约`）
评审分支已 ff 到 `4e509ea`（`2786a62` 是其祖先，快进安全）；本轮同样**未改动任何代码**，全部变异经 pytest 插件在运行时打补丁完成，`git status` 只有本报告所在的未跟踪目录。

验证命令（仓库根）：`ruff check backend` → `All checks passed!`；`mypy backend` → `no issues found in 31 source files`；`python3 -m pytest backend/tests -q` → `138 passed`。

## 本轮变异台账

| # | 变异 | 结果 | 含义 |
| --- | --- | --- | --- |
| R1 | `read_setting_card` 返回里塞 `snapshots` | **红** ✅ | P2 已修 |
| R2 | 四个非 search 工具去掉 `now_time_id`/`now_time_title`/`此刻` | **红（5 failed）** ✅ | P3 已修 |
| R3 | `read_setting_card` 对 `ended` 泄露正文 | **红** ✅ | P9 已修 |
| V1 | 把 `load_work` 的 `concepts`/`relations` 清空（＝cards loader 没注册的世界） | **红（10 failed）** ✅ | 空集合审计通过 |
| R4 | 只保留 `start >= len`，删掉 `start < 0 or end < start` | 绿 ❌ | P5 只修一半 |
| R6 | `_now` 去掉 `kind == "point"` 过滤 | 绿 ❌ | 新问题 R2-P6 |
| R7 | **按 `model.ts` 的真规则**重写关系 label（`directed` 决定箭头） | 绿 ❌ | 新问题 R2-P1，且是第三处装饰 |
| R8 | `_paragraphs` 空章节返回 `[]` 而非占位串 | 绿 ❌ | 新问题 R2-P3 |
| R11 | `_beat_for_paragraph` 恒 `None` | 绿 ❌ | O3 未修 |
| R12 | `search_text` 忽略 `chapter_ids` | 绿 ❌ | O3 未修 |
| R13 | **按 `model.ts` 的真规则**遍历（point 不递归子节点） | 绿 ❌ | 孤儿测试分辨不出规则 |
| R14 | 把 `None → "初始"` 写成 `"未知时点"` | 绿 ❌ | P4 实现已修、守卫没有 |
| V2 | 把 golden 的 `version_cases` 清空 | 绿 ❌ | 新装饰 |
| V3 | 把 golden 的 `cases` 清空 | 绿 ❌ | 旧装饰，本轮又复制了一份 |

四红十绿。红的四条证明手法有效，绿的十条各自对应下面一条结论。

---

## 1 · 空集合审计（碰卡片的断言，集合是否非空）

**通过，没有一条落在空集合上。**

V1 变异模拟了协调端踩的那个世界——`backend.storage.load_work` 返回的 `concepts` / `relations` 强制为 `[]`，等价于 `backend.cards` 没被 import、loader 没注册。结果 **10 failed**，`test_agent_tools.py` 里两条碰卡片的用例都红：

| 用例 | 空集合下为什么会红（不是恰好红） |
| --- | --- |
| `test_setting_card_projects_and_hides_not_yet_text` | `read_setting_card(work,"k5","t1")` 落到 `_not_found`，`result["state"]` 直接 `KeyError`；新加的 `relation["found"] is True` 也是硬断言 |
| `test_setting_card_ended_does_not_leak_text` | `next(item for item in work["concepts"] if item["id"] == "k1")` 直接 `StopIteration` |

实现方那行 `from backend import cards as _cards  # noqa: F401` 确实起了作用，而且**不是靠它单独兜底**——这两条用例即便注册生效但数据为空也会红。这一格干净。

**但同一形状在别处中招了**，而且是这一轮新加的——见第 6 节第 ① 条。

---

## 2 · `version_cases` 自查（我提的方案，我来验收）

**结构对、期望值对、语义没写歪；但它现在买不到任何东西。**

三项验收各自的结论：

- **TS 侧读得进去** ✅ 形状是 `{name, card, time, expected:{text, as_of}}`，与既有 `cases` 同构，`card` 指向同一张 `cards` 表。TS 消费者要做的映射只有 `as_of → asOf`，而 `cases` 本来就有这个映射，不新增负担。
- **期望值与 `model.test.ts` 一字不差** ✅ `model.test.ts:1499` `versionAt(work, narrow, "t0") → {text:"初始描述", asOf:null}`；`:1509` `versionAt(work, narrow, "t3") → {text:"退场那一刻", asOf:"t2"}`。golden 的两条逐字对应。golden 的 `narrow` 卡（`existsFrom:"t1"`/`existsUntil:"t2"`，四份快照 t0–t3）与 TS 的 `{...wide, existsFrom:"t1", existsUntil:"t2"}` 同构。
- **语义没写歪** ✅ 两条正好卡在 `versionAt` 与 `project` 分岔的地方：`narrow @ t3` 的 `project()` 是 `ended`，而 `versionAt` 仍要答「回到 t2 那一版」——这正是「编辑器在区间外也得看得见卡说了什么」那条设计意图。

**但有三点让它目前等于没加：**

1. **合同还是只有一侧在断言。** 本轮 `git diff --stat` 里没有任何 `frontend/` 改动，`grep -rn "projection-golden" frontend/` 仍然无命中。我上一轮 P10 的根因（PRD 要求「Python 与 TS 两侧各自断言」）**未修**，这一轮只把 Python 那半边又加厚了一层。
2. **`test_version_golden_cases` 的边际覆盖为零。** 它的两条断言与既有的 `test_narrow_range_version_at_uses_projection_range_rule`（`test_projection.py:31-33`）**完全重复**——任何能让新测试红的变异，必然让旧测试也红。它没有守住任何一条新的行为。
3. **三选二地漏了一条。** TS 同一个 `it` 里还断言了 `versionAt(work, narrow, "t1") → {text:"登场那一刻", asOf:"t1"}`（`model.test.ts:1504`），`version_cases` 没有。区间内端点上那一版是「闭区间」这条规则的正面样本，恰恰是最该进合同的那条。

一句话：**方案被实现成了它没用的那一半。** 让它有意义的动作只有一个——TS 侧写一个读这份 JSON 的测试。在那之前，`version_cases` 是一份没有第二个读者的合同。

---

## 3 · 孤儿时间点的语义是否真的与 `model.ts` 一致

**「不再丢失」已修；「排在哪、rank 是多少」没对齐。**

`projection.py:30-36` 现在 `seen.add` + `ordered.append` 之后再 `visit`，孤儿自己进得来了 ✅。

**但遍历规则和 TS 不是同一条。** `model.ts:70-83` 的 `walk`：

```js
if (node.kind === "point") { rankOf.set(node.id, points.length); points.push(node); }
else { childrenOfParent(node.id).forEach((child) => walk(child, depth + 1)); ... }
```

**`point` 分支不递归子节点**——只有 folder 会往下走。Python 的 `visit(node_id)` 对所有节点一律递归。于是挂在 point 下面的节点，TS 只能靠末尾的回收段按**数组序**捡起，Python 会把它**紧跟着父节点**插进去。

**什么输入下它会出错**（`timeNodes` 数组序如下）：

```
t0 (parentId=null)  tP (parentId="gone")  tQ (parentId="gone")  tC (parentId="tP")
```

| | 顺序 | tC 的 rank |
| --- | --- | --- |
| py `point_ranks` | `['t0','tP','tC','tQ']` | 2 |
| TS `buildTimeOrder` | `['t0','tP','tQ','tC']` | 3 |

`tC` 与 `tQ` 先后颠倒。故事顺序错一位，卡的 `existsFrom`/`existsUntil` 判定与快照的「哪一版在先」全部跟着错——正是「模型读到的先后就是错的」。

**新测试分辨不出这两条规则。** `test_orphan_time_point_is_retained_at_end` 用的树是 `[t0, t-orphan, t-child(parent=t-orphan)]`——`t-child` 在数组里紧跟 `t-orphan`，**数组序和递归序恰好给出同一个答案**，两边偶然一致。R13 变异把 Python 改成 TS 的真实规则（point 不递归）→ **138 全绿**。这条测试守得住「孤儿不丢」，守不住「孤儿排在哪」，而任务书这一条要的是后者。

可达性与上一轮相同：`timeline.py:116 _validate_parent` 禁止把节点挂在 point 之下，DB FK 禁止孤儿。所以这仍是**契约层**的不一致。但既然这一轮专门为「与 TS 一致」写了一条测试，它就该钉在真正分岔的那条边上——现在钉在了两边碰巧同意的地方。

---

## 4 · 段号寻址是否端到端对得上

**对不上。而且是对到了一个前端没有任何人调用的函数上。**

实现方对齐的是 `manuscript.ts:32`：

```ts
export function paragraphs(text: string): string[] {
  if (!text.trim()) return ["（这一章还没有正文。）"];
  return text.split(/\n\s*\n+/);
}
```

**这个函数在整个 `frontend/src` 里零个 importer。** 作者真正读到的那张稿纸 `PlainTextManuscript.tsx` 全程用另一个——`manuscriptParagraphRanges`，出现在 312 / 834 / 982 / 1052 / 1173 / 1412 六处，其中 1412 就是章节段落数。送给 agent 的段号来自 `ManuscriptSelection.paragraphIndex`（`PlainTextManuscript.tsx:24`，注释写明是「UTF-16 offsets in the current plain-text chapter」那一族），也是它算的。`ManuscriptParagraphRange` 这个类型本身就带 `index` 字段——**它才是编号权威**。

两者规则不同（`manuscript.ts:39-62`）：分隔符是 `/\n(?:[\t ]*\n)+/` 而非 `/\n\s*\n+/`；`if (match.index > from)` **跳过空段**；`text.length === 0` 返回 `[]` 而**没有占位串**。

实测（`backend/tests/conftest.py:39 paragraph_ranges` 就是它的镜像，注释写着 "Mirror of `manuscriptParagraphRanges`"）：

| 章节正文 | 前端（权威）段号 | `read_chapter` |
| --- | --- | --- |
| `"\n\n一\n\n二"`（开头一个空行） | 2 段 `['一','二']` | **3 段 `['','一','二']`** |
| `"一\n\n二\n\n"`（结尾一个空行） | 2 段 `['一','二']` | **3 段，末段空串** |
| `""`（空章节） | **0 段 `[]`** | **1 段 `['（这一章还没有正文。）']`** |
| `"\n \n"`（只有空白） | **0 段** | **1 段，占位串** |
| `"一\n\r\n二"`（CRLF 空行） | 1 段 | **2 段** |
| `"一\n\n二\n\n三"` | 3 段 | 3 段 ✅ |

**后果一 · 整章段号平移。** 章节正文开头有一个空行——最普通不过的输入——`读一章(cX, (0,1))` 返回 `['']`，而作者在稿纸上看到的第 0 段是「第一段」（实测：`total = 3`，前端是 2）。作者说「第 3 段」和模型读到的第 3 段不是同一段，而且没有任何返回字段能让模型察觉这件事。

**后果二 · 伪造正文。** 空章节 `c9`：

```
read_chapter(w,"c9","t3") → {'found': True, 'total': 1, 'paragraphs': ['（这一章还没有正文。）']}
search_text(w,"正文","t3") → hits 里出现 {'chapter_id':'c9', 'paragraph':'（这一章还没有正文。）'}
```

那句话是 UI 给人看的空状态文案，不是稿子里的字。工具把它当正文交给了模型，还算进了 `total`，`search_text` 会据此报出一条**指向不存在文字的引用**。上一轮的 `split("\n\n")` 至少返回 `[]`——这一处是本轮**新引入的退步**。R8 变异（去掉占位串）→ 138 全绿，没有任何守卫。

**该对齐的是 `manuscriptParagraphRanges`**，而 `conftest.py:39` 已经有一份正确的 Python 实现。按不变量一，它应当搬进 `backend/manuscript.py` 由工具面与测试共用，而不是在 `agent_tools` 里再写第三套。

---

## 5 · 上一轮六条守卫缺口逐条

| 缺口 | 状态 | 证据 |
| --- | --- | --- |
| P2 `read_setting_card` 泄露 `snapshots` 无守卫 | **已修** | 断言搬到了持卡的那个工具上（`assert "snapshots" not in relation`）。R1 变异 → 红 |
| P3 「此刻」只在 1/5 工具上被断言 | **已修** | 五个工具全部断言 `now_time_title`。R2 变异（四个同时去掉三个键）→ 5 failed |
| P9 `ended` 泄露正文无守卫 | **已修** | 新增 `test_setting_card_ended_does_not_leak_text`。R3 变异 → 红 |
| P4 初始层答 `null` | **实现已修，守卫没有** | 见下 |
| P5 越界静默成功 + 守卫可删 | **修了一半** | 见下 |
| P7 模糊命中静默取第一条 | **修了三分之二** | 见下 |
| （O3）`_beat_for_paragraph` / `chapter_ids` | **未修** | R11 / R12 变异均 138 全绿 |

### P4 · 实现修了，没人看着

`_now` 现在 `now_time_id is None → "初始"`，`未找到 → "未知时点"`，与 `model.ts:20 timeTitle` 同形。✅

但**没有任何用例传 `now_time_id=None`**。被断言的三个标题是「青绫抵司」「入司夜」「未知时点」，`None` 那一支没人看。R14 变异（把 `"初始"` 写成 `"未知时点"`）→ **138 全绿**。P4 的整个诉求就是「初始层不能答成空/未知」，而这件事现在恰好是唯一没被守住的分支。

**附带一处新问题（R2-P6）：`_now` 里的 `kind == "point"` 过滤没有守卫。** R6 变异删掉它 → 138 全绿。后果不是文案问题：`now_time_id` 传一个**文件夹 id**（如 golden 的 `sf3`）时，`point_rank` 对文件夹返回 `-inf`、投影按**初始**计算，而 `_now` 会答「此刻：<文件夹标题>」。**同一个返回里，投影按初始算、报出来的却是文件夹名**，两句话互相矛盾，模型没有任何办法察觉。`model.ts:20-27` 的 `timeTitle` 写死 `node.kind === "point"` 正是为此，`model.test.ts:915` 还专门测了不对未知 id 静默回退。

### P5 · `total` 和上界修了，下界没修

- `total: len(paragraphs)` 加了 ✅ 分页有终止信号了。
- `start >= len(paragraphs)` 加了，`(9,10)` 有用例 ✅
- **但 R4 变异（只保留 `start >= len`、删掉 `start < 0 or end < start`）→ 138 全绿** ❌。负数与倒序那半守卫仍然一条用例都没有，删掉不会红。
- `(0,0)` 仍返回 `{found: True, total: 1, paragraphs: []}`（实测）。空区间与「这里读不到」还是长得一模一样。

### P7 · 三个工具修了两个，而且拒绝的话说错了

- `read_setting_card` → `len(matches) == 1` 才返回 ✅
- `read_plan_node` → 精确 id / 精确 title + `len(matches) == 1` ✅
- **`read_material` 没改**：`agent_tools.py:153` 仍是 `next(...)`。子串匹配去掉了，但**同名仍然静默取第一条**。实测：复制一张「唐代巡夜职掌摘录」→ `read_material(w, "唐代巡夜职掌摘录", "t3")["id"]` 返回 `m1`，返回里没有任何字段说明还有第二张。`material` 表只有 `UNIQUE(position)`（`storage.py:104-105`），title 不唯一，可达。

**另一处（R2-P5）：`len(matches) != 1` 分支说的是假话。** 两个同名计划节点 → `read_plan_node` 返回 `{'found': False, 'message': '查不到：计划节点「沈砚入巡夜司」'}`（实测），而它们明明存在。硬约定②要的是「查不到就说查不到、不猜」——重名的正确答案是「有多个，这是它们的 id」，不是谎称不存在。模型收到「查不到」会去改写关键词或放弃，而不是去消歧。`plan_node` 表同样只有 `UNIQUE(line_id, parent_id, position)`（`storage.py:94-95`），title 不唯一，可达。

---

## 6 · 本轮新引入的「不能红的检查」——找到三处

### ① golden 的两个循环都能被空列表满足

```
V2  把 version_cases 清空  → 138 passed
V3  把 cases 清空          → 138 passed
```

**整份共享合同可以被清空，套件依然全绿。** 这是 `can-this-check-fail.md` 表格第 1 行的原样重现——「断言量化在一个空集合上，于是恒真」。

```python
def test_version_golden_cases() -> None:          # 新加的
    for case in GOLDEN["version_cases"]: ...      # 空列表 → 循环体一次都不执行
```

`test_every_projection_golden_case` 是上一轮就有的同一个毛病（我上轮没抓到，记在这里），而这一轮**又照着复制了一份**。两个循环各缺一行 `assert GOLDEN["cases"]` / `assert GOLDEN["version_cases"]`——尤其因为这份 JSON 的整个存在理由就是「两侧读同一份数据」，它被改空或被改坏时没有任何东西会响。

### ② 孤儿测试分辨不出遍历规则

R13 把 `_time_nodes` 换成 TS 的真实规则（`point` 不递归子节点）→ **138 全绿**。详见第 3 节：这条测试是为「与 `model.ts` 一致」而加的，却对两者唯一分岔的那条边不敏感，因为它选的样本树上两种规则给出同一个答案。

### ③ 关系 label 的正确实现与当前的错误实现不可区分

R7 我按 `model.ts:1441 relationLabel` 的真规则重写了 label——`directed` 决定 `→` 还是 `—`，断端用「已失效的概念」——→ **138 全绿**。

也就是说 `assert relation["title"] == "沈砚 →怀疑→ 程录事"` 这条**本轮新加的**断言，在正确实现和错误实现下给出同一个答案。原因是种子里两条关系的 `directed` 都是 `True`，`—` 那一支在任何 fixture 里都到不了。这条断言看起来正在守 P8，实际只守住了 P8 的一半。

---

## 本轮新问题

### R2-P1（严重）· 关系 label 忽略 `directed`，与前端权威不同名

`agent_tools.py:112` 硬写箭头：

```python
return f"{concepts.get(card.get('aId'), '未知')} →{card.get('type','')}→ {concepts.get(card.get('bId'), '未知')}"
```

`model.ts:1442`：

```ts
const arrow = relation.directed ? "→" : "—";
return `${conceptTitle(work, relation.aId)} ${arrow}${relation.type}${arrow} ${conceptTitle(work, relation.bId)}`;
```

**什么输入下它会出错**：把 `rel2` 的 `directed` 置 `False`（`relation.directed INTEGER NOT NULL CHECK(directed IN (0,1))`，作者在界面上就能切）。实测：

```
后端 read_setting_card("rel2","t5").title  → 沈砚 →隶属→ 巡夜司
前端 relationLabel                          → 沈砚 —隶属— 巡夜司
用前端那个名字去查                            → found: False
```

P8 修的正是「用作者读得到的名字要查得到这张卡」，这件事在无向关系上**原样复发**了。协调端的抽查 `read_setting_card(work,"rel2",None) → "沈砚 →隶属→ 巡夜司"` 之所以看着对，是因为种子里 `rel2` 恰好 `directed: True`——有向那一支是对的，无向那一支从没被走到过。

### R2-P2 · 断端关系的占位词与前端不同

Python 用 `'未知'`，`model.ts:1437 conceptTitle` 用 `"已失效的概念"`，且 `model.test.ts:900` 专门断言了它（`toContain("已失效的概念")`）。实测删掉 `k5` 后后端给出 `沈砚 →怀疑→ 未知`。DB 有 `a_id REFERENCES concept(id) ON DELETE CASCADE`，经 DB 不可达；与 R2-P1 是同一段代码，一起改。

### R2-P3（严重）· 空章节的 UI 占位串被当成正文交给模型

见第 4 节后果二。`read_chapter` 报 `total: 1` 且返回「（这一章还没有正文。）」；`search_text` 会在空章节上报出一条指向不存在文字的引用。这是本轮从 `paragraphs()` 抄来的行为，上一轮没有。R8 变异证明无守卫。

### R2-P4 · `read_material` 仍会静默返回近似项

见第 5 节 P7。三个工具修了两个。

### R2-P5 · 重名时报「查不到」是假话

见第 5 节 P7。`read_plan_node` / `read_setting_card` 的 `len(matches) != 1` 分支会对存在的东西说不存在。

### R2-P6 · `_now` 不检查 `kind`，文件夹 id 会得到与投影矛盾的「此刻」

见第 5 节 P4 附带。投影按初始算、返回里却报文件夹标题。

---

## 第二轮结论

`ruff` / `mypy`（31 files）/ `pytest`（138 passed）全绿。

**已修（四条，都有会红的守卫）**：P2 `snapshots` 泄露、P3 「此刻」只守 1/5、P9 `ended` 泄露、孤儿节点不再被丢弃。空集合审计通过——碰卡片的用例在 `concepts`/`relations` 为空时全部会红（V1，10 failed）。

**修了一半（三条）**：P5 加了 `total` 和上界，负数/倒序守卫仍可删；P7 三个工具修了两个，且拒绝的话说错了；P4 实现修了但 `None → 初始` 这一支没有守卫。

**没修（两条）**：P10 合同仍只有一侧断言（本轮无 frontend 改动）；O3 `_beat_for_paragraph` 与 `chapter_ids` 仍无守卫。

**新问题六条**，其中两条严重：R2-P1（无向关系 label 与前端不同名，P8 在这一支上原样复发）、R2-P3（空章节占位串被当成正文，`search_text` 会伪造引用）。

**第三处「不能红的检查」找到了，而且是三处**：golden 的两个循环都能被空列表满足（`can-this-check-fail.md` 第 1 行原样重现，且本轮新加的那个是照旧的复制）；孤儿测试对唯一分岔的遍历规则不敏感；关系 label 的正确实现与错误实现套件分辨不出。

三条本轮新加的、看起来在守新契约的断言（`version_cases` 循环、孤儿顺序、关系 label），**没有一条真正守住了它要守的那件事**。

---
---

# 第三轮复审 · `90dbef1`

被评审：`git diff 4e509ea..90dbef1`（`fix(backend): 对齐时间树与正文段落寻址语义`）
评审分支已 ff 到 `90dbef1`；本轮同样**未改动任何代码**，变异经 pytest 插件在运行时打补丁，`git status` 只有本报告所在的未跟踪目录。

验证：`ruff check backend` → `All checks passed!`；`mypy backend` → `no issues found in 31 source files`；`pytest backend/tests -q` → `139 passed`。

## 本轮台账

**回归组**（把上一轮修好的东西逐条打回去，确认真的会红）：

| # | 变异 | 结果 |
| --- | --- | --- |
| G1 | `_paragraphs` 恢复 UI 占位串 | **红** ✅ |
| G2 | `_paragraphs` 恢复 `/\n\s*\n+/` | **红** ✅ |
| G3 | 关系 label 恢复硬写 `→` | **红** ✅ |
| G4 | `None → "初始"` 写成「未知时点」 | **红** ✅ |
| G5 | `_time_nodes` 恢复对 point 递归 | **红** ✅ |
| G6 | `read_material` 恢复静默取第一条 | **红** ✅ |

六条全红。协调端验的四条都是真修好的，另加 G4 / G6 两条也真守住了。

**缺口组**：

| # | 变异 | 结果 | 条目 |
| --- | --- | --- | --- |
| N1 | 把 `version_cases` 两条 `expected` 全改成垃圾 | 绿 ❌ | 第 6 节 ① |
| N2 | 往 `cases` 塞一条错的（对照组） | **红** ✅ | — |
| N3 | 只丢真孤儿、保留 point 子节点 | 绿 ❌ | 第 1、6 节 ② |
| N4 | 删掉 `end < start` 一支 | 绿 ❌ | 第 3 节 |
| N5 | `已失效的概念` 改回「未知」 | 绿 ❌ | 第 6 节 ③ |
| N6 | `_beat_for_paragraph` 恒 `None` | 绿 ❌ | 三轮未修 |
| N7 | `search_text` 忽略 `chapter_ids` | 绿 ❌ | 三轮未修 |
| N8 | `_now` 去掉 `kind == "point"` | 绿 ❌ | 三轮未修 |

---

## 1 · 孤儿遍历是否与 TS 逐字一致

**遍历规则：一致，用差分 fuzz 验的。** 孤儿保留这件事：**行为对，但守卫没了。**

### 规则一致 ✅

按协调端指定的判别输入（`tP`/`tQ` 为孤儿）：

```
[t0(root), tP(parent="gone"), tQ(parent="gone"), tC(parent="tP")]
  py: ['t0','tP','tQ','tC']    TS: ['t0','tP','tQ','tC']   一致
```

单点不够，我把 `model.ts:58-89 buildTimeOrder` 逐行移植成 Python（含 `childrenOfParent` 的稳定按 position 排序、`walk` 对 `point` 不递归、回收段先 `filter` 后 `forEach`），对 `point_ranks` 做差分 fuzz：

```
4000 棵随机时间树（孤儿 / 2-环 / 自指父 / point 带子节点 / folder 混排，兄弟 position 唯一）
  → 0 处分岔
```

G5 变异（把 `visit` 改回对所有节点递归）→ **红**。新的样本树 `[t0, tP, tQ, tC(parent=tP)]` 确实能分辨两种规则，上一轮那棵分辨不出的问题已解决。

唯一剩下的形式差异：TS 的分支条件是 `if (node.kind === "point") {...} else {递归}`，Python 是 `if node.get("kind") == "folder": 递归`。对 `kind ∈ {point, folder}` 二者等价；只有 `kind` 缺失或是第三个值时 TS 会递归而 Python 不会。`time_node.kind TEXT NOT NULL CHECK(kind IN ('point','folder'))`（`storage.py:83`）挡死，不可达，记录备查。

### 但孤儿保留本身现在没有守卫 ❌

新测试的树是：

```python
{"id": "t0", "parentId": None,  ...},
{"id": "tP", "parentId": None,  ...},
{"id": "tQ", "parentId": None,  ...},
{"id": "tC", "parentId": "tP",  ...},
```

**四个节点里一个孤儿都没有**——`tC` 的父 `tP` 存在。测试名字叫 `test_orphan_time_point_is_retained_and_point_children_are_not_walked`，承诺了两件事，树只兑现了后一件。

N3 变异：回收段照旧捡 point 的子节点，但把 `parentId` 指向不存在节点的真孤儿重新丢掉 → **139 全绿**。

也就是说：第一轮 P1 那个「孤儿被丢弃」的缺陷现在可以原样退回去，套件不会响。上一轮的树有孤儿、分辨不出规则；这一轮的树能分辨规则、没有孤儿。**两轮各守住一半，合起来仍然缺一半。** 一棵树同时放一个真孤儿和一个 point 子节点就够了。

---

## 2 · 段落规则的其余分支

**逐条对完：八条对，一类分岔，根因一处，一行可修。**

权威是 `manuscript.ts:39 manuscriptParagraphRanges`（`backend/tests/conftest.py:39` 是它的镜像，我拿镜像当 oracle）。

| 输入 | 后端 | 前端 | |
| --- | --- | --- | --- |
| 行尾带空格的空行 `"一\n \n二"` | 2 | 2 | ✅ |
| 行尾带制表符的空行 `"一\n\t\n二"` | 2 | 2 | ✅ |
| `\r\n` 空行 `"一\r\n\r\n二"` | 1 | 1 | ✅ 两边都不把 CRLF 空行当分隔 |
| 末尾多个空行 `"一\n\n二\n\n\n"` | 2 | 2 | ✅ |
| 开头多个空行 `"\n\n\n一"` | 1 | 1 | ✅ |
| 中间三连空行 `"一\n\n\n\n二"` | 2 | 2 | ✅ |
| 中间空白段 `"一\n\n   \n\n二"` | 2 | 2 | ✅ |
| 开头空白段 `"  \n\n一"` | 2 | 2 | ✅ |
| 单个换行不分段 `"一\n二"` | 1 | 1 | ✅ |
| 空章节 `""` | 0 | 0 | ✅ |
| **只有一个 `\n`** | **0** | **1** | ❌ |
| **只有一个空格 `" "`** | **0** | **1** | ❌ |
| **纯空白 `"  \n  "`** | **0** | **1** | ❌ |
| **纯空白（制表符）`"\t"`** | **0** | **1** | ❌ |

### 问题 R3-P1 · `strip()` 比 TS 严一格

```python
def _paragraphs(text: str) -> list[str]:
    if not text.strip():        # ← manuscriptParagraphRanges 是 if (text.length === 0)
        return []
```

TS 只在**长度为 0** 时返回空；正文是空白但非空时，它照常走分隔符扫描，末尾 `if (from < text.length)` 会推出一段。Python 的 `strip()` 把「全是空白」也当成了空。

**fuzz 佐证**：60000 条随机正文（字符集 `一二三`＋空格＋制表符＋`\n`＋`\r`）——3010 处分岔，**含非空白字符的一条都没有**，全部落在这一类。把 `not text.strip()` 换成 `not text` 后重跑 → **0 处分岔**。一行的事。

**什么输入下它会出错**：作者新建一章、敲了一次回车就走了（正文 `"\n"`）。

```
前端稿纸：1 段，作者可以把光标停在第 0 段，ManuscriptSelection.paragraphIndex = 0
read_chapter(c9, None)        -> {'found': True, 'total': 0, 'paragraphs': []}
read_chapter(c9, None, (0,1)) -> {'found': False, 'message': '查不到：章节「c9」的段落区间'}
```

作者选中的那一段，工具答「查不到」。这不是空章节（那一条两边都是 0，已对齐），是「作者已经动过、但还没写字」的章节——新建章节之后最常见的状态。

---

## 3 · `read_chapter` 的四条守卫

**运行时四条全对，能红的只有三条。**

实测（2 段的章节）：

| 输入 | 结果 |
| --- | --- |
| 负数 `(-1, 1)` | `found: False` ✅ |
| 倒序 `(1, 0)` | `found: False` ✅ |
| 倒序 `(2, 1)` | `found: False` ✅ |
| 越界 `(9, 10)` | `found: False` ✅ |
| `start == end` `(0,0)` / `(1,1)` | `found: True, paragraphs: [], total: 2` |

**问题 R3-P2 · `end < start` 这一支被遮住，没有判别用例。**

N4 变异（守卫只留 `start < 0 or start >= len(paragraphs)`，删掉 `end < start`）→ **139 全绿**。

原因：测试用的倒序输入是 `(2, 1)`，而章节只有 2 段，`start >= len(paragraphs)`（`2 >= 2`）抢先接住了它。倒序这一支从来没有被单独走到。换成 `(1, 0)` 就能红——`start=1 < 2` 过了越界那关，只有 `end < start` 能拦。

负数 `(-1,1)` 是真守着的（删掉 `start < 0` 会让它变成 `paragraphs[-1:1] == []` 且 `found: True`，红）。越界 `(9,10)` 也真守着。

**`start == end` 没有约定，也没有断言。** `(0,0)` 返回 `{found: True, paragraphs: [], total: 2}`。半开区间下这是自洽的（要 0 段就给 0 段），但它和「这一段读不到」在返回里仍然长得一样。这一条不算错，只是三轮下来一直没人表态。

---

## 4 · `_now` 的 `None → 「初始」`

**已有断言，写错会红。** `test_agent_tools.py:74`：

```python
assert read_plan_node(work, "n1", None)["now_time_title"] == "初始"
```

G4 变异（把 `"初始"` 写成「未知时点」）→ **红** ✅。第二轮 P4 的守卫缺口已补上。

**但 R2-P6 未修**：`_now` 仍不检查 `kind == "point"`。N8 变异（去掉那个条件）→ **139 全绿**。当前行为是对的（实测传文件夹 `sf1` 得到 `now_time_title: "未知时点"`，与 `point_rank(sf1) = -inf` 按初始投影自洽，也与 `model.ts:20 timeTitle` 一致），但没有任何用例钉住它。删掉那个条件，工具就会答「此刻：入司之前」而投影按初始算——同一个返回里两句话互相矛盾，且不会有测试响。

---

## 5 · `read_material` 同名两条时的行为

**改成了 `len(matches) == 1`，「不猜」这一半守住了；「查不到就说查不到」那一半反而说错了话。**

G6 变异（还原成 `next(...)` 静默取第一条）→ **红** ✅，新断言 `read_material({两条同名}, "同名", "t1")["found"] is False` 有效。

实测三个工具在同名两条时的返回：

```
read_material   → {'found': False, 'message': '查不到：资料卡「唐代巡夜职掌摘录」'}
read_plan_node  → {'found': False, 'message': '查不到：计划节点「沈砚入巡夜司」'}
read_setting_card → {'found': False, 'message': '查不到：设定卡「北衙」'}
```

### 问题 R3-P3（＝第二轮 R2-P5，未修，且已扩散到三个工具）

协调端说「同名多条也属于不该猜的情形」——同意，**不该猜**。但硬约定②是两句话：**不猜近似项** ✅ 做到了；**查不到就说查不到** ❌ 这里说反了。两条都在，工具说的是「查不到」。

这不是措辞偏好。模型收到「查不到：资料卡「唐代巡夜职掌摘录」」的合理反应有三种——换关键词、告诉作者「没有这张资料卡」、自己编一段——**没有一种是「去消歧」**，因为返回里没有任何信息表明存在歧义。正确答案是把歧义交回去：`{found: false, ambiguous: true, message: "有 2 条同名，id 分别是 m1 / m-dup", candidates: [...]}`。返回 id 列表既不是「猜」，也不是「近似项」，它就是真相。

可达性：`material` 表只有 `UNIQUE(position)`（`storage.py:104-105`），`plan_node` 只有 `UNIQUE(line_id, parent_id, position)`（`:94-95`），`concept.title` 无约束（`:129-135`）。三处 title 都不唯一。

---

## 6 · 本轮新引入的「不能红的检查」——三处

### ① `version_cases` 的内容现在没有任何检查（本轮新引入，且比上一轮更糟）

上一轮我报的是「`test_version_golden_cases` 在空列表上恒真」。修法用错了方向——**加了长度断言，同时把循环删掉了**：

```python
def test_golden_contract_has_cases_for_both_projection_shapes() -> None:
    assert len(GOLDEN["cases"]) >= 19
    assert len(GOLDEN["version_cases"]) >= 2
# test_version_golden_cases 已删除
```

N1 变异（把 `version_cases` 两条 `expected` 全改成 `{"text":"垃圾","as_of":"t9"}`）→ **139 全绿**。
N2 对照（往 `cases` 里塞一条错的期望）→ **红**——`cases` 的循环还在，只有 `version_cases` 的被删了。

于是 `version_cases` 现在是：**长度受保护、内容无人过问**的一段数据。加上 TS 侧仍然 `grep -rn "projection-golden" frontend/` **0 命中**，它两边都没有读者。这比上一轮（Python 至少冗余地检查着）更糟。

「循环在空列表上恒真」的解药是**加长度断言并保留循环**，不是二选一。

### ② 孤儿保留没有守卫了（见第 1 节，N3 → 139 全绿）

### ③ `已失效的概念` 这个占位词没有守卫

N5 变异（把断端占位词改回「未知」）→ **139 全绿**。这一轮专门为对齐 `model.ts:1437 conceptTitle`（`?? "已失效的概念"`，`model.test.ts:900` 有正面断言）改的字面量，Python 这边没有任何用例走到断端分支。

不可达（`relation.a_id REFERENCES concept(id) ON DELETE CASCADE`，断端关系会被级联删掉），所以不是线上问题——但它与「无向箭头」是同一次修改里的两个字面量，箭头那半有 G3 守着，这半没有。

### 连带：三轮未变的三处

N6 `_beat_for_paragraph` 恒 `None` → 139 全绿；N7 `search_text` 忽略 `chapter_ids` → 139 全绿；N8 `_now` 去掉 `kind == "point"` → 139 全绿。这三处从第一轮报到现在，行为都是对的，都没有守卫。

---

## 第三轮结论

### 已修（六条，回归变异全部会红）

段落分隔规则对齐 `manuscriptParagraphRanges`（G2）、空章节不再伪造占位段（G1）、无向关系 label 用 `—`（G3）、`None → 「初始」`（G4）、遍历只对 folder 递归且新样本树能分辨规则（G5）、`read_material` 不再静默取同名第一条（G6）。

孤儿遍历经 4000 棵随机树差分 fuzz，与 `model.ts` 移植版 **0 分岔**；段落规则 14 个具名分支中 10 个对齐。

### 未修

| | 条目 | 性质 |
| --- | --- | --- |
| R3-P1 | `_paragraphs` 用 `not text.strip()`，纯空白章节前端 1 段、后端 0 段 | **行为**，可达（新建章节敲一次回车），一行可修 |
| R3-P3 | 三个工具把「有多个同名」说成「查不到」 | **行为**，可达（三处 title 均无 UNIQUE） |
| P10 | 黄金合同 TS 侧仍 0 命中，且 `version_cases` 的 Python 侧检查这一轮被删了 | **PRD 验收项**（「Python 与 TS 两侧各自断言」） |
| ① | `version_cases` 内容无检查 | 守卫 |
| ② | 孤儿保留无守卫 | 守卫 |
| ③ | `已失效的概念` 无守卫 | 守卫 |
| R3-P2 | `end < start` 被 `start >= len` 遮住，无判别用例 | 守卫 |
| — | `_beat_for_paragraph` / `chapter_ids` / `_now` 的 `kind` 过滤 | 守卫（三轮未变） |
| — | `start == end` 语义无约定无断言 | 待表态 |

### 收口判断：**不建议现在收口**

三轮下来语义已经很接近，剩下的多数是守卫而非行为。但有三条我认为应当在合回特性分支之前处理：

1. **R3-P1**——这是仍然存在的、作者能撞上的行为分歧，而且是一行（`not text.strip()` → `not text`，fuzz 验过改完 0 分岔）。
2. **R3-P3**——工具对模型说了一句假话，且三个工具一致地说。
3. **P10**——「共享黄金用例，Python 与 TS 两侧各自断言」是 PRD 白纸黑字的验收项，现在 TS 侧 0 命中，而 Python 侧的 `version_cases` 检查这一轮还被删掉了。这一条不修，`contracts/projection-golden.json` 就不是合同。

其余守卫缺口（①②③、R3-P2、三轮未变的三处）我建议记进任务的遗留清单、随波 2 的 loop 一起补——它们守的行为目前都是对的，不构成合回风险。

---
---

# 第四轮复审 · `c6b53ec`（收口轮）

被评审：`git diff 90dbef1..c6b53ec`（`fix(backend): 收口投影合同与工具歧义返回`）
评审分支已 ff 到 `c6b53ec`；**未改动任何代码**，变异经 pytest 插件运行时打补丁，`git status` 只有本报告所在的未跟踪目录。

验证：`ruff check backend` → `All checks passed!`；`mypy backend` → `no issues found in 31 source files`；`pytest backend/tests -q` → `141 passed`。

## 本轮台账

**回归组**（把这一轮修的三条 + 上一轮顺带的三条逐个打回去）：

| # | 变异 | 结果 |
| --- | --- | --- |
| H1 | `_paragraphs` 恢复 `not text.strip()` | **红** ✅ |
| H2 | `_ambiguous` 退回成 `_not_found`（同名说「查不到」） | **红（3 failed）** ✅ |
| H3 | 把 `version_cases` 两条 `expected` 改成垃圾 | **红** ✅ |
| H4 | 只丢真孤儿、保留 point 子节点 | **红** ✅ |
| H5 | 删掉 `end < start` 一支 | **红** ✅ |
| H6 | `已失效的概念` 改回「未知」 | **红** ✅ |

**六条全红。** 上一轮列的三条必修 + 三条顺带，全部到位。

**新缺口组**：

| # | 变异 | 结果 |
| --- | --- | --- |
| K1 | `_ambiguous` 返回 `found: True` | 绿 ❌ |
| K2 | `_ambiguous` 整段去掉 `_now`（无「此刻」） | 绿 ❌ |
| K5 | `_ambiguous` 塞进 `snapshots` | 绿 ❌ |
| K3 | `candidates` 只留 `id`（对照组） | **红** ✅ |
| K4 | 匹配顺序改成 title 优先 | 绿 ❌ |
| K6 | `_beat_for_paragraph` 恒 `None` | 绿 ❌ |
| K7 | `search_text` 忽略 `chapter_ids` | 绿 ❌ |
| K8 | `_now` 去掉 `kind == "point"` | 绿 ❌ |

---

## 1 · 上一轮点名的三条

### R3-P1 · 段落空判据 — **到位，fuzz 口径归零**

`if not text.strip()` → `if not text`，与 `manuscriptParagraphRanges` 的 `text.length === 0` 同一判据。

| | 上一轮 | 本轮 |
| --- | --- | --- |
| 14 个具名分支 | 10 对 4 分岔 | **14 全对** |
| 30000 条随机正文 | 3010 处分岔 | **0 处** |
| 60000 条（更长、含 `\r`） | 3010 处 | **0 处** |

`read_chapter({"text":"\n"}, (0,1))` → `found: True, paragraphs: ["\n"]`，与前端稿纸的 1 段一致。H1 变异（改回 `strip()`）→ 红，新断言 `whitespace["paragraphs"] == ["\n"]` 有效。

### R3-P3 · 同名歧义 — **到位，三个工具一致**

不再说假话。实测：

```json
{"now_time_id":"t3","now_time_title":"青绫抵司","此刻":"青绫抵司",
 "found":false,"ambiguous":true,
 "message":"有多条同名：资料卡「唐代巡夜职掌摘录」，请改用 id",
 "candidates":[{"id":"m1","title":"…","use_when":"…"},{"id":"dup",…}]}
```

三条硬约定②的两半现在都成立：**不猜近似项**（不返回其中一条）✅、**说得清**（歧义与不存在分开，且给出可继续的 id）✅。`candidates` 让模型能自己走完消歧那一步，而不是换关键词或编造。H2 变异（退回成 `_not_found`）→ 3 failed，三个工具各有一条守着。

匹配也从「id 或 title 一趟扫」改成了「先 id 再 title」两趟。这一步顺带修好了一个我没点名的东西：以前 id 命中和 title 命中会一起计数，两者同时命中就误报歧义；现在 id 优先。**不可达但已核**：id 全线是 ULID（`cards.py:57`、`plan.py:48`、`materials.py:11`、`manuscript.py:10` 各自 `_require_ulid`，`cards.py:60 _ensure_unique_id` 还跨表查重），title 撞上 26 位 Crockford base32 串这件事不用考虑。

### P10 · `version_cases` — **后端这一侧到位；TS 那一侧不是这条分支能做的**

`test_every_version_golden_case` 的遍历回来了，而且长度断言也留着（上一轮是二选一，这次是两者都有，正是「空列表恒真」的正确解药）。H3 变异（把两条 `expected` 全改成垃圾）→ 红。原来那两条直写的断言被 golden 驱动的循环取代，覆盖没有丢。

**但 PRD 那一条仍未完整**：「共享黄金用例 `contracts/projection-golden.json`，**Python 与 TS 两侧各自断言**」——`grep -rn "projection-golden" frontend/` 仍是 **0 命中**。

我上一轮把它列为必修，这一轮改判：**它不该拦住波 1 的后端合回**。理由是它要动 `frontend/`，而这条分支的文件边界是 `backend/` + `contracts/`；后端这一侧该做的（遍历、长度、期望值与 `model.test.ts` 一字不差）已经做完了。**这是一条路由事项，不是这条分支的缺陷**——建议作为波 2 的显式条目或单独派给前端线，见遗留清单第 11 条。

---

## 2 · 顺带那三条

| | 变异 | 结果 |
| --- | --- | --- |
| 真孤儿测试树 | H4 只丢真孤儿 | **红** ✅ |
| `(1,0)` 倒序 | H5 删掉 `end < start` | **红** ✅ |
| 占位词断言 | H6 `已失效的概念` 改回「未知」 | **红** ✅ |

孤儿测试树现在同时装着 `tC`（point 的子节点）和 `t-orphan`（父节点不存在），期望 `["t0","tP","tQ","tC","t-orphan"]`——**一棵树同时分辨两种规则**，正是上一轮缺的那一半。我用 `model.ts:58-89` 的 Python 移植复算这棵树，答案一致；4000 棵随机树差分 fuzz 复跑，仍是 **0 分岔**。

倒序输入从 `(2,1)` 换成了 `(1,0)`——`start=1 < len=2` 越过了越界那一关，只有 `end < start` 能拦住它，遮蔽解除。

---

## 3 · 本轮新引入的不能红的检查 —— 三处，全在同一个对象上

`_ambiguous` 是这一轮新增的**第六个返回形状**。它的三条硬约定，一条都没有被守住：

| | 变异 | 结果 | 违反的约定 |
| --- | --- | --- | --- |
| K1 | `_ambiguous` 返回 `found: True` | **141 全绿** | `found` 的语义 |
| K2 | `_ambiguous` 整段去掉 `_now` | **141 全绿** | ①「每个返回都带此刻，无例外」 |
| K5 | `_ambiguous` 塞进 `snapshots` | **141 全绿** | ③「返回结构里不出现原始 snapshots」 |

对照组 K3（把 `candidates` 砍成只剩 `id`）→ **红**——`test_material_returns_body_use_when_and_missing` 断言了完整的候选字典。所以新测试守住了 `candidates` 的内容，却没守住这个返回形状**作为一个返回**该满足的三件事。

K1 尤其值得点出来：模型读这个返回的第一层分支就在 `found` 上。`found: true` 而没有 `title` / `state` / `text`，下游取字段会静默取空，而不是走消歧那条路。当前实现是 `found: False`，正确——只是没人钉住。

**这是同一个模式第四次出现**：第一轮我报「①只守了 1/5 个工具」，第二轮修好了那五个；这一轮加了第六个返回形状，三条硬约定又一次没跟上。约定是按**返回形状**生效的，不是按工具——新增一种返回，就要重走一遍这三条。

其余三处（K6 `_beat_for_paragraph`、K7 `chapter_ids`、K8 `_now` 的 `kind` 过滤）四轮未变，行为都对、都没有守卫。

K4（把匹配顺序反过来成 title 优先）也是绿的：当前的 id 优先合理，但顺序本身没有被表达成任何检查。ULID 使两种顺序在真实数据上不可区分，所以这条只记不修。

---

## 4 · 全量返回形状扫描

为了让收口结论有据可依，我把五个工具**所有可达的返回形状**逐个跑了一遍，对着三条硬约定做深度检查（`snapshots` / `existsFrom` 递归查嵌套，不只查顶层键）：

| 返回形状 | ①此刻 | ②说得清 | ③无 snapshots |
| --- | :---: | :---: | :---: |
| 搜正文 · 命中 / 查不到 | ✓✓ | ✓✓ | ✓✓ |
| 读一章 · 命中 / 章节不存在 / 区间非法 | ✓✓✓ | ✓✓✓ | ✓✓✓ |
| 读设定卡 · active / not-yet / 查不到 / 同名多条 | ✓✓✓✓ | ✓✓✓✓ | ✓✓✓✓ |
| 读计划节点 · 命中 / 查不到 / 同名多条 | ✓✓✓ | ✓✓✓ | ✓✓✓ |
| 读资料卡 · 命中 / 查不到 / 同名多条 | ✓✓✓ | ✓✓✓ | ✓✓✓ |

**15 个可达返回形状，三条硬约定全部满足。** 加上两条 fuzz 各自归零（段落 0/60000、时间树 0/4000），我找不到剩余的行为分歧。

---

## 5 · 结论：**建议收口**

四轮下来，第一轮报的 10 条、第二轮 6 条、第三轮 3 条必修项，**行为层面全部关闭**，且每一条都有一个会红的变异钉着：

| 轮次 | 必修项 | 现状 |
| --- | --- | --- |
| 一 | 孤儿丢弃 / 关系卡名字 / 段落切法 / 合同单侧 / snapshots 泄露 / 此刻 1/5 / 越界静默 / ended 泄露 / 初始答 null / 模糊命中 | 全部关闭 |
| 二 | 无向 label / 空章节占位串 / read_material 静默 / 初始无守卫 / end<start / 孤儿无守卫 | 全部关闭 |
| 三 | 段落空判据 / 同名说假话 / version_cases 遍历 | 全部关闭 |

剩下的**全部是守卫缺口，没有一条是行为缺陷**——被它们守着的行为，我逐条实测都是对的。按我前三轮一贯的分档（行为问题拦合回、守卫缺口进遗留清单），这一格可以收口。

唯一需要协调端另行安排的是 P10 的 TS 半边：它不是这条分支的缺陷，是一条跨线路由事项。

---

## 6 · 遗留清单（可原样带进波 2 任务书）

按优先级排；前三条是同一次改动就能一起做的。

1. **`_ambiguous` 的 `found: False` 没有断言**——改成 `True` 全绿（K1）。模型的第一层分支就在 `found` 上，这个字段最该被钉住。
2. **`_ambiguous` 的「此刻」没有断言**——整段去掉 `_now` 全绿（K2）。硬约定①在第六个返回形状上失守，加一条断言即可。
3. **`_ambiguous` 的「无 snapshots」没有断言**——塞进 `snapshots` 全绿（K5）。硬约定③同上；断言要递归查嵌套，`candidates` 是个列表。
4. **加一条「每个返回形状都过三条硬约定」的参数化用例**——把上面三条连同现有五个工具一起罩住，新增返回形状时自动生效，不必每次手工补。第 4 节那张 15 行的表就是它的形状。
5. **`_beat_for_paragraph` 零覆盖**——恒返回 `None` 全绿（K6，四轮未变）。`text.find` 的偏移与半开区间重叠判定 15 行逻辑没有任何检查。
6. **`chapter_ids` 过滤零覆盖**——完全忽略这个参数全绿（K7，四轮未变）。
7. **`_now` 的 `kind == "point"` 过滤没有守卫**——去掉全绿（K8，四轮未变）。行为是对的（传文件夹 id 得到「未知时点」，与 `point_rank = -inf` 按初始投影自洽），只是没人钉住。
8. **匹配顺序（id 优先于 title）没有守卫**——反过来全绿（K4）。ULID 使其在真实数据上不可达，只记不修。
9. **`len(GOLDEN["cases"]) >= 19` 是个魔数**——实际 20 条，删一条仍绿。改成等于实际条数，或改成对 `name` 的显式清单。
10. **`start == end` 四轮没有表态**——`read_chapter(..., (0,0))` 返回 `{found: True, paragraphs: [], total: n}`。半开区间下自洽，但它和「这一段读不到」在返回里仍然长得一样。需要一次约定 + 一条断言，随便哪一种都行，别再悬着。
11. **黄金合同的 TS 半边**（＝P10 剩余部分）——`grep -rn "projection-golden" frontend/` 0 命中；PRD 要求「Python 与 TS 两侧各自断言」。要动 `frontend/`，不在本分支边界内，建议单独派给前端线或列为波 2 的显式条目。
12. **计划节点的 `candidates` 里没有「尚未在正文中发生的安排」标注**——只有 `id` / `title` / `time_point_id`。模型拿到的是「当众揭穿 · t5」这样的条目，读起来像既成事实。判断题：模型是自己敲了这个标题才走到这里的，所以不算新信息；但 `08-14` PRD:255 说的是「不与已成立的事实混排」。低优先，做不做请协调端定。
13. **上下文体量无上限**——`read_chapter` 不传区间＝整章，`search_text` 的 `hits` 无上限（关键词「的」会把全书装进返回）。PRD 没有要求，但 loop 挂上去之后这是最直接的撑爆路径，建议随波 2 一起加个默认上限 + `truncated` 标记。
