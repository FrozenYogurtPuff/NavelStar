# 评审 · 波 2 FE · 正文与节拍接上写入

- **被评审对象**：`d441a5a`「正文与节拍接上写入链」+ `e86bfed`「从真正的编辑器驱一条」
- **评审范围**：`git diff wire-the-writes..HEAD`
- **依据**：`design.md` §2.1 / §3.2；`research/write-path-contract.md` §5 / §5A / §5B；`spec/guides/can-this-check-fail.md`
- **结论**：**不通过。4 个 P1 阻断项、1 个 P2 验收缺口、1 组 P2 测试缺口。**
- **评审纪律**：未修改实现或正式测试；所有变异与探针均在单次 shell 内备份、运行、恢复。最终除本报告外工作区无改动。

---

## 1. Findings（按严重度排序）

### F1 · P1 · 尚在防抖中的 `keep` 正文会被结构写失败直接抹掉；范围则会留在屏幕但永远没发

**位置**：

- `frontend/src/session.tsx:1387-1430`：正文/范围以 `failureMode: "keep"` 进入 `chapterTextSlot.patch`
- `frontend/src/session.tsx:2039-2047`：换色、末尾跟随是立即发送的默认回滚写
- `frontend/src/api/writeQueue.ts:349-358`：回滚删除所有 `slot.keepFailed === false` 的 pending，并恢复该槽
- `frontend/src/api/writeQueue.ts:377-380`：`keepFailed` 只有等 keep job **自己已经发送并失败后**才会变成 true

**实际路径**：作者输入正文时，正文 job 先停在 300ms 防抖里，此时 `keepFailed` 仍是 false；作者紧接着点一次节拍换色，换色 PATCH 立即发送并失败，`rollBack()` 会先删掉正文 pending，再把正文恢复为已确认值。`keep` 的核心承诺因此只在“正文请求已经失败”后成立，在“正文还没轮到发送”时不成立。

**只读探针**：同一个 `act` 里先 `setDraftText`、再 `setBeatColor`，仅让换色 PATCH 返回 503。等待 `saveStatus === "error"` 后，新增段落已经从 `textOf(session)` 消失：

```text
expected ...\n\n防抖期间写下的一句。
received ...（新增段落不存在）
```

同根的范围探针：先 `setBeatRanges` 改成一个非空新范围，再立即让换色失败。新范围仍留在屏幕，但等待 400ms 后：

```text
PUT /chapters/c3/beat-ranges 次数：0（期望 1）
```

也就是说它既没回滚，也不再 pending；屏幕保留了一份 `queue.retry()` 已经无法重发的未落库状态（只有再制造一次正文/范围编辑才会重新建 job）。

**为什么现有测试没抓到**：`manuscript.test.tsx:508-523` 先等待正文请求自身失败，才触发另一片失败；那时 `keepFailed` 已经是 true。它没有覆盖“keep patch 仍在防抖中，结构写先失败”的窗口。

**要求**：修正共享队列对 pending keep job 的保护/重发语义，或在所有会抢先发送的结构入口前建立等价的顺序屏障；必须补上述正文与范围两个回归测试。只修某一个调用点会继续在其它立即写入口复现。

---

### F2 · P1 · 已成功清空为 `null` 的范围会被任意后续结构失败恢复成旧范围

**位置**：`frontend/src/session.tsx:1285-1300`，尤其 `:1294-1296`：

```ts
range: onScreen[id]?.find((item) => item.id === beat.id)?.range ?? beat.range
```

注释说要保留屏幕上的范围，但 `null ?? beat.range` 会回退到旧的已确认范围；`null` 在这里是合法业务值（“清空范围”），不是“没找到”。

**只读探针**：

1. 把 `b4` 的范围写成 `null`，等待范围 PUT 成功且状态为 saved；
2. 再换色，并让该 PATCH 返回 503 触发结构回滚；
3. 断言 `b4.range` 仍为 `null`。

结果：

```text
expected null
received { start: 0, end: 37 }
```

这不只是未保存草稿被打回：范围 PUT 已经成功，磁盘是 `null`，屏幕却恢复成旧范围，下一笔整组范围写还可能把旧值重新覆盖回磁盘。

**要求**：按“是否找到屏幕 beat”判断回退，不能用 `??` 判断合法的 `range` 值；补“成功清空 → 另一结构写失败 → 仍为 null”的测试。

---

### F3 · P1 · `addBeat` 的 POST 成功、交棒 PATCH 失败时，服务端新增节拍被本地回滚隐藏

**位置**：`frontend/src/session.tsx:1981-2010`。

`send` 先 `POST /chapters/{id}/beats`，成功后再 `PATCH /beats/{oldLast}`；但 `beatSlot.confirm` 只有两步都成功才执行。两个 HTTP 请求没有共同的服务端事务：第二步失败时，队列按整个 job 失败回滚本地，第一步已经成功创建的服务端行不会自动消失。

**只读探针**：假包接受 POST，只让旧末尾节拍的 handover PATCH 返回 503。观察到：

