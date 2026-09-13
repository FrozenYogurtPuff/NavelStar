# 界面验收第 4 批评审（wtw-fe-ui4）

评审范围：base `1fbc794` → `70b79e8` / `70f8b95` / `8b50db1` / `e94bd47`。
评审者只写本报告，未修改实现代码或测试，未合并 `main`。

## 结论：返修

实现主体和第 2 条回归修复均有效，但不满足评审简报的收口硬要求：**每条改动必须配一个能把该改动打红的变异并实际重跑**。交付报告 `ui4-result.md` 明确记录 M9（`frontend/src/manuscript.ts:33-35`）和 M11（`frontend/src/variants/VariantAWrite.tsx:1763`）恢复旧内容后仍为全绿；因此这两项仍缺少能守住改动的测试证据，应返修后再验收。

## Findings

### F1（必须返修）：`paragraphs()` 改动没有可失败测试

- **位置**：`frontend/src/manuscript.ts:33-35`，尤其是 `return text.split(/\n\s*/);`。
- **问题**：本次交付修改了导出的 `paragraphs()`，但交付报告的 M9 变异实跑结果是“772 passed，一条没红”，并确认全仓只有函数定义、没有调用点。也就是说把该实现恢复到旧规则 `/\n\s*\n+/` 时，没有任何测试失败；这条修改没有回归守卫，未来可能静默漂移。
- **验证**：我核对了调用点：`grep -RIn ... 'paragraphs(' frontend/src` 只有 `frontend/src/manuscript.ts:33` 的定义；因此交付报告的 M9 结果可复核。完整 `cd frontend && npm run verify` 在当前实现上通过，但不能证明该函数修改被测试覆盖。
- **要求**：请增加直接调用 `paragraphs()` 的测试，或删除无调用且不需要的实现改动（若删除，需确保与产品口径/公共导出契约一致）；然后把旧规则作为变异实际运行，测试必须红并记录具体断言行。

### F2（必须返修）：文案改动没有可失败测试

- **位置**：`frontend/src/variants/VariantAWrite.tsx:1763`，文案由“范围始终按整段吸附”改为“范围按整段吸附，一次回车就是一段”。
- **问题**：交付报告的 M11 实跑结果是“772 passed，一条没红”，并说明全仓没有测试断言该文案。简报要求每条改动配能打红的变异；当前文案可能被误删、回退或改错而不产生测试失败。
- **验证**：我 grep 了相关文案，改文案仅出现在 `VariantAWrite.tsx:1763`，现有 `npm run verify` 虽然 24 文件 / 772 测试全绿，但不能守住该 UI 文案。
- **要求**：补一条与现有组件测试风格一致的可见 UI 文案断言，覆盖“一次回车就是一段”；将该字符串恢复为旧文案后实际运行并报告红断言行。

## 已核验且通过的项目

### 第 2 条点名组合与修复

`frontend/src/beatRangeDrag.test.tsx` 的组合符合简报要求：A 有四行范围、B 为 `null`、选区模式只拖第 3/4 行，断言的是未触碰的 A 前两行仍保留。四个测试均在修复后通过。

我在临时副本把 `frontend/src/manuscript.ts:45` 的 `*` 变异恢复为 `+`，运行 `npx vitest run src/beatRangeDrag.test.tsx`，实际结果为 **3 failed / 2 passed**：

- `beatRangeDrag.test.tsx:265`：四行应为四段，实际得到 1 段；
- `beatRangeDrag.test.tsx:253`（由测试调用于 `:278`）：A 范围变为 `null`；
- `beatRangeDrag.test.tsx:302`：句柄 `aria-valuemax` 与 `aria-valuemin` 均为 `1`。

这证明点名回归和地基测试确实能对根因变异打红；`beatRangeDrag.test.tsx:262` 翻为“回车即四段”符合已拍板的甲口径，不是 finding。

后端镜像也已核验：`backend/tests/conftest.py` 的 `finditer` 使用 `*`。我在临时副本将其恢复为 `+`，运行新增测试 `test_paragraph_ranges_mirror_splits_on_a_single_newline`，实际在 `backend/tests/test_seed.py:120` 失败（实际 `[(0, 23)]`，期望四个区间）。在当前实现从仓库根目录运行该新增测试及既有对齐测试，结果 **2 passed**。

### 第 1 条协作星标边界

- IME：`onCompositionStart` 显式调用 `markCaretMovedByInput()`；新增测试覆盖组合开始、候选期间和上屏后不出现。
- 无新增时间阈值：实现中只保留原有 `setTimeout(..., 3000)`；60 秒等待测试覆盖“不会因空闲阈值回来”。
- 既有豁免：`markerHovered` 与 `panelOpen` 条件仍保留；对应测试通过。
- 输入/主动定位行为：新增测试覆盖首字立即隐藏、连续输入保持隐藏、方向键和鼠标点击重新显示、3 秒淡出。

### 根因定位证据

交付报告给出了可复核的历史证据，我重新核对了关键范围：

- `git log -S 'const separator' --oneline --all -- frontend/src/manuscript.ts` 命中 `1427d33`；
- `git show --stat 0ca8cee` 显示仅后端四文件与生成的 `frontend/src/api/schema.ts`，无交互代码；
- `git diff --stat 542eca6^ 542eca6 -- frontend/src/PlainTextManuscript.tsx` 显示该提交确实改了组件，但交付报告还给出了父提交隔离复现证据，而非仅凭读 diff 猜测。

现象 A（句柄单档位）与现象 B（A 被清零）均由单个换行未被 `manuscriptParagraphRanges` 分段引起，测试分别覆盖；没有把后端生产代码误列为本批改动。

### 正则等价性补订

我对 `/\n\s*/g` 与 `/\n\s*\n*/g` 进行了独立穷举：使用 `a,b,空格,Tab,换行,CR,NBSP` 组成长度 0–6 的 823,543 个输入，比较所有匹配位置和匹配文本，未找到差异。因此 `manuscript.ts:35` 两种写法在该语义下等价；不过这不改变 F1 的测试覆盖缺口。

### 文案和种子口径

- `fixture.ts` 未修改；交付报告实测种子文本没有单个非空行换行，旧/甲模型切分结果相同，未发现该处含义回归。
- `VariantAWrite.tsx:1763` 的新增解释符合甲口径；其余“段落”文案未擅自全局改名，属于合理范围判断。但该判断必须由 F2 的 UI 测试守住。

## 验证命令与结果

1. `cd frontend && npm ci`：成功，仅补齐工作树缺失的已锁定依赖，不改源码。
2. `cd frontend && npm run verify`：成功。
   - `api:check`：schema matches；
   - `typecheck`：通过；
   - `test:run`：**24 files / 772 tests passed**；
   - `build`：Vite build 成功。
3. 仓库根目录 `python3 -m pytest backend/tests/test_seed.py -k 'paragraph_ranges_mirror_splits_on_a_single_newline or stored_beat_ranges_are_already_paragraph_aligned' -q`：**2 passed**。
4. 本批后端其余基线失败（如 `test_seed_holds_cards_and_unowned_panels_remain_empty` 的单跑顺序问题）未列为 finding，遵照简报说明为基线既有且不属于本批。

## 修改文件

仅新增本评审报告：`.trellis/tasks/archive/2026-09/08-25-wire-the-writes/research/ui4-review.md`。
