需返修

## 结论摘要

1. `range === null` 的节拍不会因作者打字而获得范围：确认实现正确，且变异可使测试变红。
2. `session.tsx` 跟随文末、`fixture.ts` 的 `tailFollowing` 派生、`addBeat` 三处已对齐为“最后一个已安放的节拍”；未发现仍按位置上的最后一个节拍判断的实现。
3. 组合期间范围和写盘均被保护，但“标记不动”缺少能在去掉保护时变红的测试，需返修补测。
4. `compositionend` 会清除组合状态并提交文本，结束后正常重算和写盘；现有测试覆盖并通过。
5. `9213328` 的新测试形态确实比旧形态更接近独立回归检查，但“旧形态确实不能红”的要求未满足：在旧实现（542eca6 之前）运行旧测试形态时，测试同样失败（另一个相邻断言：新节拍错误地获得 `tailFollowing: true`），因此不能证明旧形态对该 `range === null` 判据不敏感。新形态在旧实现下也确实失败，错误显示未安放节拍获得 `{start: 14, end: 20}`，说明新形态能红；但旧形态并非不能红，只是失败信号被其它行为混淆。
6. `types.ts`、`fixture.ts`、`session.tsx` 的注释均使用“最后一个已安放/有 range 的节拍”及 `range: null` 无位置的同一语义，未发现第二种说法。
7. `cd frontend && npm run verify` 全绿：23 个测试文件、755 条测试通过（当前基线要求文本中的 751 条已随提交新增为 755 条），API check、typecheck、build 均通过。

## 变异证据

### A. `range === null` 防护

临时把 `session.tsx`：

```ts
if (follower !== undefined && followedFrom !== null) {
```

改为：

```ts
if (follower !== undefined) {
```

运行 `cd frontend && npx vitest run src/beats.test.tsx`：8 个测试中 1 个失败，测试 `does not place an unplaced beat even when the package says it follows the tail` 报：

```text
TypeError: Cannot read properties of null (reading 'start')
```

这确认新测试能触达该防护（并且旧实现实际表现为错误地给未安放节拍生成范围）。变异后已还原。

### B. 组合期间范围/写盘防护

临时去掉 `PlainTextManuscript.tsx` `onInput` 中：

```ts
if (composingRef.current) return;
```

运行 `cd frontend && npx vitest run src/manuscript.test.tsx`：24 个测试中 1 个失败，`输入法组合期间不重算、不写盘` 的范围快照断言失败，实际末尾范围从 303 被改成 308（随后断言也会暴露写请求问题）。变异后已还原。

### C. 组合期间标记防护

临时去掉 `syncSelection` 开头的：

```ts
if (composingRef.current) return;
```

运行同一测试文件：24 个测试全部通过。也就是说当前测试没有在组合期间拥有一个可观察的 selection/标记变化断言；该变异不能变红。实现代码确实集中在 `syncSelection` 入口做防护，但按本轮验收要求“对应测试必须红、三件各验一次”，测试覆盖不足，属于 finding。

### D. `9213328` 新旧测试形态

- 新形态（当前）：在 seeded work 中明确将 `b2` 设为 `{range: null, tailFollowing: true}`，同时将 `b1` 设为 `{range: {start: 0, end: 8}, tailFollowing: false}`，并在作者追加文本后断言 `b2.range` 仍为 `null`。将 session 防护变异为旧逻辑后，测试失败于 `followedFrom.start` 读取 null；这是直接命中 `range === null` 判据的红灯。
- 旧形态（9213328 的父提交）：只把 `tailFollowing` 设置为 `beat.id === "b2"`，没有显式让前一个节拍留下可被借用的范围/尾部空白。使用旧实现（542eca6 的父版本）运行该旧测试文件时，8 个测试中 2 个失败，其中 `does not place...` 确实失败于 b2 被错误放置，但另一条 `keeps tail-following...` 失败于新节拍错误获得 `tailFollowing: true`。因此旧形态也能红，只是不能独立证明本判据；提交说明所声称的“旧形态不能红”不成立或至少未被复现支持。

## 建议

返还实现方补充一个真正可观察且 mutation-backed 的组合期间标记测试（例如以可控 selection/range 或 spy 断言 `syncSelection` 的实际效果/调用结果，确保去掉组合 guard 后测试失败），并重新核实/修正 `9213328` 关于旧测试形态“确实不能红”的证据说明。实现代码本轮未修改；所有临时变异均已还原。

## 第二轮

通过

### 1. 两条对照独立复现

- **去掉 `if (composingRef.current) return;`：确认能红。** 临时删除 `PlainTextManuscript.tsx` 中 `syncSelection` 的组合守卫后，运行 `cd frontend && npx vitest run src/manuscript.test.tsx`，新增测试失败：

  ```text
  expected "vi.fn()" to not be called at all, but actually been called 2 times
  ```

  两次调用均来自组合期间的两次 `keyUp`，直接证明标记/选区回调在组合期间被错误触发。

- **去掉几何补丁：确认正向对照先塌。** 临时将 `withCaretGeometry` 改为不安装 `Range.prototype.getClientRects` / `getBoundingClientRect` 补丁后，同一测试失败于正向基线断言：

  ```text
  expected "vi.fn()" to be called 1 times, but got 0 times
  ```

  同时捕获未处理错误：

  ```text
  TypeError: range.getClientRects is not a function
  ```

  这证明正向基线确实依赖几何补丁来跑通 `syncSelection`，负向断言不是“天然不调用”的恒真断言。

两条对照均按收口判据独立复现，未发现“该红而不红”。

### 2. 几何补丁的恒真风险

未发现。补丁只为 jsdom 补齐被测路径实际调用的两个几何 API，并在测试结束后恢复原实现；正向基线明确要求回调调用一次且检查 `{from: 2, to: 2}`，组合期间明确要求零次调用，`compositionend` 后又明确要求一次调用并检查 `{from: 4, to: 4}`，这些断言仍有真实的失败条件。

### 3. verify

先执行 `uptime`，load averages 为 `5.66 5.72 6.51`，低于 25，无需等待。随后执行 `cd frontend && npm run verify`，全绿：23 个测试文件、756 条测试通过，API check、typecheck、test、build 均通过。

### 未覆盖

无；本轮仅核验新增组合标记测试及其两条指定反向变异，上一轮 Finding 5 按要求不在本轮范围内。
