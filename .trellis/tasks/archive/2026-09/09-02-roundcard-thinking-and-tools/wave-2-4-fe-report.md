# 波 2 · 波 4 前端收工 · 回合卡的思考与工具

## 基线

派工单给定基线 `547d76d`：

```text
547d76d Merge branch 'tap-be-w1-segments' into two-roots-integration
```

本波没有切换分支、合并、rebase 或重写历史；没有跑 `git stash`（stash 栈跨树共用）。
所有证伪实验都用 `cp` 备份/还原，没有用 `git checkout <file>`。

## 交付

两个 commit，一条判据绿一次提交，没有攒：

| commit | 波次 | 标题 |
| --- | --- | --- |
| `559e6dd` | 波 2 · 数据层 | `feat(agent): 轮次带上有序段流，思考不再被静默丢掉` |
| `9888e9f` | 波 4 · 界面 | `feat(agent): 回合卡按发生顺序摊开这一轮，思考可折叠、工具出摘要` |

两个都用 `git cat-file -e <sha>^{commit}` 验证存在。

### `559e6dd`（波 2）

| 文件 | 说明 |
| --- | --- |
| `frontend/src/agent/rounds.ts` | 新增 `RoundSegment` 联合与 `Round.segments`；`segmentsOf(message)` 按 `message.content` 原序走一遍，认 `type === "reasoning"`；`tools` / `answer` 改成段流的投影而不再各算各的；`parseStoredThread` 读后端 `segments`，字段缺失时回落到今天的行为。 |
| `frontend/src/agent/rounds.test.ts` | 段流、原序、跨消息累加、投影一致性、库侧四种情况；并重写原 `:110`（见下文「两处测试重写」）。 |
| `frontend/src/agent/contract.ts` | 两条编译期 `Assert`：后端 `AgentSegment` DTO、assistant-ui 的 reasoning part 类型。 |

**只写了流式那一支。** `fromAgUiMessages` / `MESSAGES_SNAPSHOT` 分支一行没碰——
这个后端不发 `MESSAGES_SNAPSHOT`，那条路今天既走不到也证伪不了，往里写等于加一段
没人能说它对不对的代码（波 0 约束）。

**`segments` 跨消息累加到轮。** 一轮里 assistant 消息可能不止一条，`tools` / `answer`
今天就是跨消息累加的；累加这件事有自己的测试（`rounds.test.ts` 的
「一轮里两条 assistant 消息，两条的段都要在」）。

### `9888e9f`（波 4）

| 文件 | 说明 |
| --- | --- |
| `frontend/src/agent/CollabThread.tsx` | `RoundCard` 按 `round.segments` 原序渲染；`groupSegments` 把**相邻**思考并块；`ThinkingBlock` 默认折叠、标题带段数；`ToolLine` 调既有 `toolSummary` 出摘要句；新增 `lookupChapterName` prop。 |
| `frontend/src/agent/CollabThread.test.tsx` | 判据 2 / 2-bis / 3 / 5 / 6 的界面级测试；并重写原 `:188` 那条正则（见下文）。 |
| `frontend/src/variants/VariantAWrite.tsx` | 只加 `lookupChapterName` 这一个 prop 和它的接线（裁决 Q2(a)），`CollabTab` 其余部分未动。 |
| `frontend/src/agent/offline.test.tsx` | 补上新必填 prop 的一行，编译需要。 |

**没碰的：** 原始 args/result 的 `<pre>` 原地未动（C-U1 不在本任务范围）；
「展开本轮依据 · 工具 N」没有拆开（C-U3 不在范围）；`toolSummary` 的摘要逻辑一字未改；
`frontend/src/api/schema.ts` 未手改、`npm run api:generate` 未跑；`backend/**` 一个文件没动。

**全程 vitest，没有起开发服务器做验收。**

## 判据逐条与反向证伪

### 判据 4 · 活的那条路也有思考

