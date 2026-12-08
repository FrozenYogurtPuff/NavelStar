
# 正文 selection 回归（selection 子项）

## 实际链路（2026-09-21）

- `frontend/src/PlainTextManuscript.tsx:717-760`：`syncSelection()` 从 contenteditable 的原生 `window.getSelection()` 读取 Range，经 `rangeOffset()` 生成 `ManuscriptSelection`。
- `frontend/src/variants/VariantAWrite.tsx:3442,3814-3890`：`session.selection` 进入 `useContextList()`，`quotedText(selection)` 同时喂正文引用条与 context list。
- `frontend/src/variants/VariantAWrite.tsx:2248-2258`：`renderContextList(list)` 作为 `CollabThread.contextText`，因此发送正文与引用使用同一选区来源。
- `frontend/src/agent/CollabThread.tsx:1256-1390`：Composer 聚焦/发送本身不清原生 selection；发送链由 `sendHere()` → `send()` 读取当前 `params.current.contextText`。
- 原根因：正文换章/外部文本变化的 layout effect 在 `PlainTextManuscript.tsx:788-793` 调 `resetFocus()`，旧实现只 `removeAllRanges()` 并上报 `null`；焦点移到 Composer 后没有独立、可观察的选区视觉层。

## 隔离副本与旧实现红测

隔离副本：`.worktree/live-preview-validation`；不复制 `data`，隔离 `HOME`、`NAVELSTAR_CONFIG_HOME`、`XDG_CONFIG_HOME`、npm cache；未启动、未停止作者的 5174/8000。

红测文件（先于修复写入）：`.worktree/live-preview-validation/frontend/e2e/selection-regression.spec.ts`，后来同步为正式测试 `frontend/e2e/selection-regression.spec.ts`。

命令：

```sh
cd .worktree/live-preview-validation/frontend
HOME=../.isolated-home NAVELSTAR_CONFIG_HOME=../.isolated-config \
XDG_CONFIG_HOME=../.isolated-xdg npm_config_cache=../.npm-cache \
NAVELSTAR_PYTHON=/Users/froyo/.local/share/mise/installs/python/3.11.15/bin/python3 \
npx playwright test --config=e2e/playwright.config.ts e2e/selection-regression.spec.ts
```

结果：exit 1（旧实现未进入 Chromium 断言；隔离环境起后端前置检查失败）。关键阻塞：指定 Python 缺 `typing_extensions`，因此 `import fastapi, uvicorn` 失败；第一次未带完整隔离环境的尝试还被 `lib/guards.ts` 报作者全局 settings sha 变化，随后命令已补齐隔离 `HOME/config/XDG`。该红不能作为 selection 行为红证据，只能作为环境阻塞记录；没有以 jsdom 冒充浏览器证据。

## 最小修复

`frontend/src/PlainTextManuscript.tsx:595-596` 新增保存的 `{chapterKey,text,from,to}` 与 `selectionVisuals`；`syncSelection()`（约 `:766-776`）只在真实非空选区保存 fingerprint 并量 Range；`measureSelectionVisuals()`（约 `:623-640`）在重绘/resize 时按同一 offsets 重量，文本 fingerprint 改变或 chapter 改变即清除；`resetFocus()`（约 `:614-621`）仍清除选区，这是正常点击清除/换章语义，同时清 overlay。DOM overlay 在约 `:1737-1745`，`data-selection-overlay` 可由真实浏览器观察。

选择不改 `session.selection`、`useContextList` 或 `CollabThread` 合同：发送 `contextText` 仍来自同一 `renderContextList(list)`。

## 验证（2026-09-21 更新）

- 生产 `cd frontend && npm run typecheck`：exit 0。
- 生产 `cd frontend && npx tsc -p e2e/tsconfig.json --noEmit`：exit 0。
- 生产 focused：`npm run test:run -- src/ManuscriptToolbar.test.tsx src/beatRangeDrag.test.tsx`：2 files / 33 tests passed，exit 0。
- 生产真实 Chromium：`npx playwright test --config=e2e/playwright.config.ts e2e/selection-regression.spec.ts --reporter=line`：1 test passed，3.4s，exit 0。
- 浏览器回归实际断言：Composer `toBeFocused()`；焦点后 overlay 子节点数量大于 0；每个 overlay 的宽高均大于 0、opacity 大于 0、背景色非透明；native Range 若仍存在则文本必须相同；发送的 `/api/agent/chat` 请求 `forwardedProps.contextText` 必须包含同一预选文本。
- 测试夹具曾真实失败三次，均为测试错误而非产品红：空章节（正文为空）、错误章节标题（`青线纸`，真实样本为 `青绫纸`）、错误地假定页面有 `选区：...` 文案；修正后再跑才得到上述真实绿。

## 变异矩阵（仅隔离副本）

- 删除 `data-selection-overlay` 渲染块，隔离副本 `frontend/src/PlainTextManuscript.tsx` 的原生产块约 `:1754-1771`；同步正式 e2e 后用真实 Chromium 运行，`selection-regression.spec.ts:76` 的 `overlayCount > 0` 真实失败，实际 `0`，exit 1。副本通过备份恢复，主树未做临时变异。
- 更早两次变异运行被明确排除：一次是隔离 Python 缺 `typing_extensions`，一次是隔离 HOME 缺 Chromium 缓存；二者均在断言前退出，不能算红证据。
- 第二刀已执行（仅隔离副本）：在 `.worktree/live-preview-validation/frontend/src/PlainTextManuscript.tsx:769-776` 删除 `savedSelectionRef` 快照和 `setSelectionVisuals(rangeRects(...))` 初始化，同时绕过空选区清理；正式 e2e `frontend/e2e/selection-regression.spec.ts:76` 在真实 Chromium 中失败：期望 `overlayCount > 0`，实际 `0`，exit 1。该失败发生在 Composer 已聚焦后的视觉守卫，不是字符串/contextText 断言。变异副本随后由备份恢复；主树未做临时变异。

## 未覆盖边界

- 退出/点击正文空白的正常清除仍依赖 `resetSelectionToken`；本修复没有把选区变成永久状态。
- 换章或正文 fingerprint 变化会清除 overlay，不尝试把旧选区映射到新文本。
- 本回归证明 Composer 真聚焦后有可见 overlay，native Range 可以被浏览器替换；未把 native Range 本身作为必须保持的唯一机制。

## 未覆盖边界

- 退出/点击正文空白的正常清除仍依赖 `resetSelectionToken`；本修复没有把选区变成永久状态。
- 换章或正文 fingerprint 变化会清除 overlay，不尝试把旧选区映射到新文本。
- 真实 Chromium 中 Composer 聚焦后 Range 的视觉 native highlight 与发送请求尚待上述 e2e 环境恢复后实测；overlay DOM 是明确的第二证据。
