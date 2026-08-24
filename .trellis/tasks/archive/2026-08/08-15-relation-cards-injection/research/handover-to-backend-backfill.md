# 给 `backend-backfill` 解冲突用：这条线在共同文件里改了什么、什么不能被合掉

`relation-cards-injection` 已快进合入 `main`（`c5e98d0` → `d0805b1`）。两条线从同一点分出，
下面 6 个源文件两边都改过，共 **+1716 / −240**：

| 文件 | 本线改动量 |
| --- | --- |
| `variants/VariantAWrite.tsx` | +768 |
| `variants/VariantA.tsx` | +420 |
| `session.tsx` | +376 |
| `model.ts` | +199 |
| `pickers.ts` | +154 |
| `types.ts` | +39 |

这份文档**不重述功能**（那在 `prd.md` / `design.md` 里）。它只列**合并时必须活下来的不变式**——
每一条都有测试守着，但测试报错未必指向原因，所以把原因写在这里。

---

## `session.tsx`

**① 「此刻」是推导值，只读。**由创作光标经 `currentStoryTime()` 推出，`nowTimeId` 暴露结果。
**任何地方都不写它。**若某次合并让某个页面能反写它，创作页送给模型的内容就会被「去世界观页看一眼」污染——
这正是整个特性要防的事。

**② 各页的查看时间是三态，不是「拷一份此刻」。**

```
undefined  跟随此刻
null       初始（早于全部时刻）
string     指定的那一刻
```

`undefined` 与 `null` **必须分开**。用「mount 时拷一份此刻」代替 `undefined` 看起来等价，实际上光标一动就陈旧，
顶栏会开始报一个别处都不认的「此刻」。「回到此刻」是**丢掉 override**，不是钉住今天这个值。

**③ `contextOverrides` 是稀疏覆盖，不是整份清单。**清单每次渲染都由 `buildContextList()` 重算，
session 只存作者的**偏离**（`override[id] ?? 默认值`）。**不要改成存组装好的清单**——两种做法在光标不动时
表现完全一样，只有光标移动时才分叉，而那正是唯一要紧的时刻。存了整份，作者往后写时清单会停在旧世界。

**④ 每个列表状态都配一个 ref，setter 同时写两处。**`conceptsRef` / `concepts`、`nodesRef` / `nodes` ……
一次 tick 里连着做两次更新时（例如删概念同时删它的关系）读的是 ref。合并时若丢了某个 ref 的写入，
症状是「偶尔丢一次更新」，很难查。

**⑤ `planWork` 的 `useMemo` 依赖数组要带上新加的集合。**漏了不会报错，只会让时序图与时间轴悄悄用陈旧数据。

**⑥ `insertTimeNodeAfter` 已删。**新的时间点创建走 `insertTimeNode(kind, parentId, position)`。
若 bb 那边还有调用，改用后者。

---

## `model.ts`

**① 投影只有一份。**`project(work, card, timeId)` 是唯一判定 `not-yet` / `ended` / `active` 的地方。
`projectCard(work, cardId, atTimeId)` 是「查找 + 转调 `project`」，**不是第二套实现**；
`versionAt()` 是同一趟走法但忽略存在区间，编辑器用它，这样把区间设错一次不会把卡锁死。

合并时若出现第二处三态判定，两个答案会各自看起来都对，然后慢慢分叉——而「作者看到的」与「模型收到的」
必须是同一个世界，是这个任务存在的理由。

**② `not-yet` / `ended` 刻意不带 `text`。**agent 查一个还没出场的人，应该得到「还没出场」，
不是他将来的样子。别为了「统一返回形状」给它们补上文本。

**③ 三个时点查询彼此独立。**`cardsChangingAt` / `cardsAppearingAt` / `cardsEndingAt` 共用私有的
`tensedCards` + `cardsAt`，但**各自独立过滤**——没有哪一个是靠减去另外两个算出来的。
一张卡可能同时命中两组（fixture 里 `rel1` 在 `t3` 就是），去重在**组件层**做，不在模型层。

---

## `types.ts`

`Tensed`（`description` / `snapshots` / `existsFrom` / `existsUntil`）**被 `Concept` 与 `Relation` 共用**。
这是产品承诺「作者学一次即会用两种卡」的结构保证，不是巧合。若后端 DTO 让两者分叉，
前端就得写两套时态逻辑，那句承诺随即失效。

`ContextItem` / `work.context` 是旧原型清单，**已无任何界面读它**，留着只是因为清掉要动 `model.ts` 的
`contextTone` 与 `fixture.ts` 的 `kindLabel`。bb 若正好在动那两处，顺手清掉是好事。

---

## `pickers.ts` / `variants/TreePicker.tsx`

**① `TreePicker` 的 props 是联合类型**：单选 `selectedId` / `onPick`，多选 `selectedIds` / `onToggle`。
**混传编译不过**，这是故意的。它现在有五处调用方（章节、时间点、概念、计划节点、多选时点），
不要为了「统一」把单选改成「长度为 1 的多选」——那会让四处调用方同时要改。

**② `defaultMoments(work, card, nowId)` 是纯函数**，返回 `{ selected, changingNow }`。
`changingNow` 是「这张卡此刻正好有快照」的判定，界面与手动加入弹窗的预填都读它。

**③ 折叠会清空正在编辑的草稿，且是「折任何东西都清」。**折叠**上方**的文件夹会重排缝隙下标，
不清就会把作者瞄好的位置悄悄挪到隔壁；折下方不重排，但两种都清是有意的取舍——
多清一次是重打一个名字，少清一次是把一个时刻归到作者从没指过的位置。

---

## `variants/VariantA.tsx`

- 抬头（标题 + 类型）与存在区间**在 `TensedEditor` 一侧合成一行**，调用方只传 `heading`。
  若合并后抬头布局要改，改 `TensedEditor`，不要把布局责任推回调用方。
- 「删除条目」在顶栏、`worldPane === "setting"` 时才渲染（资料页没有条目开着）。
  概念的确认框说连带失效的关系数（走 `confirmDeleteConcept()`，与列表五处调用点共用一份），关系的不说。
- 顶栏 `NowStrip` 的「⟳ 回到当前时刻」是**世界观页与时间轴页共用一个按钮**；版本轴里那个是
  「⟳ 当前时刻」（不带「回到」），两者不是同一个东西。

---

## `variants/VariantAWrite.tsx`

右栏「正在参考」整栏是本线重写的（+768）。核心是上面 session ③ 那条：**清单不存，每次由
`buildContextList()` 重算，只存稀疏覆盖。**

另一条红线：**送出措辞只有 `contextList.ts` 一处实现。**顺序词（「先前（X）…… 此刻（Y）……」）、
`◷` badge、分组抬头，全部经 `buildCardEntry` / `renderContextList` 产生。界面可以决定**一条取哪几刻**，
但不可以自己拼**怎么措辞**。两份会分叉的措辞，正是这个任务要解决的问题的翻版。

---

## 有疑问找谁

本 worktree（`relation-cards-injection`）与台账 `research/dispatch-log.md` 暂不归档，是权威解释来源。
更细的设计理由在 `design.md`（尤其第 0、1、1.9 节）与 `.trellis/spec/frontend/`
（`state-management.md` 两条状态规则、`quality-guidelines.md` 两条禁令）。
