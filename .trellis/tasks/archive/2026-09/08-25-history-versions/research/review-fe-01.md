# 波 2 前端 · 复核报告（review-fe-01）

被评审：`tap-fe-w4-history` 的 `9255ede`（本 worktree base 已含，`git log --oneline -3` 已核）。
评审者：`tap-fe-w4-history-review`（Claude），**只出意见，一行代码没动**（`git status` 全程 clean）。

依据：`research/w4-handoff-to-fe.md`（七条交接）、`08-25-the-agent-proposes/design.md` 第 5、6 节、
`.trellis/spec/guides/can-this-check-fail.md`。

## 这份报告是怎么做出来的

`npm ci` 之后 `npm run verify` 复跑一遍：**22 文件 / 677 条全绿**（与协调端一致）。

除读代码外，另在 `frontend/node_modules/.probe/`（gitignored，评审结束已删）跑了 **8 个探针**，
全部只 render / stub fetch，**没有改动任何被评审的文件**。下文标 `[探针 X]` 的结论都是跑出来的，
不是读出来的；每条附了可复现的最小片段。

---

## 一 · 七条交接，逐条

### ① 确认框只认 `GET /history/{id}/restore-impact` —— **确认**

`HistoryPanel.tsx:189` 打的是 `fetchRestoreImpact(version.id)`；`restoreConfirmView`
（`versions.ts:281`）的入参**只有** `Fetched<HistoryRestoreImpact>` 和 `now`，列表行根本进不来这个函数
——它连骗人的机会都没有。`versionTitle` 也一处不显示行上的 `packageTitle`。
`HistoryPanel.test.tsx:182` + `versions.test.ts:160` 两层钉住。协调端已验，不重复。

### ② `revision` 有没有被拿来单独判过期 —— **确认没有**

`onRestored` 收到整份 `HistoryRestoreResponse`，而 `VariantA.tsx:135` 的 `reloadAfterRestore()`
**把参数整个丢掉**，只做 `window.location.reload()`。判据就是「`restore` 成功返回」本身。

全仓库复核了一遍 `revision` 的用法：`session.tsx:563 / 1228` 只是把它存进 state 供 `planWork`
引用（`session.tsx:558-562` 的注释写明「nothing waits on it and nothing is blocked by it」），
`writes.ts` 里只有 `typeof … === "number"` 的形状检查。**全仓没有一处 `revision` 的大小比较**
（`grep -n "revision >\|revision <\|revision ===\|revision !=="` 只命中 `onRevision` 回调名与形状检查）。
交接②成立。

### ③ `writeQueue` 缺「整体替换已确认状态」的入口 —— **确认**（协调端已验，此处只补一句）

`VariantA.tsx:107-134` 的注释点名了 `wire-the-writes` 波 4，写明落地后把 `window.location.reload()`
换成 `session.reloadWork()`，并说明了爆炸半径为什么正比于活槽数量。**但那条注释的最后一句不成立**，
见下面 `[必修 1]`。

### ④ `integrityOk === false` 时还原点不下去 —— **确认**

`versions.ts:303` → `canRestore: false`；`HistoryPanel.tsx:129` `disabled={!view.canRestore || restoring}`。
协调端的变异（`if (false)`）红 2 条，不重复。补一点：这一支还给出 `warning`（「快照文件可能已经损坏…」），
组件按 `warning === null` 二选一渲染，没有第二处判断。

### ⑤ 确认之后 404 说「已被自动清理」 —— **确认，而且 slug 对得上**

`versions.ts:344` 与 `:287` 判的都是 `failure.kind === "not_found"`。
**去后端核过这个字面量**：`backend/history.py:211/214/241/244` 抛 `NotFoundError`，
`backend/app.py:288-289` 的 handler 回 `{"error": "not_found"}` + 404，
`writes.ts:95` 取的正是 payload 的 `error` 字段。**两端字面量一致，这条路是通的。**
（如果后端当初写的是 `history_version_not_found`，这一格会静悄悄退化成笼统失败而测试照样绿——
因为测试里的 404 body 是自己 stub 的。所以这一条值得两端对着核，不能只看前端测试。）

### ⑥ 旧版本 `packageTitle` 空串不当异常 —— **确认，端到端也成立** `[探针 E]`

三层都过了：
- 线上不会给 `null`：`backend/history.py:55` 的迁移是
  `ALTER TABLE version ADD COLUMN package_title TEXT NOT NULL DEFAULT ''`，老行拿到的是空串不是 NULL。
  （**这一点必须核**：如果当初写成不带 DEFAULT 的 `ADD COLUMN`，老行会是 NULL，
  `isHistoryVersion` 的 `typeof … === "string"` 会判假，**整张列表退化成 `invalid_response`，
  面板变成「暂时不可用」**——交接⑥会以「历史面整个消失」的形式炸掉。现在不会。）
- `versionTitle` 根本不读 `packageTitle`。
- `[探针 E]`：整张列表 `packageTitle` 全为空串时，面板照常画出手动行和「自动存下的（1 份）」折叠条，
  没有出现「暂时不可用」。

### ⑦ `history/` 不可读、历史面 500 → 「暂时不可用」不白屏 —— **确认，两种 500 都试过** `[探针 F]`

`historyListView`（`versions.ts:218`）对**任何** `!load.ok` 都回 `unavailable`，
文案含「历史版本暂时不可用」+「你照常写，写入不受影响」。

