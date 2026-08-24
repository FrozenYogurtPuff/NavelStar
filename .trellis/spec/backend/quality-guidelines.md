# Quality Guidelines

## Overview

写入用例必须保持事务边界清晰、错误可读且不泄露作品正文或密钥。HTTP 路由只负责请求校验与错误翻译，SQLite 查询和跨行不变量放在后端用例模块。

## Forbidden Patterns

- 禁止在日志、异常消息、响应错误 detail 中拼接章正文、节拍内容、材料正文、密钥、token、cookie 或完整请求体。
- 禁止 `expected_version`、409 写入冲突流或服务端发号；ID 由前端生成，后端只校验 ULID 格式和唯一性。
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

## Code Review Checklist

- [ ] 路由没有 SQL，包路径仍是运行时参数。
- [ ] 写入没有 expected version / 冲突保护，错误 detail 不含正文。
- [ ] 每个跨行变更有事务且 revision 只在成功写入后自增。
- [ ] 每个级联删除都有测试，且测试经过真实调用路径。
- [ ] `ruff check backend`、`mypy backend`、`python3 -m pytest backend/tests` 全绿。