**处置：绿（`559e6dd`）。** 给 `buildRounds` 喂一条含 `{type:"reasoning"}` 片段的
assistant 消息，产出的轮次里有对应的思考段。今天这一支是**静默**丢的：谁都不认
`type === "reasoning"`，思考一路到了 `message.content` 里然后消失，一条报错都没有。

证伪 1 · 删掉 `rounds.ts` 里认 reasoning 的那个判断 → 三条红：

- `frontend/src/agent/rounds.test.ts:141:32`

  ```ts
  expect(rounds[0].segments).toEqual([
  ```

  `AssertionError: expected [ { kind: 'text', text: '因为……' } ] to deeply equal [ { kind: 'thinking', …(1) }, …(1) ]`

- `frontend/src/agent/rounds.test.ts:162:63` 与 `:180:63`

  ```ts
  expect(rounds[0].segments.map((segment) => segment.kind)).toEqual([
  ```

  `AssertionError: expected [ 'tool', 'text' ] to deeply equal [ Array(4) ]`

证伪 2 · 段流按种类归堆而不按 `content` 原序 → `rounds.test.ts:162:63` 红（原文同上）。

证伪 3 · `segments` 不跨消息累加（后一条 assistant 覆盖前一条）→ 两条红：

- `frontend/src/agent/rounds.test.ts:60:54`

  ```ts
  expect(rounds[0].tools.map((tool) => tool.name)).toEqual(["read_setting_card"]);
  ```

- `frontend/src/agent/rounds.test.ts:180:63`（原文同上）

证伪 4 · `parseStoredThread` 忽略后端给的 `segments`（永远走回落）→ 三条红：

- `frontend/src/agent/rounds.test.ts:351:59`

  ```ts
  expect(round.segments.map((segment) => segment.kind)).toEqual([
  ```

- `frontend/src/agent/rounds.test.ts:379:39`

  ```ts
  expect(parsed.rounds[0].segments).toEqual([{ kind: "text", text: "答" }]);
  ```

- `frontend/src/agent/rounds.test.ts:407:39`

  ```ts
  expect(parsed.rounds[0].segments).toEqual([]);
  ```

#### 编译期合同（同属判据 4）

`contract.ts` 三条 `Assert` 各自证伪过，判定口径是 `npm run typecheck` 必须红：

| 变异 | 结果 |
| --- | --- |
| 证伪 A：`ReasoningLike.type` 的 `"reasoning"` → `"reasoning_"` | `src/agent/contract.ts(56,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.` |
| 证伪 B：`StoredSegmentShape.name` → `toolName` | `src/agent/contract.ts(122,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.`（证伪当时的行号；注释改写后同一条断言现在在 `contract.ts:124`） |
| 证伪 C：`StoredThreadShape.rounds` 里的 `segments` 字段改名 | `src/agent/contract.ts(107,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.` |

**两处刻意的不对称，都是实测出来的守卫洞，不是绕远路：**

1. `[ReasoningPart] extends [never] ? false : …`。
   **证伪 A2**：同样把 `"reasoning"` 改名，但把 `[never]` 那一层拿掉 → **typecheck 无报错（绿）**。
   上游改名之后 `Extract` 出来是 `never`，而 `never extends X` 恒为 `true`；不先把
   `never` 挡掉，这条断言在它该红的那一天正好是绿的。
2. `StoredSegmentShape` 的键写成**必填**、源侧套一层 `Required<…>`。
   **证伪 B3**：把靶子照 DTO 原样写成可选，配同一个 `name` → `toolName` 改名 →
   **exit 0（绿）**。DTO 里 `text` / `name` / `args` / `result` 全是可选的，而
   **可选的靶子是不设防的**：后端改名时源类型只是「少了一个可选字段」，照样可赋值，
   界面上则是工具段全被 `storedSegment` 跳过。
   顺带一条否证：**证伪 B2**（同一个改名，但不套 `Required<…>`）**仍然红（exit=2）**，
   所以「`Required` 才是让它咬得动的那一半」这个说法不成立——`Required` 的作用是
   在健康时把可选性本身造成的不匹配抹掉，让断言不至于常红。注释按实测结论写。