既有测试 stub 的是 JSON body 的 500。但 `history/` 读不出来时后端抛的是 `OSError`，
**没有 handler 接**，Starlette 的兜底回的是 `text/plain` 的 `Internal Server Error`，不是 JSON。
`[探针 F]` 用真实那种 `text/plain` 500 跑了一遍：`request()` 的 `response.json().catch(() => null)`
接住，落到 `http_500` + `statusText`，面板照常显示「暂时不可用 … 写入不受影响」。**不白屏、不崩。**

---

## 二 · 防混五条，逐条核界面文案

| 条 | 结论 | 依据 |
| --- | --- | --- |
| 1 · 两者不同框 | **实现对，检查不对** | 入口只在 `VariantA.tsx:186` 的作品菜单里，`HistoryPanel` 用 `createPortal` 挂到 body，世界观页里没有任何历史版本代码。但「不出现在世界观页面内」这半条**没有被钉住**，见 `[不能红 1]` |
| 2 · 词汇不同源 | **确认** | 行上一律 `clockLabel`（「今天 14:02」「8月20日 09:31」），`versions.test.ts:416` 另钉了「一定带 hh:mm」 |
| 3 · 「还原」只属历史版本 | **实现对，但界面上有个同族词** | `versions.ts` / `HistoryPanel.tsx` 里「还原」只出现在历史版本；**可是写作页有一个「修订历史」抽屉写着「版本与恢复」「恢复这一版」**，见 `[问题 1]` |
| 4 · 不单用「版本」二字 | **确认**（覆盖面有缺口） | `versions.ts` 产出的每一句都过了 `versions.test.ts:391`；组件层十几条字面量（「正在核对这一份…」「你自己存的」「还原到这一份」…）人工逐条看过，也都合规——但**一条都不在那个检查的集合里**，见 `[不能红 5]` |
| 5 · 列表里不出现任何时间点名 | **实现对，检查基本无效** | 列表只画 `versionTitle` + `clockLabel`，两者都不碰时间点名。但钉它的那条用例抓不到真正的回归形状，见 `[不能红 2]` |

---

## 三 · `writes.ts` 那个第四个调用 —— **确认加得对，没有夹带死代码**

- 新增四个客户端函数，**四个都有调用点**（各 2 处外部引用：`HistoryPanel.tsx` 的 import + 调用）：
  `listHistoryVersions` / `createHistoryVersion` / `fetchRestoreImpact` / `restoreHistoryVersion`。
  没有「顺手加的没人调的函数」。
- `restore-impact` 是只读端点却落在 `writes.ts`，与该文件抬头「The writing half of the boundary」
  和「an endpoint nobody calls is an endpoint nobody tests」两段规矩表面冲突。
  **判为不是问题**：交接①强制要求它，它有调用点、有测试（`HistoryPanel.test.tsx:193`），
  而这一格只被授权动这一个 API 文件，四条同源路由分居 `client.ts` / `writes.ts` 两处更糟。
  实现方在 `writes.ts:320-332` 主动写清了这个越界。**留一条交接**：以后 API 层重整时这四条应随读端点归位。
- 版本 id 走 `id()`（`writes.ts:243` = `encodeURIComponent`），路径注入这条关了。
- 响应形状守卫 `isHistoryVersion` / `isRestoreImpact` / `isRestoreResponse` 与
  `src/api/schema.ts:812-855`（`npm run api:check` 说与后端 OpenAPI 一致）逐字段核过，**全部对得上**；
  `HISTORY_SOURCES` 五个值与 `backend/history.py:47-50` 的 `CHECK(source IN (...))` 逐字一致。
- **一处观察（非问题）**：`HistoryCreateBody`（`writes.ts:338`）导出后 0 处外部引用，
  只在 `createHistoryVersion` 内部用。类型不是死代码路径，不影响行为，随手可收。

---

## 四 · 判断层与组件层的边界 —— **确认，`versions.ts` 是真的纯的**

- `versions.ts` 的 import 只有一行 `import type { … } from "../api/writes"`——**没有运行时 import，
  没有 React，没有模块级副作用**，348 行里没有一次 `new Date()`（`now` 一律作参数传入）。
- **组件层没有偷偷重实现判断**。逐个核过 `HistoryPanel.tsx` 里每一处条件：
  `canSave` / `historyListView` / `restoreConfirmView` / `versionTitle` / `clockLabel` /
  `automaticSummary` / `saveOutcomeMessage` / `restoreOutcomeMessage` 全是调用，不是复制。
  组件自己剩下的判断只有三类，都是渲染而非语义：union state 的分支、`groups.x.length > 0` 的显隐、
  `automaticOpen` 的折叠。**没有一处会和 `versions.ts` 分叉。**
- 一个小交叉：`restore()` 里「失败之后要不要 `reload()`」这个决定在组件里，
  而「失败该说什么」在 `versions.ts`。同一件事的两半分居两处，但两者不重叠（一个是效果、一个是措辞），
  **不构成两份判断**。

---

## 五 · 参数化用例的下界 —— **确认，这一格没有这个洞**

- 全仓 `grep "it.each\|test.each\|describe.each"` → **0 命中**。这一格没有参数化套件，
  「数据源为空 → 用例静默消失」这个形状在这里不成立。
