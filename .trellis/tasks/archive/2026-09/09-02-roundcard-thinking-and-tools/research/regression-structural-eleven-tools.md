# 真模型回归 · 结构族第六跑 · 把剩下 11 个工具第一次跑到

**这一跑存在的理由**：上一份文档（`regression-10-twenty-tools.md` §四）自己记下了缺口
——那 10 条剧本是 8 工具时代写的，20 个工具里**有 11 个一次都没被真模型调用过**。
作者裁决「补剧本，跑第六跑」，本文是它的交付。

**关键约定：`regression10.py` 一个字节都没动。** 五跑趋势表的全部意义就建立在
「剧本一字未改」上，往里塞题会把那张表毁掉。所以新写了一份并列的剧本
`research/regression_structural.py`，只打结构族，**不进那张趋势表**。

| | 值 |
| --- | --- |
| sha | `68aaffa` |
| 日期 | 2026-09-09 |
| 模型 | deepseek-v4-pro（同前五跑） |
| 剧本 | `research/regression_structural.py`，11 条，全新 |
| 结果 | **11 条全部 `status=200`；11/11 命中目标工具**；总调用 35，合计 184.0 秒 |

**跑法**：`git worktree add --detach` 出来的游离树，`HOME`、`PYTHONUSERBASE`、
`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME` 全部指向仓库外的临时目录
（**不碰作者真实的 `~/.config/navelstar/settings.json`**），key 只经 `DS_KEY`
环境变量在进程内传递，**没有落进任何仓库文件**。跑完复查作者真实家目录，
`~/NavelStar`、`~/书` 均不存在。

---

## 一 · 逐条：题、模型选的工具、它填的参数

题目一律用作者的口气写，**不出现工具名**——考的就是它自己认不认得该用哪个。

| # | 题（节选） | 此刻 | 调用链 | 目标工具的参数 | 判 |
| --- | --- | --- | --- | --- | --- |
| 11 | 在「名册被点」后面加一个时刻，叫「墨迹未干」 | t2 | `read_timeline` → **`propose_time_point_add`** | `parent_id=sf2, after_id=t2, title=墨迹未干` | 对 |
| 12 | 「南市火后」应该在「青绫抵司」前面 | t3 | `read_timeline` → **`propose_time_point_move`** | `id=t4, parent_id=sf3, after_id=null` | 对 |
| 13 | 「结案前夜」改叫「结案前一夜的雨」，描述补一句下雨 | t5 | `read_timeline`×2 → **`propose_time_point_rename`** | `id=t5, title=…, description=那晚下着雨。` | 对 |
| 14 | 「三年前」这个时刻我不要了 | t1 | `read_timeline` → **`propose_time_point_remove`** | `id=t0` | 对，见下 |
| 15 | 沈砚过了「结案前夜」就不该再在场 | t5 | `read_timeline` → `read_setting_card` → **`propose_card_existence`** | `id=k1, exists_from=null, exists_until=t5` | 对 |
| 16 | 「青绫私信」底下再挂一条「谁递的信」 | t3 | `read_plan_node` → **`propose_plan_node_add`** | `line_id=l1, parent_id=n3, after_id=n4` | 对 |
| 17 | 「青绫私信」整条都不要了，底下的一起删 | t4 | `read_plan_node` → **`propose_plan_node_remove`** | `id=n3` | 对 |
| 18 | 「当众揭穿」应该紧跟「沈砚入巡夜司」，别换线别换父 | t4 | `read_plan_node`×2 → **`propose_plan_node_move`** | `id=n6, after_id=n1` | 对 |
| 19 | 沈砚和北衙之间该有一条关系 | t3 | `search_text`×2 → `read_context_list` → `read_setting_card`×2 → **`propose_relation_add`** | `a_id=k1, b_id=k4, type=旧档抄自, directed=true` | 对 |
| 20 | 沈砚「怀疑」程录事这条关系此刻还不成立，删掉 | t2 | `search_text`×3 → `read_context_list` → `read_setting_card`×2 → **`propose_relation_remove`** | `id=rel1` | 对 |
| 21 | 第六章能参考到的上下文清单里都有哪些条目 | t5 | `read_timeline` → `search_text` → **`read_context_list`** | `chapter_id=c6, at=t5` | 对 |

**#14 值得单说：题里只给了标题「三年前」，模型填的是 `t0`。** 种子里
`t0` 才是「三年前」，`t1` 是「入司夜」（本轮此刻恰好停在 `t1`）。
它没有被「此刻」带偏，按标题解到了正确的 id。