### 判据 2 · 每块思考独立成块

**处置：绿（`9888e9f`）。** 一轮 `thinking → tool-call → thinking → text` 渲染出
**两个**思考 toggle，不是一个合并的。合并等于把「调工具之前想的」和「调完之后想的」
抹成一件事——而作者要看的恰恰是这两者的分别。

证伪 1 · 让所有 thinking 无视位置全并成一块（`groupSegments` 里改成在整个
`blocks` 里找已有的 thinking 块）→ `frontend/src/agent/CollabThread.test.tsx:272:31` 红：

```ts
expect(thinkingToggles()).toHaveLength(2);
```

`AssertionError: expected [ …(1) ] to have a length of 2 but got 1`

证伪 2（重排守卫）· 渲染前把 `round.segments` 按 `kind` 排序 →
同一处 `CollabThread.test.tsx:272:31` 红，`got 1`。派工单要求的
「不要再按时间戳或别的键重排」由这一条守住。

### 判据 2-bis · 相邻的并、隔开的不并（w7:p1 裁决 Q1(b) 新增）

**处置：绿（`9888e9f`）。** 一轮 `thinking → thinking → tool → thinking → text`
渲染出**两个** toggle，第一个标题 `思考 (2 段)`，第二个 `思考 (1 段)`。

证伪一 · 让相邻的也各自成块（去掉并块分支，每段都 push 新块）→
`frontend/src/agent/CollabThread.test.tsx:289:21` 红：

```ts
expect(toggles).toHaveLength(2);
```

`AssertionError: expected [ <button …(4)>…(3)</button>, …(2) ] to have a length of 2 but got 3`

证伪二 · 让所有 thinking 无视位置全并成一块 → 同一处 `:289:21` 红，
`expected [ …(1) ] to have a length of 2 but got 1`。

**这两条判据确实各守各的，2-bis 没有顶掉 2。** 证伪一（相邻不并）只让 2-bis 红，
判据 2 全程绿——因为判据 2 那一轮里根本没有相邻的两段思考。反过来，证伪二
两条同时红。所以两条都留着不是重复。

### 判据 3 · 默认折叠

**处置：绿（`9888e9f`）。** 初次渲染时思考正文不在文档里，点开第一块后它在，
而第二块仍然折叠——每块各管各的 `open`。

折叠不是嫌它占地方：思考是 agent 的过程稿，摊开在回答上面会把作者真正要读的那句话
挤下去。但它也不能藏得没有痕迹，所以标题里带段数。

证伪 · `ThinkingBlock` 的 `useState(false)` → `useState(true)` →
`frontend/src/agent/CollabThread.test.tsx:305:50` 红：

```ts
expect(screen.queryByText("先看看第三章写到哪了")).not.toBeInTheDocument();
```

```text
Error: expect(element).not.toBeInTheDocument()
expected document not to contain element, found <p
  class="whitespace-pre-wrap text-[12px] leading-5 text-[#a0958a]"
>
  先看看第三章写到哪了
</p> instead
```

### 判据 5 · 工具摘要不是 JSON

**处置：绿，但证伪只跑了函数级那一半，卡片级那一半本轮没跑（见下）。**

函数级（波 3，`toolSummary.ts`）的证伪已由 `wave-3-report.md` 记录：把
`readChapterSummary` 首行改成 `return JSON.stringify(args);` → `toolSummary.test.ts`
红 9 条，其中直接对应本判据的是

```text
AssertionError: expected '{"chapter_id":"c1","paragraph_start":…' not to contain 'paragraph_start'
```

波 4 新增的是**卡片级**那一半——摘要句真的走到了卡片上，`CollabThread.test.tsx:314-325`：

