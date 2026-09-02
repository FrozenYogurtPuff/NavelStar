# 波 1 后端地基复审（a04de04）

复审对象：原实现方提交 `a04de04`。本轮仍为只读评审；没有修改 `backend/`、`frontend/` 或 `.trellis/spec/`。

## 结论：通过

P2、P3 均已修复，未发现顺手破坏其他内容的问题；可以合入。P1（`quality-guidelines.md` 模板占位）按协调端说明不属于本次原实现方返修范围，本轮不以此阻塞。

## P2：ownership 回滚独立验证

实现现在分别记录 `created_root` 与 `created_derived`，失败时 `_undo_creation()`：

- 删除本次创建的 `work.sqlite3` 及 `work.sqlite3-*` 临时文件；
- 仅当本次创建 `derived/` 时尝试删除它；
- 仅当本次创建包根目录时尝试删除根目录；
- 使用 `rmdir` / `suppress(OSError)`，不会递归删除调用者已有内容。

我没有只读自述，而是从 `a04de04` 的 git archive 在临时目录运行失败种子，亲手验证了三种组合：

1. **root 已存在且非空、derived 不存在**：保留调用者的 `keep.txt`，删除本次创建的 `derived/` 与数据库临时文件，root 本身保留；
2. **root 已存在、derived 已存在且含调用者文件**：保留 `derived/notes.txt` 和 `derived/`，不留下数据库；
3. **root 与 derived 都已存在且各含调用者文件**：两处调用者文件均保留，未发生递归清理。

当前提交自带测试还覆盖了 root 由本次创建、预先存在的空 root、预先存在且含文件的 derived 三类路径。ownership 追踪确实只回滚本次创建部分，P2 通过。

### 对方案 (a) 的判断

选择“允许预先存在的目录，按 ownership 精确回滚”成立。它与当前 design 2.1 的临时包路径形态相容：文件选择器可以先给出目录，再由创建操作把它变成包；而实现没有为此牺牲已有文件安全。相比方案 (b) 拒绝预先存在 root，(a) 保留了已明确记录的调用场景，且代码和测试已把清理边界固定下来；无需上浮询问改接口语义。

## P3：文档复审

`directory-structure.md` 已把真实存在的 `backend/response_models.py` 加入布局树，并说明其用途。新增说明与代码准确：`app.py` 通过 `responses={200: {"model": Work}}` 将 Pydantic 模型用于 OpenAPI 文档，同时 `response_model=None` 使聚合结果不被 FastAPI 响应模型过滤，因此这里确实是“只文档化、不校验”当前返回值。`load_work()` 仍通过开放的 assembler 接纳尚未有模型的后续段落；该说明没有把文档模型误写成运行时校验。

我也用 `git archive a04de04` 检查了文档引用的文件布局，`response_models.py` 在完整合并基线中存在；原实现方所说的其分支停在合并前旧点属工作树时序，不是合并后文档错误。

## 范围回归与质量门禁

`git show --stat a04de04` 只改动三项：

- `backend/storage.py`：创建失败的精确回滚；
- `backend/tests/test_package.py`：ownership 证伪测试；
- `.trellis/spec/backend/directory-structure.md`：补齐 response model 文档。

没有发现 backend/frontend 其他代码被改坏。以 `a04de04` 的完整提交内容运行：

```text
ruff check backend                         PASS
mypy backend                               PASS
python3 -m pytest backend/tests -q         54 passed, 1 warning
```

结论：**通过，无剩余意见。**