- 数据驱动的断言逐条核了下界，**六处全部有**：
  `versions.test.ts:67-68`（两组长度）、`:155`（四种自动来源 `toBe(4)`）、
  `:393` / `:409`（`sentences.length > 20`）、`:405`（`timePointNames.length > 0` 且含「青绫抵司」）、
  `:423`（`clocks.length === 3`）。`:76-77` 的 `every` / `some` 有 `:67-68` 兜着。
  `HistoryPanel.test.tsx` 里对集合求值的 `not.toContain` 三处，前面都有 `findByText` 保证集合非空。
- **不是抽查**：这一条我是把三个测试文件里每一处 `every` / `some` / `map` / `filter` / `not.toContain`
  过了一遍得到的结论。

---

## 六 · 「不能红的检查」—— **找到 5 处**

### `[不能红 1]` `entry.test.tsx:44-53` 的阳性对照没有分辨力 `[探针 A]`

那条用例声称验的是「**世界观页面上**看不到历史版本 / 还原」（防混第 1、3 条）。
它的阳性对照是 `expect(screen.getAllByRole("button", { name: /世界观/ }).length).toBeGreaterThan(0)`,
注释写「集合非空，这一屏确实画出来了」。

**但那颗「世界观」按钮是顶栏导航按钮（`VariantA.tsx:147`），三个页面上都在。**
世界观工作台自己没有任何 accessible name 含「世界观」的 button（那是个 `<h1>`）。
所以这个对照**分辨不出当前渲染的是哪一屏**。

`[探针 A]` 跑出来的：把 `initialSurface="world"` 换成 `"write"`，**同样三条断言原样全绿**。

```tsx
render(<SessionProvider work={work} initialSurface="write"><VariantA /></SessionProvider>);
expect(screen.queryByText(/历史版本/)).not.toBeInTheDocument();   // 绿
expect(screen.queryByText(/还原/)).not.toBeInTheDocument();       // 绿
expect(screen.getAllByRole("button", { name: /世界观/ }).length).toBeGreaterThan(0); // 绿
```

**什么输入下它会漏**：`initialSurface` 这个 prop 哪天失效、或世界观工作台改名不再走这条路，
这条用例照样绿，而它此刻实际检查的只是「顶栏菜单没展开」——那是 `:55` 那条用例已经覆盖的事。
要让它有力，对照必须命中**只在世界观页出现**的东西（例如 `getByRole("group", { name: "版本轴" })`，
`WorldWorkbench.test.tsx:34` 就是这么取的）。

### `[不能红 2]` 防混第 5 条的输入里没有任何时间点名 `[探针 C]`

`versions.test.ts:400` 检查「`everySentence()` 里没有一句含时间点名」。集合非空钉住了、
`timePointNames` 非空也钉住了——**但喂进去的那 7 条 `version` 里，没有一个字段的值等于时间点名**：
`packageTitle` 全是 `"巡夜司"`（那是设定卡标题，不是时间点名；fixture 的时间点名是
三年前 / 入司夜 / 名册被点 / 青绫抵司 / 南市火后 / 结案前夜），`label` 是「改结局之前」。

所以这条用例**只能抓「有人把时间点名字面量硬编码进 `versions.ts`」**——正是变异日志第 5 条做的那件事。
它抓不到真正会发生的回归形状：**某个 `version` 字段被透传到界面文案**。

`[探针 C]` 跑出来的：把 `versionTitle` 换成 `(v) => v.packageTitle`（一个很自然的回归：
「作者想在列表上看到作品名」），用**这条用例自己那份数据**跑同一个泄漏过滤器 ——
`leaked` 仍然是 `[]`，检查照样说「没泄漏」，而透传确实发生了（句子集合里出现了 `"巡夜司"`）。

**怎么让它能红**：把那 7 条 `version` 里至少一条的 `packageTitle` 和 `label`
设成真实的时间点名（`"青绫抵司"`），即模拟「某一版恰好是在某个时间点上写的」——
design 6.5 那句「**即使某一版恰好是在某个时间点上写的**」讲的正是这个场景，
而现在的数据把这个场景排除在外了。

### `[不能红 3]` `HistoryPanel.test.tsx:220-236` 钉住的那句话，生产里作者看不见 `[探针 H]`

见 `[必修 1]`。测试断言 `findByRole("status")` 有「可以再撤销回去」，
它绿是因为测试里的 `onRestored` 是个 `vi.fn()`；真实的 `onRestored` 是
`VariantA.tsx:135` 的 `window.location.reload()`。**这条检查永远绿，且与作者看到的东西无关。**

### `[不能红 4]` `reasonOf` 的 `write_busy` 分支生产不可达 `[探针 D]`

`versions.ts:180-181` 有 `case "write_busy": return "包正被别的写入占着，稍后再试";`，
`versions.test.ts:360` 还拿 `failed("write_busy")` 当防混用例的输入。**这一支到不了，两重理由：**

1. `writes.ts:91` 把 **502-504 一律判成 `unreachable`**（那条规则是为 dev proxy 写的），
   而后端的 `write_busy` 正是 **503**（`backend/app.py:313-314`）。
2. 更根本：`write_busy` 只从 `backend/plan.py:35` 的 `_write_package` 抛出，
   **history 的四条路由一条都不走它**（`create_version` / `restore_version` 用的是各自的连接），
   `history_write_guard` 也明确排除了 `/history` 前缀。

`[探针 D]` 跑出来的：让 `GET /history` 回 `503 {"error":"write_busy"}`，
面板显示的是「连不上本机服务（后端没起来？）」，**不含**「包正被别的写入占着」。

