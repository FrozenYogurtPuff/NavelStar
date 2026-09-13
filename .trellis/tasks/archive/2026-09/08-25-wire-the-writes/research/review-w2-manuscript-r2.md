# 通过

# 复审 · 波 2 FE · 返修第二轮

- **被评审对象**：`9a5d144`「返修 F1/F2/F3/F5/F6」+ `1611b7c`「把失焦监听那条注释里对 focusout 的说法改准」
- **评审范围**：`git diff e86bfed..HEAD`（仅 `frontend/src/session.tsx` + `frontend/src/manuscript.test.tsx`）
- **第一轮报告**：`git show wire-the-writes:.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/review-w2-manuscript.md`
- **结论**：**通过。** 本轮范围内的 5 项（F1/F2/F3/F5/F6）全部已修，且每一项的修复都能被反向变异打红；新加的 6 条测试逐条证伪成功。`npm run verify` 全绿。**F4 按约定不在本轮范围，确认实现方一行没动它。**
- **另记 5 条不阻断的观察**（N1–N5），其中 N1、N2 是 P2，建议随 F4 那一波一起处理。
- **评审纪律**：未修改任何实现或正式测试。所有变异与探针都在单次 shell 内备份、运行、还原；探针测试写在临时文件 `src/__r2probe.test.tsx`，用完删除。交付时 `git status --short` 与 `git diff --exit-code` 均为空，唯一新增文件是本报告。

---

## 1. 逐条回应第一轮的 findings

| # | 结论 | 一句话 |
|---|---|---|
| F1 | ✅ **已修，修法成立** | 两半都是承重的，各自都能被打红；且是队列层的通用修法，不是补某一个调用点 |
| F2 | ✅ **已修** | `held === undefined ? beat.range : held.range`，`null` 不再被当成「没找到」 |
| F3 | ✅ **已修，拆开后没有留下新的中间态** | 磁盘层面那个「两个 tailFollowing」在拆开**之前**就已经存在；拆开只是把它如实显示出来 |
| F4 | ⛔ **不在本轮范围** | 确认未被顺手动过（见 §5） |
| F5 | ✅ **已修** | 捕获阶段的 document `blur`；测试冻结假计时器，分得出「失焦发的」和「防抖到点发的」 |
| F6 | ✅ **两个缺口都补上了** | 第一轮全绿的 M6/M7 两个错误实现，现在各打红一条 |

---

### F1 · 已修 · 尚在防抖中的 `keep` 正文会被结构写失败抹掉

**改法**（`session.tsx:1309-1345` + `:1362-1400`）：

1. 正文那一槽的 `restore` **不再把正文放回**，只把链给的已确认值记进 `rolledBackManuscriptRef`；
2. 节拍那一槽的 `restore` 在放回结构之后拿它对一次账，`sameManuscript` 说对不上的章重新 `writeManuscript()` 排一次 job。

**成立。** 关键在于它修的是**队列回滚这一层**，不是某一个抢先发送的入口。第一轮的要求原话是「只修某一个调用点会继续在其它立即写入口复现」——探针 P6 换成另一个立即写入口 `setBeatTailFollowing` 验证：

```text
P6 urls: ["/api/beats/b4","/api/chapters/c3/text","/api/chapters/c3/beat-ranges"]
P6 text kept: true
```

`b4` 那一下失败了，正文照样在回滚之后被重新排出来发掉。第一轮 E1/E2 两个探针的场景现在是两条正式测试。

**两半都是承重的**（见 §3 的 M1、M2）：只回退「restore 不再放回」这一半，3 条红；只回退「对账重排」这一半，也是 3 条红。没有一半是装饰。

**关于顺序依赖**（协调端点名要查的那一条）——见 §4，单列。

---

### F2 · 已修

`session.tsx:1370-1379`：

```ts
const held = onScreen[id]?.find((item) => item.id === beat.id);
return { ...beat, range: held === undefined ? beat.range : held.range };
```