```ts
it("工具段出摘要句，不是把 args 的 JSON 摊在脸上", async () => {
  // 摘要来自既有的 `toolSummary`（波 3），这一条钉的是**接线**：卡片确实把
  // 解析后的 args 递了进去，而且 0 起半开 → 1 起闭区间那一次换算真的发生了。
  await runOneRound([...readChapterEvents(), ...answerEvents()]);

  expect(screen.getByText("· 工具：read_chapter")).toBeInTheDocument();
  expect(screen.getByText("读取 第三章 · 雨夜 第 6–105 段")).toBeInTheDocument();
  // 收起时正文里没有原始参数。展开区里那份 `<pre>` 原地不动（C-U1 不做）。
  expect(screen.queryByText(/paragraph_start/)).not.toBeInTheDocument();
});
```

SSE 流里喂的是 `{"chapter_id":"c3","paragraph_start":5,"paragraph_end":105}`
（0 起半开 `[5, 105)`），断言的是 `第 6–105 段`，所以那一次区间换算确实被测到，
不是把 args 原样拼出来碰巧对上。

**未跑的证伪，本轮不补：** 卡片级这一条的证伪（把 `toolSummary` 改回
`JSON.stringify(args)`，看 `CollabThread.test.tsx:322` / `:324` 是否变红）需要临时改源码，
而本轮的派工单明确「源码一个字不改」——be 正在同一棵树里评审 `9888e9f`，
改了它会读到半成品。评审结论下来之后可以补跑，口径就是上面这一句。

**一条要写明的边界：** 判据 5 的「卡片里**不出现** `paragraph_start`」在实现上
只在**收起态**成立。展开「本轮依据」之后，原始 args/result 的 `<pre>` 里仍然看得到
`paragraph_start`——那份 `<pre>` 是 C-U1 要挪走的东西，本任务不做。所以上面那条断言
写在展开之前，注释里也点明了这是「原始返回还留在展开区里」的现状而不是疏漏。

### 判据 6 · 未登记的工具不编话

> **这一条的「绿」在 r1 评审里被推翻了**（守卫不咬，不是实现错）。原文保留在下面，
> 更正与补法见文末〈r1 评审发现与补法（2026-09-04）〉。

**处置：绿（`9888e9f`）。** `CollabThread.test.tsx:326-337`：喂一个
`name: "some_new_tool"` 的调用，卡片渲染出 `· 工具：some_new_tool`，不渲染任何后半句，
不抛异常（同一轮的回答仍然画得出来）。函数级证伪见 `wave-3-report.md` 判据 6。
编一句通用兜底话比留空更糟——它看起来像知道。

## 两处测试重写

派工单和裁决都写明：**要重写，不许删；理由写进测试注释；只改断言让它变绿的返工。**

### 一 · `rounds.test.ts:110`「认不出的片段不影响别的片段」（现 `rounds.test.ts:117-132`）

**原来钉什么：** 拿 `{type:"reasoning"}` 当「一个认不出的片段」的例子，断言它不影响
同轮别的片段。

**为什么必须改：** reasoning 现在是**认得**的了（判据 4）。继续拿它当反例，这条测试
就反过来钉住了「思考必须被丢掉」——正是这个任务在修的那个失效。留着它，判据 4 和
它必然有一条是红的。

**现在钉什么：** 守的还是同一件事——一个认不出的片段不能拖垮同轮别的片段——只是把
例子换成一个我们今天**真的**不认的 `type`（`source`，assistant-ui 里确有、而这一层
刻意整段跳过的一种）。

**为什么新的不比旧的松：** 断言只增不减。原来只断言 `answer` 还在；现在除了
`expect(rounds[0].answer).toBe("答")`，还多断言了段流本身
`expect(rounds[0].segments.map((s) => s.kind)).toEqual(["text"])` ——
即「那个认不出的片段没有在段流里留下任何东西」。旧版本对段流一无所知。