这不是行为缺陷（503 在这个环境下确实等于「后端没起来」，那句话是对的），
但它是**一句永远不会被说出来的话 + 一个把它当验过的用例**。
`writeQueue.ts:177-181` 对同一件事写了三行注释说明「这一行目前到不了、已上报」；
`versions.ts` 抄了这一支却没抄那条注释，下一个人会以为它是活的。

### `[不能红 5]` 防混第 4 条不覆盖组件层文案

`everySentence()`（`versions.test.ts:332`）的每一项都来自 `versions.ts` 的导出。
`HistoryPanel.tsx` 自己那十几条字面量——「正在读{HISTORY_TITLE}…」「还没有存下任何一份。」
「给这一份起个名字」「这一份叫什么」「存一份」「你自己存的」「还原到这一份」「正在核对这一份…」
「正在还原…」「关闭{HISTORY_TITLE}」「还原确认」——**一条都不在那个集合里**。

我人工逐条看过，**今天全部合规**。但把 `HistoryPanel.tsx:270` 的
「正在读{HISTORY_TITLE}…」改成「正在读版本…」，677 条照样全绿。
防混第 4 条是硬约束，而它今天只守住了一半的表面。

---

## 七 · 必修（行为缺陷）

### `[必修 1]` 还原成功之后，作者拿不到任何完成反馈 `[探针 H]`

**什么输入下它会错**：在作品菜单打开历史版本 → 点某一行的「还原到这一份」→ 确认框点「还原」→
后端返回 200。

**会发生什么**：`HistoryPanel.tsx:199-203` 依次 `setNotice(restoreOutcomeMessage(...))`、
`setConfirming(null)`、`setBusy(false)`，然后 `onRestored(result.value)` →
`VariantA.tsx:135` `window.location.reload()`。

1. 那句「已经换回今天 14:02 存下的那一份。还原前的样子也存下来了，可以再撤销回去。」
   **在 `reload()` 被调用的那一刻还没有进 DOM**——React 从 async 续体里发出的更新还没提交。
   `[探针 H]` 在 `window.location.reload` 上装了间谍，记录调用瞬间的 `document.body.textContent`：
   面板还在屏幕上（含「历史版本」），但**既没有「已经换回」也没有「可以再撤销回去」**。
   最好的情况是闪一帧，多数情况一帧都没有。
2. 重载之后 `versionsOpen` 是 `TopBar` 的本地 `useState(false)`，**面板跟着关掉了**。

所以作者点完「还原」看到的是：页面白一下、回到写作页、**什么都没说**。
这一格里唯一一个不可逆动作（虽然可撤销）完成时是**静默的**——
而 `can-this-check-fail.md` 里那句「Silence and success look the same」讲的正是这个。

**`VariantA.tsx:133-134` 那条注释给的补偿不成立**：
「重载后的列表最上面就是那条『还原前』，它本身就是那句话的凭证」——
重载后列表面板已经关了，作者要自己点开作品菜单 → 历史版本 → 展开「自动存下的」折叠条，
才能看见那条「还原前」。三步操作换一个凭证，不是「作者不会丢掉那条信息」。

**这条为什么算行为缺陷而不是体验建议**：确认框里明写了承诺
（`RESTORE_REASSURANCE`：「换回去之前会先把现在的样子存下来，所以还能再撤销回来」）。
承诺兑现了但**没有任何东西告诉作者它兑现了**。作者判断「刚才那下点成功了没有」的唯一依据是
「页面看起来变了」——而如果他还原的是一份内容相近的快照，页面看起来根本没变，
他会再点一次。再点一次是安全的（会再存一条「还原前」），但列表会因此长出噪音，
而 design 5.2 的整节都在讲列表噪音的代价。

**这一条不能靠「先不重载、把提示显示完再重载」来修**——那正好把交接③要防的窗口重新打开
（链手里还攥着还原前的已确认状态）。修法应当是让反馈**穿过重载**：
`onRestored` 里写一条 `sessionStorage` 标记，重载后由顶栏读出来显示一次并清掉。
改动落在这一格自己的文件里（`VariantA.tsx` + 一处读取点），不越界。

> 如果协调端判断「这一波先这样、反馈等波 4 一起做」，那也请把 `VariantA.tsx:133-134`
> 那两行注释改掉——**现在那两行说的事情是假的**，而这棵树最贵的一条规矩是
> 「一件事只有一份说法」，一份错的说法比没有说法贵。

---

## 八 · 问题（不必先修，但要有人接）

### `[问题 1]` 写作页有一个同族词汇的抽屉，防混③ 在真实界面上被绕过去了 `[探针 B]`

`VariantAWrite.tsx:1735-1741` 有一颗「修订历史」按钮，点开 `HistorySheet`（`:1540`），
抽屉里写着：

- Kicker：**「版本与恢复」**
- 正文：**「自动保存形成不可变修订。恢复会生成新修订，历史不会被抹掉。」**
- 每行一颗 **「恢复这一版」** 按钮，底下一条「给某一版加书签」

`[探针 B]` 跑出来的：写作页点「修订历史」，上面三句话确实全在屏幕上（数据来自 `sampleWork.revisions`，
是 fixture，功能未接线，但**画出来了**）。

于是今天的界面上并排着两套东西：作品菜单 →「历史版本…」→「还原到这一份」，
写作页 →「修订历史」→「版本与恢复 / 恢复这一版」。
**这正是防混五条存在的理由，而 design 第 6 节只约束了「历史版本 vs 版本轴」，没约束章级修订。**

