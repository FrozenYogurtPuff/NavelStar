# 144-BE 返工取证（当前 HEAD 6b0be12）

本轮只引用当前工作树中的测试与在 `git archive HEAD` 游离副本中复跑的变异，不继承旧临时树的变异数字。

## 当前证据

- `backend/tests/test_history.py`: `42 passed`（隔离 HOME / NAVELSTAR_CONFIG_HOME / NAVELSTAR_WORKS_HOME；非全量）。
- `backend/tests/test_history.py:49-60`：手动历史创建、列表、还原路由 round trip；新增 `packageTitle == "初稿"` 回执取值断言。
- 游离副本变异：将 `backend/history.py` 的 `restore_version()` 返回标题改为无关常量，`backend/tests/test_history.py` 结果为 `1 failed, 41 passed`，红点在 `backend/tests/test_history.py:60`。
- `backend/tests/test_history.py:270-283`：还原保留协作数据库、保留历史索引、清理 derived。
- `backend/tests/test_history.py:335-367`：自动版本保留策略与手动版本永不清理。
- `backend/tests/test_history.py:421-464`：缺失/损坏历史快照不创建文件并正确返回不可读/404。
- `backend/tests/test_history.py:500-543`：restore-impact 健康与损坏快照的响应；完整性失败、无 work 表、无 work 行均拒绝还原。
- `backend/tests/test_history.py:645-655`：unlink 失败时清理确实发生，索引新行与新文件仍保留。

## 本份处理结论

- 勾选：`restore` 回执包含正确作品标题（新增当前树断言，并以游离树变异红证伪）。
- 其余历史产品格沿用 PRD 当前状态；已有勾选未在本轮伪造为新变异证据。
- 遗留：前端确认框、写入链整体确认状态、性能、浏览器回归、跨进程与连接生命周期问题按 addendum 转 FE/后续，不由后端测试冒充完成。
