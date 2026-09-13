# 任务书 · `tap-be-w4-history`（后端 · Pi 实现 / Claude 评审）

Active task: `.trellis/tasks/archive/2026-09/08-25-history-versions`
分支 base：`the-agent-proposes`（**不是 `main`**）

## 开工前四步

1. `python3 ./.trellis/scripts/task.py start 08-25-history-versions`
2. 补 `.trellis/.developer`：两行 `name=<你>` / `initialized_at=<ISO8601>`
3. 读：`.trellis/tasks/archive/2026-09/08-25-the-agent-proposes/design.md` **第 1.1、5 节**，`08-25-history-versions/prd.md`，以及实测 `research/snapshot-cost.md`
4. 验证命令：**从仓库根**跑（`.trellis/spec/backend/index.md`）：`ruff check backend` / `mypy backend` / `python3 -m pytest backend/tests`。**不要 `cd backend` 再跑**——`test_materials.py` 会 spawn `python3 -m backend.seed`，在 `backend/` 里跑会报 `No module named 'backend'`，那是跑错位置，不是代码坏了

## 只准动这些文件

```
backend/history.py             新
backend/tests/test_history.py  新
backend/app.py                 只加路由，不改已有 handler
backend/tests/test_contract.py 只往 expected 表里加你自己的写路由
```

**关于 `test_contract.py`**：`test_write_responses_describe_contract_shapes` 里的 `expected` 是**写路由的完整清单**，用集合相等断言。新加写端点就必须往里加一条并声明响应模型——**那是它的设计意图，不是「改动既有契约」**。

**绝对不要**为了让这条断言不看见你的端点而把路由注册成裸 `starlette.routing.Route`（`isinstance(route, APIRoute)` 会跳过它）。那样端点不进 `/openapi.json`，前端 `api:generate` 生成不出客户端，而 `api:check` 依然全绿——检查还在，但它对自己要守的东西失去了敏感性。见 `.trellis/spec/guides/can-this-check-fail.md`。**让检查通过，不是让它看不见。**

本波另一个 worker（`tap-be-w1-projection-tools`）**不动 `app.py`**，所以这个文件本波归你。别动 `storage.py` 的已有函数；需要新的辅助函数就加在 `history.py` 里。

## 要做什么

### 一、包内多两样东西

```
<作品>.navelstar/
  work.sqlite3            权威内容      ← 快照的对象
  collab.sqlite3          协作记录      ← 波 2 建，你只要不碰它
  history/
    index.sqlite3         历史版本索引  ← 你建
    <version-id>.sqlite3  快照文件      ← 你建
  derived/                派生，不进快照
```

`index.sqlite3` 至少：`id / created_at / label / source`。
`source` 取值：`manual` / `before-apply` / `before-import` / `before-restore` / `session`。

**索引本身必须在快照之外。**否则还原到旧版会把「旧版之后存下的那些版本」一起抹掉，「完整撤销」就没了。

### 二、存一份 = `VACUUM INTO`

```python
sqlite3.connect(db).execute("VACUUM INTO ?", (str(out),))
```

**绝对不许 `shutil.copy(work.sqlite3)`。** 包是 `journal_mode=WAL`（`backend/storage.py:160`），实测 `-wal` 能长到和主库一样大（6.20 MB）；拷主库文件会拷到一个缺了 WAL 里全部已提交内容的库——**平时看不出来，只在恰好没 checkpoint 时静默丢数据**。

实测口径（200 万汉字的包）：6.28 MB / 13 ms。不要为此加压缩，见 design 5.3。

### 三、四个自动事件

`before-apply`（应用变更集前）、`before-import`（导入前）、`before-restore`（还原前）、`session`（本次打开作品后第一次写入之前，**一天至多一条**）。

**兜底那条由后端判定**，不要交给前端记状态——前端刷新一次就忘了。

**措辞注意**：这一整套讲的**不是**「改动存不存」。改动一直在保存；这里只是定在哪些时刻额外打一个可以回去的点。注释里把这句写上，免得后人读成「应用后的改动不保存」。

### 四、还原，五步，顺序不能换

1. **先存一份当前状态**（`source=before-restore`）。**这一步不成功就中止，不许继续**——它就是「完整撤销」本身，没有它还原是一道单向门。
2. 关掉到 `work.sqlite3` 的连接。
3. 用快照替换 `work.sqlite3`。
4. 删掉 `derived/`（PRD 已承诺可重建）。
5. **`collab.sqlite3` 与 `history/` 一律不动。**协作记录与历史列表因此天然不回退——这是用文件边界表达的规则，**不要写任何「合并协作表」的逻辑**。

还原**不去动旧的变更集**，也不批量把它们标成 `stale`：那需要还原时扫一遍全部条目，而结论在作者下一次编辑后又可能变。**在采纳那一刻判定，是唯一不会过期的时机。**

### 五、保留策略

- **手动的（`manual`）永不自动清理。**
- 自动的：近 7 天全留；更早每天留最后一条；超过 30 天每周留一条。
- 清理在存完新的一份之后顺手做，**不另开后台任务**。

（体积账：每份 6.3 MB，100 份就是 630 MB，所以这条不是可选项。）

### 六、三个端点

列表 / 存 / 还原。错误形状沿用现有 handler 的 `{"error": ..., "detail": ...}`。

## 测试要求（两条能证伪的，评审会验）

1. **WAL 那条**：在一个 WAL 未 checkpoint 的库上存一份，还原后内容必须完整。**把 `VACUUM INTO` 换成 `shutil.copy`，这条测试必须红。**
2. **协作记录那条**：还原前后 `collab.sqlite3` 的行数不变。（波 2 之前 `collab.sqlite3` 还不存在，就用一个占位文件验「还原不碰包内除 `work.sqlite3` 与 `derived/` 之外的任何东西」。）

外加：保留策略——造 40 条自动版本 + 若干手动版本，清理后条数符合规则且**手动的一条没少**。

## 干完了要提交

**在你自己的分支上提交。**评审要另开 worktree，base 必须含被评审的改动；不提交的话评审者会在一份没有你代码的树上核验，然后报出一堆假的「不通过」。提交信息按仓库惯例（中文、说清为什么），末尾带 `Co-Authored-By` 那一行。

## 规矩

**先读 `ORCHESTRATION.md` 的「Worker 怎么做」那一节**（它按角色重写过，只读你那一节 + 最前面的五条不变量）。下面是本树的补充。


- 不许执行 `orca orchestration run-create` / `run-use` / `run-current`。
- 汇报只用前导里给的 task-id 与 dispatch-id；心跳 20 分钟一次。
- 有问题走 `orca orchestration ask` 阻塞提问。
- 上浮只报路径 / 状态 / 决策 / blocker，10 行内。