**这不是 `9255ede` 引入的**（`HistorySheet` 是既有代码，本次 diff 没碰）。
按 Worker 第三条禁令，我不动它，报上来请协调端定归属：
是补进 design 第 6 节当第六条，还是划给章级修订那一格。

同时请注意：`entry.test.tsx:50` 那条 `queryByText(/还原/)` 声称钉的就是防混③，
但它 (a) 只看世界观页（而冲突在写作页），(b) 只找「还原」二字（而冲突用的是「恢复」）。
**它绿，和防混③ 成不成立没有关系。**

### `[问题 2]` `versions.ts` 抄了 `write_busy` 分支但没抄那条注释

见 `[不能红 4]`。要么删掉那一支并在 `reasonOf` 的 `default` 里兜住，
要么把 `writeQueue.ts:177-181` 那三行注释一起抄过来。**别留一个看起来是活的死分支。**

---

## 九 · 误报排除（查过、确认不是问题）

逐条写出来，免得下一轮有人重查：

- **连点两次「还原」会不会打两次 `POST /restore`** —— **不会** `[探针 G]`。
  连续两次 `fireEvent.click` 之后 `POST /history/m1/restore` 只有 1 次：
  `setBusy(true)` 在 `await` 之前，按钮的 `disabled={… || restoring}` 与 `restore()` 开头的
  `if (busy) return` 双重挡住。存一份同理。
- **`groupVersions` 排序会不会不稳定** —— 不会。`timeKey` 把 `NaN` 换成 `-Infinity`，
  坏时间排到最后（`versions.test.ts:95` 钉住）；两条都坏时 `gap` 是 `NaN`，
  `!Number.isNaN(gap)` 这一支接住，回落到 `b.id.localeCompare(a.id)`。
  而 id 确实与时间同向：`backend/history.py:64` 的 `_new_id()` 是
  `strftime("%Y%m%d%H%M%S") + token_hex(8)`。注释里那句「id 带时间前缀」是真的。
- **`daysApart` 在夏令时那天会不会算错** —— 不会。它比的是两个**本地零点**的差，
  23 小时 / 25 小时的那天 `Math.round` 归到 1。
- **`AUTOMATIC_REASON` 用 `Record` 而不是 `switch`** —— 这一条注释（`versions.ts:41-43`）说的是真的：
  后端往 `source` 枚举里加一种，`Record<Exclude<HistorySource,"manual">, string>` 的字面量会缺键、
  `tsc` 会红。`switch` + `default` 不会。**这是一条能红的检查，且理由写对了。**
- **`packageTitle` 会不会是 `null`** —— 不会，迁移带 `NOT NULL DEFAULT ''`，见交接⑥。
- **面板开着跨过午夜「今天」会不会改口** —— 会，但那是刻意的：
  `now = useMemo(() => new Date(), [])`（`HistoryPanel.tsx:164`），注释写清了为什么选这一边。
  两种选择都能辩护，不是缺陷。
- **`versions.ts` 是不是真的纯** —— 是。唯一的 import 是 `import type`，无 React、无副作用、
  无 `new Date()`。
- **确认框 `unavailable` / `gone` 态没有重试按钮** —— 不是缺陷，取消后列表会重取。
- **点面板外的遮罩会关掉整个面板（哪怕确认框开着）** —— 是，但那等价于取消，不丢数据。

---

## 结论

**建议先修 `[必修 1]`，然后收口。**

- 七条交接**逐条核过，七条全部落地**，其中⑤（404 slug 两端对得上）、⑥（迁移的 `NOT NULL DEFAULT ''`）、
  ⑦（`text/plain` 的 500）我去后端和真实响应形状对着核了，不是只看前端测试。
- 防混五条**实现全部合规**（含组件层字面量逐条人工核）。
- `writes.ts` 那第四个调用**加得对，没有夹带死代码**；判断层与组件层的边界**是真的**，
  组件里没有第二份判断。
- 参数化用例的下界这一格**没有洞**（全仓无 `it.each`，六处数据驱动断言下界齐全）。

**行为缺陷只有一条**：`[必修 1]` 还原成功之后作者得不到任何完成反馈，
而 `VariantA.tsx:133-134` 的注释声称他得到了。修不修可以商量，
**但那两行注释必须和事实一致**——这棵树的第一条不变量就是「一件事只有一份说法」。

**另外找到 5 处「不能红的检查」**（前四格分别是 1/2/3/3，这一格是 5）。
它们都不改变今天的行为，但每一处都会让下一个人以为某件事验过了：
`[不能红 1]` 阳性对照命中的是三个页面都有的按钮、
`[不能红 2]` 防混第 5 条的输入里根本没有时间点名、
`[不能红 3]` 钉住了一句生产里画不出来的话、
`[不能红 4]` 拿一个不可达的失败态当输入、
`[不能红 5]` 防混第 4 条不覆盖组件层文案。
**建议这五处随 `[必修 1]` 一起收掉**——都是改测试数据和断言，不动实现。

`[问题 1]`（写作页「版本与恢复 / 恢复这一版」）**不属于这一格**，请协调端定归属。

---
---

# 第二轮复核（对 `da937fe`）

base 已含 `da937fe`（合并提交 `0433f6e`）。仍未改动任何被评审文件，`git status` 全程只有本报告。
本轮探针同样跑在 `frontend/node_modules/.probe/`（gitignored，结束已删）。

