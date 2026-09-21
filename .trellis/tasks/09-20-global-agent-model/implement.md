# 实施计划

1. 盘点 settings schema、路由、modelStatus、作品 agent 字段及现有测试/合同。
2. 先写红测：全局跨作品、新书不再未配置、四类 reason、改名按 id、作品快照不参与判定、旧 package 参数忽略、回包独立 profile/model 字段。
3. 实现用户级 agent 当前选择读写与解析；保持 embedding 不动。
4. 更新 `/settings/agent` 与 `/settings/model` 合同、response model 和 `contracts/`，不改 frontend。
5. 逐刀变异并恢复：读作品而非全局、压平 reason、按名字匹配、未选择仍报作品未配置。
6. 运行 ruff/mypy/pytest/api:check；按提交 SHA 在游离检出生成 schema；显式提交 backend 与 contracts 路径。

验证命令：
- `python3 -m pytest backend/tests`
- `python3 -m ruff check backend`
- `python3 -m mypy backend`
- `cd frontend && npm run api:check`
- 游离 SHA 上运行项目既有 OpenAPI schema 生成/检查命令
