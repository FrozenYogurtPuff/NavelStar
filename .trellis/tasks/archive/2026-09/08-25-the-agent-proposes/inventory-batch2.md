# Tap 侧功能底账 · 批次 2

- 评审基线：`af1734d`
- 评审范围：
  - `09-01-provider-profiles`
  - `09-02-new-work-and-chapter`（父任务）
  - `09-02-empty-package-onboarding`
  - `09-02-package-management`
- 评审方式：只读源码、调用点、路由、渲染和测试；未 checkout、未运行全量验证、未修改任何实现文件。
- `implement.md` 复选框不作为证据。
- 收紧口径：只有确认真实产品调用点/路由/渲染存在、但缺少功能守卫，才记“代码在但没守卫”；仅 export、仅自身单测直接调用、或仅 CLI 调用的代码，按“缺”处理。

## 结论摘要

| 任务 | 已完成 | 代码在但没守卫 | 缺 |
| --- | ---: | ---: | ---: |
| `09-01-provider-profiles` | 19 | 1 | 6（其中波 3 整体按要求直接记缺） |
| `09-02-new-work-and-chapter`（父） | 0 | 0 | 3 个跨波/父级产品验收项 |
| `09-02-empty-package-onboarding` | 10 | 0 | 0 |
| `09-02-package-management` | 0 | 0 | 3 |

> 计数按下文的“可核对功能/验收簇”计，不把同一测试同时冒充多个独立守卫。provider 波 3 的 6 条是“列表/切换同步、keyless UI、复用 A4/A2、模型不自动替换、OpenAPI/前端接线”等前端交付簇，派工单要求无需逐条细找，统一记缺。

## 一、`09-01-provider-profiles`

### 波 1/波 2 后端

| 条目 | 结论 | 实际代码与可删即红证据 |
| --- | --- | --- |
| 旧 v1 配置读侧归一到 v2，保留 key、enabledModels、availableModels 与归属 URL | **已完成** | `backend/settings.py:49-79`；`backend/tests/test_settings.py:529-555` 断言字段完整保留。删除归一映射会红。 |
| 读侧迁移不写回磁盘 | **已完成** | `backend/settings.py:49-54`；`backend/tests/test_settings.py:558-574` 断言原文件字节未变。删除纯读约束会红。 |
| 迁移幂等 | **已完成** | `backend/tests/test_settings.py:549-555` 的 `normalize_user_settings(normalized) == normalized`。 |
| 损坏 v1/v2 形状不静默变空 | **已完成** | `backend/settings.py:56-60,80-98`；`backend/tests/test_settings.py:576+` 覆盖 provider 非对象、profiles 非列表、active id 不存在。删除原样保留/显式 fallback 会红。 |
| activeProfile 缺失时回退并在响应显式报告 | **已完成** | `backend/settings.py:91-98,198-200`；`backend/tests/test_settings.py:580-595` 断言 `activeProfile` 与 `activeProfileFallback`。 |
| 每个档案带 keyless 默认值/读侧保留 true | **已完成** | `backend/settings.py:84-88`；`backend/tests/test_settings.py:549-555` 和 `:580+`。 |
| N 档案、独立 id/name/baseUrl/key/enabled/available、当前档案模型视图 | **已完成** | `backend/settings.py:164-200`、`backend/response_models.py:190-210`；`backend/tests/test_settings.py:454-465` 验证 N 档 response 与遮蔽。 |
| PUT 写指定档案，新建档案并保留其他档案 | **已完成** | `backend/settings.py:242-260`、`backend/app.py:422-425`；`backend/tests/test_settings.py:429-440` 断言写 P 不改 Q。 |
| 同 baseUrl 的两个档案各自保有不同 key | **已完成** | `backend/tests/test_settings.py:443-451`。删除 profile identity 逻辑会红。 |
| 改档案 baseUrl 且 apiKey=null 时清除该档案旧 key | **已完成** | `backend/settings.py:251-256`；`backend/tests/test_settings.py:497-506`。 |
| 切换 activeProfile 只改变指针，不改任意 key | **已完成** | `backend/settings.py:263-269`；`backend/tests/test_settings.py:332-342`。 |
| 拉模型列表写入目标档案且保留其他档案字段/key | **已完成** | `backend/app.py:437-465`、`backend/settings.py:232-239`；`backend/tests/test_settings.py:299-317`。 |
| GET model 的每档 key 全遮蔽 | **已完成** | `backend/settings.py:172-184`；`backend/tests/test_settings.py:454-465` 以完整 response text 检查两个明文均不存在。 |
| 非 keyless + 无 key + 新地址时拦截且零网络请求 | **已完成** | `backend/app.py:454-456`；`backend/tests/test_settings.py:411-426` 断言错误、0 次模型调用。 |
| keyless 档案可在新地址拉模型列表且不带 key | **已完成** | `backend/app.py:454-458`；`backend/tests/test_settings.py:468-489` 断言能拿列表、`api_key == "-"`、实际调用一次。 |
| keyless 读路径不把磁盘遗留 key 发出去 | **已完成** | `backend/app.py:457-458`；`backend/tests/test_settings.py:492-519` 直接写入 `keyless:true + sk-stored` 的配置，断言出站为 `-` 且不含明文。 |
| `OPENAI_API_KEY` 不被空 key/keyless 路径偷用 | **已完成** | `backend/settings.py:142-143`；`backend/tests/test_settings.py:57-73`、`:492-489`（keyless 出站测试）。 |
| 勾选 keyless 无条件清除原 key | **已完成** | `backend/settings.py:253-256`；`backend/tests/test_settings.py:320-329` 保持 baseUrl 不变、apiKey=null，直接断言落盘 key 为空。 |
| keyless 活过重启并从 GET 读回 | **已完成** | `backend/tests/test_settings.py:535-547`（`test_keyless_profile_survives_app_restart`）断言新 `TestClient` 的 GET 结果仍为 true。 |
| reasoning_effort 仅在错误文本点名该参数时重试，且记忆一次 | **已完成** | `backend/settings.py:309+`；`backend/tests/test_settings.py:104-236` 同时统计真实请求，并区分非 reasoning 400。 |
| 应用/导入前自动快照真实接线 | **缺** | 全仓在 `backend/history.py` 外没有 `before_apply` / `before_import` 调用点；函数体存在不能算可执行功能，按本批收紧口径记缺。 |

