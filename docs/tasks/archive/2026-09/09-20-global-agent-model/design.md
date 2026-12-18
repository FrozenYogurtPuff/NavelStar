# 设计

## 权威与记录

- 用户级 `settings.json` 增加 agent 当前选择对象，持有 profileId/profileName/model/reasoningEffort。
- profileId 是解析身份；profileName 是显示快照，不参与查找。
- 作品内沿用/扩展 agent 记录，只保存 profileName/model/reasoningEffort，用于显示与溯源；运行时解析不读取它。
- embedding 选择及解析保持原状。

## API

- `PUT /settings/agent`：读取模型选择请求，忽略兼容字段 package；更新用户级选择；若当前 package 可定位，则写作品快照。
- `GET /settings/model`：可接受现有 package 参数以保持调用兼容，但 model/reasoningEffort/modelStatus 来源均为用户级选择；返回 profileName 与 modelName 独立字段。

## 解析

1. 没有全局选择：unusable，reason 为“还没选过模型”。
2. 有 profileId：按 id 查 profiles；不存在、停用、模型未勾选分别沿用现有精确 reason。
3. 兼容旧全局裸名（若迁移链需要）：沿用现有跨启用档案唯一解析与多档歧义 reason。
4. profileName 只回显/刷新，不参与解析，改名不使选择失效。

## 兼容与边界

- 不迁移 embedding.model。
- 不删除作品旧 agent 字段，避免旧包不可读；但它们不再参与 modelStatus。
- 合同明确新增字段，schema 由后端 OpenAPI 生成。