按协调端指定，只核三件：偶发失败、`sessionStorage` 的失败面、5 处装饰检查的收口情况。

---

## 一 · 那个没查清的偶发失败 —— **复现不出来。下面是查过哪些地方。**

### 1.1 连跑：98 次，0 次失败

全部在本机、本 worktree、`da937fe` 上跑的：

| 组 | 怎么跑的 | 次数 | 结果 |
| --- | --- | --- | --- |
| A | `vitest run --sequence.shuffle`（**文件顺序随机**） | 12 | 689/689 |
| B | `--sequence.shuffle.files --sequence.shuffle.tests`（**用例顺序也随机**） | 10 | 689/689 |
| C | 8 个占核进程把 CPU 压满时跑 | 6 | 689/689 |
| D | 只跑 4 个 history 文件，文件 + 用例顺序都随机 | 40 | 全绿 |
| E | `npm run verify` 完整跑（**和实现方当时那条命令一样**） | 3 | 689/689 |
| F | `--no-isolate --pool=threads`（**关掉文件隔离**，专照共享状态） | 2 | 689/689 |
| G | 默认顺序 + 4 个占核进程 | 25 | 全绿 |

**合计 98 次，0 次失败。**

B 组和 D 组是特意冲着「跨用例泄漏」去的：`--sequence.shuffle.tests` 会把同一个 describe 里的
用例顺序也打乱，任何「甲用例给乙用例留了状态」的依赖都会在若干次里现形。F 组更狠，
把文件隔离整个关掉，让 23 个文件共享环境跑——**这两组都没红**。

### 1.2 逐条排查过的泄漏面

1. **DOM 没清** —— 不成立。`src/test-setup.ts:88` 的全局 `afterEach` 里有 `cleanup()`。
   （这一条值得说：vite 配置里没开 `globals: true`，RTL 的自动清理**不会**注册，
   全靠 setup 文件手动调；它要是漏了，`entry.test.tsx` 里那三条 `getByRole("status")`
   会互相看见对方的横幅。核过，没漏。）
2. **全局桩没恢复** —— 不成立。同一个 `afterEach` 里 `vi.unstubAllGlobals()`。
   `entry.test.tsx:158` 那个 `vi.stubGlobal("location", {...})` 因此不会漏到下一条用例；
   B 组 10 次随机用例顺序等于把这条正面验了一遍。
3. **假时钟泄漏** —— 不成立。全仓唯一一处 `vi.useFakeTimers()` 在 `src/api/writeQueue.test.ts:154`，
   紧邻的 `:155` 就是 `afterEach(() => vi.useRealTimers())`。
4. **`sessionStorage` 串用例** —— 两个用到它的 describe 各自有 `afterEach` 清（`entry.test.tsx:98/152`），
   `RestoreNotice` 自己在 effect 里也清。B 组随机顺序没红。
5. **未落定的 promise** —— 实现方拆掉的那处（读取中那一屏）现在是「由测试放行」的写法。
   核过它安全：`release` 在 `fetch()` 被调用的那一刻**同步**赋值（在 Promise 执行器里），
   而 RTL 的 `render` 包在 `act()` 里、effect 在 `open()` 返回之前就跑完了，
   所以 `release(...)` 不可能打在赋值之前。**全仓已无第二处永不落定的桩。**
6. **随机数 / id 顺序** —— 不成立。`src/ids.ts` 是**单调** ULID 工厂，
   `ids.test.ts:22` 钉着「同一毫秒内也按生成顺序排」，所以两个同毫秒 id 的相对顺序不是随机的。
   （这条本来是最像的候选：随机后缀 + 按 id 排序 = 天生的 50/50。它不成立。）
7. **依赖当前时钟的断言** —— 全仓只有三处用当前时钟：`HistoryPanel.test.tsx:40`、
   `entry.test.tsx:168` 与 `:178`。逐条核过，**没有一条断言落在时钟文案上**
   （断的是「可以再撤销回去」「损坏」这类固定串），跨午夜也不会改口。
8. **隐藏的警告 / 未处理错误** —— 73 份日志里 `Unhandled Error` / `not wrapped in act` **零命中**。
   唯一的 stderr 是 `VariantA.test.tsx` 一条与本格无关的
   `` `NaN` is an invalid value for the `left` css style property ``（既有，非本轮引入）。

### 1.3 量了两处「离上限最近」的地方

复现不了，就退一步量余量：**把上限压下去，看谁先红**。

- **RTL 异步等待上限**（`asyncUtilTimeout`，默认 1000ms）。压到 **150ms** 时**恰好红 1 条**：
  `src/materials.test.tsx:132 > commits a pause even when the field is never left`，
  整行输出是 `Tests  1 failed | 688 passed (689)`——**和实现方报的那一行一模一样**。
  它等的是 `MATERIAL_WRITE_DELAY = 300`（`session.tsx:264`，真实计时器）。
  压到 **400ms 就全绿**，所以余量约 700ms（**3.3×**）。
  这是整套件里唯一一条异步等待超过 150ms 的用例。
- **单条用例超时**（`testTimeout`，默认 5000ms）。压到 **2000ms 全绿**，压到 **1000ms 红 3 条**。
  所以最紧的那条余量至少 **2.5×**。
  （`--reporter=verbose` 里看到的 3.7s / 3.6s 那几条是**冷跑**数字，含每个文件的首次导入开销；
  按 `testTimeout` 压下去的结果说明用例本体都在 2s 以内。）