```text
请求顺序：POST /api/chapters/c3/beats
          PATCH /api/beats/b6
本地是否保留已 POST 的新 id：false
是否发出补偿 DELETE：false
```

真实后端的 `create_beat` 与 `update_beat` 也是两个独立事务，因此重载后新节拍会重新出现；它还可能与旧节拍同时 `tailFollowing=true`。现有测试只覆盖“POST 自己失败”（`:404-422`），没有覆盖第二步失败。

**要求**：在设计层明确并实现半成功语义：优先考虑服务端原子操作；否则必须补偿删除，或把每个成功响应分别推进 confirmed，使 UI 与磁盘一致。补“POST 200 + handover PATCH 失败”的回归测试。当前“一 job”注释不能提供跨 HTTP 请求原子性。

---

### F4 · P1 · 写作页没有失败横条，也没有任何可调用的“重试保存”入口

**位置**：

- `frontend/src/variants/VariantA.tsx:1280-1299`：`WriteErrorNotice` 只有“知道了”
- `frontend/src/variants/VariantA.tsx:1397`：该 notice 只挂在世界观 → 资料分支
- `frontend/src/variants/VariantA.tsx:1410-1412`：写作 surface 没有全局 notice
- `frontend/src/api/writeQueue.ts:528-532`：队列有 `retry()`，但生产代码没有任何 `queue.retry` 调用或 Session/UI 暴露

**真实 UI 探针**：在 `VariantA` 创作页第三章的 contentEditable 输入，所有请求返回 503；顶栏正确进入“未保存”，但：

```text
{ alert: false, retry: false }
```

`manuscript.test.tsx:484-500` 验证的是“作者再打一次字会顺带重发”，不是 design §3.2 要求的〔重试保存〕。作者停笔后没有按钮可以把原 pending 主动重发，也看不到“哪一样东西 / 当前状态 / 为什么”的横条。

**要求**：让失败横条在写作页可见，并把〔重试保存〕接到共享 `queue.retry()`；补一条真实 `VariantA` UI 测试：断后端输入 → 字仍在 → 顶栏未保存 → 横条与重试按钮可见 → 后端恢复后点击重试 → 正文及范围成功落库。

---

### F5 · P2 · 正文编辑器失焦不会立即 flush

**位置**：

- `frontend/src/PlainTextManuscript.tsx:89-116`：props 没有 commit/blur 回调
- `frontend/src/PlainTextManuscript.tsx:1235-1258`：contentEditable 只有 `onInput`，没有 `onBlur`
- `frontend/src/session.tsx:1442-1444`：实现注释也明确承认本波未接失焦

切章路径 `goToChapter` 会 flush（`:1446-1449`），但点击顶部导航、其它控件或单纯让编辑器失焦不会。冻结 fake timers 后输入并触发 `blur`，泵 8 轮 microtask，请求数仍为 0；只有 300ms timer 自然到点才会发。快速失焦后关闭应用仍可丢最后一句，未满足 design §2.1 / implement §2 的“切章 / 失焦立即 flush”。

**要求**：增加真正的编辑器 commit/blur 接线（或等价且覆盖所有离开编辑器路径的机制），并用 fake timers 测试 blur 自身触发发送，而非 `waitFor` 等到 debounce 自然结束。

---

### F6 · P2 · 两条硬约束仍可被错误实现绕过而 16 条 manuscript 测试全绿

#### F6.1 正文失败后的范围短路没有被直接断言

当前实现 `session.tsx:1408-1413` 是正确的：正文失败就 `return`，不碰范围。但我把它变异为“正文失败后仍 PUT ranges，最后仍返回原正文 failure”，完整 `manuscript.test.tsx` 结果仍是：

```text
Test Files 1 passed
Tests      16 passed
```

现有失败测试只看文本、错误句与状态，不看调用列表。请在正文失败用例中明确断言 `/beat-ranges` 调用数为 0。

#### F6.2 `renameBeat` 被误标 `failureMode: "keep"` 仍全绿

在 `renameBeat` 的 `beatSlot.patch` 上临时加 `failureMode: "keep"`，完整 16 条仍全绿，因为改名测试只覆盖成功合并，没有失败回滚。请补改名 PATCH 失败后标题恢复的用例。`addBeat` 与换色已有失败回滚用例；换色/末尾跟随经 `write()` 还受到队列拒绝 keep 的运行时守卫。

另外，现有“清空为 null”只测成功当下（未测后续 rollback）、`addBeat` 只测 POST 自己失败、正文失败测试只驱 Session（未驱真实横条/重试/blur）；这些空白分别让 F2–F5 全部在 672 条测试全绿时存在。

---

## 2. 必查清单逐条结论