### provider 波 3 前端（派工单要求一律记缺）

**统一结论：缺。** 本批不把 `frontend/src/api/schema.ts` 已生成 provider 后端路径、或 `api/settings.ts` 的旧单档 parser，误算为波 3 UI 已完成。波 3 要求的档案列表/新建/删除/切换、无刷新同步 AgentPicker、keyless 勾选框与 disabled、第三种“无需”状态、按档案复用 A4/A2、模型不自动替换、整链 API 接线，均在本基线没有完成的前端产品实现/守卫；按派工单要求不逐条展开。

## 二、`09-02-new-work-and-chapter`（父任务）

父 PRD 的波次拆分和波 1/波 2 规划材料存在，但父级跨波验收不能仅用子任务的实现测试充当证据：

| 父级条目 | 结论 | 证据判断 |
| --- | --- | --- |
| AC-P1：波 1 与波 2 独立成立，波 2 不实现且不阻塞波 1 | **缺** | 波 2 仍是规划，`frontend`/`backend` 没有产品级 package management 路由；虽有 `prd.md`/`design.md` 明确拆波，但没有能在代码删除时变红的父级验收守卫。 |
| AC-P2：空包从 seed 到起名、建线、建章、打字全程可用 | **缺** | 波 1 的起名/建线/建章/写入各自有测试，但没有一条父级端到端真实 seed 包、真实服务、从打开到打字的删除即红守卫；不得把局部测试拼成父级完整验收。 |
| AC-P3：波 1 改过的三处旧理由都已处理 | **缺** | `frontend/src/api/settings.ts:153` 仍有旧的“不传 `?package=`”理由，但这是波 2 明确要推翻的设计前置，不是波 1 三处旧理由的完成证据；父级没有一条对三处旧理由整体的可删即红守卫。 |

> 子任务波 1 本身已收口，并不改变父级“跨波验收缺少独立守卫”的分档；父任务的“缺”是父级交付口径，不是说子任务代码不存在。

## 三、`09-02-empty-package-onboarding`