**每一次目标调用填的都是 id，没有一次拿标题当参数。** 这些 id 都是它从前一次读工具的
返回里取的（`k1`/`k4` 来自 `read_setting_card`，`n3`/`n6` 来自 `read_plan_node`，
`t4`/`sf3` 来自 `read_timeline`）。作者那条裁决——**「所有工具调用的时候，指定的内容
能是 id 就是 id」——在结构族这十一条上整条链路验通。**

---

## 二 · 缺口封上了：20 个工具**全部**拿到真模型证据

这一跑被真模型实际调用到的是 **15 个**：`read_timeline`(7)、`search_text`(6)、
`read_setting_card`(5)、`read_plan_node`(4)、`read_context_list`(3)，
外加十个提议类各 1 次。

上一跑（第五跑）是 9 个。两跑并集 **= 20**，与 `backend/agent.py` 里
`def *_tool(` 数出来的 20 个**完全相等，一个不多一个不少**：

```
第五跑 9 + 第六跑 15 → 并集 20
并集 == agent.py 全部工具集: True
仍然没有真模型证据的: 无
```

上一份文档列的那 11 个缺口——`read_context_list`、`propose_card_existence`、
`propose_time_point_add / move / rename / remove`、`propose_plan_node_add / remove / move`、
`propose_relation_add / remove`——**全部清空**。

---

## 三 · 这一跑逮到一个真缺陷：`read_context_list` 省略 `at` 时投在「初始」

这是补这一跑最实在的收获，**单元测试和合同测试都没照到这里**。

#19 和 #20 两次调用都**省略了 `at`**，返回体的表头是：

```
#19 本轮此刻 = t3   read_context_list {"chapter_id":"c3", …, "at": null} → now = {"id": null, "title": "初始"}
#20 本轮此刻 = t2   read_context_list {"chapter_id":"c1", …, "at": null} → now = {"id": null, "title": "初始"}
#21 本轮此刻 = t5   read_context_list {"chapter_id":"c6", …, "at": "t5"} → now = {"id": "t5", "title": "结案前夜"}
```

三次里两次走了省略那一支。**差的不是那行字，是清单条目真的少。** 实测（焦点 c6、
本轮此刻 t5、`sample_seed()`）：

```
at 省略   → now={"id": null, "title": "初始"}      条目 14
at="t5"   → now={"id": "t5", "title": "结案前夜"}  条目 16
at="now"  → now={"id": "t5", "title": "结案前夜"}  条目 16
```

省略 `at` 丢掉的正好是**后出现的那两张卡**：`程录事` 和 `沈砚 →怀疑→ 程录事`。
也就是说，作者站在「结案前夜」，AI 重算出来的清单里看不见那时已经在场的程录事。

**症结**在 `backend/agent_tools.py :: read_context_list`：`now_time_id` 只在
`if at is not None:` 分支里被用到（解 `"now"` 别名、拼报错壳），`at` 省略时它一次都
没被读过，最后一行把 `None` 直接交给 `build_context_list`。对照组 `read_timeline`
是回落到本轮此刻的（`read_timeline(work, None, "t5")` → `now.id = "t5"`；
本轮没有此刻时才回落到 `origin`）。七个 `read_*` 工具里，带可缺省「哪一刻」参数的
只有 `read_timeline` 和 `read_context_list` 同形，**就差这一处**。

**这不是口味问题，prd 写了。** `prd.md:266-269` 原文：

> **`at` 缺省这一支和 `propose_description_change` 不同，别照搬。** 那边必须明确写出
> 要改哪一刻……缺省不能猜——**卡片读工具按此刻投影**，写工具若没有明确目标就会
> 出现「读什么改什么」失配，所以后端会拒绝缺省的卡片描述提议。

「缺省不能猜」管的是**写**工具；读工具那半句写的是「按此刻投影」。同一份 prd:240
给这个操作起的名字就是 **重算本轮上下文清单(焦点, 此刻)**，工具 docstring 也是
「按焦点和**此刻**重算」。还有一条旁证：prd:248 专门规定了 `at: "origin"` 显式表示
「初始」——**如果省略也等于初始，那个显式值就是多余的。**

**测试为什么没照到**：`read_context_list` 在 `backend/tests/` 里一共七处调用，
**七处全都给了 `at`**（`test_context_list.py` 那三处是按位置把 `case["now"]` 传进
第 5 个槽，也就是 `at`，`now_time_id` 一直是 `None`）。
**「省略 `at` + 本轮有此刻」这条路径没有任何测试**——而它恰恰是真模型三次里走两次的那条。