| # | 结论 | 证据 |
|---|---|---|
| 1. 拖拽不发请求 / 只落一次 | ✅ **确认** | draft 与 commit 都调 `setBeatRanges`（`VariantAWrite.tsx:1793-1795`），同一 queue patch 防抖。把防抖替换成立即 `flushPending()`，对应测试红：收到 21 次 PUT、期望 1 次。 |
| 2. 正文先于范围，且正文失败不动范围 | ⚠️ **实现确认，测试未完全确认** | 同一个 `send` 内先 text、检查 `!stored.ok`、再 ranges（`:1403-1413`）。把 key 拆成 text/ranges 两个 job，顺序测试红（收到 3 次、期望 2 次）；但“失败仍发 ranges 且返回原 failure”变异 16 条全绿，见 F6.1。 |
| 3. `addBeat` 前 flush 正文 | ✅ **确认** | `:1950` 在读取当前正文/计算范围/POST 前。删掉该行，对应测试红，请求从预期 4 次变成仅旧 beat PATCH + create POST。 |
| 4. `keep` 只在正文那一个 job | ⚠️ **当前代码确认，保护不完整** | 生产代码仅 `session.tsx:1430` 一处 `failureMode: "keep"`；add/rename/color/tail 当前均默认 rollback。把正文 keep 改 rollback，断后端测试红；但 rename 错标 keep 仍 16 绿，且 pending keep 会被其它失败清掉，见 F1/F6.2。 |
| 5. 断后端字不消失、未保存、retry 能存 | ❌ **确认缺陷** | 单独让正文请求失败时，keep→rollback 变异会红，顶栏状态也正确；但 F1 可在请求发送前抹字，真实写作页没有横条和 retry（F4）。“下一次继续输入自动补发”不等于 retry 按钮。 |
| 6. 变更函数签名不变 | ✅ **确认** | `git diff --unified=0` 未改 `Session` 公共 mutation 签名；只新增传输函数与内部 helper/返回值。 |
| 7. 没有另写一套 | ✅ **确认** | `session.tsx` 只调用共享 `useWriteQueue`；没有新增 chain、timer、epoch 或失败措辞组装。`writeManuscript` 只是同一 job 的领域合并/发送函数。 |
| 8. `putBeatRanges` 使用 `Body<O>` | ✅ **确认** | `writes.ts:440-444`：`BeatRangesBody = Body<"put_beat_ranges...">`；`:492-496` 直接用该 body。 |
| 9. 测试守真东西 | ⚠️ **部分确认** | 去防抖、拆 job、删 addBeat flush、keep→rollback、断开真实编辑器接线均会让对应测试红；fixture 的 c3 为非空正文 + 3 个非空范围，不是 vacuous。但 F6 两个错误实现全绿，且 F1–F5 的集成边界未覆盖。 |

附带确认：生产 diff 未新增正文/范围日志；正文内容只在测试假包的内存 map 中保存，不进入错误消息或日志。

---

## 3. 变异与探针记录

| # | 临时改动 / 探针 | 结果 | 判断 |
|---|---|---|---|
| M1 | `slotPatch` 去掉 300ms debounce，逐次立即 flush | 🔴 1 test fail；21 次范围 PUT vs 1 | 拖拽请求数测试有力 |
| M2 | queue key 按 `textChanged` 拆成 text/ranges 两个 job | 🔴 1 test fail；3 次调用 vs 2 | 单 job/顺序测试有力 |
| M3 | 删除 `addBeat` 开头 `queue.flush()` | 🔴 1 test fail；正文与范围请求缺失 | addBeat 顺序测试有力 |
| M4 | manuscript job 的 `keep` 改为 rollback | 🔴 1 test fail；新增正文消失 | keep 测试有力 |
| M5 | 断开 `VariantAWrite.onTextChange → setDraftText` | 🔴 真实编辑器测试收到 0 请求 | `e86bfed` 新测试有力 |
| M6 | 正文失败后仍 PUT ranges，但仍返回原正文 failure | 🟢 16/16 | **测试缺口 F6.1** |
| M7 | `renameBeat` 错加 `failureMode: "keep"` | 🟢 16/16 | **测试缺口 F6.2** |
| E1 | pending 正文 + 立即换色失败 | 🔴 新段落被抹掉 | **实现缺陷 F1** |
| E2 | pending 非空范围 + 立即换色失败 | 🔴 UI 保留范围，但 400ms 后 PUT 数仍 0 | **实现缺陷 F1** |
| E3 | 成功清空范围 + 后续换色失败 | 🔴 `null` 变回 `{0,37}` | **实现缺陷 F2** |
| E4 | create 200 + handover PATCH 503 | 🔴 新 id 既未反映本地，也无补偿 DELETE | **实现缺陷 F3** |
| E5 | 真实写作页正文 503 | 🔴 顶栏未保存；`alert=false, retry=false` | **验收缺陷 F4** |
| E6 | fake timers 冻结 debounce 后触发 editor blur | 🔴 请求数 0 | **验收缺陷 F5** |

所有变异/探针结束后均用备份恢复，并逐文件 `git diff --exit-code` 确认还原。

---

## 4. 干净树验证

还原所有临时改动后运行指定命令：

```text
cd frontend && npm run verify

api:check  → src/api/schema.ts matches the backend's OpenAPI document.
tsc        → 通过
vitest     → 21 files passed, 672 tests passed
vite build → 56 modules transformed, build 成功
```

`git diff --check` 通过。写报告前 `git status --short` 与 `git diff --name-only` 均为空；交付后唯一新增/修改文件应为：

```text
.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/review-w2-manuscript.md
```
