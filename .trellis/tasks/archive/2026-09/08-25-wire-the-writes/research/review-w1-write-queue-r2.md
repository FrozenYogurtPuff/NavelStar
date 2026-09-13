**需返修**

# 波 1 复审：F1 / F2 的返修

评审提交：`d6bf956`（当前 `HEAD`）
上一轮：`git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/review-w1-write-queue.md`
评审依据：`design.md` 4.1 / 4.2、`.trellis/spec/guides/can-this-check-fail.md`

## 结论

**第一轮的 F1、F2 都真的修好了，两条都不是「加了一批检查」了事**——四条反向变异各自
把对应那条打红，测试本身也扛住了独立的证伪探针（包括「滚错地方」和「反向写死」两种
方向）。`npm run verify` 全绿，644 条，`materials.test.tsx` 仍是 0 行 diff。

**但 F2 的修法带进了一个新缺口（F3）**：横条被作者按「知道了」收起之后，顶栏那颗红点
**仍然是按钮、仍然挂着 `aria-label="未保存——去看是哪一笔没存住"`，点下去什么都不会
发生**。这正是这次提交自己写下的规矩——「没有可去的地方还做成按钮，只是个骗人的可点
外观」——被自己违反的那一格。已实测复现（见 F3）。修法是一行条件的事，所以判「需返修」
而不是打回重做。

本轮只读不写：所有变异均在 `frontend/` 内临时施加、逐条跑完即 `git checkout --` 还原，
末了 `git diff d6bf956` 为空、`git status` 干净，并在还原后的树上重跑了完整 `verify`。

---

## 一、第一轮 Finding 逐条回应

### F1 · 防抖待发期间顶栏仍说「已保存」 —— **已修**

两处改动都落到了点子上，而且是**两件独立的事**，不是一处改动重复表述：

| 返修要求 | 落点 | 状态 |
| --- | --- | --- |
| 待发补丁入队即进入 `saving` | `writeQueue.ts:521`，`slotPatch` 里 `status("saving")` | 已修 |
| 只有 `outstanding === 0` **且** `pending.size === 0` 且无失败才 `saved` | `writeQueue.ts:442` | 已修 |

两者由两条不同的测试分别驱动，互不遮蔽：去掉前者只红第一条，去掉后者只红第二条（见
二·A1 / A2）。这一点值得单说——如果两条测试都只是「防抖里顶栏是保存中」的不同写法，
去掉任一处修改都会两条齐红，那就说明其中一条是搭便车的。实测不是。

状态机不变式复核：`saved` 全应用只有 `submit()` 的 `finally` 一处发出（`writeQueue.ts:442`），
`pending` 是闭包里同一个 `Map` 实例，所以「合并器非空 ⇒ 不可能宣告已保存」这条不变式在
实现上是闭合的，不是靠调用点自觉。`rollBack()` 清 `pending` 之后紧跟 `status("error")`，
不会漏出一个「pending 空了但其实没存住」的 `saved`。

### F2 · 失败横条没扩成共用入口、红点不可点 —— **已修**

| 返修要求 | 落点 | 状态 |
| --- | --- | --- |
| 横条提升到四片共用 | `VariantA.tsx:1457`，从资料页搬到 `VariantA()` 外壳，`TopBar` 之下 | 已修 |
| 稳定滚动落点 | `VariantA.tsx:1308` `WRITE_ERROR_ANCHOR` / `:1329` `id=` | 已修 |
| 错误态顶栏是可访问的可点控件 | `VariantA.tsx:200-217`，`error` 一档渲染 `<button type="button" aria-label=…>` | 已修 |
| 设定卡失败时当前页能看到横条 + 点红点能定位过去 | `saveStatus.test.tsx:232-264` 两条 | 已修 |

搬家的副作用查过了：三个界面根节点（`WriteSurface`、`PlanWorkbench`、`WorldWorkbench`）
都是 `min-h-0 flex-1`，横条以 `shrink-0` 作为兄弟插进同一条 flex 列，不会顶出滚动区。
`TopBar` 里 `SaveDot` 所在的是 `<div>` 而非 `<button>`，新按钮没有造成按钮嵌套。
`materials.test.tsx` 里六处 `getByRole("alert")` 仍然全绿（它们按角色查、不按位置查）。

