# AI 写作工具 · 执行计划

> 基线：协作栏 D 合入后的 `main`。只动后端 / 提示的块可从该 main 独立工作树先做；前端块必须等协作栏合入 main。live mode 也必须在协作栏之后；本单的工具合同先于 live target registry。

## 0. 总门槛

- 工具读操作不写作品；提议必须作者采纳后才写入。
- 每块固定工作树绝对路径，所有命令以 `cd <工作树> &&` 开头；测试使用临时包、临时配置、临时 HOME，不碰作者 5174 / 8000。
- 每块显式核对文件范围、跑测试和变异；评审树只读评审，不在主检出修。
- 每块独立提交，可按块回退；不得修改协作栏未完成分支的代码。

## 1. 分块与先后

| 块 | 内容 | 文件所有权 | 依赖 |
|---|---|---|---|
| T0 | 合入后合同盘点、固定样例与 fixture | `backend/tests/`、任务研究文件 | 协作栏合 main 后；后端可先准备 |
| T1 | F1 系统提示、E1 候选提示 | `backend/agent.py`、`backend/tests/test_agent.py` | T0 |
| T2 | A1 语义搜索、A2 出场索引、C2 样本检索 | `backend/agent_tools.py`、`semantic_search.py`、`agent.py`、后端测试 | T0；T1 提示可后接 |
| T3 | B2 别名 / 称谓数据与读工具 | `backend/storage.py`、`agent_tools.py`、`agent.py`、DTO / migration / 后端测试 | T0 |
| T4 | B1 自检与 C1 守则后端存储、工具、开场清单服务 | `backend/`、`frontend/src/contextList.ts` 不可混；后端部分先做 | T2/T3 |
| T5 | E2 章节 / 节拍提议合同与后端写入（T5-1～T5-6） | `backend/change_set.py`、manuscript/plan/timeline 路由、tombstone、DTO、后端测试 | T0；T5-0 设计审阅后；等前端协作栏合同稳定核对 |
| T6 | E3 资料卡提议合同与写入 | `backend/change_set.py`、materials、DTO、后端测试 | T0 |
| T7 | 前端工具名 / 摘要与 round 展示 | `frontend/src/agent/toolSummary.ts`、测试 | 协作栏合 main；不得与其同文件并行 |
| T8 | C1 守则界面与开场清单 | `frontend/src/contextList.ts`、session / settings / UI、测试 | T4；协作栏合 main |
| T9 | B2 卡片字段界面 | 卡片组件、session、API、测试 | T3；协作栏合 main |
| T10 | E2/E3 提议卡、ChangeApply、撤回与 live target 注册 | `ChangeListPanel.tsx`、`changeList.ts`、VariantAWrite、live target 模块、测试 | T5/T6；协作栏与 live mode 设计先稳定 |
| T11 | F1/E1 副本验收与全量回归 | 不新增功能文件；报告与测试 | T1–T10 |

顺序：T0→T1/T2/T3 可后端并行→T4→T5/T6→协作栏合 main→T7/T8/T9→T10→T11。live mode 排在本单工具合同与 E2/E3 前端接线之后；冲突集中在 `agent.py`/`agent_tools.py`、`change_set.py`/DTO、`toolSummary.ts`、`ChangeListPanel.tsx`、`contextList.ts`，按上述所有权串行解决。

## 2. 各块验证与评审门槛