### 1.4 结论：只说查到的

**复现不出来。** 98 次连跑、8 条泄漏面逐条排查、两处余量都量过——没有抓到。

上面两处是这套件里离上限最近的地方，但**余量都 ≥2.5×**：要靠它们解释那一次失败，
需要一次 2.5 倍以上的停顿。在跑着好几个 agent 的机器上不是不可能，
**但我没有证据说就是它，所以不写成结论。**

这不是「应该没问题」。这是：**按上面这 8 条找过、按这两把尺子量过、连跑 98 次没抓到。**

**唯一能改进的一件事**：那次失败的完整输出被 `grep` 掉了，所以搜索面从一开始就无法收窄——
`1 failed | 688 passed` 这一行不含用例名，任何排查都只能靠猜。
建议 verify 保留完整输出（`vitest run --reporter=junit --outputFile=…`，或者干脆别 grep），
**下一次出现时才有得查。这一条建议进遗留清单。**

---

## 二 · `sessionStorage` 的失败面 —— **确认：回执没有权力让还原失败**

对照的是后端那一格的教训：兜底设施不许否决主操作。这里成立，跑出来的：

### `[探针 P1]` 取用本身就抛（无痕窗口 / 站点数据被关）→ 还原照样成功

用 `Object.defineProperty(window, "sessionStorage", { get() { throw … } })` 把**取用**本身变成会抛的，
然后走完整条路：作品菜单 → 历史版本 → 还原到这一份 → 确认 → 还原。结果：

- `POST /history/m1/restore` **发出去了**；
- `window.location.reload()` **照样被调用**——这一条最关键：`stashRestoreNotice` 要是抛了，
  `reloadAfterRestore` 就会在 `reload()` 之前中断，**整页重载不发生**，
  链手里还攥着还原前的已确认状态，交接③要防的那个窗口就会重新打开。它没抛；
- `window` 上挂的 `error` / `unhandledrejection` 监听**一次都没触发**。

护栏在 `restoreNotice.ts:37-44`：`storeOf` 把 `window.sessionStorage` 的**取用**包在 `try/catch` 里，
`stashRestoreNotice` 又把 `setItem` 包了一层。两层都验过。

### `[探针 P3]` `setItem` 抛（配额满 / 写入被拦）→ `reload()` 照常发生 ✔

### `[探针 P2]` 重载后那一次挂载，storage 还在抛 → 顶栏画得出来，只是没有横幅，不白屏 ✔

### `[探针 P5]` `StrictMode` 下（`main.tsx` 生产就是这么跑的）

现有测试**没有一条在 `<StrictMode>` 里渲染过应用**，而 `RestoreNotice` 的正确性恰好依赖
StrictMode 的双跑语义（注释里也是这么论证的）。补跑了：
`<StrictMode>` 包起来渲染，**横幅正好一条**（不是零条、也不是两条），
`sessionStorage` 里那条确实被清掉了。**结论正确，只是这条论证此前没有检查兜着。**

### 一处观察（不是缺陷，但请知情）

storage 不可用时，作者得到的是：还原成功、页面重载、**什么都没说**——
也就是必修 1 的症状在那个环境里原样复发。实现方的立场（「回执是锦上添花」）我同意，
这不是行为缺陷；但代码和注释里都没写这一点。
真要兜的话有不依赖 storage 的做法（例如重载时带一个 `#restored` 片段），
**但这是产品判断，不是评审能替协调端做的决定。**

---

## 三 · 5 处装饰检查：**5 处都收干净了**，逐条验过；这一轮带进 1 处新的

### 收口确认（不是读注释，是跑出来的）

| 上一轮 | 怎么改的 | 我怎么验的 |
| --- | --- | --- |
| **1 · 阳性对照没有分辨力** | 改取 `role="group" aria-label="版本轴"` | `[探针 V1]`：世界观页取得到、**写作页取不到（抛）**。另核了渲染链——`VersionRail` 只经 `TensedEditor` → `ConceptCard` / `RelationCard` → `WorldWorkbench`，**确实只在世界观页出现**。这个对照现在真的能分辨屏幕 |
| **2 · 防混第 5 条抓不到字段透传** | `version` 工厂的 `packageTitle` 一律喂成真的时间点名「青绫抵司」 | `[探针 V2]`：把上一轮那个探针原样重跑一遍——`versionTitle` 换成 `(v) => v.packageTitle`，泄漏过滤器这次回的是 `["青绫抵司"]`（上一轮是 `[]`）。**同一个探针，上一轮抓不到、这一轮抓得到** |
| **3 · 钉住一句生产里画不出来的话** | 改成断言回执**被交给调用点**，另加一条端到端（点还原 → 断言 `sessionStorage` 里有回执） | 读了改法；协调端已验变异红 2 条，不重复 |
| **4 · `write_busy` 分支生产不可达** | **整支删掉**，并在 `reasonOf` 上方写清为什么不该加回来；防混用例的输入换成可达的 `invalid_response` | 核过 `versions.ts:165-197`：`write_busy` 已不在 `switch` 里，落到 `default` 的通用措辞。全仓剩下的两处都在 `writeQueue.ts`，那一处本来就带着「目前到不了、已上报」的注释，不属这一格 |
| **5 · 防混第 4 条不覆盖组件层** | 新增一条扫面板六屏的正文 + `aria-label` | `[探针 V3]`：把 `HistoryPanel.tsx` 复制一份、只改一个字（「正在读历史版本…」→「正在读版本…」，正是我上一轮举的那个例子），拿**现有那份测试文件的原样副本**去跑 → **红**，失败信息把违规那一屏原样打出来：`expected [ '历史版本×存一份正在读版本… 历史版本 关闭历史版本 这一份叫什么' ] to deeply equal []` |