```ts
it("认不出的片段不影响别的片段", () => {
  // 原来这里拿 `{type:"reasoning"}` 当「认不出的片段」用。现在 reasoning 是认得
  // 的了（判据 4），拿它当反例就等于反过来钉住「思考必须被丢掉」——正是这个任务
  // 在修的那个失效。**改的是例子，不是断言**：守的还是「一个认不出的片段不能
  // 拖垮同轮别的片段」，只是换成一个我们今天真的不认的 `type`（`source` 是
  // assistant-ui 里确有、而这一层刻意整段跳过的一种）。
  const rounds = buildRounds([
    user("q"),
    assistant([
      part({ type: "source", sourceType: "url", id: "s1", url: "https://example.com" }),
      text("答"),
    ]),
  ]);
  expect(rounds[0].answer).toBe("答");
  expect(rounds[0].segments.map((segment) => segment.kind)).toEqual(["text"]);
});
```

### 二 · `CollabThread.test.tsx` 展开态那条断言（现 `:230` / `:234` / `:242`）

**这里有一处偏差要记下：裁决给的前提没有成立。**

裁决批的是重写 `queryByText("read_setting_card")` 那一条（当时的 `:177`，编辑后的 `:183`），
理由是摘要句进正文之后它会失效。我先照原样试，**它没有红**：卡片正文渲染的是
`· 工具：read_setting_card` 这一整个文本节点，而 `getByText` 的精确匹配走 `getNodeText`，
匹配不上，所以那条断言至今只命中展开区，仍然在守它该守的东西。

真正红的是下面那条 `getByText(/设定卡 · 沈砚/)`：

```text
TestingLibraryElementError: Found multiple elements with the text: /设定卡 · 沈砚/
```

工具摘要句 `读取设定卡 · 沈砚` 和上下文清单 `<pre>` 里的 `- 设定卡 · 沈砚` 撞了。

**处置：**

1. `:230` 那条**原样留着**——它没坏，也还在守「收起时看不到工具名」。
2. `:242` 的正则**收紧**为 `/【正在参考】.*设定卡 · 沈砚/`。
   钉的还是同一件事——展开后看得到本轮清单**原文**——只是说清楚要的是清单里那一项，
   不是摘要句。**这是收紧不是放宽**：原来的 `/设定卡 · 沈砚/` 摘要句也能满足，
   现在必须由带 `【正在参考】` 前缀的那个节点满足。
3. 裁决要的「原始 args/result 收起时不可见」那条守卫**另加一条断言**补上（`:231-234`），
   没有替换任何既有断言：

```ts
// 原始 args/result 同样收起时不可见。摘要句进正文之后，这一条是「原始返回还
// 留在展开区里」的守卫——C-U1（把 `<pre>` 挪到「看原始返回」后面）本任务不做，
// 真去做的那天这里要跟着改，而不是悄悄失效。
expect(screen.queryByText(/"title_or_id"/)).not.toBeInTheDocument();
```

同一个 `it` 里后面两条（`getByText("read_setting_card")`、`getAllByText(/少年剑客/)` 长度为 2）
**没动**，整个 `it` 没有被重写。

## 两条裁决的落点

### Q1(b) · 相邻的思考并块

- 落在 `CollabThread.tsx` 的 `groupSegments`：只看**紧挨着的**上一块，中间隔了别的，
  `last` 就不是 thinking，自然另起。
- 标题恒为 `思考 (N 段)`，**N=1 也照写**。折叠态里那个数字是作者判断「这里有多少
  东西可看」的唯一依据；N=1 时改口成别的说法，等于让同一个位置有两种句式。
- 默认折叠不变。
- 判据 2-bis 与 PRD 原判据 2 **两条都在**，见上文两条各自的证伪结果。

### Q2(a) · `lookupChapterName` 由外面传进来

- `CollabThreadProps` 新增 `lookupChapterName: LookupChapterName`。
- `VariantAWrite.tsx` 的 `CollabTab` 里用 `useCallback` 接线，依赖是
  `session.planWork.chapters`：

  ```ts
  const chapters = session.planWork.chapters;
  const lookupChapterName = useCallback(
    (chapterId: string) => chapters.find((item) => item.id === chapterId)?.title ?? null,
    [chapters],
  );
  ```

  包一层是必须的，不是风格问题：`CollabThread` 靠 `key` 换 runtime，每次渲染造个新
  函数只会多一次无谓重挂。
