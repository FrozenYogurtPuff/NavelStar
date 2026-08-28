# 波 3 / 波 4 任务书（备好，等波 2 合入后派）

**派工前协调端必做**：波 2 合入会让 `session.tsx` 再涨一截，**下面每一处行号都要重新核**
（`grep -n "const insertPlanNode\|const deleteTimeNode" frontend/src/session.tsx`）。
函数名与槽名是稳的，行号不是。

两波**串行**，都独占 `session.tsx`。波 3 收口合入后才派波 4。

---

## 波 3 · 故事计划树　`wtw-fe-w3-plan-tree`　claude 实现 / pi 评审

### 地基已就位

- 槽 `planNodes` 已注册，但是 **`live: false` 的 `ReservedSlot`**——它没有
  `write` / `patch` / `commit`。**你的第一件事是把它翻成 `live: true`**，否则编译不过。
  这是故意的：未接线的槽若参与别人触发的回滚，会把作者的本地改动整片打回载入态
  （波 1 挖出的真回归，见 `coordinator-decisions.md` #16/#17）
- 传输层已有：`createPlanNode` / `patchPlanNode` / `deletePlanNode` / `reorderPlanNodes` /
  `createTextRef` / `patchTextRef` / `deleteTextRef`（`api/writes.ts`）

### 八个变更函数接上写入，签名一律不变

| 函数 | 端点 | 形态 |
| --- | --- | --- |
| `insertPlanNode` | `POST /plan-nodes` | `write`；**同步返回 id 不许破坏** |
| `ensureChildAndDrill` | 复用 `insertPlanNode` | 无独立写入 |
| `reorderPlanNode` | `PUT /story-lines/{lineId}/node-order` | `write`，给**整组兄弟完整顺序** |
| `deletePlanNode` | `DELETE /plan-nodes/{id}` | `write`；拿 `deleted` 与本地 `removedIds` 对账 |
| `updateNode` | `PATCH /plan-nodes/{id}` | `patch`（标题与正文是打字） |
| `addTextRef` | `POST /plan-nodes/{nodeId}/text-refs` | `write`；**同步返回 id** |
| `updateTextRef` | `PATCH /text-refs/{id}` | `patch` |
| `removeTextRef` | `DELETE /text-refs/{id}` | `write` |

### 五件最容易做错的

1. **`POST /plan-nodes` 的 body 不许带 `textRefs`**。后端写入模型 `extra="forbid"`，
   带了就是 422。乐观更新手上那个对象要**先剔除嵌套集合再发**
2. **同步返回 id 不许破坏**。`ensureChildAndDrill` 建完子节点当场选中并下钻，
   改成异步会让手感垮掉。id 前端发号（ULID），`send` 里不等服务端要 id
3. **重排给整组完整顺序**，禁止「挪到第 N 位」
4. **不要为「插入后重新编号」补一次重排请求**——服务端 `_insert_at`（`backend/plan.py:218`）
   已经把同级兄弟顺次挪开了，前端 `insertNodeAt` 做同一件事
5. **全部默认回滚，一处都不许传 `failureMode: "keep"`**。判据是「本地状态本身就是作者
   亲手打进去的那份劳动」——计划树全是结构性变更，半棵被删的子树比没删更糟。
   `updateNode` 的标题/正文虽是打字，但它属于结构对象的属性，仍然回滚（规格 5.1）

### 只准动

```
frontend/src/session.tsx
frontend/src/plan.test.tsx      （新建）
```

### 能证伪的测试

- 把 `textRefs` 加回 `POST` body -> 对应测试必须红（断言 body 的键集合，不是断言 200）
- 把重排改成只发被移动的那一个 -> 必须红
- 把 `ensureChildAndDrill` 改成 await 之后再返回 id -> 必须红
- 删除后不做 `deleted` 对账 -> 必须红

---

## 波 4 · 时间轴　`wtw-fe-w4-timeline`　claude 实现 / pi 评审

### 地基

槽 `timeNodes` 与 `chapterTimePoints` 是 `ReservedSlot`，**先翻成 `live: true`**。
传输层已有 `createTimeNode` / `patchTimeNode` / `relocateTimeNode` / `dissolveTimeNode` /
`deleteTimeNode`。

### 五个变更函数

| 函数 | 端点 |
| --- | --- |
| `insertTimeNode` | `POST /time-nodes` |
| `updateTimeNode` | `PATCH /time-nodes/{id}`（`patch`，描述是长文本） |
| `relocateTimeNode` | `PUT /time-nodes/{id}/location`，给 `{parentId, orderedSiblingIds}` |
| `dissolveFolder` | `POST /time-nodes/{id}/dissolve` |
| `deleteTimeNode` | `DELETE /time-nodes/{id}` |

### 五件最容易做错的

1. **`PATCH` 不许带 `parentId` / `position`**。移动只走 `location`——它跨 parent，
   所以要「目标父级 + 该父级下的完整新顺序」一起给
2. **解散与删除是两个路由**，不是带 flag 的一个。解散只动分组，**快照与引用一律不碰**
3. **`deleteTimeNode` 的六样本地级联要能整体回滚**：时间节点子树、计划节点的对应时间、
   对应正文的对应时间、章的钉住、卡片快照、存在区间。这是当初要一条公共链的原因
4. **成功后拿响应的 `cleared` 再清一次**（应为幂等空操作）。**不是就报错，不要吞掉**——
   那说明前端算的影响面与服务端级联对不上
5. **确认框保持前端 `timePointUsage`**，不调 `GET /time-nodes/{id}/delete-impact`。
   理由记在 `design.md` 5.3：它数的四样前端全拿得到，而 `window.confirm` 用不了异步值，
   批量「全部删除」会变成 N 次往返

### 只准动

```
frontend/src/session.tsx
frontend/src/timeline.test.tsx      （新建）
```

### 能证伪的测试

- 从回滚里去掉任意一样（例如卡片快照）-> 「断后端删除后六样一起回到删除前」必须红
- 把解散实现成「删除但保留子节点」-> 必须红
- `cleared` 不一致时不报错 -> 必须红
- `PATCH` 带上 `parentId` -> 必须红

---

### 发消息看着成功、对方却毫无反应

`orca terminal send` **漏了 `--enter` 时会返回 `ok: true`**，但那段字只是停在对方的输入行里，
从来没提交。返回值说的是「送到了终端」，不是「对方收到了」。

对方长时间没反应时，**先 `orca terminal read --terminal <handle>` 看它的输入行**，
再补一次 `terminal send --terminal <handle> --enter`。不要直接重发整段——那会变成两条。

## 两波都要交代的公共部分

与 `w1-briefs.md` 的公共段相同，**包括**：

- `worker_done` 发不出去时：heredoc 文件 + `--body "$(cat 文件)"`；
  **重试两次仍失败就停下**，把结论写进终端、第一行写提交 hash，然后停在那里
- 禁止 `run-create` / `run-use` / `run-current`
- 拿不准就 `ask` 阻塞；**若长时间等不到答复，按上一条办**，不要自作主张也不要空转
- 上浮只传路径 / 状态 / 决策 / blocker，10 行以内
- 验证：`cd frontend && npm run verify`
- 先读 `.trellis/spec/guides/can-this-check-fail.md`