判据从「范围的值是不是 nullish」换成「屏幕上还有没有这个节拍」，正是第一轮要求的那一条。第一轮 E3 探针现在是正式测试「已经存进去的『清空范围』，不会被后来的结构失败变回旧范围」。把它改回 `held?.range ?? beat.range`（M4），该条红。

---

### F3 · 已修，拆开后没有留下新的中间态

**改法**（`session.tsx:2127-2168`）：`addBeat` 从「一个 job 里 POST 完再 PATCH」拆成两次提交：`beatSlot.write` 发 POST，之后 `writeBeatPatch(handedOver.id, …)` 发交棒。原注释承诺的跨 HTTP 请求原子性被明确撤回，注释里写了为什么给不了。

**「有没有留下新的中间态」——逐个失败面查过：**

| 失败面 | 屏幕 | 磁盘 | 对得上？ |
|---|---|---|---|
| POST 失败 | 新节拍撤掉、旧节拍仍跟随 | 什么都没有 | ✅ 探针 P1：urls 只有 `["/api/chapters/c3/beats"]`，**没有**多排一次整组范围写 |
| POST 成功、交棒失败 | 新节拍在、旧节拍仍跟随 | 同上 | ✅ 探针 P2：`[{b4,false},{b5,false},{b6,true},{新,true}]`，并自动补发一次整组范围把新节拍的范围落库 |
| 两步都成 | 正常 | 正常 | ✅ 原有测试 |

**「两个 tailFollowing 同时为 true」不是拆开引入的新状态。** 拆开之前，POST 200 / PATCH 503 时磁盘上就已经是这两行（那正是第一轮 F3 的探针 E4 观察到的），区别只是当时屏幕把新节拍藏了起来。核过它是惰性的：

- 后端只存不用——`backend/storage.py:78` 没有唯一性约束，`backend/manuscript.py` 里没有任何基于 `tail_following` 的推导；
- 前端只读**最后一个**节拍的这个标志（`session.tsx:2005` 的 `beats.at(-1)`），排在前面的陈旧 `true` 读不到；
- 界面根本不显示它（`grep tailFollowing src/variants` 无命中）。

所以：拆开没有制造新的中间态，它把一个既有的、藏起来的中间态变成显示出来的。这个方向是对的。**残留见 N1。**

---

### F5 · 已修

`session.tsx:1582-1595`：`document.addEventListener("blur", …, true)`，判据是「target 是不是一个能打字的地方」（`isContentEditable` / `contenteditable` 属性 / `textarea` / `input`）。

测试是有力的：它**冻住** 300ms 那个计时器（`vi.useFakeTimers()`），只泵 8 轮微任务、一格时间都不推进，然后断言两个请求已经出去。第一轮点名的「用 `waitFor` 等就分不出失焦发的和防抖到点发的」这个坑避开了。把 `if (typable) queue.flush()` 变成永假（M6），该条红。

`1611b7c` 那条注释订正核过了：捕获阶段的 `blur` 确实收不到 `focusout`，两者是不同事件；选 `blur` 的理由（`fireEvent.blur` 只发这一个）也成立。**注释里另有一处仍不准，见 N4。**

---

### F6 · 两个缺口都补上了

- **F6.1**：正文失败用例现在多一句 `expect(of(calls, "/beat-ranges")).toHaveLength(0)`。把「正文失败后仍 PUT ranges、但仍返回原正文 failure」这个第一轮全绿的错误实现重做一遍（M7），该条红。
- **F6.2**：新增「改名没成就把名字改回来」。给 `renameBeat` 错标 `failureMode: "keep"`（M8，即第一轮的 M7），该条红。

---

## 2. 新加的 6 条测试，逐条证伪

第一轮教训的原话是「返修可能只是加了一批同样不会失败的检查」。6 条全部单独打红过，没有一条是靠别的条陪绑：