---

## 二、在修复后的代码上重做反向变异

每条都是**先施加、跑目标测试、读失败信息确认它指的是这件事、再还原**。

### A. 打掉修复本身

| # | 变异 | 结果 | 失败信息 |
| --- | --- | --- | --- |
| A1 | 删掉 `slotPatch` 里的 `status("saving")` | **1 红**：`says 保存中 the moment the keystroke lands…` | `expected '已保存' to contain '保存中'` |
| A2 | 把 `saved` 条件退回 `outstanding === 0 && !failed` | **1 红**：`does not let an unrelated write's success speak for the edit still waiting` | `expected '已保存' to contain '保存中'` |
| A3 | 把 `<WriteErrorNotice />` 搬回资料页分支 | **2 红**：`shows the whole sentence on the page the author is actually on` + `takes the author from the red dot to that sentence` | `Unable to find role="alert"` |
| A4 | `SaveDot` 的 `error` 分支退回 `<span>` | **1 红**：`takes the author from the red dot to that sentence` | `expected [] to deeply equal [ <div …> ]` |

四条失败信息都直接命中被测行为，没有一条是靠邻近断言过的。A3 尤其值得留意：两条红分别
落在**世界观·设定页**（测试显式切过去）和**创作页**（默认 `initialSurface = "write"`，测试
没切），也就是说「四片共用」这件事是在两个不同界面上各被钉了一次，不是同一处重复。

### B. 重做第一轮的两条变异（确认修复没有把它们变弱）

| # | 变异 | 第一轮 | 本轮 |
| --- | --- | --- | --- |
| R1-M1 | `submit()` 里无条件执行 `confirm()` | `materials.test.tsx` 目标断言红 | **8 红 / 3 文件**，含第一轮点名的 `puts the text back…`、`takes a new card back off…`、`brings a deleted card back…`，另加 `writeQueue.test.ts` 的 4 条与 `refuses a 200 that carries no revision` | 
| R1-M2 | `SaveDot` 写死成绿色「已保存」span | 3 红 | **6 红**（三档原有 3 条 + 防抖 2 条 + 红点导航 1 条） |

第一轮的守卫在返修后一条都没被削弱，且 R1-M2 从 3 红涨到 6 红——新测试确实往同一个方向
加了力，而不是并排放了几条不敏感的检查。

---

## 三、修复新加的测试自己能不能被证伪

这一条是本轮的重点。新增 5 条测试，逐条问「什么输入会让它报错」，并**实际造出那次失败**。

| 新测试 | 能证伪吗 | 造红的探针 |
| --- | --- | --- |
| `says 保存中 the moment the keystroke lands…` | **能**（主断言） | A1；另 B3b（把 `send` 改成在 `patch` 时同步发出）红在 `not.toHaveBeenCalled()` |
| `does not let an unrelated write's success speak…` | **能** | A2。这同时证明 `insertConcept()` 那笔写入**真的成功落到了 `saved` 分支**——否则去掉 `pending.size` 条件不会有任何变化，断言就是空转的 |
| `shows the whole sentence on the page the author is actually on` | **能** | A3 |
| `takes the author from the red dot to that sentence` | **能，且强** | A4（不可点 → 什么都没滚）；**B1**：把 `onClick` 改成滚到 `document.body` → 红（`expected [ <body>… ] to deeply equal [ <div …> ]`）。断言的是**滚到了哪个元素**，不是「滚过一下」 |
| `offers nothing to click when there is nowhere to go` | **能** | **B2**：把 `SaveDot` 改成永远是按钮 → `expected 'BUTTON' to be 'SPAN'` |

A4 与 B2 构成一对反向探针：条件恒假红一条、条件恒真红另一条，`SaveDot` 那个分支的**两个
方向都被钉住了**，不是只钉了一边。

