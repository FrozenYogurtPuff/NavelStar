# Quality Guidelines

## Overview

写入用例必须保持事务边界清晰、错误可读且不泄露作品正文或密钥。HTTP 路由只负责请求校验与错误翻译，SQLite 查询和跨行不变量放在后端用例模块。

## Forbidden Patterns

- 禁止在日志、异常消息、响应错误 detail 中拼接章正文、节拍内容、材料正文、密钥、token、cookie 或完整请求体。
- 禁止 `expected_version`（拿整本书的版本号比）和服务端发号；ID 由前端生成，后端只校验 ULID 格式和唯一性。
- 整格覆盖的保存用底稿校验防止盖掉别处的改动：请求带 `base`（这一格改之前的原值），对不上回 409 `base_changed`、一个字不写（`backend/base_check.py`，合同 `contracts/base-check.json`）。不另造一套冲突流。
- 禁止绕过事务进行多行更新；禁止为重排临时删除唯一约束。
- 禁止把可从权威 SQLite 重建的数据写入派生缓存表。

## Required Patterns

- 所有成功写入都在事务中自增 `work.revision`；正文写入必须经过单点 `save_chapter_text` 用例。
- 同级重排先写入不相交的临时 position，再写连续的最终 position。
- 节拍范围必须由服务端校验边界与同章不重叠，`null` 表示未标定。
- 每个级联删除都要有测试，验证被删对象、引用清理、事务原子性及 unaffected 数据。

## Testing Requirements

从仓库根目录执行：

```bash
ruff check backend
mypy backend
python3 -m pytest backend/tests
```

新增测试必须能证伪实现：删除重叠范围校验后，重叠请求测试必须失败；写入、唯一 ID、范围边界、重排、revision、自增和失败事务均需覆盖。不得修改或放松既有 53 个测试。

### 测试默认隔离作者的环境，不靠记得

- `backend/tests/conftest.py` 的 autouse fixture 必须在每条测试前把 `HOME`、`XDG_CONFIG_HOME`、`NAVELSTAR_CONFIG_HOME`、`NAVELSTAR_WORKS_HOME` 指向该测试自己的 `tmp_path`。新测试可以再用 `monkeypatch.setenv` 收窄环境，但不得依赖作者真实 `HOME`。
- 测试会话开始前，去掉环境覆盖并按生产 `user_settings_path()` 求出作者真实设置路径；结束后比较该文件的 sha256。摘要变化必须令整轮失败，失败信息只报告路径与摘要变化，绝不打印可能含密钥的文件内容（`9e8d5c3`）。
- 这不是多余保险：2026-09-13 13:21，一次未统一隔离环境的整套裸跑中，`test_package_management.py:266` 只隔离作品目录、未隔离配置目录，最后的 `POST /packages/select` 把作者真实设置里的 `lastPackage` 写成一本不存在的书。每张单子都写“要隔离”仍没守住，说明隔离必须由 fixture 自动执行。
- 变异和探针同样只能在自己的游离树运行；外层 `HOME` 指向一个含假设置、假 key 的临时目录。不得在共用工作树里改产品代码做变异。

## Scenario: 全局 Agent 模型选择

### 1. Scope / Trigger
- Trigger：`/settings/agent` 与 `/settings/model` 的跨作品模型选择合同发生变化；模型选择属于用户级设置，作品记录只保留显示/溯源快照。

### 2. Signatures
- `PUT /settings/agent`：写入 `profileId`、`profileName`、`model`、`reasoningEffort`；兼容收到的 `package` 参数必须忽略。
- `GET /settings/model`：`model`、`reasoningEffort`、`modelStatus` 从全局选择解析，并独立返回档案名/模型名。

### 3. Contracts
- 全局选择以 `profileId` 解析身份；`profileName` 是显示快照，不参与查找。
- 作品 `agent` 快照不参与 `modelStatus` 可用性判定；~~`embedding.model` 保持独立~~（嵌入模型 10-26 作者定删，第 2f 步：书里 `settings.json` 的 `embedding` 那一格不读、不删，`write_agent` 原样写回）。
- `modelStatus.reason` 必须区分：未选择、档案已删除、档案停用、模型未启用及多档案歧义。

### 4. Validation & Error Matrix
- 无全局选择 → `usable=false`，reason 为“还没选过模型”。
- profile id 不存在 → 删除 reason；档案停用 → 停用 reason；模型不在 enabledModels → 未启用 reason；多个启用档案匹配裸模型名 → 歧义 reason。
- 仅修改 profile name，不得使按 id 保存的选择失效。

### 5. Good/Base/Bad Cases
- Good：切换作品后仍返回同一全局选择，作品快照仅用于显示。
- Base：带旧 `package` 参数的请求仍成功，且不把 package 当成模型权威。
- Bad：从作品快照读取模型、按 profile name 查找或把所有不可用 reason 压成同一句。

### 6. Tests Required
- `backend/tests/test_global_agent_model_red.py:20-45`：跨作品全局选择与快照隔离。
- `backend/tests/test_global_agent_model_red.py:88-132`：未选择及各类不可用 reason。
- `backend/tests/test_global_agent_model_red.py:208-221`：改名后按 profile id 仍 usable。
- 每次改变上述守卫后，必须在 `.worktree/<name>` detached tree 中运行对应 focused pytest，并记录实际非零退出与失败行号。

### 7. Wrong vs Correct
#### Wrong
```python
selected_profile = next((p for p in profiles if p.get("name") == agent.get("profileName")), None)
```

#### Correct
```python
selected_profile = next((p for p in profiles if str(p.get("id")) == str(agent.get("profileId"))), None)
```

## Code Review Checklist

- [ ] 路由没有 SQL，包路径仍是运行时参数。
- [ ] 写入没有 expected version；整格覆盖的保存接了底稿校验（`base_check.py`），错误 detail 不含正文。
- [ ] 每个跨行变更有事务且 revision 只在成功写入后自增。
- [ ] 每个级联删除都有测试，且测试经过真实调用路径。
- [ ] `ruff check backend`、`mypy backend`、`python3 -m pytest backend/tests` 全绿。