| 新测试 | 打红它的变异 | 观察到的红 |
|---|---|---|
| 离开正文框就立刻发，不等那 300ms | M6 `if (typable && false) queue.flush()` | 请求数 0 ≠ 期望 2 |
| 新建成功、交棒没成时，屏幕上留着的是包里真有的那一份 | M5 合回一个 job | 新 id 不在屏幕上 |
| 改名没成就把名字改回来 | M8 `renameBeat` 错标 `keep` | 标题停在「改不进去的名字」 |
| 正文还压在防抖里时别人失败了：字还在，而且照样会发出去 | M1 / M2 / M3 三种都红 | M1 字被抹掉；M2/M3 `/c3/text` 0 次 |
| 范围还压在防抖里时别人失败了 | M1 / M2 / M3 | 同上 |
| 已经存进去的「清空范围」，不会被后来的结构失败变回旧范围 | M4 换回 `?? beat.range` | `null` 变回 `{0,37}` |

另外那句加进旧测试的 `expect(of(calls, "/beat-ranges")).toHaveLength(0)` 由 M7 打红。

**假包本身仍然是有牙的**：它照抄了 `backend/manuscript.py` 的三条校验（范围要落在**已存**正文里、一章的范围要整组给齐、组内不许重叠）。这一点在本轮尤其要紧——回滚末尾那次自动对账如果算错了节拍集合，假包会当场回 422「must contain exactly the chapter beats」，不是默默点头。

---

## 3. 变异与探针记录

所有变异都在 `frontend/src/session.tsx` 上做，跑 `npx vitest run src/manuscript.test.tsx`（22 条）。

| # | 临时改动 | 结果 | 判断 |
|---|---|---|---|
| M1 | 正文那一槽的 `restore` 重新放回正文（回退 F1 前一半） | 🔴 3 fail | F1 前一半承重 |
| M2 | 删掉 `beats.restore` 里的对账重排块（回退 F1 后一半） | 🔴 3 fail | F1 后一半承重 |
| M3 | **行为无关的纯重排**：交换 `chapterTexts` / `beats` 两处 `queue.register` 的先后 | 🔴 3 fail | 顺序依赖**没有**悄悄失效，见 §4 |
| M4 | `held === undefined ? … : …` 换回 `held?.range ?? beat.range` | 🔴 1 fail | F2 承重 |
| M5 | `addBeat` 合回一个 job（POST 成功再 PATCH） | 🔴 1 fail | F3 承重 |
| M6 | 失焦监听里的 `queue.flush()` 变成永不执行 | 🔴 1 fail | F5 承重 |
| M7 | 正文失败后仍 PUT ranges，但仍返回原正文 failure（＝第一轮 M6） | 🔴 1 fail | F6.1 缺口已补 |
| M8 | `renameBeat` 错标 `failureMode: "keep"`（＝第一轮 M7） | 🔴 1 fail | F6.2 缺口已补 |

只读探针（临时测试文件，跑完删除）：

| # | 探针 | 观察 | 判断 |
|---|---|---|---|
| P1 | 建节拍 POST 失败 | urls 只有 `/c3/beats`；没有多出的整组范围写 | 对账在「屏幕已经和包里一致」时正确不动 |
| P2 | POST 成功 + 交棒 503 | 新节拍留在屏幕、旧的仍 `tailFollowing`、自动补一次整组范围；**末态 `saved` / `writeError: null`**；`retry()` 补不回交棒 | F3 数据面成立；**报警面见 N1** |
| P3 | 对账重排出来的 job 自己也 503 | 整组范围只试 1 次，没有第二次；范围仍在屏幕上 | keep 模式不触发自身回滚，**没有死循环** |
| P4 | 连着两次结构失败（b5、b4 都 503），中间压着正文 | urls `[b5, b4, /c3/text, /beat-ranges]`；字保住 | 第二次回滚不会把第一次排出来的重发吃掉 |
| P5 | F1 场景走完之后看横条 | 失败当下 `error` + 换色失败那句；800ms 后 `saved` + `null` | **N1** |
| P6 | 换一个立即写入口（`setBeatTailFollowing`） | 正文照样发出去 | F1 是通用修法，不是点补 |
| P7 | 同一批里正文成功 + 改名失败 | 字保住、标题还原、`error` 一直挂着 | 正常，无对账多余写 |
| P8 | pending 正文 + 建节拍 POST 失败 | urls `[/c3/text, /beat-ranges, /c3/beats]`；字保住、节拍回到 3 个 | `addBeat` 开头那次 flush 与对账不打架 |
| P9 | **给 `renameBeat` 标 keep 并让它失败一次**，之后再走 F1 那条路 | `/c3/text` **0 次**，字留在屏幕上再没人发它 | **N2** |