**行为无关的重构探针**（指南要求至少试一次）：把 `<WriteErrorNotice />` 从 `TopBar` 之后
移到三个界面之后（仍在外壳内、可见性完全不变）。结果 **644 全绿**。说明这几条测试钉的是
承诺（「作者当下这一页看得见」「点红点能到那句话」），不是 DOM 顺序这种形状。这是正确的
不敏感。

### 一处成色不足（不构成 Finding，记录在案）

`saveStatus.test.tsx:182` 的 `expect(fetchMock).not.toHaveBeenCalled()` **配不上它所在测试
的名字里那半句 "before any request goes out"**。实测：把 `slotPatch` 的
`timer = setTimeout(flushPending, WRITE_DELAY)` 换成**立即** `flushPending()`（即整个防抖
被拆掉），这条断言**照样绿**——因为 `send` 走的是 promise 链，`fetch` 落在 `act()` 返回之后
的微任务里，同步断言先跑完了。只有把 `send` 改成同步调用（B3b，现实里不会发生的写法）
才能把它打红。

按 `can-this-check-fail.md` 的说法，这是一条「对它自称要验的那件事不敏感」的断言。**但它
不是覆盖缺口**：同一变异（拆掉防抖）会让另外三条测试变红——

```
× src/materials.test.tsx      sends one write for a burst of typing, not one per keystroke
× src/session.test.tsx        coalesces a burst of typing into one request
× src/api/writeQueue.test.ts  coalesces edits of one key and sends them once after the pause
```

防抖本身被别处钉得很牢。这条断言是冗余的装饰，不是假的安全感来源，所以只记录、不要求改。

---

## 四、修复带来的新问题

### F3 · 中 · 横条被「知道了」收起之后，红点仍是个点了没反应的按钮

**依据**：`design.md:166`「红点 · 未保存（可点）；点它滚到横条」；以及本次提交自己写在
`VariantA.tsx:194-199` 的规矩——「另外两档没有可去的地方，做成按钮只是个骗人的可点外观」。

**现状**：`dismissWriteError` 只做 `setWriteError(null)`（`session.tsx:1678`），**不动
`saveStatus`**；而 `saveStatus` 要等下一次写入成功、`failed` 被清掉才会离开 `error`
（`writeQueue.ts:395`）。于是存在一个完全可达的稳定状态：

- `writeError === null` → `WriteErrorNotice` 返回 `null`，横条不在 DOM 里；
- `saveStatus === "error"` → `SaveDot` 仍走按钮分支，仍挂着
  `aria-label="未保存——去看是哪一笔没存住"`；
- 点它 → `document.getElementById("write-error-notice")` 拿到 `null` → 可选调用静默 no-op。

**实测复现**（临时探针文件，跑完即删；树已还原）：500 失败 → 点「知道了」→ 横条消失后

```
[probe] dot text  = "未保存"
[probe] dot tag   = BUTTON
[probe] aria      = 未保存——去看是哪一笔没存住
[probe] scrolled  = 0 element(s)
```

**影响**：这是 F2 修复**新造出来**的破绽——`d6bf956` 之前那颗点从来不是按钮，也就没有可以
落空的承诺。现在作者（尤其是读屏用户，听到的是「未保存——去看是哪一笔没存住，按钮」）
按下去，得到的是彻底的静默。顶栏在这一格说的仍是实话，但它**多给了一个兑现不了的承诺**，
而这一波的整个立意就是「顶栏不许开空头支票」。

**返修要求**：让按钮分支的条件同时要求横条存在——`session.saveStatus === "error" &&
session.writeError !== null`；否则回到 `<span>`。补一条测试：失败后按「知道了」，断言顶栏
仍是「未保存」但 `save-status` 的 `tagName` 已回到 `SPAN`。
（另一种走法是让「知道了」同时把这一档收掉，但那会让顶栏对着一次没恢复的失败说「已保存」，
正是 F1 要消灭的那件事——不推荐。）

现有的 `offers nothing to click when there is nowhere to go` 只覆盖了 `saved` 一档，正好漏
在这一格，所以这个缺口不会被现有测试拦住。

### 其余「为了修 A 而动了 B」的排查 —— 未发现问题

