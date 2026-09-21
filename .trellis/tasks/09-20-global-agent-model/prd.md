# 模型设置搬到全局

## 背景

模型档案 `profiles[]` 已是用户级设置；当前仍随作品保存的 `agent.model` 与 `agent.reasoningEffort` 导致新建/导入作品再次显示“未配置模型”。作者 2026-09-20 确认：模型选择与思考强度以全局为唯一权威，作品内只保留显示与溯源记录。

## 要求

1. 用户级设置新增当前 agent 选择：档案 id、档案名、模型名、思考强度。
2. `PUT /settings/agent` 写用户级选择；请求仍带 `package` 时忽略而不报错。
3. 写全局选择时，同时向当前作品写入档案名、模型名、思考强度快照；快照不参与可用性判定。
4. `GET /settings/model` 的 `model`、`reasoningEffort`、`modelStatus` 均反映全局选择，与 package 无关；回包另带档案名与模型名，前端无需切 qualified model 字符串。
5. 判定按 profile id，不按 profile name。档案改名后，只要 id 与模型仍有效，选择仍 usable。
6. 保持四类可区分状态：档案停用、档案被删、模型未勾选、裸模型名在多个启用档案中歧义；全局从未选择时使用“还没选过模型”，不得出现“这本书未配置”。
7. `embedding.model` 不改。

## 验收标准

- 新书/任意作品读取同一份全局 model 与 reasoningEffort；全局已配置时 usable。
- 停用、删除、取消勾选三类 reason 互不相同；从未选择的 reason 与三者也不同。
- 档案改名不影响可用性。
- 作品快照与全局不一致时，以全局为准。
- 旧 package 参数兼容忽略。
- 后端与 contracts 合同更新；frontend 不修改。
- ruff、mypy、pytest、api:check、提交 SHA 游离检出 schema 生成全部通过。
- 四刀变异分别证明：不读作品权威、reason 不可压平、按 id、未选择措辞。
