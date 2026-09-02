# 变异红绿记录（波1 · 前端 S1–S4）

**树**：`wtw-fe-w1-onboarding`　**基线**：`26003c2`
**规矩**：绿只有在红可达时才是信息。每条变异记原文——diff、命令、原始输出。

后端那三条（M4 / M5 / M6）是 Pi 的，不在这份记录里。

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

（待做）

## M3　建线之后那句 `setLineId` 去掉

（待做）

## M7　`VariantAWrite.tsx:372` 的 `onClick` 摘掉

（待做）

## M8　侧栏「未分卷」桶去掉

（待做）

## M9　空态分支删掉

（待做）
