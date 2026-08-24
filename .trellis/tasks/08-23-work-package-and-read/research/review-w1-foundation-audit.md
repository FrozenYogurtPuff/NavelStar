# 波 1 后端地基首次独立评审

评审对象：`7974db2`（当前工作树包含其后续响应模型与前端交叉评审合并结果）  
评审原则：只读评审；没有修改 `backend/`、`frontend/` 或 `.trellis/spec/`。

## 验证结论

执行结果：

```text
ruff check backend        PASS
mypy backend              PASS
python3 -m pytest backend/tests -q   53 passed
```

我还逐项检查了 `GET /work` 的真实非空种子数据、Pydantic `Work` 往返、OpenAPI response `$ref`、复制包与 derived 删除、迁移/未来 schema、错误响应及日志捕获路径，并亲手向已有包的三个根层分别尝试插入重复 `position`。

## A–H 独立结论

| 项目 | 结论 | 独立验证 | 分流 |
|---|---|---|---|
| A | **真修了** | `sample_work.json` 是非空《巡夜录》：2 卷、8 章、6 beats、10 time nodes、2 lines、8 plan nodes、11 text refs、2 materials；`test_seed.py` 有非空断言，`test_contract.py` 也先断言 chapters/timeNodes/nodes 非空，并逐行检查字段。删除真实种子数据后这些计数/非空断言会失败，不再是空列表恒真。 | — |
| B | **真修了** | `storage.SECTION_LOADERS` 全部注册到模块级 `aggregate_assembler`，`load_work()` 唯一通过 `aggregate_assembler.assemble()` 组装；测试注册临时 loader 后经真实 `GET /work` 路径验证新字段和覆盖字段。`timeline.py` 在模块导入时注册三项清理动作，`delete_time_node()` 对每个 doomed node 调用真实全局 `cascade_registry`。 | — |
| C | **真修了** | `time_node`、`plan_node`、`chapter` 各有对应根层 partial unique index：分别覆盖 `parent_id IS NULL`、`parent_id IS NULL`、`volume_id IS NULL`。我实际向已有包插入两个同 position 的根 time node、plan node、volume-less chapter，三处均由 SQLite 抛 `IntegrityError`；现有测试也覆盖三种根层和嵌套层。 | — |
| D | **真修了** | `package_db_path()` 只接受已存在目录和已存在 `work.sqlite3`，错误路径抛 `PackageNotFoundError`，不会创建目录；HTTP 为 404。测试确认打错路径后路径本身及父目录均无残留。`create_package()` 与 open 路径分离。 | — |
| E | **真修了** | `_migrate()` 在读取 `schema_version` 后显式检查 `work id=1` 行，缺失时抛固定 `PackageError`（package incomplete / no work record），HTTP 为 422；不会再出现 `None[0]` / `TypeError`。 | — |
| F | **真修了** | `_load_chapters()` 按关联卷的 `v.position`、章 position 排序，volume-less 最后；`_preorder()` 先序输出父节点再输出子节点，并按 position/id 排同级。测试用反向排序的 ULID 风格卷 id 验证章节顺序，并验证两棵树的先序结果。 | — |
| G | **真修了** | `_load_meta()` 读取 `work.title, revision` 并返回 `revision`，聚合读取结果带 revision；契约测试确认 GET 和 `load_work` 初始为 0，删除时间点后 revision 为 1。 | — |
| H | **真修了** | `7974db2` 为已提交 merge commit，后续工作树没有未提交代码变更；本评审只新增本报告。 | — |

## 其他独立判断

### 1. 五份 backend spec

指定的五份 `index.md`、`directory-structure.md`、`database-guidelines.md`、`error-handling.md`、`logging-guidelines.md` 均无 `(To be filled by the team)`，其中可执行链接逐一解析后都指向仓库内真实存在的文件或目录；命令也与实际可运行的 `ruff check backend`、`mypy backend`、`python3 -m pytest backend/tests` 一致。

数据库规范已经**定死**了两件波 2 必须共用的契约：

- nullable-parent 树根必须增加 partial unique index，明确给出三条 SQL 例子；
- 同级重排必须在单事务中先移到不相交的临时负数区间，再写最终连续非负 position，不得临时删约束。

这是足够具体的约束，不会迫使三条后续线各自发明规则。

### 2. 正文/密钥不泄漏的实际保证

这不是只写口号：

