# 执行清单：全局历史版本

父地图：[`08-25-the-agent-proposes/implement.md`](../08-25-the-agent-proposes/implement.md)
**行号在合并 `main` 之后必须重核。**

## 波 1 · `tap-be-w4-history`（Pi 实现 / Claude 评审）

只准动：`backend/history.py`（新）、`backend/app.py`（只加路由）、`backend/tests/test_history.py`

- [ ] `history/index.sqlite3`：`id / created_at / label / source(manual|before-apply|before-import|before-restore|session)`
- [ ] 存一份：`VACUUM INTO history/<id>.sqlite3`。**不许 `shutil.copy`**——包是 `journal_mode=WAL`（`backend/storage.py:160`）
- [ ] 列表 / 存 / 还原三个端点
- [ ] 还原：①先存「还原前」一份（**这一步失败就中止，不许继续**）②替换 `work.sqlite3` ③删 `derived/` ④`collab.sqlite3` 与 `history/` 一律不动
- [ ] 保留策略：存完新的顺手清理，不另开后台任务
- [ ] **能证伪的测试**：在一个 WAL 未 checkpoint 的库上存一份，还原后内容必须完整——把 `VACUUM INTO` 换成 `shutil.copy`，这条测试必须红
- [ ] **能证伪的测试**：还原后 `collab.sqlite3` 的行数不变
- [ ] 兜底事件（本次打开后第一次写入之前，一天至多一条）由后端判定，不交给前端记状态

验证：`cd backend && python -m pytest && ruff check . && mypy .`

## 波 2 · `tap-fe-w4-history`（Claude 实现 / Pi 评审）

只准动：`frontend/src/history/`（新目录）、`frontend/src/variants/VariantA.tsx`（只加作品级入口）、`frontend/src/api/writes.ts`（加历史版本调用）

- [ ] 作品级入口一个（顶栏 / 作品菜单），**不出现在世界观页面内**
- [ ] 列表：手动的在上、自动的默认折叠；每条用**真实时钟**（「今天 14:02」），**不出现任何时间点名**
- [ ] 存 / 还原 / 还原后提示「可以再撤销回去」
- [ ] 还原成功后：重新 `GET /work`，**并把 `writeQueue` 的「已确认状态」整体换成新读到的这一份**（父 design 5.4 第 5 步——漏了会在下一次写入失败时把旧内容写回去）
- [ ] 文案：只说「历史版本」，不单用「版本」二字；这里的动词是「还原」，设定卡那边不许出现这个词

验证：`cd frontend && npm run verify`

## 与其它两块的唯一接缝

「应用变更集之前存一份」——由变更清单那一侧在应用前调一次「存」，`source=before-apply`。
**这是三块之间唯一的耦合点，一个调用**，因此历史版本可以从波 1 起完全并行，也可以随时被单独砍掉或单独交付。
