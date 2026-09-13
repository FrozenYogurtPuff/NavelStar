# 波 5 前端评审 · 回合卡思考与工具轨迹

## 评审边界

评审对象严格锁定为 commit `9888e9f`：

```text
9888e9f feat(agent): 回合卡按发生顺序摊开这一轮，思考可折叠、工具出摘要
```

前一状态为 `559e6dd`。评审通过 `git show 9888e9f` 与 `git diff 559e6dd..9888e9f` 进行；没有把当前工作树的后续状态带入结论，也没有修改源码。目标范围为：

- `frontend/src/agent/CollabThread.tsx`
- `frontend/src/agent/CollabThread.test.tsx`
- `frontend/src/agent/offline.test.tsx`
- `frontend/src/variants/VariantAWrite.tsx`

全量验证由调度员预先完成，本次没有重复运行全量 verify；本评审重点放在守卫的反向证伪。

## 结论摘要

存在 **2 个必须改的拦路问题**：

1. 未登记工具的“后半句留空”没有被测试真正守住；实现当前正确，但守卫可被无痛破坏。
2. `RoundCard` 的任意 tool/text 交错顺序没有被独立测试真正守住；当前实现按原序处理，但守卫可被无痛破坏。

除此之外，判据 2-bis 的相邻 thinking 合并守卫有效；thinking 默认折叠、`N=1` 段数、跨 assistant 消息累加、工具摘要接线、未知 kind 宽容及离线外发检查均未发现拦路缺陷。另有一处注释准确性建议和一处设计文档口径记录，详见后文。

## 必须改

### M1 · 未登记工具不能编后半句的测试没有守住

**位置：** `frontend/src/agent/CollabThread.tsx:401-403`，测试 `frontend/src/agent/CollabThread.test.tsx:325-336`。

当前实现是正确的：

```tsx
{summary !== null && (
  <div className="pl-3 ...">{summary}</div>
)}
```

但测试只断言：

```tsx
expect(screen.getByText("· 工具：some_new_tool")).toBeInTheDocument();
expect(screen.getByText("我看了第三章……")).toBeInTheDocument();
```

它没有断言“摘要容器不存在”或“通用后半句不存在”。

**反向证伪：** 在临时的 `9888e9f` 副本中把 `CollabThread.tsx:401-403` 改为无条件渲染 `summary ?? "调用工具"`。`CollabThread.test.tsx` 仍为 `20 passed`，没有变红。

**为什么拦路：** 任务条款明确要求：`toolSummary` 返回 `null` 时界面必须留空，不许兜底成一句通用话。当前实现满足条款，但现有测试不能阻止后续回归把“留空”改成“调用工具”。

**返工建议：** 在 `CollabThread.test.tsx` 的未登记工具测试里增加类似断言：

```tsx
expect(screen.queryByText("调用工具")).not.toBeInTheDocument();
```

更稳妥的是针对工具行的摘要区域断言：工具名仍存在，但不会出现任何通用后半句；测试不要只依赖某个具体文案，避免实现者换一个兜底词就绕过。

### M2 · 工具/正文交错原序的测试没有守住

**位置：** 实现 `frontend/src/agent/CollabThread.tsx:455-471`，现有交错测试 `frontend/src/agent/CollabThread.test.tsx:262-337`。

当前实现的注释和代码都按 `groupSegments(round.segments)` 的输入顺序渲染，且 `groupSegments` 只合并相邻 thinking，不对 tool/text 排序。这部分实现方向正确。

但现有 UI 测试主要验证 thinking 块数量、折叠和摘要存在，没有明确钉住“tool → text”或“text → tool”之间的 DOM 顺序。

**反向证伪：** 在临时的 `9888e9f` 副本中把 `groupSegments` 的返回值改成把相邻 tool/text 交换的结果（工具和正文内容仍全部渲染）。`CollabThread.test.tsx` 仍为 `20 passed`。因此这类重排会把发生顺序抹掉，但当前 UI 守卫没有变红。

**为什么拦路：** 任务明确要求按 `round.segments` 发生原序渲染；顺序本身是功能语义，不是视觉细节。thinking 测试能发现部分重排，但不能替代对 tool/text 交错顺序的直接断言。

