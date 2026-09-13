# 变异红绿记录（波1）

两棵树各自写了这份记录，合并时按来源拼成两节，一个字都没删。
前端那一节自带一句「M4 / M5 / M6 是 Pi 的、不在这份记录里」——它们就在下面第二节。

---

# 一、前端 S1–S4（`wtw-fe-w1-onboarding`）

# 变异红绿记录（波1 · 前端 S1–S4）

**树**：`wtw-fe-w1-onboarding`　**基线**：`26003c2`
**规矩**：绿只有在红可达时才是信息。每条变异记原文——diff、命令、原始输出。

后端那三条（M4 / M5 / M6）是 Pi 的，不在这份记录里。

---

## 验收状态（前端 S1–S4）

**基线** `26003c2`。判据逐条的绿在哪、红在哪：

| 判据 | 绿 | 红（变异） | 提交 |
| --- | --- | --- | --- |
| AC1 | `src/variants/VariantA.test.tsx`「sends nothing at all when the package has no story line」 | M1 / M10（本文件上面两节） | `9b66c69` |
| AC2 | `src/variants/Onboarding.test.tsx`「renames the work over the wire, not just on screen」 | M2 | `6d9e507` |
| AC3 | 同上文件「creates a story line and selects it」 | M3 | `6d9e507` |
| AC5 | 同上文件「creates the first chapter and opens it」 | M7 | `3a6ba05` |
| AC6 | 同上文件「puts that chapter in the tree where it can be clicked」 | M8 | `3a6ba05` |
| AC7 | 同上文件「puts all three ways to start on the empty tree」 | M9 | `3a6ba05` |
| AC8 | `npm run verify` 退出码 0（下面原样） | —— | 本次提交 |

AC4 与 M4–M6 是后端的，不在这份记录里。

### AC8 原始输出

```
> navelstar-frontend@0.1.0 verify
> npm run api:check && npm run typecheck && npm run test:run && npm run build

> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts matches the backend's OpenAPI document.

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

> navelstar-frontend@0.1.0 test:run
> vitest run

 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 Test Files  25 passed (25)
      Tests  794 passed (794)
   Start at  15:01:43
   Duration  16.85s (transform 2.16s, setup 4.17s, import 3.26s, tests 83.82s, environment 21.10s)

> navelstar-frontend@0.1.0 build
> vite build

vite v7.3.6 building client environment for production...
transforming...
✓ 57 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.72 kB │ gzip:   0.39 kB
dist/assets/index-C0wlGyw0.css   52.75 kB │ gzip:  10.45 kB
dist/assets/index-BCTKY4_y.js   429.72 kB │ gzip: 131.97 kB
✓ built in 614ms
```

**`api:check` 这一行在这棵树上说的是「和这棵树的后端对得上」**，而这棵树的后端还
没有 `POST /chapters`——所以它绿不代表建章的请求体经过了校对。见下面那条卡住的地方。

### 一处卡住的地方：建章的请求体是手写的

`POST /chapters` 在这棵树的后端里不存在（S0 是 Pi 的），生成的 `schema.ts` 里就没有
`ChapterCreate`，`Body<"post_chapter_chapters_post">` 解析不出来。派工单说契约在
`design.md §4.1` 钉死、不要自己改形状、也不要等，所以 `writes.ts` 的
`ChapterCreateBody` 是**这个文件里唯一一个手写的 body**，按 §4.1 写死，并在原地
注明 S0 落地后要换成生成类型。

**代价要说清楚：在换掉之前，后端把这个请求体改一个字段，这里不会红。** 别的 body
都从 `schema.ts` 生成，改一个字段当场编译红——这一个不会。

---

## 先记一次「变异没红，是变异写歪了」

`implement.md` 提前警告过这件事，本轮第一次写 M1 就撞上了，原样留在这里：

第一版 AC1 的测试点完插入位当场读 `fetch.mock.calls`，**去掉守卫也是绿的**：

```
 Test Files  1 passed (1)
      Tests  1 passed | 47 skipped (48)
```

原因不是守卫多余，是**断言点根本走不到**：写入是排队发的，点击那一拍里
`fetch` 还没被调用过，所以「一个请求都没发」对任何实现都成立——那是一条对任何
代码都绿的断言，不是守卫。补上 `await settleWrites()`（同 `session.test.tsx:380`）
之后才有下面的红。

---

## M1　`VariantA.tsx` 的 `insert` 去掉守卫，恢复无条件调用

**判据**：AC1 必红，且红在「发出了一个 `body.lineId === ""` 的 POST」上，不是红在文案上。

### diff

```diff
--- a/src/variants/VariantA.tsx
+++ b/src/variants/VariantA.tsx
@@ -754,10 +754,8 @@
    * 不发**：`""` 不是包里可能存在的 id，后端 `_validate_id` 直接拒，发出去只会换回
    * 一个 404。下一步在左边那句引导里。
    */
-  const insert = (position: number) => {
-    if (activeLineId === null) return;
-    session.insertPlanNode(activeLineId, focusNode?.id ?? null, position);
-  };
+  const insert = (position: number) =>
+    session.insertPlanNode(activeLineId ?? "", focusNode?.id ?? null, position);
   const handleDrop = (nodeId: string, position: number) => { session.reorderPlanNode(nodeId, position); setDraggingId(null); setDragSlot(null); setDragPreview(null); };
   useEffect(() => {
     if (!draggingId) return;
```

> `?? ""` 是这条变异的必要部分：A-乙 之后 `activeLineId` 是 `string | null`，
> 「无条件调用」在类型上过不去。补一个 `?? ""` 正好就是**改之前那一行的运行时行为**
> ——`lineFilter` 初值本来就是 `""`——所以这条变异复原的是今天那条 404 路径本身。

### 命令

```
npx vitest run src/variants/VariantA.test.tsx -t "sends nothing at all"
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/VariantA.test.tsx (48 tests | 1 failed | 47 skipped) 243ms
     × sends nothing at all when the package has no story line 241ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/VariantA.test.tsx > 空包上的插入位 > sends nothing at all when the package has no story line
AssertionError: expected [ { url: '/api/plan-nodes', …(2) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "body": {
+       "body": "",
+       "id": "01M1GCHYWAJPKWM7TF8DYXJN9B",
+       "lineId": "",
+       "parentId": null,
+       "position": 0,
+       "timePointId": null,
+       "title": "新节点",
+     },
+     "method": "POST",
+     "url": "/api/plan-nodes",
+   },
+ ]

 ❯ src/variants/VariantA.test.tsx:850:39
    848|     await settleWrites();
    849|
    850|     expect(requestsTo("/plan-nodes")).toEqual([]);
       |                                       ^
    851|   });
    852| });

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 47 skipped (48)
```

**红在请求形状上**：报错正文里那个 `"lineId": ""` 就是 404 的那一发。
改一句文案不会让这条红，删掉守卫会。

---

## M10　`session.tsx:671` 改回 `?? ""`

**判据**：AC1 或新增的空包类型判据必红。两边全绿就说明 A-乙 只改了类型没改行为。

### diff

```diff
--- a/src/session.tsx
+++ b/src/session.tsx
@@ -672,7 +672,7 @@
   const writingTargetSequenceRef = useRef(0);
   const [paragraph, setParagraph] = useState<number | null>(1);
   const [planPane, setPlanPane] = useState<PlanPane>("tree");
-  const [lineId, setLineId] = useState<string | null>(initial.lineId);
+  const [lineId, setLineId] = useState<string | null>(initial.lineId ?? "");
   const [nodeId, setNodeId] = useState<string | null>(initial.nodeId);
   const [worldPane, setWorldPane] = useState<WorldPane>("setting");
   const [settingView, setSettingView] = useState<SettingView>("concept");
```

