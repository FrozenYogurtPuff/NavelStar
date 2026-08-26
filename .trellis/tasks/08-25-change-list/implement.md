# 执行清单：变更清单

父地图：[`08-25-the-agent-proposes/implement.md`](../08-25-the-agent-proposes/implement.md)
**行号在合并 `main` 之后必须重核。**

## 波 3 · `tap-be-w3-change-set`（Pi 实现 / Claude 评审）

只准动：`backend/change_set.py`（新）、`backend/agent_tools.py`（加写工具）、`backend/app.py`（只加路由）、`backend/tests/test_change_set.py`

- [ ] `collab.sqlite3` 加两张表（字段见父 design 4.1）：`change_set`、`change_item`
- [ ] `base_json` **在暂存那一刻写下**——不能采纳时现算，那样就没有「原文已变」可判
- [ ] 批 2 的两个写工具：`提议改一段正文`、`提议改一段描述`。**返回措辞是「已记入清单第 N 条」**，不是「已修改」
- [ ] 条目 CRUD + 状态流转（pending / adopted / rejected / superseded / stale）
- [ ] 「再要一版」：同一 `variant_group` 下的第 n 版；采纳一版时把同组其余标 `superseded`
- [ ] 作者手改：改 `payload_json` 并置 `edited_by_author`
- [ ] **能证伪的测试**：写工具跑完之后断言 `work.sqlite3` 的 `revision` 与内容**一字未动**

## 波 3 · `tap-fe-w3-change-list`（Claude 实现 / Pi 评审）

只准动：`frontend/src/changeList.ts`（新）、`frontend/src/changeList.test.ts`、`frontend/src/agent/ChangeListPanel.tsx`（新）、`frontend/src/variants/VariantAWrite.tsx`（挂面板）

- [ ] 清单面板：每条显示 kind / 目标 / 理由 / 预览 / 四个动作（采纳 / 拒绝 / 编辑 / 再要一版）
- [ ] 文本类预览：`diffChars(base, payload)`，着色**复用 `VersionDiff.tsx` 里那三个 class**，不要另调一套颜色
- [ ] 结构类预览：一句话 + 跳转（跳到那个时间点 / 计划节点 / 卡）
- [ ] **重新确认目标**：父 design 4.3 那张表逐行实现，四种情形各有自己的措辞与出路
- [ ] 采纳 = 调对应的 `session.*` 变更函数，**不新增端点**；成功后再写条目状态
- [ ] **派工前先拿到 wtw 的 `research/write-path-contract.md`**（CONTROL 转来），按它对齐——这一格走的就是那条写入路径，**不自己发明**
- [ ] 采纳失败复用 wtw 的错误横条，措辞里带上是哪一条
- [ ] `changeList.ts` 里「拿 base 和当前状态比」的那部分是**纯函数**，可脱离组件测

## 波 4 · 结构类（**延后到作者 review 之后，不是取消**）

2026-08-25 拍板：本轮只交波 1–3，作者看过之后再定波 4 做不做。下面的内容原样保留——**不要因为延后就从工具面清单里删掉它**。

worktree 视改动量定：`tap-be-w3-change-set-r2` 或新 sub-feature。

- [ ] 批 3 的 4 个结构类写工具
- [ ] 结构类的 `base` 指纹与重新确认（目标已删 / 关键字段已变 / 父节点子序列已变）
- [ ] 每种结构类改动的「一句话描述」措辞逐个定，不要拼字符串拼出「在 undefined 之后插入」这种东西

## 评审必须能手工造出来的四种情形

1. 提议 → 作者改原文 → 采纳（原文已变）
2. 提议 → 作者删掉那段 → 采纳（找不到）
3. 提议的锚定原文在全章出现两次 → 采纳（不止一处）
4. 提议改某节点描述 → 作者先改了同一处 → 采纳（结构类已变过）