新增那条扫描的下界也齐：`seen.length === 6`、六屏各有一句特征串、
外加 `seen.every(t => t.includes("历史版本"))`——**最后这句是真正的防空断言**，
扫到空串时它会先红，而不是让过滤器说「合规」。

### `[新增 · 不能红 1]` `restoreNotice.test.ts` 那条用例的名字，和它实际测的东西不是一件事

`restoreNotice.ts:34` 的注释点名的场景是：
「`sessionStorage` 在无痕窗口、或作者在浏览器里关掉了站点数据时**取用本身就会抛**，不只是回 null」。
`restoreNotice.test.ts:78` 那条用例就叫「storage 抛出来时三个函数都不炸」，
`throwingStore()` 的注释也写着「取用本身就抛，不是回 null」。

**但它测的不是那个。** 它把一个方法会抛的 `Storage` **当参数传进去**，走的是
`storeOf(store)` 的 `if (store !== undefined) return store` 那一支——
真正护住「取用就抛」的是 `storeOf(undefined)` 里那个 `try { return window.sessionStorage } catch`，
而**没有任何一条用例在不传 store 的情况下让取用抛出来**：
`restoreNotice.test.ts` 里 7 条全部显式传了 `fakeStore()` / `throwingStore()` / `null`；
其余用例都跑在 jsdom 正常的 `sessionStorage` 上，走不到那一支。

`[探针 P6]` 跑出来的：把 `storeOf` 里那三行 `try/catch` 换成 `return window.sessionStorage`，
**拿现有那份 `restoreNotice.test.ts` 的原样副本去跑 → 7 条全绿。**

这正是 `can-this-check-fail.md` 里的第 2 个形状：**用例名说的是 A，钉住的是 B。**
它今天不改变行为（那道护栏是对的，`[探针 P4]` 验过它确实工作），
但下一个人删掉那个 `try/catch` 时，没有任何东西会告诉他。

**怎么收**：给 `restoreNotice.test.ts` 加一条不传 store、把 `window.sessionStorage` 的 getter
改成会抛的用例（`[探针 P4]` 就是现成的写法）。**只加测试，不动实现。**

### 其余看过、判为不是问题的

- **`wordsOnScreen` 不扫 `placeholder` / `title` 属性。** 面板里有一处 `placeholder="给这一份起个名字"`
  （`HistoryPanel.tsx:242`），今天合规。写成 `给这个版本起个名字` 的话那条扫描抓不到。
  覆盖面的小缺口，**不是缺陷**，随手可补（`querySelectorAll("[placeholder]")` 一行）。
- **`entry.test.tsx:137` 「没有回执时顶栏不多出一条空横幅」没有阳性对照。** 它靠的是
  `render` 失败会抛。同 describe 里 `:102` 那条已经正面钉住了横幅会出现，**判为不是问题**。
- **两半分别钉、没有一条从「点还原」直通「看见横幅」。** 这是整页重载造成的天然接缝，
  实现方在注释里说了。两半共用同一个导出常量 `RESTORE_NOTICE_KEY`（两个测试文件都 import 它），
  所以**键改名不可能把两半劈开**——接缝是安全的。**判为不是问题。**
- **`RestoreNotice` 只挂在 `TopBar` 上。** 核过 `App.tsx`：全仓只有 `VariantA` 一个变体，
  没有「换个变体回执就没人读」的路径。

---

## 第二轮结论

**建议收口。行为缺陷 0 条。**

- 必修 1 的修法核过：`[探针 P1/P3]` 证实回执写失败时**还原照样成功、整页重载照常发生**，
  兜底设施没有权力否决主操作；`[探针 P5]` 补验了 `StrictMode` 下横幅正好一条。
- 上一轮那 5 处装饰检查**逐条验过收干净了**，其中 3 处（`[V1]` `[V2]` `[V3]`）是我用
  和上一轮同样的探针 / 变异重跑确认的：**同一个动作，上一轮不红，这一轮红。**
- 偶发失败**复现不出来**，98 次连跑 + 8 条泄漏面 + 两把余量尺都没抓到。

### 带走的遗留（两行）

1. **那次 `1 failed | 688 passed` 至今没有定位，也没有复现。** 我查过的范围与两处余量数字见上
   第一节。**根因未知。** 下一次出现时必须保留完整输出——这次查不下去，
   就是因为那一行里没有用例名。建议 verify 改成保留输出（`--reporter=junit --outputFile=…`）。
2. **`restoreNotice.test.ts:78` 那条用例名实测的不是它名字说的那件事**（`[探针 P6]`：
   拆掉 `storeOf` 的 `try/catch`，7 条全绿）。只加一条测试就能收，不动实现。

### 上一轮报过、仍未归属的（不属这一格）

`[问题 1]` 写作页「修订历史」抽屉。本轮按裁决只改了 kicker（「版本与恢复」→「本章修订」），
**`恢复这一版` 与「自动保存形成不可变修订」按裁决保留**。归属仍未定，请协调端带走。