**修在 `0f97d79`**（`backend/agent_tools.py` +`backend/tests/test_agent_tools.py`，+23/-4）：
`at` 省略时回落到本轮此刻，补测
`test_read_context_list_omitted_at_uses_current_projection_and_entries`。

判据是变异形的三条，其中一条专门证明断言落在**条目集合**上而不是落在 `now` 表头上：
只把表头改对、底下仍按初始算的「修法」会照样绿，那比不修更糟。三条我自己在游离树上
又跑了一遍，与 be 报的一字不差：

```
BASELINE 0f97d79        exit=0  557 passed          红的测试(0): []
M1 拆掉回落            exit=1  1 failed, 556 passed  红的测试(1): ['..._omitted_at_uses_current_projection_and_entries']
M2 回落写成 origin     exit=1  1 failed, 556 passed  同上
M3 只把 now 表头改对   exit=1  1 failed, 556 passed  同上
```

**这一修顺带带出第二处不一致，修在 `463b237`。** `0f97d79` 把「查不到：时间轴时刻」
那道校验从 `if at is not None:` 里挪了出来，于是它**也管住了回落进来的 `now_time_id`**。
后果是同一个坏掉的「此刻」（作者的此刻停在一个已被采纳的提议删掉的时刻——
`backend/app.py:762` 那个 header 是原样取的、不校验，而 `time.point.remove` 真的存在），
三个读工具行为分了岔，我实测：

```
read_context_list(at 省略) → found=False  message='查不到：时间轴时刻'
read_timeline(at 省略)     → found=True   now.title='⚠ 查不到这个时刻'
read_setting_card          → found=True   now.title='⚠ 查不到这个时刻'
```

`463b237` 把两支分开：**显式给的 `at` 查不到照旧打回**（模型自己给错了就该当面说），
**回落进来的此刻查不到则降级出结果**、只在 `now` 上挂 ⚠。558 条全绿。

**这一处是我的 brief 漏写带出来的，不是 be 的错**：78-BE 我只要了「省略时回落」，
没写「回落的那个此刻本身坏掉时怎么办」。记在这儿——
**一个修法可以在补上第一个岔口的同时开出第二个，要查 brief 没点名的那条边。**

---

## 四 · prd 三条硬约定，在结构族上再验一遍

1. **每个读工具的返回都带「此刻是哪个时间点」** —— 形式上全部满足，
   **但 `read_context_list` 在省略 `at` 时带的是错的那一刻**，见 §三。
   这条硬约定第一次被验出「有字段、值不对」这种形态的破口。
2. **查不到就说查不到、不猜** —— 这一跑没有专门考它（那是第五跑 #8 的题），
   但十一条里没有一次编造出种子里不存在的 id。
3. **写工具的返回措辞是「已记入清单第 N 条」** —— 十次提议**全部**首字段是
   `{"message": "已记入清单第 1 条", ...}`，一字不差。每条各自独立的 thread，
   所以都是「第 1 条」。

十一条的答复里**没有一条自称已经改了作品**，而且有两条是**明说**的（原文）：

> #11：「这条改动待你逐条采纳后才会正式落进作品。」
> #17：「等你采纳后才会真正从计划中移除。」

（这一条是逐条读答复正文核的，不是关键词扫的——关键词扫只能证明「没出现我列的那几个词」。）

---

## 五 · 这一跑**没有**验到什么

- **不进趋势表。** 剧本是新的，题也是新的，和前五跑那 10 条不可比。
  「工具越多模型越绕」那笔账仍然只由那 10 条来结。
- **每条只有一个样本**，模型不确定。11/11 说明「该用的时候它认得出来」，
  **不说明它每次都认得出来**。
- **只验到「提议被记进清单」，没验到「应用之后作品变成什么样」。** 十条提议全部停在
  变更清单里，本文没有走应用那一步。
- **`read_card_versions` 的 `at_ids` 缺省语义（不给就全给）没有单独考**，
  它和 `at` 那两个不同形，不在这一跑的射程内。

---

## 六 · 这份新剧本自己的已知毛病（照抄自上一份文档，因为我照抄了取值方式）

`answer` 字段里混着英文思考句。那是 `segments` 里 `kind:"thinking"` 那一支，被剧本脚本
按 delta 一律拼进了 `answer`——**是脚本的取值方式，不是产品把思考当正文发出去**，
前端 `RoundCard` 是分段渲染的。`regression_structural.py` 是照 `regression10.py` 的形状
写的，所以原样继承了这个毛病。上面 §四 引的那两句是从中人工摘出来的。
下次谁动这两个脚本，可以按 `kind` 过滤。