**返工建议：** 增加一个可观测 DOM 顺序测试，使用 `roundStream` 产生明确的 `text → tool → text` 或 `thinking → tool → text` 序列，并从同一回合容器读取可区分的节点顺序（例如通过 `data-testid` 或角色/文本定位后比较 `compareDocumentPosition`）。测试必须在交换 tool/text 的变异下变红，而不是只断言三者都存在。

## 已证实为绿

### 判据 2 / 2-bis：thinking 块边界

- `CollabThread.tsx:320-335` 只把相邻 thinking 合并；遇到 tool 或 text 就另起块。
- `CollabThread.test.tsx:262-274` 验证 thinking → tool → thinking 是两块、各为 `思考 (1 段)`。
- `CollabThread.test.tsx:276-292` 验证相邻两段为 `思考 (2 段)`，被工具隔开的段另起 `思考 (1 段)`。

**反向证伪：** 临时把 `CollabThread.tsx:326` 的相邻判断替换为 `if (false)`，禁用相邻合并；`CollabThread.test.tsx:289` 变红：

```text
expected ... to have a length of 2 but got 3
❯ src/agent/CollabThread.test.tsx:289:21
```

因此 2-bis 的守卫有效。

### 判据 3：默认折叠及段数

- `CollabThread.tsx:345-347` 初始 `open=false`，标题恒为 `思考 (${texts.length} 段)`，所以 `N=1` 也照写。
- `CollabThread.test.tsx:294-312` 验证默认正文不可见，打开一个块只显示该块，另一块仍折叠。

### 交错顺序实现方向

`CollabThread.tsx:451-455` 明确直接消费 `round.segments`，没有按 timestamp、kind 或其他键排序；`groupSegments` 只做相邻 thinking 合并。实现方向符合设计，但由于 M2，tool/text 交错还缺一条能钉住它的 UI 证伪测试。

### 未登记工具不编后半句的当前实现

`CollabThread.tsx:397-403` 调用 `toolSummary`，仅在返回非 `null` 时绘制摘要。当前行为正确；问题是 M1 测试守卫不足，而不是现有实现已经错误。

### `lookupChapterName` 与 runtime

- `VariantAWrite.tsx:889-893` 用 `useCallback`，依赖已加载的 `chapters`，因此在 chapters 引用不变时回调引用稳定，并能反映章节名称变化。
- `CollabThread.tsx:110-119` 的 agent/runtime memo 只依赖 `threadId`；`CollabThread.tsx:82` 的 key 也只使用 `threadId`。因此 `lookupChapterName` 的稳定性不会决定 runtime 是否因 key 重挂。
- 这使得 useCallback 作为减少无意义 prop 变化的做法仍合理，但其注释（`VariantAWrite.tsx:887-888`）声称“每次渲染递一个新函数等于让下面白重挂一遍”不准确：新的函数会造成 prop 身份变化，但不会改变 `PinnedThread` 的 key，也不会触发 runtime 的 key remount。

### CollabThread 测试中被重写的清单断言

`CollabThread.test.tsx:239-242` 从旧的：

```tsx
/设定卡 · 沈砚/
```

改为：

```tsx
/【正在参考】.*设定卡 · 沈砚/
```

这是**收紧**而非放宽：旧正则可匹配摘要句或清单项，新正则要求匹配带有 `【正在参考】` 前缀的清单原文，正好排除了正文中的工具摘要。测试说明也明确记录了原因。

### offline.test.tsx 的单行改动

`frontend/src/agent/offline.test.tsx:128` 新增：

```tsx
lookupChapterName={() => null}
```

它只是为 `CollabThreadProps` 新增的必需回调提供 stub；既没有放宽外发请求过滤，也没有去掉请求下界。原测试仍要求：

- `seen.length >= 2`；
- 所有请求必须是 `fetch`；
- 所有 URL 必须以本地 `API_BASE` 开头。

### 其他波次条款

