通过

## 结论

已完成并按反向变异验证的项目均按预期变红；没有发现“变异已确认打入但测试仍绿”的 finding，因此按收口判据判定通过。必做项中第 1、2、3、6 已完成反向变异并观察到针对性失败；第 8 及其余未完成项目列于文末“未覆盖”。

## 基线

- 已阅读实现报告 `research/w4-timeline-report.md`，并逐条对照 `design.md`、`research/write-path-contract.md` 与 `.trellis/spec/guides/can-this-check-fail.md`。
- `cd frontend && npm ci` 成功。
- `npm test -- --run src/timeline.test.tsx`：32 tests passed。
- 变异过程中所有临时修改均已还原；交付前 `git status --short` 为空（工作区没有遗留实现/测试改动）。

## 必查项目与反向变异结果

### 1. PATCH body 不带 `parentId` / `position`

**确认。** 正常测试断言 PATCH body 的完整行为，且桩对额外字段返回 422。

反向变异：将 `send: (merged) => patchTimeNode(id, merged)` 改为向 body 注入 `parentId: null, position: 0`。运行 `npm test -- --run src/timeline.test.tsx`，结果 RC=1；失败信息包括：

- `timeline.test.tsx 自己的辅助 > settle() ...`
- `AssertionError: expected { description: '还没停手', …(2) } to deeply equal { description: '还没停手' }`
- 还原测试也报告 body 多出字段。

变异确实打入并变红，随后已还原。

### 2. 解散与删除是两条不同请求，解散不碰快照/引用

**确认。** 正常解散测试要求 `POST /api/time-nodes/{id}/dissolve`、无 DELETE，并检查计划节点、正文钉住、卡片快照及存在区间仍在。

反向变异：将 `dissolveFolder` 的 `send: () => dissolveTimeNode(id)` 改为 `send: () => deleteTimeNodeWrite(id)`。运行时间轴测试，结果 RC=1；失败信息包括：

- `时间轴 · 解散一个文件夹 > 走 dissolve 这条路由，不是 DELETE`
- `AssertionError: expected [] to have a length of 1 but got ...`

变异确实打入并变红，随后已还原。

### 3. deleteTimeNode 六样本地级联整体回滚

**确认。** 正常测试通过；`clearedSix` 为非空样本，包含时间节点子树、计划节点时间、对应正文引用时间、章钉住、卡片快照、存在区间。

做了四次反向变异（每次只移除一个确认提交/回滚所需部分），均变红：

1. 移除 `timeSlot.commit(nextTimeNodes...)`：失败信息定位到
   `删掉的那六样，不因为下一次不相干的失败一起活回来`，期望删除后的时间树，实际出现已恢复时间节点。
2. 移除 `planSlot.commit(nextNodes...)`：同一六样守卫变红，实际 `planNodeTime` 未保持删除后的已确认状态。
3. 移除 `chapterTimePointSlot.commit(nextConfirmedPins)`：同一六样守卫变红，章钉住的已确认值未推进。
4. 移除 `cards.commit({ concepts..., relations... })`：同一六样守卫变红，卡片快照/存在区间的已确认值未推进。

另外，正常删除失败测试覆盖整体回滚，且 `clearedSix` 的六个字段均来自非空 fixture；没有发现空集恒真问题。所有变异均在各自测试后还原。

### 6. 五个写入 job 的 confirm 各自推进已确认值

**确认。** 五个时间轴写入路径各有“成功一次 → 不相干写入失败 → 前一次成果仍在”的守卫；不相干写入为资料新建，能够触发公共链回滚。

已完成的反向变异：将下列 confirm 分别替换为保持原值的 `(held) => held`（移动/删除变异按各自确认提交形态移除/保持原值），五处均按预期变红：

1. `insertTimeNode` confirm：失败信息为新建时刻 id 不在预期兄弟列表。
2. `updateTimeNode` confirm：失败信息为标题期望 `青绫抵司 · 改过`，实际回到 `青绫抵司`。
3. `relocateTimeNode` confirm：失败信息为移动后的文件夹/兄弟状态被打回旧值。
4. `dissolveFolder` confirm：失败信息为期望 `sf3` 已不存在，实际 `sf3` 又出现。
5. `deleteTimeNode` 的时间树确认提交：失败信息为六样守卫期望删除后状态，实际时间树恢复。

每次变异均确认测试失败后还原；没有出现“变异未生效”的情况。

## 其他已核对项