**守卫本身一行没动。** 只把那个转换点放回去。

### 命令

```
npx vitest run src/variants/VariantA.test.tsx -t "sends nothing at all"
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/VariantA.test.tsx (48 tests | 1 failed | 47 skipped) 1660ms
     × sends nothing at all when the package has no story line 1657ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/VariantA.test.tsx > 空包上的插入位 > sends nothing at all when the package has no story line
AssertionError: expected [ { url: '/api/plan-nodes', …(2) } ] to deeply equal []

- Expected
+ Received

- []
+ [
+   {
+     "body": {
+       "body": "",
+       "id": "01M1GCJJPZXY1YH13NZQR734E7",
+       "lineId": "",
+       "parentId": null,
+       "position": 0,
+       "timePointId": null,
+       "title": "新节点",
+     },
+     "method": "POST",
+     "url": "/api/plan-nodes",
+   },
+ ]
```

**这条是 A-乙 有没有白改的判据，答案是没有白改**：守卫在原地，只把 `""` 放回去，
那一发 `lineId: ""` 的 POST 就又出去了。也就是说守卫挡住的不是「null」这个拼法，
是「没有线可写」这件事本身——而 `""` 会把这件事伪装成「有一个 id」。

---

## M2　`patchWork` 的 `send` 换成只改本地 state 的 no-op

**判据**：AC2 必红在「一个请求都没发过」。

「只改本地 state」在这里就是**把 `workTitleSlot.write(...)` 整块摘掉**——留下的
`setTitle(title)` 正是那个 no-op 实现：屏幕上作品名照样变了，和真发出去分毫不差。

### diff

```diff
--- a/src/session.tsx
+++ b/src/session.tsx
@@ -1752,11 +1752,6 @@
     const title = rawTitle.trim();
     if (title === "") return;
     setTitle(title);
-    workTitleSlot.write({
-      send: () => patchWork({ title }),
-      confirm: () => title,
-      describe: { scope: "作品", subject: title, action: "update" },
-    });
   };
```

### 命令

```
npx vitest run src/variants/Onboarding.test.tsx -t "renames the work over the wire"
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/Onboarding.test.tsx (5 tests | 1 failed | 4 skipped) 116ms
     × renames the work over the wire, not just on screen 116ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > renames the work over the wire, not just on screen
AssertionError: expected [] to deeply equal [ { url: '/api/work', …(2) } ]

- Expected
+ Received

- [
-   {
-     "body": {
-       "title": "青绫记",
-     },
-     "method": "PATCH",
-     "url": "/api/work",
-   },
- ]
+ []

 ❯ src/variants/Onboarding.test.tsx:79:33
     77|     await settleWrites();
     78|
     79|     expect(requestsTo("/work")).toEqual([
       |                                 ^
     80|       { url: "/api/work", method: "PATCH", body: { title: "青绫记" } },
     81|     ]);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
```

**红在请求上，不在屏幕上**：`+[]` 就是「一发都没有」。测试最后那句
`session().planWork.title` 在变异下**照样是绿的**——这正是这条判据存在的理由。

---

## M3　建线之后那句 `setLineId` 去掉

**判据**：AC3 必红在 `session.lineId` 仍不是新线的 id。

### diff

```diff
--- a/src/session.tsx
+++ b/src/session.tsx
@@ -1778,7 +1778,6 @@
       color: firstStoryLineColor,
     };
     setStoryLines([...storyLinesRef.current, { ...line }]);
-    setLineId(id);
     storyLineSlot.write({
       // 四个字段全是必填（后端 `StoryLineCreate`），逐个点名而不是把 `line` 摊
       // 开：日后给领域对象加字段不会顺手捎进请求里。同 `insertPlanNode`。
```

### 命令

```
npx vitest run src/variants/Onboarding.test.tsx -t "creates a story line and selects it"
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/Onboarding.test.tsx (5 tests | 1 failed | 4 skipped) 77ms
     × creates a story line and selects it 77ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > creates a story line and selects it
AssertionError: expected null to be '01M1GECRPRCV72GA1MRWYTACE8' // Object.is equality

- Expected:
"01M1GECRPRCV72GA1MRWYTACE8"

+ Received:
null

 ❯ src/variants/Onboarding.test.tsx:110:30
    108|     });
    109|     // 建完切过去。这一句红了就说明「新建」只做了一半。
    110|     expect(session().lineId).toBe(sent[0].body.id);
       |                              ^
    111|   });
    112|

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
```

**请求那半截全绿，红的只有选中那半截**——`POST /story-lines` 照发，`lineId` 还是
`null`。也就是说这条判据管的确实是「建完切过去」，不是「建线发得出去」。

## M7　`+新建章` 的 `onClick` 摘掉

**判据**：AC5 必红。这条的红态**本来就在**——今天那个按钮就没有 `onClick`，是个
装饰件；所以这条变异做的是把它放回今天的样子。

### diff

```diff
--- a/src/variants/VariantAWrite.tsx
+++ b/src/variants/VariantAWrite.tsx
@@ -425,7 +425,6 @@
             `insertPlanNode` 的规矩给一个默认名，作者随后再改。 */}
         <button
           type="button"
-          onClick={() => session.createChapter("新的一章")}
           className={`flex w-full items-center gap-2 rounded-lg border border-dashed border-[#cfc4b8] px-3 py-2 text-left text-[13px] text-[#a09284] hover:bg-white/50 ${
             dimmed ? "pointer-events-none opacity-35" : ""
           }`}
```

### 命令

```
npx vitest run src/variants/Onboarding.test.tsx -t "creates the first chapter and opens it"
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/Onboarding.test.tsx (5 tests | 1 failed | 4 skipped) 78ms
     × creates the first chapter and opens it 77ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > creates the first chapter and opens it
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ src/variants/Onboarding.test.tsx:127:18
    125|
    126|     const sent = requestsTo("/chapters");
    127|     expect(sent).toHaveLength(1);
       |                  ^
    128|     expect(sent[0].method).toBe("POST");
    129|     expect(sent[0].body).toEqual({

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
```

---

## M8　侧栏「未分卷」桶去掉

**判据**：AC6 必红在「侧栏里找不到这一章」。

第一版这条**红错了地方**：测试先断言「未分卷」那个桶头在，桶一去掉就先红在标题
上——而判据说的是**那一章找不到**。把取行那一句挪到桶头断言之前，红才落在该落
的地方。下面是挪之后重跑的。

### diff

```diff
--- a/src/variants/VariantAWrite.tsx
+++ b/src/variants/VariantAWrite.tsx
@@ -108,9 +108,6 @@
         (item) => item.volumeId === volume.id,
       ),
     })),
-    ...(orphanChapters.length === 0
-      ? []
-      : [{ key: "未分卷", title: "未分卷", chapters: orphanChapters }]),
   ];
```

### 命令

```
npx vitest run src/variants/Onboarding.test.tsx -t "puts that chapter in the tree"
```

### 原始输出

（中间那一大段 `Here are the accessible roles:` 的 DOM 转储略去，其余原样）

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/Onboarding.test.tsx (5 tests | 1 failed | 4 skipped) 151ms
     × puts that chapter in the tree where it can be clicked 150ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > puts that chapter in the tree where it can be clicked
TestingLibraryElementError: Unable to find an accessible element with the role "button" and name `/^[▼·]\s*新的一章/`

