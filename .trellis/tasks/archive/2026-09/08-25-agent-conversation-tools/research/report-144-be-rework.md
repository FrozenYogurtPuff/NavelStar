# 144-BE 返工取证（当前 HEAD 6b0be12）

本轮只引用当前工作树实际打开过的测试/源码；后端定向门为隔离环境 `116 passed`（`backend/tests/test_agent.py backend/tests/test_agent_tools.py`），不是全量通过，也不把旧临时树报告当本轮变异证据。

## 可由当前后端测试证明

- **回合上下文、工具调用及返回可读**：`backend/tests/test_agent.py:35-70` 断言 `/agent/threads/{id}` 返回焦点、上下文原文、thinking/tool/text 有序段、工具参数与结果、assistantText 及不可用标记。
- **有序流是唯一投影来源**：`backend/tests/test_agent.py:102-151` 用两段文本、两个工具和一条 stale 表记录，断言文本/工具均从同一 segments 派生。
- **可读消息不伪造工具顺序，损坏消息才回退工具表**：`backend/tests/test_agent.py:155-210` 分别覆盖可读消息不从表补工具、损坏消息保留回合并回退全部工具行。
- **焦点不可串档**：`backend/tests/test_agent.py:510-522`、`:663-680` 覆盖焦点不匹配 409 且不污染线程，以及保存第二个不同焦点被拒绝。
- **服务端历史/上下文发送给模型，客户端伪造历史与工具被丢弃**：`backend/tests/test_agent.py:820-900`、`:900-1000`（当前文件段落）覆盖按时间顺序加载历史、只保留最新用户消息、服务端上下文和服务端工具说明。
- **读工具返回此刻、未知时间不猜、未来卡标注**：`backend/tests/test_agent_tools.py:1-220`、`:520-780`；其中 `test_every_return_shape_has_current_time_and_safe_missing_or_ambiguous_result`、`test_setting_card_projects_and_exposes_not_yet_context`、`test_read_card_versions_resolves_now_and_rejects_the_named_unknown_id`、`test_read_context_list_resolves_now_to_the_current_projection_and_rejects_unknown` 明确绑定这些行为。
- **提议只进入清单、不修改作品，返回固定措辞，失败工具不入清单**：`backend/tests/test_agent.py:720-815` 与 `backend/tests/test_agent_tools.py:120-220`。
- **工具注册名、参数合同、模型可见说明、落表名一致**：`backend/tests/test_agent.py:389-468`、`backend/tests/test_agent_tools.py:500-780`。
- **未配置/不可用模型为 503，不把其它功能变成 500**：`backend/tests/test_agent.py:330-370`；生产分支在 `backend/agent.py:306-363`。

## 不能合法由本份后端证据勾选

- 关闭浏览器后重开仍能连续三轮：需要浏览器/e2e 生命周期，不由当前 116 个后端单测证明。
- 对话面任何时候显示焦点：属前端渲染行为；后端只证明焦点存储与不串档。
- 断网启动无外发：需要隔离浏览器/网络探针；本份未运行此类探针。
- 闭区间改开区间时 backend 与 frontend 各红：必须分别在 `test_projection.py` 与 `frontend/src/model.test.ts` 做独立可达变异；本份未冒充该证据。
- `npm run verify` / backend 四步全绿：本份只跑两个定向测试文件，不能扩大为全量门禁。

## 本份结论

不改 PRD 勾选。已有回归剧本勾选仍引用仓库内真实记录：`.trellis/tasks/archive/2026-09/09-02-roundcard-thinking-and-tools/research/regression-10-thirteen-tools.md:1-17`、`:18-35`；该记录是回归/规划证据，不是逐守卫变异证据。上述未勾条款保持未勾，并保留本轮实际检索范围：`backend/tests/test_agent.py`、`backend/tests/test_agent_tools.py`、`backend/agent.py`、`backend/agent_tools.py` 及该 PRD。
