# 波 1 补评审：资料收编进写入链 + 顶栏三档

评审提交：`b29d9e6`（当前 `HEAD` 即该提交）  
评审依据：`research/write-path-contract.md`、`design.md`、`prd.md`、`.trellis/spec/guides/can-this-check-fail.md`、`.trellis/spec/guides/mutation-verification-guide.md`

## 结论

**需返修，发现 2 个行为缺口。** 全量验证为绿，且任务单点名的两次反向变异都能把对应测试打红；但防抖待发期间顶栏仍会错误显示「已保存」，失败横条也仍只挂在资料页且顶栏红点不可点击，均与本任务设计不符。

本轮只写此评审报告；没有修改实现或测试。所有反向变异均从 `$TMPDIR` 备份恢复，恢复后重新跑过目标测试与完整 `npm run verify`。

---

## Findings

### F1 · 高 · 防抖里已有待发补丁时，顶栏仍显示「已保存」

**依据**：`design.md:162-166` 明定 `saving` 包括「链上有未完成的写入，**或防抖里有待发的补丁**」。

**现状**：

- `frontend/src/api/writeQueue.ts:501-514` 的 `slotPatch()` 只把补丁放进 `pending` 并启动定时器，没有发出 `status("saving")`。
- `status("saving")` 只在 `submit()` 的 `frontend/src/api/writeQueue.ts:419-422` 发生；也就是 300ms 到期或 `flush()` 之后才发生。
- `frontend/src/api/writeQueue.ts:434-438` 宣告 `saved` 时只看 `outstanding === 0 && !failed`，没有确认 `pending.size === 0`。因此另一笔即时写入成功时，也可能在仍有防抖补丁的情况下把顶栏写回「已保存」。
- `saveStatus.test.tsx` 只用 `insertMaterial()` 的即时 POST 验三档，没有覆盖 `updateMaterial()` 进入防抖但尚未发请求的窗口。

**影响**：作者刚改完资料正文的 300ms 内，屏幕已经与磁盘不同，顶栏却仍给出绿色「已保存」；这正是接入保存指示要消除的假承诺。后续正文、节拍接入同一合并器后，影响会扩大到主要写作路径。

**返修要求**：待发补丁入队即进入 `saving`；只有 `outstanding === 0`、`pending.size === 0` 且没有失败时才可进入 `saved`。补一条行为测试：修改资料正文后、未推进 `WRITE_DELAY` 前，断言尚未发 PATCH 但顶栏已经是「保存中」；另应覆盖即时写入成功不能越过仍待发的补丁宣告「已保存」。

### F2 · 高 · 失败横条没有扩成共用入口，顶栏「未保存」也不可点击

**依据**：

- `design.md:166` 明定红色「未保存（可点）」，点击后滚到横条。
- `design.md:170` 明定把现有资料专用横条扩成四片共用。

**现状**：

- `frontend/src/variants/VariantA.tsx:187-190` 的 `SaveDot` 仍是普通 `<span>`，没有按钮语义、点击处理或滚动目标。
- `frontend/src/variants/VariantA.tsx:1280-1299` 的 `WriteErrorNotice` 没有供顶栏定位的 ref/id。
- `frontend/src/variants/VariantA.tsx:1397` 仍只在 `worldPane === "material"` 的分支渲染 `WriteErrorNotice`。卡片写入已经接在同一队列上；卡片失败时会回滚并把顶栏置红，但作者在设定页看不到「哪一样 / 什么状态 / 为什么」的详细横条，也不能从红点跳过去。未来波 2/3/4 接入后同样会被这个布局隐藏。
- 现有测试只断言红点文字，没有断言错误状态可导航到可见横条，也没有从设定卡失败路径验证横条可见。

**影响**：顶栏只能说「未保存」，却不能履行设计中的恢复入口；对非资料写入，服务端 detail 和具体回滚说明实际上不可见。

**返修要求**：把失败横条提升到四片都可见的共享位置（或提供等价的跨片可达机制），给它稳定的滚动目标，并让错误态的顶栏指示成为可访问的可点击控件。补一条设定卡失败的 UI 测试，断言当前页面能看到详细横条；再断言点击顶栏「未保存」会定位到该横条。

---

## 必查清单逐条回应

### 1. `materials.test.tsx` 一行未改 —— **确认**

执行：

```zsh
git diff 0f9d478..b29d9e6 -- frontend/src/materials.test.tsx
```

输出为空；另用 `git diff --quiet` 确认退出码为 0。

### 2. 资料行为真的没变；无条件 `confirm` 必须红 —— **确认**