- `rounds.ts` 将 reasoning 识别为 `thinking`，工具和文本从同一条 segments 流派生。
- 同一轮多个 assistant 消息通过追加 segments 保留前后两条消息的段；`rounds.test.ts:170-190` 已覆盖。
- stored `segments` 存在时按原序使用；缺失才回落到既有 tool-then-text 行为；空数组不回落。
- `rounds.test.ts:117-132` 已把原来会钉死 reasoning 丢弃的反例改成真正未知的 `source` kind，并保留“不拖垮同轮其他片段”的测试目的。
- `contract.ts` 的 reasoning 形状断言使用 `[ReasoningPart] extends [never] ? false : ...`，避免上游改名后 `never extends ...` 造成假绿。

## 建议

### S1 · 修正 useCallback 注释中的 runtime remount 因果

**位置：** `frontend/src/variants/VariantAWrite.tsx:887-888`。

建议把“新函数会让 `CollabThread` 靠 key 换 runtime”改成准确表述，例如“新函数会造成不必要的 prop 身份变化，并使消费它的子树多一次无意义重渲染；runtime 的 key 仍只由 threadId 决定”。这是文档/维护性问题，不是当前功能拦路项。

### S2 · 增加 tool/text 顺序测试时优先使用节点顺序，不要用整页文本索引

整页上会同时出现正文摘要和展开区原始工具名/返回；新增测试应定位回合卡或给展示节点加稳定标识，再比较 DOM 顺序，避免由于同一字符串在多个区域出现而让测试失去针对性。

## 记一笔

### N1 · design.md 与 implement.md 对 thinking 合并粒度的文字不一致

`design.md` §4.4 仍写“thinking 段各自一个折叠块、每块一个、不合并”，而 `implement.md` 波 4 和 `9888e9f` 的实现/测试明确采用“相邻 thinking 合并，被 tool/text 隔开的另起一块”（判据 2-bis）。本次验收派工单明确要求判定 2/2-bis，且当前 2-bis 已被有效证伪，故本评审不把它作为实现拦路项；但应更新设计文档以消除后续评审和实现歧义。

## 证伪过程说明

所有源码变异均在从 `9888e9f` `git archive` 生成的临时副本中完成，复用现有 `frontend/node_modules`；没有修改当前工作树和并行 worker 文件。

基线临时副本先运行：

```text
vitest run src/agent/CollabThread.test.tsx src/agent/rounds.test.ts src/agent/offline.test.tsx --pool=forks --maxWorkers=1
3 test files passed / 47 tests passed
```

评审关注的变异结果：

| 变异 | 结果 | 红证据 |
| --- | --- | --- |
| 禁用相邻 thinking 合并 | 测试变红 | `CollabThread.test.tsx:289`，期望 2 块、实际 3 块 |
| 按 kind 排序 segments | 测试变红 | `CollabThread.test.tsx:272`、`:289`、`:311` |
| tool/text 交错重排 | **测试仍绿** | `CollabThread.test.tsx` 20 passed（必须改 M2） |
| 未登记摘要增加通用兜底 | **测试仍绿** | `CollabThread.tsx:401-403` 变异后 `CollabThread.test.tsx` 20 passed（必须改 M1） |

初次临时验证命令使用了当前 Vitest 不支持的 `--minWorkers` 参数并失败；随后改为支持的 `--maxWorkers=1`，基线 47 tests 全绿。该参数错误不是产品或测试结论。

## 评审结论

**必须改：M1、M2。** 当前实现的主要逻辑方向正确，但这两条验收守卫没有真正钉住，建议由前端 worker 在同一评审对象基础上补测试后再复验。

## r1 定点复评（700e58f）

### 复评边界

本节追加复评 `700e58f`，不改写上面的首次评审结论，也不重开全面评审。只复评 M1、M2、S1、S2；全量验证由调度员提供，本次没有重跑。所有变异均在从 `700e58f` 归档出的临时副本中完成，并在原地用备份还原；当前工作树未修改。

### M1 · 未登记工具不得出现后半句

**判定：未完全收口（仍存在测试绕法）。**

返工新增 `data-testid="round-tool"`，并把未登记工具断言收紧为整块 `textContent === "· 工具：some_new_tool"`。调度员提供的直接兜底变异已变红，这比首次评审明显更硬。