---

## 4. 专项：F1 的顺序依赖到底脆不脆

协调端点名要查的一条。分三层答。

**一、依赖是真的，而且承重。** `writeQueue.rollBack()`（`writeQueue.ts:349-358`）按登记顺序调各槽的 `restore`。正文那一槽只**写** `rolledBackManuscriptRef`，节拍那一槽**读并清空**它——顺序反过来，节拍那一槽读到的是 `null`，`if (held === null) return` 直接走人，对账根本不跑。

**二、但它不会悄悄失效。** M3 做的正是「行为无关的纯重排」——把两个 `queue.register(...)` 的属性顺序对调，一行逻辑都没改。结果 **3 条测试红**：

```text
× 新建成功、交棒没成时，屏幕上留着的是包里真有的那一份
× 正文还压在防抖里时别人失败了：字还在，而且照样会发出去
× 范围还压在防抖里时别人失败了：范围还在，而且照样会发出去
```

代码里也有一段专门写这条顺序的注释（`session.tsx:1345-1355`），把「反过来会 422」的后果讲明白了。所以按 `can-this-check-fail.md` 的判据：这个纯重排**不是**对测试不可见的，红是可达的。

**三、失效之后的形态确实脏，值得一提。** 顺序反过来时 `rolledBackManuscriptRef` **永远没人清**：节拍那一槽先跑、读到 `null` 就返回，正文那一槽随后把快照写进去并一直留着；下一次回滚时节拍那一槽读到的是**上一次**的陈旧快照，拿它对账。这不是「功能没了」，是「拿过期的账本对账」。测试挡住了，但如果哪天挡不住，症状会很难查。

**结论：顺序依赖是脆的设计、但不是没人看着的设计。** 不阻断本轮。建议（不阻断）：把「写快照」和「读快照」收进同一个槽的 `restore`，或者在正文那一槽的 `restore` 里排一个微任务做对账，让顺序从「隐式约定」变成「结构上不可能反」。

**顺带查到一个更值得防的邻居：见 N2。**

---

## 5. F4 确认未被顺手动过

按约定不判它，只确认没被碰：

- `git diff e86bfed..HEAD --name-only` 只有 `frontend/src/session.tsx` 与 `frontend/src/manuscript.test.tsx`，`VariantA.tsx` 一行没动；
- `WriteErrorNotice` 仍然只挂在 `VariantA.tsx:1397` 的世界观 → 资料分支，写作 surface 上仍然没有；
- `grep -rn "retry" src/session.tsx src/variants/VariantA.tsx` 只命中一句注释——`queue.retry()` 在生产代码里**仍然没有任何调用点**，`Session` 上也没有暴露任何重试入口。

干净。F4 原样留给 `wtw-fe-w1-write-queue` 的横条合入之后。

---

## 6. 新观察（不阻断本轮）

### N1 · P2 · 回滚触发的自动对账成功之后，刚才那条失败横条会自己消失

`writeQueue` 的 `handleSuccess` 在没有槽挂着 keep 失败时会 `failed = false` + `onFailure(null)`，链空了就报 `saved`。这一条本身是既有语义（任何一次后续成功都会收横条）。**新的是：对账重排把「后续成功」变成了回滚自己自动排出来的**，作者一根手指都没动。

探针 P5（正是 F1 那个场景）：

```text
失败当下: error | 节拍「未拆的信」的改动没能存进包里，刚才的改动已经还原。原因：连不上本机服务…
对账之后: saved | null
```

探针 P2（F3 那个场景）更彻底——交棒 PATCH 永久失败、`retry()` 也补不回来（`retry()` 只重发合并器里的项，而交棒走的是 `write`，压根不在合并器里），而末态是 `saved` / `writeError: null`，界面又不显示 `tailFollowing`：**这一下失败在作者那边不留任何痕迹。**