- T1：`cd <树> && pytest backend/tests/test_agent.py -q`；变异删掉“先读前后文”、删掉“不许声称已改”、把候选上限改为 4，固定样例必须红。评审核提示原句保留且新工具时机明确。
- T2：`cd <树> && pytest backend/tests/test_agent_tools.py backend/tests/test_semantic_search.py backend/tests/test_agent.py -q`；变异强制 semantic 命中、移除 stale/unavailable 分支、把故事时间过滤反转，均须红。评审核 A1 与 HTTP 搜索共用索引且无自 HTTP 请求。
- T3：`cd <树> && pytest backend/tests/test_schema.py backend/tests/test_cards.py backend/tests/test_agent_tools.py -q`；变异丢弃 aliases、错配 speaker/addressee、旧库迁移不补空数组，均须红。评审核所有 HOME/config/work 路径隔离。
- T4：后端全套相关测试；变异不把守则加入开场清单、跨 thread 不读取、采纳前直接写入，均须红。评审核 C1 不进 settings、历史守卫与撤回 application 完整。
- T5/T6：后端 contract/response-shape、各写入模块和 change-set 全套；变异遗漏 split/merge 映射、错误 sibling 校验、绕过墓碑，必须红。评审核既有 kind 不变、稳定 id、撤回先判定后写。
- T7–T10：`cd frontend && npm run verify`；每个新工具名缺登记、摘要参数错位、E2/E3 状态绕过真实 `ChangeListPanel`、live target 按标题猜目标的变异必须红。评审核不读原型、不复制协作卡、不与 live mode 另造 proposal 状态。
- T11：固定副本跑 F1/E1 三组新旧提示，各 3 轮；保存完整 tool call / proposal / group 证据，任何未满足先读、候选≤3、同组、fallback 诚实的项标红。不得使用作者真实设置或书。

每块评审前必须提供基线 SHA、显式文件清单、原始输出路径、变异日志与主检出状态；失败即停在当前块。

## 2.1 T5 小步执行与门槛

每一步均必须跑 `ruff`、`mypy`、隔离后端全量 pytest，以及前端 `cd frontend && npm run verify`；回包或 DTO 增字段时先同步 `frontend/src/types.ts`，不得修改 `contract.ts` 断言。每一步均补跨层回归：点号 proposal kind + 驼峰 application kind 的采纳，以及协作栏 13 类照旧可采纳。

- **T5-1：chapter.rename / chapter.move**。补工具、payload、分组、application 映射和现有写入口。变异：`group_target` 改成 `{}`；`APPLICATION_TO_PROPOSAL_KIND["chapterRename"]` 改成 `"material.edit"`；move 撤回时跳过 sibling 顺序校验；三项测试必须分别红。
- **T5-2：chapter.add / beat.add**。后端预铸 id，补采纳与空级联撤回。变异：把 `chapterId`/`beatId` 改为采纳时重新 `_new_ulid()`；删除新增对象时去掉“无子项/引用”校验；`group_target` 里的标题不做规范化，直接使用未 trim / 未合并空白的原值；均须红。
- **T5-3：beat.move / beat.range**。补严格范围和顺序校验。变异：`beatRange` 的 before/after 校验改成只比较 start；`beatMove` 的 sibling 组改成只比较目标 id；均须红。
- **T5-4：chapter.remove / beat.remove 和墓碑**。补 tombstone capture、带参数删除、GET、restore-removed 章节/节拍级联。变异：`chapterRemove` capture 漏掉 `textRefs`；restore 校验删除后的 sibling 顺序改成恒真；`beatRemove` 不校验所属 chapter；每项必须红且失败不留历史。
- **T5-5：chapter.split / beat.split 组合入口和提议**。四个组合入口先实现 split 两个。变异：split 事务中间抛错后去掉 rollback；application 删除 `beatMapping`；new id 改由前端生成；均须红。
- **T5-6：chapter.merge / beat.merge 组合入口和提议**。实现 merge 两个、完整 before/after 和严格撤回。变异：merge 忽略 `keepId`；合并后撤回跳过现状等于 after；`chapterIds` 排序改成 set 无序；均须红。

## 3. 回退点

- T1/T2/T3/T4：可分别 revert；提示变更与工具注册可整体退回，不影响作品数据。
- T5/T6：合同或数据库迁移出错时回退整个块；禁止只回滚 DTO 而保留写入路由。
- T7–T10：前端块按文件所有权回退；若协作栏或 live mode 合同变化，先停并更新设计，不临时兼容两套状态。
- T11 只产生验收记录，不回退功能；发现提示退化则回退 T1 并重新跑样例。