- **`d6bf956` 只碰了 3 个文件**：`writeQueue.ts`、`saveStatus.test.tsx`、`VariantA.tsx`。
  `session.tsx` 一行未动，所以第一轮必查 3 / 4 / 7 按构造成立（另做了抽查，见下）。
- **`pending.size === 0` 会不会把顶栏卡死在「保存中」**：查过 `keepPending` 那条路径——
  keep 失败的项会回到 `pending` 但不重启定时器，理论上可以出现「合并器非空、无定时器」。
  但（a）`failureMode: "keep"` 目前生产代码一处未用（`session.tsx` 全文无 `failureMode`，
  是留给波 2 正文的）；（b）该状态下 `failed` 为真，顶栏显示的是「未保存」而不是卡住的
  「保存中」；（c）定时器调度是本次提交**之前**就有的形状，不是这次改出来的。**不是本轮
  Finding**，但接波 2 正文（keep 模式的唯一使用者）时要一起看。
- **错误态下打字会不会把红点冲成琥珀**：会，但 `submit()` 本来就无条件 `status("saving")`，
  这不是新行为；且写入回来后仍回落到 `error`。
- **布局**：见 F2 一节，三个界面根节点都是 `min-h-0 flex-1`，无溢出风险。
- **重复 `role="alert"`**：全树只有一处渲染，`materials.test.tsx` 的 `getByRole("alert")`
  （单数，多于一个会抛）全绿即为证明。

---

## 五、第一轮必查清单的复核（返修后）

| # | 项 | 本轮 |
| --- | --- | --- |
| 1 | `materials.test.tsx` 一行未改 | **确认**。`git diff --quiet 0f9d478..d6bf956 -- frontend/src/materials.test.tsx` 退出码 0 |
| 2 | 资料行为没变；无条件 `confirm` 必须红 | **确认**，见 R1-M1（8 红） |
| 3 | `session.tsx` 只剩一份写入机制 | **确认**。八个旧标识（`materialChainRef` / `materialEpochRef` / `confirmedMaterialsRef` / `pendingMaterialPatchesRef` / `materialTimerRef` / `writeMaterials` / `MATERIAL_WRITE_DELAY` / `rollBackMaterials`）全树仅 1 处命中，且是 `writeQueue.ts:159` 的一句注释（记录节奏来源），无活代码 |
| 4 | 搬家时踩坑注释没丢 | **确认**（`session.tsx` 本次未改动） |
| 5 | 顶栏三档能证伪 | **确认，且已补上第一轮点名的防抖窗口缺口**。R1-M2 由 3 红涨到 6 红 |
| 6 | 失败措辞只组装一份 | **确认**。生产代码里 `failureSentence` 定义仅 `writeQueue.ts:256`、调用仅 `:385`、`服务说：` 仅 `:217` |
| 7 | 波 2/3/4 只注册槽、没接变更函数 | **确认**。`session.tsx` 仍是 6 处 `live: false` + `ReservedSlot`，无写 API 接线 |

---

## 六、验证记录

还原全部变异、删除临时探针文件之后：

```zsh
git diff --stat d6bf956          # 空
git status --short               # 空
cd frontend && npm run verify
```

- OpenAPI：`src/api/schema.ts matches the backend's OpenAPI document.`
- TypeScript：通过
- Vitest：**20 files / 644 passed**（上一轮 639 + 本轮 5，与提交信息一致）
- Vite build：通过

全绿只说明当前检查都通过。F3 是现有测试覆盖不到的那一格，不因全绿而消失——这正是本报告
第三节反复问「这条检查怎么才会红」的理由。

## 本轮状态词

- **已修**：F1（两处改动分别可证伪）、F2（四处落点齐备，测试在两个界面各钉一次）
- **需返修**：F3（横条收起后红点仍是空头按钮，一行条件即可修）
- **未修**：无
- **修得不对**：无
- **误报**：无
- **记录在案不要求改**：`saveStatus.test.tsx:182` 的 `not.toHaveBeenCalled()` 对「防抖是否
  还在」不敏感（防抖本身另有三条测试钉着）；`keepPending` 不重启定时器的既有形状，波 2
  接正文时一并看

---

## 第三轮

**通过**