说句公道话：从队列自己的语义（`saved` ＝「屏幕上的东西和磁盘上的一样」）看，这两处报 `saved` 都**是准的**——换色回滚了、屏幕和磁盘都是旧色；交棒没成、屏幕和磁盘都是「两个都跟着末尾」。丢的不是数据，是**作者的意图**和**失败的解释**。

不阻断的理由：数据面对得上，且这一条的落点在 F4 那条横条上——横条还没接。**但请连着 F4 一起想**：横条一旦接上，它会在最需要出现的那个场景（正文压在防抖里 + 结构写失败）里 300ms 后自己消失。

### N2 · P2 · F1 的保护耦合在「节拍那一槽永远不会 keepFailed」上，而守这条的是一条只管 `renameBeat` 的测试

`rollBack()` 会跳过 `keepFailed` 的槽。节拍那一槽一旦挂上 keep 失败，它的 `restore` 就不跑——对账也就不跑（因为对账住在里面），而正文那一槽的 `restore` 该跑还是跑，`rolledBackManuscriptRef` 还会留下一份没人清的陈旧快照。

探针 P9 实测（先让一个被标成 keep 的改名失败一次，再走 F1 那条路）：

```text
P9 全部 urls: ["/api/beats/b5","/api/beats/b4","/api/beats/b5"]
P9 字还在屏幕上: true
P9 正文发出去了: 0
```

**F1 原样复发**——字留在屏幕上、包里没有、再没有人会发它。

今天不可达，两道闸都在：`slotWrite` 见到 `keep` 直接 throw（`writeQueue.ts:481-487`），而合并器那条路上唯一的节拍 job 是 `renameBeat`，F6.2 新加的测试正好守住它。但守住的是 **`renameBeat` 这一个点**，不是「节拍那一槽不许 keep」这条不变量。波 3/波 4 接计划树、时间轴时如果给某个节拍 job 标了 keep，这条测试不会响。

建议（不阻断）：把对账从 `beats.restore` 里搬出来，让它不依赖任何一个槽的 `restore` 是否被跳过——例如放在 `rollBack()` 收尾处、或由正文那一槽排一个微任务。这一条同时把 §4 的顺序依赖一起解决掉。

### N3 · P3 · 登记顺序依赖（详见 §4）

不悄悄失效（3 条红），但失效形态是「拿陈旧快照对账」，建议结构化掉。

### N4 · P3 · 失焦那条注释里「切标签页」不在覆盖范围内

`session.tsx:1570` 列的四条走法里，**「切标签页」这条元素级 `blur` 收不到**：浏览器切标签时失焦的是 window，`document.activeElement` 不变，聚焦的元素不发 `blur`。另外三条（点顶栏、点右栏、按 Tab）都对。`1611b7c` 已经订过一次这条注释里的措辞，这是同一段里剩下的一处。不影响行为——那条路上仍有 300ms 防抖兜着——只是注释比实际承诺得多。

### N5 · P3 · `confirm` 新读了 `held[targetChapterId]`，键缺失会抛

`session.tsx:1521-1533` 现在读 `previous.text` / `previous.ranges`（返修前的 `confirm` 不读 `held` 里的旧值）。`initial` 按挂载那一刻的 `work.chapters` 铺满，而项目里没有运行时新建章节的路径（`grep addChapter|createChapter|insertChapter` 无命中），所以今天不可达。只有「`work` 换成另一部作品而组件不重挂」才会走到——`reservedSlotsRef` 那套本来就假定登记只发生一次，属于同一个既有前提，记一笔备查。

---

## 7. 干净树验证

还原所有临时改动、删除探针文件之后：

```text
$ git status --short && git diff --exit-code
（空）

$ cd frontend && npm run verify
api:check  → src/api/schema.ts matches the backend's OpenAPI document.
tsc        → 通过
vitest     → Test Files 21 passed (21)
             Tests      678 passed (678)      # 第一轮是 672，+6 条新测试
vite build → 56 modules transformed，built in 1.75s
EXIT=0
```

交付后工作区唯一新增文件：

```text
.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/review-w2-manuscript-r2.md
```