临时把 `frontend/src/api/writeQueue.ts` 的成功守卫改成：取得 `result` 后先无条件执行 `confirm()`，成功分支不再重复执行，然后只跑原封未动的：

```zsh
cd frontend && npm run test:run -- src/materials.test.tsx
```

命令非零，目标行为断言明确变红，包括：

- `puts the text back...`：`materials.test.tsx:200` 期望正文恢复为原值，实际仍是「存不下去的改动」；
- `takes a new card back off...`：`materials.test.tsx:217` 期望列表回到 5 项，实际为 6 项；
- `brings a deleted card back...`：期望删除失败后恢复原列表，实际仍少一项。

这些断言直接命中了「失败不能推进已确认值，否则回滚落点错误」，不是邻近断言。恢复文件后同一测试文件 `20 passed`。

### 3. `session.tsx` 只剩一份写入机制 —— **确认**

在提交树中搜索旧私有机制标识：

- `materialChainRef`
- `materialEpochRef`
- `confirmedMaterialsRef`
- `pendingMaterialPatchesRef`
- `materialTimerRef`
- `writeMaterials`
- `MATERIAL_WRITE_DELAY`
- `rollBackMaterials`

均为 0 处。排除测试后，生产代码里的 `useWriteQueue` 实现只有 `frontend/src/api/writeQueue.ts:305` 一处；`session.tsx` 只有一次消费该 hook，没有遗留私有链、防抖、epoch 或已确认快照死代码。

### 4. 搬家时踩坑注释没丢 —— **确认**

关键理由均随机制迁到 `frontend/src/api/writeQueue.ts`：

- 串行与响应乱序：`:316-320`；
- epoch 丢弃失败后排队写：`:322-326`，提交前后双检查：`:404-409`；
- 已确认值不是 per-change 快照：`:270-279`；
- 防抖节奏与失焦立即提交：`:153-166`、`:290-296`。

`session.tsx:1183-1191` 也保留了搬迁索引，说明资料槽现在只负责本片形状、恢复与初始值。

### 5. 顶栏三档能证伪 —— **反向变异确认；但状态机仍有 F1 缺口**

临时把 `frontend/src/variants/VariantA.tsx` 的 `SaveDot` 写死为绿色「已保存」，只跑：

```zsh
cd frontend && npm run test:run -- src/saveStatus.test.tsx
```

结果 `3 failed | 1 passed`，具体为：

- `expected '已保存' to contain '保存中'`；
- 两条 `expected '已保存' to contain '未保存'`（普通失败与 409）。

因此测试确实能证伪“组件完全写死”；不是只证明三段文案各自渲染得出来。恢复后目标测试重新全绿。**不过它没有覆盖防抖待发阶段，详见 F1。**

### 6. 失败措辞：人话在前、detail 追加在后，且只组装一份 —— **确认**

生产代码搜索结果：

- `failureSentence` 的定义仅 `frontend/src/api/writeQueue.ts:256`；
- 调用组装仅 `frontend/src/api/writeQueue.ts:385`；
- `服务说：` 的生产实现仅 `frontend/src/api/writeQueue.ts:217`。

`stateClauseOf()` 先说明对象与当前状态，`reasonOf()` 再给人话原因；`not_found`、`duplicate_id`、`write_busy` 等把 detail 放在人话之后。`unreachable` 不追加网络栈 detail 是规格明确的例外。没有在 `session.tsx` 或 `VariantA.tsx` 找到第二份失败句子组装。

### 7. 波 2/3/4 只注册槽、没接变更函数 —— **确认**

`session.tsx:1242-1314` 登记 `chapterTexts`、`beats`、`planNodes`、`timeNodes`、`chapterTimePoints`，全部显式 `live: false`，返回类型为 `ReservedSlot`，没有 `write` / `patch` / `commit`。`session.tsx` 的写 API import 仍只有已在先前线落地的卡片与本波资料 API；没有正文、节拍、计划树、时间轴写 API 接线，也没有这些片的 `failureMode` 调用。

---

## 验证记录

恢复全部反向变异后执行：

```zsh
cd frontend && npm run verify
```

结果：

- OpenAPI：`src/api/schema.ts matches the backend's OpenAPI document.`
- TypeScript：通过；
- Vitest：`20 passed`，`639 passed`；
- Vite build：通过。

全绿只说明当前检查均通过；F1/F2 是现有测试未覆盖的规格缺口，不因全绿而消失。

## 本轮状态词

- **确认**：必查 1、2、3、4、6、7；必查 5 的“写死能打红”部分。
- **需返修**：F1、F2。
- **已修**：本轮为首次补评审，无返修回合。
- **误报**：无。