评审提交：`6029d21`「横条收起之后，红点不再承诺一趟它带不成的路」（`wtw-fe-w1-write-queue`）
范围：只看第二轮的 F3。

改动面：**2 个文件**，`saveStatus.test.tsx` **36 增 0 删**（纯追加，没碰任何既有断言），
`VariantA.tsx` **9 增 1 删**——那 1 删就是被替换掉的条件行本身，其余 8 行是注释。
`session.tsx`、`writeQueue.ts`、`materials.test.tsx` 一行未动。

## 1. F3 是否真的修好了 —— **是**

修法正是 F3 里提的那一条：`VariantA.tsx:204` 的条件从一件事变成两件事——

```tsx
if (session.saveStatus === "error" && session.writeError !== null) {
```

这把「按钮存在」的条件对齐成了「锚点存在」的条件：`WriteErrorNotice` 也正是
`session.writeError !== null` 才渲染（`VariantA.tsx:1325`）。两处读同一个值，所以
**按钮存在 ⟺ 它要去的那个元素存在**，不再是两件各自成立、恰好今天对得上的事。

不看它自己的测试，我用第二轮那份复现脚本原样跑了一遍（临时探针，跑完即删）：

```
[probe] BEFORE dismiss  tag = BUTTON | aria = 未保存——去看是哪一笔没存住 | alert = present
[probe] AFTER  dismiss  text = "未保存" | tag = SPAN | aria = null
[probe] AFTER  dismiss  click -> 0 element(s) scrolled
[probe] AFTER  new fail tag = BUTTON
[probe] AFTER  new fail click -> 1 element(s) total; last is alert? true
```

三件都对上了：

- 收起横条之后那颗点**不再是按钮**，`aria-label` 一并消失——读屏用户不会再听到一个
  兑现不了的「……按钮」；
- **「未保存」这一档没有跟着被收掉**。收起的是那句话，不是那件事。这是关键的一半：
  另一种「修法」是让「知道了」顺手把档也清了，那样顶栏会对着一次没恢复的失败说
  「已保存」，等于把第一轮 F1 又犯一遍；
- **再来一次失败，路会回来**：横条重新渲染，点也重新变成按钮，点它滚到的确实是横条
  本身。修复没有把这扇门永久关上——这是我特意补看的一格，因为「修掉一个空头承诺」最
  容易顺手改成「以后再也不承诺」。

## 2. 这次修复自己配的测试能不能被证伪 —— **能，而且两个方向都能**

新增的 `stops offering the trip once the author has put the sentence away`
（`saveStatus.test.tsx:288`）：

| # | 变异 | 结果 | 失败信息 |
| --- | --- | --- | --- |
| M1 | 把条件退回 `d6bf956` 的 `saveStatus === "error"`（即把修复原样撤掉） | **红，且只红这一条** | `expected 'BUTTON' to be 'SPAN'` |
| M2 | 让 `dismissWriteError` 顺手 `setSaveStatus("saved")`（注释里声称被钉住的反方向） | **红** | `expected '已保存' to contain '未保存'` |

两条都成立，这一点值得单说。M1 是必须的：修复撤掉它就红。**M2 才是这条测试比一般
返修测试强的地方**——它在同一条测试里钉住了两个相反的错法，而且注释把这件事写了出来。
按 `can-this-check-fail.md` 的问法，「什么会让它报错」有两个互不重叠的答案，不是一个。
我没有采信注释里那句声明，而是把那个反向实现真的做出来跑了一遍。

M1 只红这一条，说明它是靠自己站住的，没有搭在别的测试上；也说明第二轮的 F3 缺口确实
是当时整套测试的一个洞——现在补上了。

## 3. 有没有再一次「为了修 A 而动了 B」 —— **没有**

**测试文件 0 行删除**，这是最硬的一条证据：`git diff --numstat d6bf956..6029d21` 给出
`36  0  saveStatus.test.tsx`。没有任何既有断言被放松、改写或删掉，新的一条是加上去的。

第二轮和第一轮的全部反向变异，在 `6029d21` 上逐条重跑：