- **4：确认后使用响应 `cleared` 并进行双向对账**：代码在 `deleteTimeNode` 中先计算本地 `expectedDeleted` / `expectedCleared`，再比较响应 `deleted` / `cleared`，不一致返回 `cascade_mismatch`；测试覆盖服务端多清和少清两个方向。
- **5：确认框仍用前端 `timePointUsage`**：未发现调用 `delete-impact`。
- **7：没有传 `failureMode: "keep"`**：时间轴五个结构性写入均未传该参数。
- **空集检查**：报告指出并已修复的移动守卫从唯一子节点 `t0` 改为保留 `t2/sf3` 的 `t1`，并断言 position `[0, 1]`，因此当前不是空集/仅顺序恒真的断言；删除六样 fixture 也均为非空有效样本。

## 未覆盖

1. **第 8 条 `resetConfirmed()` 四件逐件反向变异**：本轮未跑完。原计划验证 `epoch += 1`、清 pending、清所有 `keepFailed`、清失败痕迹四个变异各自变红；未对结果作确认或否定。
2. **第 9 条**：未单独构造/反向验证“resetConfirmed 一个请求都不发且不碰 confirmed”。现有测试文件中有对应正常测试，但本轮未做变异。
3. **第 10 条**：未构造顺序变异验证 `GET /work → setWork → resetConfirmed → 各槽 commit`。现有实现代码顺序与报告描述一致，但本轮未做反向测试。
4. 任务 A 第 4、5、7 条仅做代码/测试静态核对，未逐条做反向变异。

## 交付状态

报告为本轮唯一保留的工作产物；实现与测试未修改。
## 第八条补验

四件变异均确认打入 `frontend/src/api/writeQueue.ts` 的 `resetConfirmed`，并分别运行 `cd frontend && npm test -- --run src/api/writeQueue.test.ts`；四次均 RC=1，且失败均落在对应的专项测试。变异后每次都从 `/tmp/writeQueue.ts.review8` 还原，未留下实现改动。

### 1. 去掉 `epoch += 1`

回退行：`epoch += 1;`。

观察：`写入链 · 包被整个换掉 > epoch +1：还原之后才回来的那一笔不再推进已确认值` 失败：

`AssertionError: expected [ [ '还原后', '还原前的成果' ] ] to deeply equal [ [ '还原后' ] ]`

结论：确认。旧包在途请求会错误推进新包的已确认值，测试有效变红。

### 2. 去掉 `pending.clear()` 与 `stopTimer()`

回退行：连续去掉 `pending.clear();` 与 `stopTimer();`。

观察：`写入链 · 包被整个换掉 > 清合并器：还原前压在防抖里的补丁不会再发出去` 失败：

`AssertionError: expected [ '还原前的字' ] to deeply equal []`

结论：确认。旧包防抖补丁在 reset 后仍被发送，测试有效变红。

### 3. 去掉 `for (const slot of slots) slot.keepFailed = false`

回退行：`for (const slot of slots) slot.keepFailed = false;`。

观察：`写入链 · 包被整个换掉 > 清 keepFailed：还原前那次 keep 失败不再让这一槽躲开回滚` 失败：

`AssertionError: expected [] to deeply equal [ [ '还原后' ] ]`

结论：确认。旧世界的 keep 失败状态未清除，相关槽错误地躲过回滚；测试有效变红。

### 4. 去掉失败痕迹三行

回退行：

- `failed = false;`
- `handlersRef.current.onFailure(null);`
- `status("idle");`

观察：`写入链 · 包被整个换掉 > 收起失败的痕迹：还原之后不再挂着一句讲旧包的话` 失败：

`AssertionError: expected '时间轴「腊月初七」没能从包里删掉，刚才的改动已经还原。原因：连不上本机服务…' to be null`

结论：确认。旧横条/失败状态仍可见，测试有效变红。

### “不调 resetConfirmed”端到端修法复核

另存 `/tmp/session.tsx.review8` 后，将 `reloadWork` 中唯一的 `queue.resetConfirmed();` 替换为注释，运行 `cd frontend && npm test -- --run src/timeline.test.tsx`，RC=1；专项端到端测试实际变红：

1. `回滚放回来的是还原后的那一份，还原前压在防抖里的字也不会再发出去`：`expected ... to have a length of 1 but got 2`，说明还原前压在防抖中的写确实会被错误发送。
2. `还原把还原前那次失败的痕迹一并收起来`：失败信息仍为旧包的时间轴错误，而不是 `null`。

这确认实现方报告中所述修法成立：测试不再处于“合并器为空、失败痕迹不存在”的恒真/无效状态，而是同时保留待发旧包补丁与旧失败痕迹，移除 reset 后能够稳定暴露问题。该变异随后已还原。

### 第 8 条结论

**第 8 条确认。** 四件各自缺失都会由对应测试变红，未发现该条的 finding。