| 条目 | 结论 | 实际代码与可删即红证据 |
| --- | --- | --- |
| 空包插入位不发 `lineId === ""` 的 plan-node 请求 | **已完成** | `frontend/src/variants/VariantA.test.tsx:836+`；请求 body 形状守卫，删除空线守卫会红在请求断言而非文案。 |
| 空包改作品名真实发 PATCH /work | **已完成** | `frontend/src/variants/Onboarding.test.tsx:51-78`；删除发送改为本地 no-op 会红在 PATCH 请求数量/body。 |
| 空包创建故事线并立即选中新线 | **已完成** | `frontend/src/variants/Onboarding.test.tsx:80-119`；删除 `setLineId` 会红在 session lineId。 |
| 后端创建章节：id 校验、越界拒绝、revision bump、卷外/卷内隔离 | **已完成** | `backend/manuscript.py` 创建端点与 `backend/tests/test_manuscript.py` 对应创建/边界测试；删除 `_validate_id`、改越界夹取、把 `IS ?` 改 `=` 均有对应断言。 |
| +新建章真实发请求并切换当前章 | **已完成** | `frontend/src/variants/Onboarding.test.tsx:121-154`；删除按钮 onClick 或 `setChapterId` 会红。 |
| 新章在侧栏未分卷桶可点击 | **已完成** | `frontend/src/variants/Onboarding.test.tsx:156-187`；删除未分卷渲染分支会红在查找树行。 |
| 空包起名/建线/建章三入口存在 | **已完成** | `frontend/src/variants/Onboarding.test.tsx:189-216`；删除 empty-onboarding 分支会红。 |
| 建线后第 0 个插入位使用新 lineId | **已完成** | `frontend/src/variants/Onboarding.test.tsx:93-119` 与 `frontend/src/variants/VariantA.test.tsx:836+` 成对守住“无线不发/有线必发”。 |
| 非空包建章进入当前章所在卷；卷外当前章仍落卷外末尾 | **已完成** | `frontend/src/variants/VariantAWrite.test.tsx:964-1012`；两半分别排除无条件卷外和无条件第一个卷。 |
| 全局父级 AC-P2 的真实 seed→服务端→打字整链 | **代码在但没守卫**（仅对本子任务局部整链而言） | `frontend/src/session.test.tsx:387-477` 有卸载/重挂载后从假包读回和队列回滚的真实写读闭环，但使用 fetch stub，不是父级要求的真实 seed/启动服务；所以不能升级为父级“已完成”。 |

## 四、`09-02-package-management`

这一波 PRD/设计明确要求本轮**只规划、不实现**。底层 `backend/storage.py:277-319` 的 `create_package` 仅被 `seed.py` 和后端测试调用；不存在产品路由或页面调用点，因此按派工单收紧口径统一记“缺”，不记“代码在但没守卫”。

| 条目 | 结论 | 证据 |
| --- | --- | --- |
| 界面新建 `.navelstar` 包 | **缺** | 没有 `POST /packages`，没有前端新建包 UI/调用；`create_package` 只有 CLI/测试调用。 |
| 界面列出并切换多个包 | **缺** | 没有 package list/select 路由，也没有前端包选择 UI/调用；当前 API 仍依赖启动默认包或 `?package=`。 |
| 切包后 work、未落地队列、packageName 一致且安全 | **缺** | 没有切包产品路径、代次/队列隔离或切包集成守卫；设计文档虽列出成本和选项，不构成功能实现。 |

## 五、最要紧的 3 条

1. **父任务 AC-P2 不能用局部 onboarding 测试冒充真实端到端验收。** 当前子任务测试证明了请求形状和状态流，但没有真实 seed 包 + 服务启动 + 从打开到打字的整链守卫。
2. **包管理完全没有产品执行路径。** `storage.create_package` 存在，但没有 `/packages` 路由、列表/切换入口；由于只有 CLI/单测调用，按本批口径是“缺”，不是“代码在但没守卫”。
3. **provider 波 3 前端尚未实现。** 后端已经返回 `profiles`、`activeProfile`、`keyless` 等数据，但现有 `frontend/src/api/settings.ts` 仍是单档模型，不能把 schema/API 形状当成用户可切换的档案功能。

## 六、补充说明

- 本批没有修改实现文件；没有运行全量验证。
- `09-01-provider-profiles` 的 `before_apply` / `before_import` 已按新口径改判为**缺**：`backend/history.py` 外全仓零调用点，不能执行到。
- `panel.ts:110` 类似的“只导出/只在自身单测调用”情形按派工单口径不计“代码在但没守卫”。
