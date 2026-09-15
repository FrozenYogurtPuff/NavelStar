# B8-2 · 「过程」每一步底下那一行描述：每个读工具存下来的结果长什么样

作者 2026-09-15 第 2 条：「展开本轮明细部分删除，对应读取的描述……合并到现在的过程的对应步骤中。现在过程很多读取只有一行，下面可以再开一行开始写对应的描述。过长的描述参考想了想，一样可以折叠和展开（默认折叠）。」

## 结果从哪来

- 后端每个读工具回一个 JSON 对象（`backend/agent_tools.py`）；存进 `collab.sqlite3` 的也是这个对象（副本上抽样核过：`read_chapter`、`read_context_list`、`read_plan_node`、`read_setting_card`、`read_timeline` 都是 `dict`）。
- 前端 `rounds.ts` 的 `renderToolValue` 把它 `JSON.stringify(…, null, 2)` 成字符串放进 `ToolTrace.result`；描述那一层把它 `JSON.parse` 回来按字段挑。
- 几乎每个结果都带 `now`（此刻）和 `view`（合并视图的记账）：描述里不印。
- `propose_*` 的结果是「已记入清单第 N 条」+ 条目：**不写描述**，那张卡就在「回复」里。

## 每个读工具

| 工具 | 找到时的字段（节选） | 描述写什么 |
| --- | --- | --- |
| `read_chapter` | `chapter_id`、`chapter_title`、`time`、`paragraph_range`、`total`、`paragraphs[]`、`beats`、`truncated`、`referenced_by_plan_nodes…` | 第一行「`chapter_id` · `chapter_title`」（作者给的例子「c1 · 第一章 入司」就是这一行），下面每段一行；`truncated` 时末尾「……（全章共 N 段）」 |
| `search_text` | `keyword`、`hits[]`（`chapter_id`、`chapter_title`、`time`、`beat`、`paragraph`）、`truncated` | 每个命中一行「章名：那一段」；`truncated` 时末尾「……还有更多命中」 |
| `read_setting_card` | `id`、`kind`、`title`、`state`、`exists_from` / `exists_until`、`written_at`、`text`、`versions[]`、`message`（此刻尚未出现 / 已经结束）、概念卡带 `relations[]` | 标题；有 `message` 就一行；`text`（此刻那一版的正文）；有关系时「关系：甲、乙」 |
| `read_card_versions` | `kind`、`id`、`title`、`versions[]`（`at`、`projection`） | 标题；每个版本一行「时刻：那一版的正文（或状态）」 |
| `read_plan_node` | `id`、`title`、`body`、`time_point_id`、`story_line`、`parent`、`children[]`、`children_total`、`text_refs`、`message` | 标题；`body`；有子节点时「子节点 N 个」；有 `message` 就一行 |
| `read_material` | `id`、`title`、`body`、`use_when`、`time_behavior` | 标题；「用在：…」；`body` |
| `read_timeline` | `timeline[]`（`id`、`kind`、`title`、`parent_id`、`time`……） | 「此刻：…」一行，下面每个节点一行（文件夹写成「〔标题〕」） |
| `read_context_list` | `focus`、`sections[]`（`title`、`entries[]`） | 每个有条目的分组一行「分组标题：条目、条目」 |

## 没找到 / 同名

- `found: false` 一律带 `message`（`_not_found`：「查不到：……」；`_ambiguous`：「有多条同名：……，请改用 id」；`read_card_versions` 自己的「设定卡「…」不存在或不唯一」）。描述就写这一句；带 `candidates[]` 时再一行「候选：甲、乙……」（最多 8 个）。
- 步骤那一行的「· 没找到」照旧（`missed`），描述说的是没找到的原因。

## 兜底

- 结果不是 JSON：原样（去掉首尾空白）。
- 认不出的工具、或认得的工具但一个字段都挑不出来：认不出的工具退回缩进后的原文——**不藏**；认得的工具挑不出东西就不写描述（不印一个空壳）。
- 描述超过 5 行由「想了想」那个折叠件截住、默认收着；收起回到那一步的开头（D59）。

## 本轮上下文清单

- 不是工具调用：`round.contextText`（`renderContextList` 的原文，按分组以空行隔开，一条可能占好几行）。
- 成为「过程」第 1 步「带上了这一轮的材料」，描述就是清单原文。~~「带上了 N 项材料」~~：原文里一条可能占几行，数不准，不印一个猜的数。