但仍可绕过：把 `data-testid="round-tool"` 从工具行外壳移到只包含工具名的内层 div，摘要/兜底保留在外层。这样作者仍会看到违规后半句，但 `getByTestId("round-tool").textContent` 仍严格等于 `· 工具：some_new_tool`，测试继续通过。

**反向证伪：** 临时改 `CollabThread.tsx` 工具行，使 `data-testid` 只标在工具名内层；`CollabThread.test.tsx` 结果为 `21 passed`。因此当前测试把手的覆盖范围不足以证明“整个工具行只有工具名”。

**建议：** 不要让测试依赖实现者放置的可移动把手来定义“整块”。可给工具行外壳一个语义稳定的选择器/角色，或在测试中通过工具名父节点向上定位真正的工具行，再断言该行完整文本；同时保留对任意兜底词的抗替换能力。

### M2 · tool/text/ thinking 按发生序渲染

**判定：未完全收口（仍存在多工具绕法）。**

返工新增 `text → thinking → tool → text` 的 DOM 顺序测试，且调度员提供的只交换一个 tool/text 相对顺序的变异已变红；单一交错样例比首次版本有效得多。

但它只含一个 tool。若实现把多个 tool block 的相对顺序反转，所有段仍会落在同一组 `text → thinking → tool → text` 位置，当前测试完全不观察多个工具之间的相对顺序。

**反向证伪：** 在临时副本中仅反转 `groupSegments` 返回结果里的多个 `tool` block，保持 thinking 与 text 不动；`CollabThread.test.tsx` 结果为 `21 passed`。这是作者实际看到的工具发生顺序错误，而新增顺序断言仍绿。

**建议：** 顺序测试至少放入两个可区分的 tool（例如 `read_chapter`、`search_text`），并断言完整段序 `text → thinking → tool-A → tool-B → text`；最好同时保留一个 tool/text 交错的断言，确保不同 kind 和同 kind 内部顺序都被覆盖。

### S1 · 两处 remount 注释

**判定：收口。**

逐句核对 `700e58f`：

- `CollabThread.tsx:56-60` 的 prop 文档明确说明 `useCallback` 的理由不是避免 remount；
- 同处准确写明 `PinnedThread` 的 `key` 只有 `threadId`（实现位置 `CollabThread.tsx:85-86`，返工注释中的 `:82` 是旧行号引用）；
- `runtime` 的 `useMemo` 依赖只有 `[threadId]`（`CollabThread.tsx:114-123`）；
- `lookupChapterName` 不在任何 dependency array 中，仅作为 prop 传到 `ToolLine` 调用；
- `VariantAWrite.tsx:887-890` 同样把 `useCallback` 解释为身份稳定，而不是 runtime remount。

因此两处注释均已纠正为真实因果。备注：注释中的 `:82` 行号随返工后代码移动为 `:85-86`，不影响语义，但未来宜避免在注释中写易漂移的具体行号。

### S2 · design.md §4.4 留痕

**判定：收口。**

`design.md §4.4` 保留了原案“每块一个、不合并”的删除线，注明 2026-09-04 按 Q1(b) 改为“相邻 thinking 合并，被 tool/text 隔开的另起一块”，并解释了原因：连续 delta 属于实现切片，不应把与作者无关的分片画成多个折叠块、增加点击成本。

最后一句“原案真正要守的那件事没丢”成立：实现仍按 tool/text 边界分块，因此工具调用前后的 thinking 不会被合并。该结论与 `CollabThread.test.tsx` 的判据 2/2-bis 及实现逻辑一致。

### r1 结论

- M1：**未完全收口**，可把 testid 放到工具名子节点外绕过整块断言；需前端 worker 修正测试定位/断言范围。
- M2：**未完全收口**，反转多个 tool 的内部顺序仍可让测试绿；需增加至少两个可区分工具的完整段序断言。
- S1：**收口**，两处 remount 注释已逐句与实现核对一致。
- S2：**收口**，设计文档保留原案、记录改案与原因，且“原案守卫未丢”的结论成立。

本轮没有修改源码；仅追加本节评审结论。