| # | 变异 | 第二轮 | 第三轮 |
| --- | --- | --- | --- |
| A1 | 删 `slotPatch` 的 `status("saving")` | 1 红 | **1 红**（同一条） |
| A2 | `saved` 条件退回不看 `pending.size` | 1 红 | **1 红**（同一条） |
| A3 | 横条搬回资料页 | 2 红 | **3 红**（新测试也红） |
| A4 | `SaveDot` 永不为按钮 | 1 红 | **2 红**（新测试也红） |
| B1 | 点击滚到 `document.body` | 1 红 | **1 红**（同一条） |
| B2 | `SaveDot` 永远是按钮 | 1 红 | **2 红**（新测试也红） |
| R1-M1 | `submit()` 里无条件 `confirm()` | 8 红 / 3 文件 | **8 红 / 3 文件**（一模一样） |
| R1-M2 | `SaveDot` 写死成绿色「已保存」span | 6 红 | **7 红** |

没有一条变弱，三条变强。R1-M2 从第一轮的 3 红、第二轮的 6 红涨到 7 红，一路单调。

A3 那一格顺带回答了我第二轮留下的一个疑问：按钮的条件读的是 `session.writeError`
（会话状态），而不是「DOM 里有没有那个锚点」。这两件事今天对得上，是因为横条挂在外壳
上、渲染条件相同。**如果将来哪一波又把横条挪回某一片里，这个等价关系就断了**——而
A3 正是那个情形，新测试当场红。所以这层耦合是被测试钉住的，不是靠人记得。不构成 Finding。

另外查过：新加的微任务排干（见下）用的是真实定时器，`setTimeout(300)` 是宏任务，8 轮
微任务推不动它，所以不会把防抖测试变成时序抖动的来源；A1 仍能把同一条打红，说明排干
也没有把 `保存中` 那半句断言冲淡。

## 4. 第二轮记在案的那处「成色不足」 —— **一并好了**

第二轮记录：`saveStatus.test.tsx` 的 `expect(fetchMock).not.toHaveBeenCalled()` 对它名字
里那半句 "before any request goes out" 不敏感——把防抖整个拆掉，它照样绿，因为 `send`
走 promise 链，同步断言先跑完了。

这次在断言前加了 8 轮微任务排干（`saveStatus.test.tsx:182-188`），并且注释把理由写清楚
了。我重跑了第二轮那条判它无效的变异：把 `timer = setTimeout(flushPending, WRITE_DELAY)`
换成立即 `flushPending()`——

| | 第二轮 | 第三轮 |
| --- | --- | --- |
| `says 保存中 the moment the keystroke lands, before any request goes out` | **绿**（漏） | **红**：`expected "vi.fn()" to not be called at all, but actually been called 1 times`（`:189`） |

现在这条断言真的管得住它名字里承诺的那件事。同一变异下另外四条（`materials.test.tsx`、
`session.test.tsx`、`writeQueue.test.ts` 各自的合并器测试）仍然一起红，防抖本身依旧被
多处钉着——补上的是这一条自己的成色，不是把别处的覆盖搬过来充数。

## 5. 验证记录

还原全部变异、删除临时探针之后：

```zsh
git diff --stat 6029d21   # 空
git status --short        # 只有本报告（未跟踪）
cd frontend && npm run verify
```

- OpenAPI：`src/api/schema.ts matches the backend's OpenAPI document.`
- TypeScript：通过
- Vitest：**20 files / 645 passed**（上一轮 644 + 本轮 1）
- Vite build：通过

## 本轮状态词

- **已修**：F3（横条收起后红点回落为 `<span>`，那一档不改口；新失败会把路还回来）
- **需返修**：无
- **修得不对**：无
- **误报**：无
- **一并修掉的记录项**：`not.toHaveBeenCalled()` 的成色（第二轮记在案，现已可证伪）
- **仍在案、不要求现在改**：`keepPending` 不重启定时器的既有形状——`failureMode: "keep"`
  目前生产代码一处未用，接波 2 正文（它的唯一使用者）时一并看

**三轮下来 F1 / F2 / F3 全部收口，波 1 的写入链与顶栏三档从我这边通过。**