Here are the accessible roles:
    ……
 ❯ src/variants/Onboarding.test.tsx:155:24
    153|     // `VariantA.test.tsx` 的取法）；正文区里也有一个名字带章名的按钮，那是
    154|     // 「添加说明文本」，不是树上的行。
    155|     const row = screen.getByRole("button", { name: /^[▼·]\s*新的一章/ });
       |                        ^
    156|     // 点得到，且点完落回的还是这一章。
    157|     fireEvent.click(row);

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
```

**这一章发得出去、存得下来，只是树上没有它**——没有「未分卷」那个桶，新章的
`volumeId: null` 就落不进任何一组，是个只有重开作品才发现的洞。

---

## M9　空态分支删掉

**判据**：AC7 必红。

### diff

```diff
--- a/src/variants/VariantAWrite.tsx
+++ b/src/variants/VariantAWrite.tsx
@@ -152,34 +152,6 @@
             它们的复制品——起名那个也长在顶栏、建线那个也长在计划页的「线」侧栏，
             非空包里照样改得到（见 `Onboarding.tsx`）。第三件事就是下面那个常驻的
             〔＋新建章〕，不在这里再做一个。 */}
-        {session.planWork.volumes.length === 0 &&
-          session.planWork.chapters.length === 0 && (
-            <div
-              data-testid="empty-onboarding"
-              className="mb-3 rounded-xl border border-dashed border-[#d8cfc4] bg-white/50 px-3 py-3"
-            >
-              <p className="text-[13px] leading-6 text-[#a1968b]">
-                还没有卷章。这个包是空的——从下面三件事里挑一件开始，顺序随你。
-              </p>
-              …（整块 25 行，起名 / 建线 / 建章三小节）
-            </div>
-          )}
         {buckets.map((bucket) => (
```

### 命令

```
npx vitest run src/variants/Onboarding.test.tsx -t "puts all three ways to start"
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/Onboarding.test.tsx (5 tests | 1 failed | 4 skipped) 25ms
     × puts all three ways to start on the empty tree 25ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > puts all three ways to start on the empty tree
TestingLibraryElementError: Unable to find an element by: [data-testid="empty-onboarding"]

Ignored nodes: comments, script, style
 ❯ src/variants/Onboarding.test.tsx:175:26
    173|     openEmpty("write");
    174|
    175|     const block = screen.getByTestId("empty-onboarding");
       |                          ^
    176|     expect(
    177|       within(block).getByRole("button", { name: "给作品起名" }),

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 4 skipped (5)
```

**这条断言的是控件，不是文案**：块内取的是〔给作品起名〕那个按钮和〔新建故事线〕
那个输入框。只把三小节的字删成一句话、控件留着，它不红；把控件拿掉，不管文案写
得多好看，它都红。

---

# 返修 r1（2026-09-02，评审 F1/F2 之后）

派工单：`wire-the-writes:.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/dispatch/fe-s1234-rework-r1.md`
评审报告：`wtw-fe-w1-onboarding-review:.trellis/tasks/archive/2026-09/09-02-empty-package-onboarding/research/fe-s1234-review.md`
返修基线：`129260f`。

| 判据 | 绿 | 红（变异） | 提交 |
| --- | --- | --- | --- |
| AC9 | `src/variants/Onboarding.test.tsx`「makes the first insert slot work once a line exists」 | M11 | 见下 |

## M11　计划页的活动线改回一份「只在挂载时取一次」的局部 state

**这条的红态一开始不用造——它就是返修前的原状态**（评审 F1 复现到的那个）。
下面记的是**在修好之后的树上**重新把它造回来的那一次：只有这样才知道守卫是这次
真的咬住了，而不是碰巧被别的改动带绿的。

### diff

```diff
--- a/src/variants/VariantA.tsx
+++ b/src/variants/VariantA.tsx
-  const activeLineId = focusNode?.lineId ?? session.lineId;
+  const [lineFilter] = useState<string | null>(session.lineId);
+  const activeLineId = focusNode?.lineId ?? lineFilter;
```

### 命令

```
npx vitest run src/variants/Onboarding.test.tsx -t "makes the first insert slot work" --no-file-parallelism
```

### 原始输出

```
 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 ❯ src/variants/Onboarding.test.tsx (6 tests | 1 failed | 5 skipped) 89ms
     × makes the first insert slot work once a line exists 89ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > makes the first insert slot work once a line exists
AssertionError: expected [] to have a length of 1 but got +0

- Expected
+ Received

- 1
+ 0

 ❯ src/variants/Onboarding.test.tsx:140:18
    138|
    139|     const sent = requestsTo("/plan-nodes");
    140|     expect(sent).toHaveLength(1);
       |                  ^

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed (1)
      Tests  1 failed | 5 skipped (6)
```

红在**「一条都没发」**，与派工单指定的红法、与评审探针的失败点（请求数为 0）一致。

### 为什么是删状态而不是加同步

评审给了两条路：「让计划页的活动线来源于会话当前线」或「在建线时同步 `lineFilter`」。
选前者。`lineFilter` 和 `session.lineId` 从来就是同一件事的两份抄本——两个切线的
入口（线的胶囊、`selectFromTree`）一直是两个 setter 成对调的，所以它一直看着是对的，
直到这一波多出**第三个**切线的人（`createStoryLine`）。加一句同步只治这第三个入口；
删掉那份抄本，治的是往后每一个入口。删完 `setLineFilter` 的两处调用一并消失，
`activeLineId` 仍是 `string | null`，AC1 那个写入边界的硬守卫一个字没动。

### AC1 与 AC9 成对，这里验一次

同一次运行里两条都在：`VariantA.test.tsx`（AC1，空包不发）与 `Onboarding.test.tsx`
（AC9，建了线就发）。

```
npx vitest run src/variants/Onboarding.test.tsx src/variants/VariantA.test.tsx --no-file-parallelism
 Test Files  2 passed (2)
      Tests  54 passed (54)
```

同一条命令**在 M11 之下**再跑一次——红的只有 AC9 那一条，AC1 照旧绿：

```
 FAIL  src/variants/Onboarding.test.tsx > 空包开工引导 > makes the first insert slot work once a line exists
AssertionError: expected [] to have a length of 1 but got +0

 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 53 passed (54)
```

这就是重点：M11 正是那个「永远不发」的形态，**只有 AC1 的时候它一路绿**。
两条一起，才把守卫钉成「守的是没有线，而不是守死了」。

---

| 判据 | 绿 | 红（变异） | 提交 |
| --- | --- | --- | --- |
| AC10 | `src/variants/VariantAWrite.test.tsx`「非空包里的〔＋新建章〕」两条 | M12 / M13 | 见下 |

判据分两条写，因为规则本身有两半：**进卷的要进卷、卷外的要仍在卷外**。
样例书里一章都不在卷外，所以后半句自带一个只多两章的包
（`workWithLooseChapters`：卷外「番外 断简」0、「番外 残页」1）。

## M12　落点改回无条件 `volumeId: null`（返修前的原状态）

### diff

```diff
--- a/src/session.tsx
+++ b/src/session.tsx
-    const current = chaptersRef.current.find((item) => item.id === chapterId);
-    const volumeId: string | null = current?.volumeId ?? null;
+    const volumeId: string | null = null;
-    const position =
-      current !== undefined && current.volumeId !== null
-        ? current.position + 1
-        : chaptersRef.current.filter((item) => item.volumeId === null).length;
+    const position = chaptersRef.current.filter(
+      (item) => item.volumeId === volumeId,
+    ).length;
```

### 命令

```
npx vitest run src/variants/VariantAWrite.test.tsx -t "非空包里的〔＋新建章〕" --no-file-parallelism
```

### 原始输出

```
 ❯ src/variants/VariantAWrite.test.tsx (56 tests | 1 failed | 54 skipped) 263ms
     × puts the new chapter in the volume the author is writing in 189ms

 FAIL  src/variants/VariantAWrite.test.tsx > 非空包里的〔＋新建章〕 > puts the new chapter in the volume the author is writing in
AssertionError: expected null to be 'v1' // Object.is equality

- Expected:
"v1"

+ Received:
null

 ❯ src/variants/VariantAWrite.test.tsx:974:35

 Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 54 skipped (56)
```

红在**「新章的 volumeId 是 null 而不是当前章那一卷」**——正是评审 F2 描述的现象。
这条的红态就是返修前的原状态，与 M11 同理，这里是在修好之后重新造出来的那一次。

## M13　落点改成「无条件取第一个卷、位置接在当前章后面」

**这条是派工单点名要防的那个假绿**，也是后半句判据存在的全部理由。

### diff

```diff
--- a/src/session.tsx
+++ b/src/session.tsx
-    const current = chaptersRef.current.find((item) => item.id === chapterId);
-    const volumeId: string | null = current?.volumeId ?? null;
+    const volumeId: string | null = work.volumes[0]?.id ?? null;
+    const current = chaptersRef.current.find((item) => item.id === chapterId);
     const position =
-      current !== undefined && current.volumeId !== null
+      current !== undefined
         ? current.position + 1
-        : chaptersRef.current.filter((item) => item.volumeId === null).length;
+        : chaptersRef.current.filter((item) => item.volumeId === volumeId).length;
```

### 命令

同上。

### 原始输出

```
 ❯ src/variants/VariantAWrite.test.tsx (56 tests | 1 failed | 54 skipped) 265ms
     × keeps a chapter outside the volumes when the current one is outside too 75ms

 FAIL  src/variants/VariantAWrite.test.tsx > 非空包里的〔＋新建章〕 > keeps a chapter outside the volumes when the current one is outside too
AssertionError: expected 'v1' to be null

- Expected:
null

+ Received:
"v1"

 ❯ src/variants/VariantAWrite.test.tsx:995:35

 Test Files  1 failed (1)
      Tests  1 failed | 1 passed | 54 skipped (56)
```

**「1 failed | 1 passed」这一行是这条记录的重点**：前半句那条测试在 M13 之下
**照旧是绿的**（样例书的第一个卷正好就是当前章那一卷），红的只有后半句那条。
只写「进卷」一条判据的话，这个把所有新章都塞进第一个卷的实现能一路绿着交出去。

顺带记一次更粗的变体：把 `volumeId` 取第一个卷、`position` 仍按卷内条数数
（即只改 `volumeId` 那一行），两条同时红——前半句红在 `expected 6 to be 3`，
后半句红在 `expected 'v1' to be null`。粗的那个变体两条都咬得到，所以它不足以
说明后半句是必要的；M13 才是。

## 落点改对之后，本地那一份也要落在同一个地方

`insertChapterAt`（`src/model.ts`）是这次新加的：读章的那几处
（`pickers.ts` 的 `chapterPickerRows`、`VariantAWrite.tsx` 的分卷桶）都按
`work.chapters` 的**数组顺序**取，没有一处像 `rootNodesOf` 那样先按 `position`
排过。所以插在卷中间的一章，只把 `position` 写对、把对象追加到数组末尾是不够的
——包里排在中间、屏幕上挂在卷末，两边对同一次新建给出不同答案。发出去的
`position` 同 `insertPlanNode`，是**落定之后**读回来的那个数，不在这里再夹一次。

### 全量

```
npx vitest run --no-file-parallelism
 Test Files  25 passed (25)
      Tests  797 passed (797)
```

---

## 返修后的全量 `verify`（AC8 重新成立）

基线 `129260f` → 返修 `b2c54d4`。命令：`cd frontend && npm run verify`，退出码 0。

```
> navelstar-frontend@0.1.0 verify
> npm run api:check && npm run typecheck && npm run test:run && npm run build

> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts matches the backend's OpenAPI document.

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

> navelstar-frontend@0.1.0 test:run
> vitest run

 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-onboarding/frontend

 Test Files  25 passed (25)
      Tests  797 passed (797)
   Start at  20:03:03
   Duration  11.59s (transform 2.05s, setup 3.20s, import 2.96s, tests 60.35s, environment 15.39s)

> navelstar-frontend@0.1.0 build
> vite build

vite v7.3.6 building client environment for production...
transforming...
✓ 57 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.72 kB │ gzip:   0.39 kB
dist/assets/index-C0wlGyw0.css   52.75 kB │ gzip:  10.45 kB
dist/assets/index-NLLC4ZBg.js   430.08 kB │ gzip: 132.16 kB
✓ built in 526ms
```

794 → 797：AC9 一条、AC10 两条。

**`api:check` 的那句话不变**：它说的仍是「和**这棵树的**后端对得上」，而这棵树的
后端还没有 `POST /chapters`，所以手写的 `ChapterCreateBody` 照旧不在它的覆盖里。
这一条从 `129260f` 起就在，返修没有改变它——见上面「一处卡住的地方」。

---

# 二、后端 S0 建章端点（`wtw-be-w1-create-chapter`）

M4 / M5 / M6 三条来自实现树；另有独立评审（`wtw-be-w1-create-chapter-review` @ `4f8ab98`）
亲手复现的 N1 / N2 / N3，记在那棵树的 `research/be-s0-review-findings.md` 里。

## M4 — remove chapter id validation

变异：删除 `create_chapter` 中 `_validate_id` 调用。

### Diff

```diff
diff --git a/backend/manuscript.py b/backend/manuscript.py
index 65330ad..2b44a02 100644
--- a/backend/manuscript.py
+++ b/backend/manuscript.py
@@ -5,6 +5,7 @@ import re
 import sqlite3
 from typing import Any
 
+from .plan import _bump, _insert_at, _validate_id, _write_package
 from .storage import NotFoundError, PackageError, open_package
 
 _ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
@@ -65,6 +66,33 @@ def _validate_no_overlap(
             raise PackageError("beat ranges must not overlap")
 
 
+def create_chapter(package_path: str, data: dict[str, Any]) -> dict[str, int]:
+    """Create a chapter in a volume or in the volume-less chapter group."""
+    chapter_id = str(data["id"])
+    volume_id = data.get("volumeId")
+    volume_id = None if volume_id is None else str(volume_id)
+    position = int(data["position"])
+    with _write_package(package_path) as conn:
+        if conn.execute("SELECT 1 FROM chapter WHERE id = ?", (chapter_id,)).fetchone() is not None:
+            raise DuplicateIdError("id already exists")
+        if volume_id is not None and conn.execute(
+            "SELECT id FROM volume WHERE id = ?", (volume_id,)
+        ).fetchone() is None:
+            raise NotFoundError("no such volume")
+        _insert_at(
+            conn,
+            "chapter",
+            "volume_id IS ?",
+            (volume_id,),
+            chapter_id,
+            position,
+            "INSERT INTO chapter(id, volume_id, position, title) VALUES(?,?,?,?)",
+            (chapter_id, volume_id, position, str(data["title"])),
+        )
+        revision = _bump(conn)
+    return {"revision": revision}
+
+
 def save_chapter_text(package_path: str, chapter_id: str, text: str) -> dict[str, Any]:
     """Single write point for chapter text, reserved for future revisions."""
     with open_package(package_path) as conn:
```

### Command

```text
python3 -m pytest backend/tests/test_manuscript.py -q
```

### Raw output

```text
.F.......................                                                [100%]
=================================== FAILURES ===================================
_______________ test_create_chapter_rejects_empty_or_invalid_id ________________

seeded = PosixPath('/private/var/folders/g5/gdk7_cpn6fjb5zv_xshrffwh0000gn/T/pytest-of-froyo/pytest-210/test_create_chapter_rejects_em0/巡夜录.navelstar')

    def test_create_chapter_rejects_empty_or_invalid_id(seeded: Path) -> None:
        response = _client(seeded).post(
            "/chapters", json={"id": "", "volumeId": None, "position": 0, "title": "坏章"}
        )
>       assert response.status_code == 422
E       assert 200 == 422
E        +  where 200 = <Response [200 OK]>.status_code

backend/tests/test_manuscript.py:55: AssertionError
=========================== short test summary info ============================
FAILED backend/tests/test_manuscript.py::test_create_chapter_rejects_empty_or_invalid_id
1 failed, 24 passed in 2.19s
```

Exit status: 1

## M5 — clamp out-of-range chapter position

变异：将 `_insert_at` 的越界拒绝改为夹取。

### Diff

```diff
 diff --git a/backend/plan.py b/backend/plan.py
index 7260745..e04bb1e 100644
--- a/backend/plan.py
+++ b/backend/plan.py
@@ -117,8 +117,7 @@ def _insert_at(
     insert_values: tuple[Any, ...],
 ) -> None:
     siblings = _ordered_ids(conn, table, where, args)
-    if not 0 <= position <= len(siblings):
-        raise PlanConstraintError("position is outside the sibling insertion range")
+    position = max(0, min(position, len(siblings)))
     conn.executemany(
         f"UPDATE {table} SET position=? WHERE id=?",
         [(-index - 1, sibling_id) for index, sibling_id in enumerate(siblings)],


### Command

```text
python3 -m pytest backend/tests/test_manuscript.py -q
```

### Raw output

```text
..F......................                                                [100%]
=================================== FAILURES ===================================
______________ test_create_chapter_rejects_out_of_range_position _______________

seeded = PosixPath('/private/var/folders/g5/gdk7_cpn6fjb5zv_xshrffwh0000gn/T/pytest-of-froyo/pytest-211/test_create_chapter_rejects_ou0/巡夜录.navelstar')

    def test_create_chapter_rejects_out_of_range_position(seeded: Path) -> None:
        response = _client(seeded).post(
            "/chapters", json={"id": ULID_E, "volumeId": "v1", "position": 99, "title": "坏位置"}
        )
>       assert response.status_code == 422
E       assert 200 == 422
E        +  where 200 = <Response [200 OK]>.status_code

backend/tests/test_manuscript.py:63: AssertionError
=========================== short test summary info ============================
FAILED backend/tests/test_manuscript.py::test_create_chapter_rejects_out_of_range_position
1 failed, 24 passed in 2.31s
```

Exit status: 1
## M6 — use equality instead of IS for volume scope

变异：将建章 sibling 查询从 `volume_id IS ?` 改为 `volume_id = ?`。

### Diff

```diff
 diff --git a/backend/manuscript.py b/backend/manuscript.py
index 65330ad..85386dc 100644
--- a/backend/manuscript.py
+++ b/backend/manuscript.py
@@ -5,6 +5,7 @@ import re
 import sqlite3
 from typing import Any
 
+from .plan import _bump, _insert_at, _validate_id, _write_package
 from .storage import NotFoundError, PackageError, open_package
 
 _ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
@@ -65,6 +66,33 @@ def _validate_no_overlap(
             raise PackageError("beat ranges must not overlap")
 
 
+def create_chapter(package_path: str, data: dict[str, Any]) -> dict[str, int]:
+    """Create a chapter in a volume or in the volume-less chapter group."""
+    chapter_id = _validate_id(str(data["id"]))
+    volume_id = data.get("volumeId")
+    volume_id = None if volume_id is None else str(volume_id)
+    position = int(data["position"])
+    with _write_package(package_path) as conn:
+        if conn.execute("SELECT 1 FROM chapter WHERE id = ?", (chapter_id,)).fetchone() is not None:
+            raise DuplicateIdError("id already exists")
+        if volume_id is not None and conn.execute(
+            "SELECT id FROM volume WHERE id = ?", (volume_id,)
+        ).fetchone() is None:
+            raise NotFoundError("no such volume")
+        _insert_at(
+            conn,
+            "chapter",
+            "volume_id = ?",
+            (volume_id,),
+            chapter_id,
+            position,
+            "INSERT INTO chapter(id, volume_id, position, title) VALUES(?,?,?,?)",
+            (chapter_id, volume_id, position, str(data["title"])),
+        )
+        revision = _bump(conn)
+    return {"revision": revision}
+
+
 def save_chapter_text(package_path: str, chapter_id: str, text: str) -> dict[str, Any]:
     """Single write point for chapter text, reserved for future revisions."""
     with open_package(package_path) as conn:


### Command

```text
python3 -m pytest backend/tests/test_manuscript.py -q
```

### Raw output

```text
...F.....................                                                [100%]
=================================== FAILURES ===================================
_____ test_create_chapter_separates_volume_and_volume_less_sibling_orders ______

seeded = PosixPath('/private/var/folders/g5/gdk7_cpn6fjb5zv_xshrffwh0000gn/T/pytest-of-froyo/pytest-212/test_create_chapter_separates_0/巡夜录.navelstar')

    def test_create_chapter_separates_volume_and_volume_less_sibling_orders(seeded: Path) -> None:
        client = _client(seeded)
        volume_less = client.post(
            "/chapters", json={"id": ULID_E, "volumeId": None, "position": 0, "title": "卷外章"}
        )
        second_volume_less = client.post(
            "/chapters", json={"id": ULID_B, "volumeId": None, "position": 0, "title": "卷外新章"}
        )
        in_volume = client.post(
            "/chapters", json={"id": ULID_D, "volumeId": "v1", "position": 0, "title": "卷内新章"}
        )
        assert volume_less.status_code == 200
>       assert second_volume_less.status_code == 200
E       assert 409 == 200
E        +  where 409 = <Response [409 Conflict]>.status_code

backend/tests/test_manuscript.py:80: AssertionError
=========================== short test summary info ============================
FAILED backend/tests/test_manuscript.py::test_create_chapter_separates_volume_and_volume_less_sibling_orders
1 failed, 24 passed in 2.10s
```

Exit status: 1

---

# 三、S5 集成（`wtw-fe-w1-s5-schema`）

**树**：`wtw-fe-w1-s5-schema`　**基线**：`85e40bc`（在 `wire-the-writes` 上，BE + FE 两棵树都已合进来）
**规矩同上**：绿只有在红可达时才是信息。每条变异记原文——diff、命令、原始输出。

这一节记的不是一条新判据，是**上面第一节末尾那段「一处卡住的地方：建章的请求体是手写的」的收口**。
它当时自己把代价写死了：

> **在换掉之前，后端把这个请求体改一个字段，这里不会红。**

S5 把这句话实测了两遍——换之前真的不红（M14），换之后真的红（M15）。
只记「换完是绿的」没有信息量；有信息量的是这两次之间的差。

---

## 为什么这活只能在这棵树做

两棵树各自都绿：前端树的后端没有 `POST /chapters`，它的 `schema.ts` 里也没有，两边都缺、正好对上；
后端树不碰前端。**合到一起那一刻才红**，而这个红任何一棵树的 `verify` 都看不见。

### 动手前，合并基线上的原始输出

```
$ npm run api:check

> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts is out of date with the backend's OpenAPI document.
Run: npm run api:generate
```

```
Exit status: 1
```

---

## 第一步　`npm run api:generate`（提交 `c8d4dc3`）

生成结果只多出建章这一条路由该有的东西，没有别的漂移：

```
 frontend/src/api/schema.ts | 63 ++++++++++++++++++++++++++++++++++++++++++++++
 1 file changed, 63 insertions(+)
```

- `paths` 多出 `"/chapters"`，`post: operations["post_chapter_chapters_post"]`
- `components["schemas"]` 多出 `ChapterCreate`：`id` / `volumeId?: string | null` / `position` / `title`
- `operations` 多出 `post_chapter_chapters_post`

### 全量 `verify` 原始输出

```
> navelstar-frontend@0.1.0 verify
> npm run api:check && npm run typecheck && npm run test:run && npm run build


> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts matches the backend's OpenAPI document.

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit


> navelstar-frontend@0.1.0 test:run
> vitest run


 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-s5-schema/frontend


 Test Files  25 passed (25)
      Tests  797 passed (797)
   Start at  20:35:53
   Duration  10.49s (transform 1.76s, setup 2.90s, import 2.57s, tests 53.50s, environment 15.26s)


> navelstar-frontend@0.1.0 build
> vite build

vite v7.3.6 building client environment for production...
transforming...
✓ 57 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.72 kB │ gzip:   0.39 kB
dist/assets/index-C0wlGyw0.css   52.75 kB │ gzip:  10.45 kB
dist/assets/index-NLLC4ZBg.js   430.08 kB │ gzip: 132.16 kB
✓ built in 493ms
```

```
Exit status: 0
```

**这一步的绿不是判据。** 它在动手之前就该绿——`api:check` 只保证 `schema.ts` 和后端逐字节一致，
而手写的那个 body 根本不在比对范围里。判据是下面两条。

---

## M14　换之前：后端 `ChapterCreate.title` → `titl` —— **应绿，实测绿**

### diff

```diff
 class ChapterCreate(StrictRequest):
     id: str
     volumeId: str | None = None
     position: int = Field(ge=0)
-    title: str
+    titl: str
```

### 命令

```
cd frontend && npm run api:generate && npm run typecheck
```

### 原始输出

```
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit=0
```

### 变异确实到达了生成结果

绿有两种可能：守卫没咬，或者变异根本没传过来。第二种在这里可以排除——重生成之后的
`frontend/src/api/schema.ts:717` 就是改名后的字段：

```
            titl: string;
```

**判读：绿在这里是坏消息，正是它该有的样子。** 后端把建章请求体的字段改了名、生成的
`schema.ts` 也跟着改了，前端一行不红——因为 `createChapter` 走的是手写类型，
不看 `schema.ts`。第一节写下的那句代价，实测成立。

还原：`git checkout -- backend/app.py frontend/src/api/schema.ts`。

---

## 第二步　换成生成类型 + 钉进 `contract.ts`（提交 `8dbf905`）

```ts
// frontend/src/api/writes.ts
export type ChapterCreateBody = Body<"post_chapter_chapters_post">;
```

**只换别名收不掉这件事。** `contract.ts` 自己写着理由：

> a `Body<O>` alias on its own **cannot fail**. Rename a field on a backend model and the alias renames with it.

所以按那个文件里其它 create body 的既有规矩补两条钉子：

```ts
// 键集合，逐字写死
type _ChapterCreateBodyKeys = Assert<
  Same<keyof ChapterCreateBody, "id" | "volumeId" | "position" | "title">
>;

// 值，靠领域里那一章钉住（单向：一章还有 wordCount / version / beats / 正文，建的时候一个都不发）
type _ChapterFitsItsCreateBody = Assert<
  Chapter extends ChapterCreateBody ? true : false
>;
```

### 全量 `verify` 原始输出

```
> navelstar-frontend@0.1.0 verify
> npm run api:check && npm run typecheck && npm run test:run && npm run build


> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts matches the backend's OpenAPI document.

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit


> navelstar-frontend@0.1.0 test:run
> vitest run


 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-s5-schema/frontend


 Test Files  25 passed (25)
      Tests  797 passed (797)
   Start at  20:37:51
   Duration  10.41s (transform 2.13s, setup 2.80s, import 2.85s, tests 54.21s, environment 13.06s)


> navelstar-frontend@0.1.0 build
> vite build

vite v7.3.6 building client environment for production...
transforming...
✓ 57 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.72 kB │ gzip:   0.39 kB
dist/assets/index-C0wlGyw0.css   52.75 kB │ gzip:  10.45 kB
dist/assets/index-NLLC4ZBg.js   430.08 kB │ gzip: 132.16 kB
✓ built in 493ms
```

```
Exit status: 0
```

---

## M15　换之后：**同一处**改名 —— **必须红，实测红**

### diff

与 M14 一字不差（同一处、同一个改名）：

```diff
 class ChapterCreate(StrictRequest):
     id: str
     volumeId: str | None = None
     position: int = Field(ge=0)
-    title: str
+    titl: str
```

### 命令

```
cd frontend && npm run api:generate && npm run typecheck
```

### 原始输出

```
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

src/api/contract.ts(95,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.
src/api/contract.ts(188,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.
src/session.tsx(1870,11): error TS2561: Object literal may only specify known properties, but 'title' does not exist in type '{ id: string; volumeId?: string | null | undefined; position: number; titl: string; }'. Did you mean to write 'titl'?
typecheck exit=2
```

### 红在哪，逐条对上

| 位置 | 是哪一条 | 说的是什么 |
| --- | --- | --- |
| `contract.ts:95` | `_ChapterCreateBodyKeys` | 键集合不再是 `id/volumeId/position/title` |
| `contract.ts:188` | `_ChapterFitsItsCreateBody` | 领域里那一章填不满这个 body 了 |
| `session.tsx:1870` | `sendCreateChapter({ … title })` 的调用点 | 发的那个字段服务端已经不认了 |

还原：`git checkout -- backend/app.py frontend/src/api/schema.ts`；`git status --porcelain` 空。

---

## 一句偏差要说清：红不落在 `writes.ts` 里

派工单写的是「红在 `writes.ts` 用那个字段的地方」。**`writes.ts` 里没有这样的地方**：
`createChapter` 只是把一个 body 转发出去，四个字段的名字一个都没出现在这个文件里
（`createMaterial` 那种逐字段摊开的写法只用在「调用方手上是一个领域对象」的路由上，
建章的调用方自己拼 body）。字段名出现在两处，红也就落在这两处：调用点 `session.tsx:1870`，
和 `contract.ts` 的两条钉子。

**这一点有分量，不是措辞问题**：如果只换 `writes.ts` 的别名、不补 `contract.ts`，
M15 的红就只剩 `session.tsx` 一处——它靠的是「对象字面量多了一个未知键」这种巧合式的红，
调用点换个写法（先建一个变量再传进去）就没了。两条钉子是按 `contract.ts` 自己写的规矩补的，
守卫落在契约层，不落在某一个调用点的写法上。

---

## 3.4　返修 r1：必填性守卫（F1）

**基线**：`e89f427`（S5 那三笔之上）　**派工单**：`dispatch/fe-s5-rework-r1.md`
**来源**：独立评审 `msg_9c14b890dd45` 的唯一一条 finding，FC 自己复现过。

上面 M14 / M15 那一轮补的两条守卫挡住的是**改名**。它们挡不住**放宽**：

- `Same<keyof ChapterCreateBody, …>`：**`keyof` 把可选键也算进来**，必填变可选，键集合一个字不变；
- `Chapter extends ChapterCreateBody`：那一格从 `number` 放宽成 `number | null | undefined`，
  领域里的 `number` 照样塞得进去——**放宽只会让 `extends` 更容易成立**，不会让它失败。

所以这一小节记的是同一句话的第二遍：**守卫存在 ≠ 守卫守得住**。M15 红了，不等于这条契约上
每一种漂移都红。下面四个数据点，前三个是「加守卫前后同一变异的差」，第四个是「反方向也盯得住」。

### 变异 M16　`position` 必填 → 可选

```diff
 class ChapterCreate(StrictRequest):
     id: str
     volumeId: str | None = None
-    position: int = Field(ge=0)
+    position: int | None = None
     title: str
```

### 命令（四个数据点共用）

```
cd frontend && npm run api:generate && npm run typecheck
```

---

### 数据点 1　**加守卫之前** + M16 —— **应绿，实测绿（退出码 0）**

这是当时那个洞的留证。

```
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit=0
```

变异确实到达了生成结果——`frontend/src/api/schema.ts` 的 `ChapterCreate` 里那一格
（重生成后在 `:715`）：

```ts
        ChapterCreate: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId?: string | null;
            /** Position */
            position?: number | null;
            /** Title */
            title: string;
        };
```

**判读**：后端把「必须发的字段」放宽成「可以不发」，`schema.ts` 跟着变了，前端一行不红。
两条守卫一起对这种漂移是瞎的。

还原：`git checkout HEAD -- backend/app.py frontend/src/api/schema.ts`。

---

### 补上的那一条（提交 `133b3a5`）

用的是这份文件对 patch body 早就在用的 `RequiredKeys<>`（`contract.ts:54`，
`_MaterialPatchIsAllOptional` 那一组），只是问题反过来问：**今天哪几格必须发**。

```ts
type _ChapterCreateBodyRequired = Assert<
  Same<RequiredKeys<ChapterCreateBody>, "id" | "position" | "title">
>;
```

`volumeId` 不在这个集合里是**今天的事实**：后端 `ChapterCreate.volumeId` 带默认 `None`，
卷外章发的是显式的 `null`。它哪天变成必填，这条就该红——数据点 4 就是考这个方向。

---

### 数据点 3　**加守卫之后** + **不变异** —— **应绿，实测绿（退出码 0）**

先记这一条：一条一直红的断言不是守卫，是噪音。

```
$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit=0
```

---

### 数据点 2　**加守卫之后** + M16 —— **必须红，实测红（退出码 2）**

```
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

src/api/contract.ts(118,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.
typecheck exit=2
```

**红在新加的那一行，而且只有它红**——`contract.ts:118` 就是
`Same<RequiredKeys<ChapterCreateBody>, …>` 那一行（断言从 `:117` 起）。
数据点 1 与 2 是同一个变异、同一条命令，差别只有这条守卫在不在。

还原：`git checkout HEAD -- backend/app.py frontend/src/api/schema.ts`。

---

### 数据点 4　反方向：`volumeId` 可选 → 必填 —— **必须红，实测红（退出码 2）**

一条只挡「必填变可选」的守卫只盯住一半。反过来考一遍：

```diff
 class ChapterCreate(StrictRequest):
     id: str
-    volumeId: str | None = None
+    volumeId: str | None
     position: int = Field(ge=0)
     title: str
```

```
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

src/api/contract.ts(118,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.
typecheck exit=2
```

生成结果里那一格确实从可选变成了必填（`volumeId: string | null`，问号没了）：

```ts
        ChapterCreate: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string;
        };
```

还原：`git checkout HEAD -- backend/app.py frontend/src/api/schema.ts`；
`git status --porcelain` 空，`backend/app.py` 的 `ChapterCreate` 回到 `volumeId: str | None = None`
与 `position: int = Field(ge=0)`。

> **还原只用 `git checkout HEAD -- <文件>`**。`git checkout <sha> -- <文件>` 会连索引一起写，
> 之后裸 `git checkout -- <文件>` 还原出来的是那个旧版本、不是 HEAD——人会在旧形态上跑验证
> 还以为是绿的。（这条是 FC 复核那轮踩出来的，抄在这里。）

---

### 收工时的全量 `verify`

```
> navelstar-frontend@0.1.0 verify
> npm run api:check && npm run typecheck && npm run test:run && npm run build


> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts matches the backend's OpenAPI document.

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit


> navelstar-frontend@0.1.0 test:run
> vitest run


 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-s5-schema/frontend


 Test Files  25 passed (25)
      Tests  797 passed (797)
   Start at  21:01:03
   Duration  14.80s (transform 2.62s, setup 3.78s, import 3.50s, tests 78.10s, environment 19.17s)


> navelstar-frontend@0.1.0 build
> vite build

vite v7.3.6 building client environment for production...
transforming...
✓ 57 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.72 kB │ gzip:   0.39 kB
dist/assets/index-C0wlGyw0.css   52.75 kB │ gzip:  10.45 kB
dist/assets/index-NLLC4ZBg.js   430.08 kB │ gzip: 132.16 kB
✓ built in 577ms
```

```
Exit status: 0
```

---

### 延后一条，不是取消

`contract.ts` 里其余每一个 create body（material / beat / story-line / plan-node /
time-node / text-ref）**同样只有 `Same<keyof …>`，没有必填性那一格**，M16 这种变异对它们
同样看不见。本轮不扫：不在 S5 范围（diff 要收紧），而且一条一条补要各自定出今天正确的
必填集合、各自造一次变异才算数——那是它自己的一次改动。已在 `contract.ts` 新守卫的注释里
就地留了这句话，下一个人看得见。

---

## 3.5　返修 r2：值类型守卫（F1）

**基线**：`f5b31de`（3.4 那两笔之上）　**派工单**：`dispatch/fe-s5-rework-r2.md`
**来源**：复评 r2 三条 finding，FC 裁定只返修这一条。

3.4 补的是**必填性**那一格。这一轮补的是**值**那一格的**反方向**。

`_ChapterFitsItsCreateBody` 写的是 `Chapter extends ChapterCreateBody`——单向。它挡得住
**收窄**（后端把 `position` 改成 `str`，领域里的 `number` 塞不进去，红），挡不住**放宽**：
后端把 `title` 从 `str` 改成 `str | int`，生成类型变成 `string | number`，领域里的 `string`
照样塞得进去，**放宽只会让 `extends` 更容易成立**。而键集合（`Same<keyof …>`）和必填集合
（3.4 刚补的 `RequiredKeys<>`）在这次变异下**一个字都不变**——三条守卫一起是绿的。

同一句话的第三遍：**守卫存在 ≠ 守卫守得住**。

反向这一半 `contract.ts` 本来就在用：`_StoryLineCreateBodyFitsTheDomain` 是显式补的第二个
方向，`_WorkPatchBodyFitsTheDomain` 干脆只写反向。建章这条当时只拿了一半。

### 变异 M17　`title` 值放宽：`str` → `str | int`

```diff
 class ChapterCreate(StrictRequest):
     id: str
     volumeId: str | None = None
     position: int = Field(ge=0)
-    title: str
+    title: str | int
```

### 命令（三个数据点共用）

```
cd frontend && npm run api:generate && npm run typecheck
```

---

### 数据点 1　**加守卫之前** + M17 —— **应绿，实测绿（退出码 0）**

这是这个洞的留证：变异到达了生成结果（`schema.ts` 的 shasum 从基线
`c5ffb7a93e695d141fed9656abb0a4e14c7e8729` 变成 `11260dcc0d4962958ddb8b6ffb2adaeaf9776ea3`），
`title` 已经是 `string | number`，而 typecheck 全绿。

```
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ shasum src/api/schema.ts
11260dcc0d4962958ddb8b6ffb2adaeaf9776ea3  src/api/schema.ts

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit=0
```

---

### 补上的那一条（提交 `e4e0bae`）

插在 `_ChapterFitsItsCreateBody` 之后，`frontend/src/api/contract.ts:251`：

```ts
type _ChapterCreateBodyValues = Assert<
  Same<
    Required<ChapterCreateBody>,
    Pick<Chapter, "id" | "volumeId" | "position" | "title">
  >
>;
```

`Required<>` 剥的是 `volumeId?` 那个 `?` 带来的 `undefined`：领域里那一格是必有的（值可以是
`null`），不剥就是今天就红的误报。**它剥不掉 `| null`**，所以后端把某一格从必填放宽成
`X | None` 时（也就是 M16），这条和 `_ChapterCreateBodyRequired` 会**一起**红——放宽必填性
本来就同时改了值，两行都红是预期，不是重复断言，派工单也点名说了别为消掉它去改 3.4 那条。

---

### 数据点 3　**加守卫之后** + **不变异** —— **应绿，实测绿（退出码 0）**

守卫本身不误报。

```
=== git status --porcelain (before DP3) ===
 M frontend/src/api/contract.ts
=== shasum src/api/schema.ts ===
c5ffb7a93e695d141fed9656abb0a4e14c7e8729  src/api/schema.ts
=== npm run typecheck (DP3: guard, no mutation) ===

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit: 0
```

---

### 数据点 2　**加守卫之后** + M17 —— **必须红，实测红（退出码 2）**

红在 `contract.ts(252,3)`，正是新守卫那条断言的类型参数（`251` 是 `type … = Assert<`，
`252` 是里面那个 `Same<`）。M17 只放宽了值、没动必填性，所以这次**只有这一行红**。

```
=== 变异 M17: backend ChapterCreate.title: str -> str | int ===
class ChapterCreate(StrictRequest):
    id: str
    volumeId: str | None = None
    position: int = Field(ge=0)
    title: str | int

=== npm run api:generate ===

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
api:generate exit: 0

=== shasum src/api/schema.ts ===
11260dcc0d4962958ddb8b6ffb2adaeaf9776ea3  src/api/schema.ts
=== 生成结果 ChapterCreate ===
        ChapterCreate: {
            /** Id */
            id: string;
            /** Volumeid */
            volumeId?: string | null;
            /** Position */
            position: number;
            /** Title */
            title: string | number;
        };

=== npm run typecheck (DP2: 有守卫 + M17) ===

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

src/api/contract.ts(252,3): error TS2344: Type 'false' does not satisfy the constraint 'true'.
typecheck exit: 2
```

变异还原（`git checkout HEAD -- backend/app.py frontend/src/api/schema.ts`）之后：

```
$ git status --porcelain
（空）
$ shasum frontend/src/api/schema.ts
c5ffb7a93e695d141fed9656abb0a4e14c7e8729  frontend/src/api/schema.ts
```

---

### 有两类漂移这一层**根本看不见**——不是守卫不够，是类型里没有那个信息

复评 r2 另外两条 finding 指的漂移，我各造了一次变异。结论不是「再补两条断言」，
而是**再补多少条断言都不可能红**：

#### 变异 M18　`position: int` → `float`

```diff
-    position: int = Field(ge=0)
+    position: float = Field(ge=0)
```

```
--- M18: position: int -> float ---
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ shasum src/api/schema.ts
c5ffb7a93e695d141fed9656abb0a4e14c7e8729  src/api/schema.ts
$ git status --porcelain frontend/src/api/schema.ts
(空 = 字节与 HEAD 相同)

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit=0
```

#### 变异 M19　`title` 加 `Field(max_length=1)`

```diff
-    title: str
+    title: str = Field(max_length=1)
```

```
--- M19: title 加 Field(max_length=1) ---
$ npm run api:generate

> navelstar-frontend@0.1.0 api:generate
> node scripts/openapi.mjs

wrote src/api/schema.ts
generate exit=0

$ shasum src/api/schema.ts
c5ffb7a93e695d141fed9656abb0a4e14c7e8729  src/api/schema.ts
$ git status --porcelain frontend/src/api/schema.ts
(空 = 字节与 HEAD 相同)

$ npm run typecheck

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit

typecheck exit=0
```

**两条变异之后 `schema.ts` 的 shasum 与基线完全相同、`git status` 空**。`int` 和 `float`
都映射成 TS 的 `number`，`maxLength` 压根不进类型——生成那一步就把这两类漂移抹平了。
所以这不是「守卫不够严」，是**这一层拿不到那个信息**。

#### 能抓住它们的机制在下一层：把 OpenAPI 文档本身也字节比对

`api:check` 今天比对的是**生成出来的** `schema.ts`。同样这两条变异，在 OpenAPI 文档里是
**看得见的**——下面是把 `create_app().openapi()` 里 `ChapterCreate` 那两格 dump 出来的对照：

```
--- OpenAPI 文档这一层：同样两条变异，JSON 里看得见 ---
$ 基线（未变异）
  position: {"type": "integer", "minimum": 0.0, "title": "Position"}
  title:    {"type": "string", "title": "Title"}

$ M18 + M19 同时施加
  position: {"type": "number", "minimum": 0.0, "title": "Position"}
  title:    {"type": "string", "maxLength": 1, "title": "Title"}
```

`integer` → `number`、多出一个 `maxLength`：**一条类型断言都不用加**，把这份 JSON 也提交、
也在 `api:check` 里字节比对就红了。

**这轮不做**：那会把 `api:check` 的敏感度扩到全仓每一次后端模型改动（每加一个 `Field`
约束、每改一句 docstring 都要重生成并提交），是个有代价的决定，要单独立一次改动、单独定
它自己的红绿判据。**延后，不是不做**——已在 `contract.ts` 新守卫的注释里就地写了这一段
（含上面两条变异的结论），下一个人不必重新造一遍变异才知道这里为什么是空的。

---

### 收工时的全量 `verify`

第一次跑红了 7 条，**全部是 `Test timed out in 5000ms`**，整轮 45.46s（平时 10–15s）——
是并行负载下的已知假红，不是这次改动。按「单跑复跑各一次再下结论」原地复跑一次，全绿：

```
> navelstar-frontend@0.1.0 verify
> npm run api:check && npm run typecheck && npm run test:run && npm run build


> navelstar-frontend@0.1.0 api:check
> node scripts/openapi.mjs --check

src/api/schema.ts matches the backend's OpenAPI document.

> navelstar-frontend@0.1.0 typecheck
> tsc --noEmit


> navelstar-frontend@0.1.0 test:run
> vitest run


 RUN  v4.1.10 /Users/froyo/.orca/worktrees/NavelStarReload/wtw-fe-w1-s5-schema/frontend


 Test Files  25 passed (25)
      Tests  797 passed (797)
   Start at  21:23:13
   Duration  13.94s (transform 4.99s, setup 6.00s, import 4.21s, tests 72.18s, environment 17.16s)


> navelstar-frontend@0.1.0 build
> vite build

vite v7.3.6 building client environment for production...
transforming...
✓ 57 modules transformed.
rendering chunks...
computing gzip size...
dist/index.html                   0.72 kB │ gzip:   0.39 kB
dist/assets/index-C0wlGyw0.css   52.75 kB │ gzip:  10.45 kB
dist/assets/index-NLLC4ZBg.js   430.08 kB │ gzip: 132.16 kB
✓ built in 580ms
```

```
Exit status: 0
```