- 包路径错误只在 `package_db_path()` 之前失败，异常是固定短消息，不包含请求路径；
- future schema 错误只携带两个 schema 数字；
- seed 失败在当前实现的可达重复主键场景中由 SQLite 报表/约束错误，不读取或拼接正文；失败创建清理数据库；
- `app.py` 的三个 domain-error handler 只返回固定 error code 加 domain error；源码没有 request/response body、telemetry、remote sink 或 `logging.basicConfig`；
- `test_no_content_leaks.py` 从真实种子抽取正文、资料、计划正文片段，分别检查 404、409、seed 异常和捕获日志，并确认健康 200 才返回正文。

当前没有业务日志输出，这使“没有正文被日志记录”是结构性成立的；spec 也明确禁止远程 sink。`logging-guidelines.md` 对 uvicorn access log 的 query path/title 风险已诚实记录为已知缺口，而非假装不存在。

### 3. `timeline.py` 形状与 08-15 接口

形状正确：`delete_time_node()` 是一个事务内的真实 cascade 调用点，动作签名为 `(conn, time_node_id)`，模块导入时注册，动作不自行 commit/开第二连接；`time_node_impact()` 已预留 `cards` 字段。交接文档明确说明 08-15 应在自己的模块导入时向两个全局扩展点注册，并由 `app.py` 作为 composition root 导入模块。这能接入未来卡片快照清理与存在区间清理。

### 4. 交接物

`research/handoff-to-08-15.md` 足够另一棵树接手：包含包布局、权威/derived 判断、open/create 区分、运行期 package 参数、迁移编号规则、根层 partial index、负数临时重排、cascade 注册代码形状、事务语义、`cards` impact 占位、aggregate loader 覆盖规则，以及当前卡片后端推迟时前端 seed 取舍。内容与当前代码一致。

### 5. 53 个测试的假绿检查

未发现原 A 类空数据恒真问题残留，也未发现此前响应模型评审指出的“只比较生成 schema 字面量/恒不相等字面量”问题：OpenAPI 测试现在检查 `$ref`、`additionalProperties` 和完整 properties 集合；另有 `Work.model_validate(payload).model_dump(by_alias=True) == payload` 的实际往返断言。

仍有少量测试属于存在性/注册性测试，但均有同套真实路径测试补足：注册测试之后有真实 `GET /work` loader 覆盖测试，cascade 有真实 `delete_time_node()` 测试，错误和非泄漏测试使用真实非空种子。因此没有足以退回整批的假绿硬伤。

## 发现的问题（均为小问题，不需要另开重做轮）

### P1. `quality-guidelines.md` 仍是模板占位（小问题，文档）

指定的五份本轮交付 spec 已完成，但 `.trellis/spec/backend/quality-guidelines.md` 仍有 5 处 `(To be filled by the team)`。它在 `index.md` 中被列为 “Wave 2 (child 2)” 的质量指南，故不改变本轮五份 spec 的验收结论；不过如果项目总规则解释为 backend spec 目录不得留模板，应由协调端转给实现方在后续波次补齐，或明确在 index 中继续标注 deferred，避免读者误以为所有指南都已完成。

### P2. `create_package()` 在“预先存在的空 `.navelstar` 目录”失败时会留下 `derived/`（小问题，清理边界）

`create_package()` 以 `created_root = not root.exists()` 决定失败清理范围；如果调用者预先创建了空的 `foo.navelstar/`（无数据库），函数会创建 `derived/`，随后 seed 失败时只删除数据库和 WAL 文件，不删除它新建的 `derived/`，于是留下半成品目录。当前测试覆盖“函数创建 root 后失败”，未覆盖“root 已存在但不是包”。这不影响 open 路径 D，也不构成当前数据丢失，但与函数 docstring 的“on any failure removes what was created / half-written package never survives”不完全一致；建议实现方补清理 ownership（或明确规定 create 只接受不存在的 root），并补一条测试。

### P3. `directory-structure.md` 的实际布局树漏列 `backend/response_models.py`（小问题，文档）

该文件的“Actual layout”列出了 `app.py`、`storage.py`、`aggregate.py`、`timeline.py` 等，但没有列出实际存在且由 `app.py` 导入的 `response_models.py`。这不影响运行或验收，但会误导后续维护者找 OpenAPI DTO 定义；建议实现方补一行。

## 最终意见

A–H 均为真修了，当前实现、测试和五份指定 backend spec 可以收；以上 P1–P3 是小问题，建议协调端转回原实现 worker 就地修，修后回到本 Reviewer 复审。没有发现需要 `r2` 重写整批的改动过多问题。