- `CollabTab` 其余部分一个字没动。

### design §4.3 的已知代价（写在 prop 注释里）

显示的是「**现在**」的章节名。作者改过章名之后回看历史轮次，看到的是新名字，
不是当时的名字。这是有意选的——另一条路要把章名快照进 `tool_call` 表，那要动写路径，
而且同一次调用在库里会有两个可能冲突的名字来源。哪天觉得不对，改的是
`CollabThread.tsx` 里 `lookupChapterName` 那段注释指的地方，不用去猜。

## 验证

`9888e9f` 提交前在干净树上跑 `cd frontend && npm run verify`，`exit 0`：

```text
npm run api:check
src/api/schema.ts matches the backend's OpenAPI document.

npm run typecheck
通过

npm run test:run
Test Files  47 passed (47)
     Tests  1109 passed (1109)

npm run build
✓ built in 1.59s
```

（`api:check` 全程未红，本波与后端 worker 没有互相踩到。）

## 收尾状态

- `git status --porcelain -- frontend/` **空**。
- `frontend/src/api/schema.ts` 未手改，`npm run api:generate` 未跑。
- `backend/**` 未触碰。
- 提交一律 `git add <逐个明确路径>`，没有用 `git add -A` / `git add .` / `git commit -a`。

遗留与延后（都不是本波缺口）：

1. 判据 5 卡片级那一条的证伪未跑，理由与补跑口径写在判据 5 一节。
2. C-U1（把原始 args/result 的 `<pre>` 挪到「看原始返回」后面）未做；判据 5 的
   「卡片里不出现 `paragraph_start`」因此只在收起态成立。做 C-U1 那天，
   `CollabThread.test.tsx:231-234` 那条守卫要跟着改，而不是悄悄失效。
3. C-U3（拆「展开本轮依据 · 工具 N」）未做。
4. 快照那一支（`fromAgUiMessages` / `MESSAGES_SNAPSHOT`）未写，理由见「交付」一节。

`.trellis/tasks/archive/2026-09/09-01-provider-profiles` 波 3 前端与 change-list 前端均**未开工**，
等评审结论与派工。

## r1 评审发现与补法（2026-09-04）

评审报告 `wave-5-fe-review.md`（`01ad0ea`，基线锁 `9888e9f`）判两条必须改。两条都
**不是实现错**，是**守卫不咬**：我上面把它们记成绿，是因为我拿「有一条关于它的
断言」当成了「有一条守得住它的断言」。上面的原文一个字不动，更正写在这里。

### 判据 6 · 上面那个「绿」不成立

**上面的证据缺什么。** 我给的证据是「渲染出 `· 工具：some_new_tool`，不渲染任何
后半句」，但测试里只有两条断言：工具名在、回答在。**「不渲染后半句」从头到尾没有
被断言过。** 测试的名字（「不编一句后半句」）承诺了一个它不提供的守卫——这比没有
这条测试更糟，因为读的人会以为这里守着。函数级那条（`toolSummary.test.ts` 的
「returns null」）顶不了：洞在**渲染**这一层，`ToolLine` 完全可以拿到 `null` 再自己
编一句。

**评审的实测。** w7:p1 与 be 各自把 `ToolLine` 的条件渲染换成无条件的
`summary ?? "…"`，`CollabThread.test.tsx` **20 passed**，全量 **1109 passed**，一处
不红。

**补法。** `CollabThread.tsx:406` 的工具行外壳加 `data-testid="round-tool"`，
测试改成钉**整块文本相等**，而不是钉某个具体兜底词不存在——后者换个词就绕过去了：

```ts
expect(screen.getByTestId("round-tool").textContent).toBe("· 工具：some_new_tool");
```

**新证伪。** 把 `CollabThread.tsx:408-410` 换成无条件渲染
`{summary ?? "已完成一次工具调用"}`，`CollabThread.test.tsx:354` 变红：

```text
AssertionError: expected '· 工具：some_new_tool已完成一次工具调用' to be '· 工具：some_new_tool'
❯ src/agent/CollabThread.test.tsx:354:58
```

同一次变异下其余 20 条全绿——判据 5 那条工具摘要测试认得出 `read_chapter`，走不到
兜底分支，所以它本来也守不住这件事。已用 `cp` 备份/还原，无残留。

### 顺序 · tool 与 text 的相对次序原来没有守卫

**上面的证据缺什么。** 我把「按 kind 排序 segments」那条证伪当成了顺序守卫的证据。
它确实变红，但**红的原因是排序顺手把 thinking 也挪了**，咬住它的是判据 2/2-bis 的
块数断言（`:272` / `:289` / `:311`）。thinking 一个不动、只把相邻的 tool 和 text
对调，全量 **1109 passed**，一处不红。顺序是这一轮要给作者看的那条信息本身，不是
视觉细节，不能靠「排序总会碰到 thinking」这种巧合来守。

**补法。** 新增 `CollabThread.test.tsx:357-379`「三种段一律按发生序落在 DOM 里」：
喂 `text → thinking → tool → text`，用 `compareDocumentPosition` 把四个节点按 DOM
先后重排，比标签序。**一条覆盖三种段**，而不是三条各管一段。不用整页 `textContent`
的子串索引：同一字符串在正文摘要和展开区里可能各有一份，挑中哪一份说不准。

**新证伪。** 在 `groupSegments` 返回前把相邻的 tool/text 对调、thinking 一个不动，
`CollabThread.test.tsx:378` 变红：

```text
AssertionError: expected [ '正文一', '思考', '正文二', '工具' ] to deeply equal [ '正文一', '思考', '工具', '正文二' ]
❯ src/agent/CollabThread.test.tsx:378:7
```

同一次变异下判据 2 / 2-bis / 3 那三条**全绿**——正是「块数守卫顶不了顺序守卫」的
现场证据。已用 `cp` 备份/还原，无残留。

### 两条建议项

- **S1 · remount 那句注释是错的，而且有两份。** `CollabThread.tsx:82` 的 `key` 只有
  `threadId`，`lookupChapterName` 不在任何 `useMemo`/`useEffect` 的依赖数组里，只是
  一路传到 `ToolLine` 被调用——换个函数身份既不换 runtime 也不重跑 effect。
  `useCallback` 留着，但两处注释（`CollabThread.tsx:51-66` 的 prop 文档、
  `VariantAWrite.tsx:887-890`）都改成真实理由：图的是身份稳定，为的是哪天下游加
  `memo`、或者有人把它写进依赖数组的那一天。prop 文档那份更要紧——它是写给后来的
  调用方看的指令，错的理由会被照着执行。
- **S2 · `design.md` §4.4 按 Q1(b) 留痕更新。** 原文写的是 thinking「每块一个，不
  合并」，实现走的是相邻合并。这是 w7:p1 的裁决造成的漂移，不是实现跑偏。按
  「被推翻的方案要留一句」办：删线保留原文 + 写明 2026-09-04 改的、为什么改（相邻
  短段本来就是一次想，被流式切开是实现细节，拆成两块等于把 delta 分片画给作者看）。

### 返工验证

改动在本文件所在的这次提交里，含 `CollabThread.tsx` / `CollabThread.test.tsx` /
`VariantAWrite.tsx` / `design.md` / 本文件。返工后在干净树上跑全量
`cd frontend && npm run verify`，`exit 0`：

```text
npm run api:check
src/api/schema.ts matches the backend's OpenAPI document.

npm run typecheck
通过

npm run test:run
Test Files  47 passed (47)
     Tests  1110 passed (1110)

npm run build
✓ built in 1.61s
```

1109 → 1110，多的一条就是上面那条顺序守卫；判据 6 是在原有那条测试上补断言，不
增加条数。`backend/**` 未触碰，`schema.ts` 未手改、`api:generate` 未跑。
