# Tap 侧功能底账 · 批次 4

## 1. 基线与范围

- 盘点基线：`6f34204`。
- 前端读取纪律：本批所有 `frontend/**` 源码、测试和前端报告均通过 `git show 6f34204:<path>` 读取；没有读取共享工作树中的 `frontend/` 文件。fe 正在同一工作树继续改前端，工作树内容不作为本批证据。
- 本批盘点主体：`08-25-change-list` 前端波 3，覆盖以下已落地提交：
  - `7505219`
  - `95b32ef`
  - `285203c`
  - `6f34204`（波 3 报告）
- 本批另做跨批 1/2/3 全局合账，按 `6f34204` 的代码状态与本批调度员提供的变异结果回答“现在还剩哪些没做完”。
- 本批没有 checkout、切换分支、merge、rebase、stash、reset，也没有修改任何实现文件或测试文件。唯一交付物是本报告。

## 2. 方式与口径

只读源码、真实产品调用点、路由/渲染入口、测试和既有评审记录。`implement.md` 的复选框全部不作为完成证据。本批未运行测试；行为结论引自调度员在 `6f34204` 上提供的变异记录：前端 49 files / 1162 passed，后端 281 passed。

### 本账的测试引用口径

账里出现的任何测试名，写入前必须用 `grep -rF '<名字>' -c` 得到非 0；前端测试名由调度侧核验并提供，且须连同文件路径写明。一个不存在的函数名会让 grep 得到 0，不能作为完成证据。

- **已完成**：能指明真实产品调用点/渲染入口，并能指出删除该功能会使测试变红的测试函数名。
- **代码在但没守卫**：真实产品路径会执行到，但缺少足够直接、可删即红的测试；若只有 export、仅测试直接调用、仅 CLI 调用，则按“缺”，不进这一档。
- **缺**：没有所需实现形态、产品调用点、路由/渲染入口，或验收要求的功能路径不存在。
- 已完成和未守卫的数量按验收/交付簇统计，不按文件行数统计；同一测试不重复冒充多个独立守卫。

## 3. 结论摘要

| 范围 | 已完成 | 代码在但没守卫 | 缺 |
| --- | ---: | ---: | ---: |
| `08-25-change-list` 前端波 3（主体） | 13 条核心判据及 Q3/Q7/Q8/Q9/Q10 相关交付 | 0 | 0 |
| 本批交叉发现的前端守卫问题（已派 fe 另单处理） | — | 5 | 0 |
| 批 1/2/3 跨任务仍未闭合条目 | 以合账表为准 | 以合账表为准 | 以合账表为准 |

波 3 主体的 13 条判据包括：判定层自然段比对、找不到不猜、歧义全列、四类 kind 的已变判定、采纳不撒谎、就地编辑、着色复用、采纳前历史点、insert 落点、时间点卡片落差、预存写入失败、面板挂载/发送口、Q3 四个重读时机。上述核心交付均有真实产品路径与测试函数名证据；“代码在但没守卫”的 5 条是本批全局交叉复核发现的独立前端绳索问题，不倒推波 3 主体本身为缺。

## 4. 逐条盘点 · `08-25-change-list` 前端波 3

### 4.1 判定层：`frontend/src/changeList.ts`

| 判据/交付 | 结论 | 实际产品路径与可删即红证据 |
| --- | --- | --- |
| 1. 只比较锚点所在自然段，不做整章相等性判断 | **已完成** | `ChangeListTab` 将当前作品传入纯判定层 `assess`；守卫函数 `calls it 一致 when another paragraph changed but the anchor's own did not`。把段落比较改回整章比较会红。 |
| 2. 目标 0 处时返回“找不到”，仍保留 proposed | **已完成** | `assess` 的 missing 分支；守卫函数 `calls it 找不到 when the anchor is gone, and still hands back the proposed wording`。 |
| 3. 锚点 >1 处时列出所有 occurrence，不替作者挑第一处 | **已完成** | `assess` 返回完整 occurrences，`applyAtOccurrence` 接受作者选中的 index；守卫测试覆盖 `判定 · 不止一处就不猜` 三条断言。 |
| 4. `text.insert`、node body、card description 各按自己的字段判定 | **已完成** | `assess` 的四类 kind 分流；`判定层`相关测试分别钉 insert、node body、两类 description 的 changedField。把 kind 分错或字段名换错会红。 |
| 9. 很像但不是原文时不自动择近 | **已完成** | `assess` 不生成 landing spot；守卫函数 `offers no landing spot even when a near-miss is sitting right there`。 |
| 13. 锚点所在段被改写时必须仍为“已变”，五行表不许把它抬为 ready | **已完成** | 守卫函数 `calls it 已变 when the anchor survived but its own paragraph was rewritten` 与 `stays 已变 when the anchor is not unique inside base.text`；相邻 thinking/段落规则变异已被独立测试捕获。 |
| `card.description` 的 `target.kind` 不赌 concept/relation | **已完成** | `cardDescriptionKey`/card 分支只接受合法 kind；未知 kind 返回 `unrecognised`。守卫函数 `refuses to guess when target.kind is neither concept nor relation`（`frontend/src/changeList.test.ts`）；删除 kind 闸门会红。 |

### 4.2 面板：`frontend/src/agent/ChangeListPanel.tsx`

| 判据/交付 | 结论 | 实际产品路径与可删即红证据 |
| --- | --- | --- |
| 4. `drifted` 展示并排 diff，提供“仍然应用 / 放弃 / 让 agent 按新原文重出”三条路 | **已完成** | 面板读取变更清单、计算 verdict 并画三条出路；守卫函数 `offers all three ways out, not just apply-or-lose-it`（`frontend/src/agent/ChangeListPanel.test.tsx`）、`「让 agent 按新原文重出」把拟好的那句话送进了对话`（`frontend/src/variants/VariantAWrite.test.tsx:1284`）。删除重出按钮或丢掉文本会红。 |
| 5. 只有作品写入成功后才 PATCH `adopted`，失败时条目留 pending | **已完成** | `apply` → flush → 等待保存状态 → PATCH 状态；守卫函数 `面板 · 清单不许撒谎` 相关测试。将顺序改为先 adopted 会红。 |
| 6. 作者编辑就地更新，不产生新版本 | **已完成** | payload PATCH 回原条目，本地不 append；守卫函数 `edits the item in place instead of minting another variant`（`frontend/src/agent/ChangeListPanel.test.tsx`），条目数/variantIndex 断言会捕获 append。 |
| 7. diff 颜色复用既有 VersionDiff 语义 | **已完成** | `Marks` 复用 `VersionDiff` 的 class；守卫相关测试 `和版本对照长成同一个样子——两边的「加了」「删了」类名相等`（`frontend/src/agent/ChangeListPanel.test.tsx`）。 |
| 8. 采纳前先留历史点，一个 set 只有一个，失败不写作品/不 PATCH | **已完成** | `ensurePoint` 走 `POST /history` source=`before-apply`，用服务端状态判断是否已有 adopted；守卫函数 `saves a before-apply point first, and lets the backend name it`、`keeps one point per change set even across a remount`、`does not touch the work at all when the point could not be saved`。 |
| 10. `text.insert` 明确告知落点 | **已完成** | insert 没有第二位置字段，面板显示“将追加到本章末尾”；守卫函数 `says where an insert will land`。 |
| 11a/11b. 只有当前时间点确有卡片覆盖时才提示初始描述与此刻描述的落差 | **已完成** | `timePoint.cardOverrides` 与面板提示；守卫函数 `warns when the card reads differently at the moment the author is standing in` 与 `keeps quiet when this moment has no override of its own`。 |
| 12. 已有写入失败时不发送 adopted PATCH，并向作者说明原因 | **已完成** | 点击时检查 `saveStatus` 的失败档，作品写入/状态记账边界分离；守卫函数 `will not ride a healed chain when the failure was already there`。 |
| Q7. 措辞只说锚点所在段，不夸大成整章未改 | **已完成** | ready 文案为“这一段可以照原样替换”；守卫函数 `shows only the anchor's own paragraph, never the whole chapter`。 |
| Q3. 挂载、切回、操作后、显式刷新四个重读时机 | **已完成** | 页签条件渲染提供重挂；采纳/拒绝/编辑/重出后 reload；显式刷新按钮调用 onRefresh。守卫块 `面板 · 作者能自己叫它再读一遍` 及对应刷新按钮/新条目出现断言。 |

### 4.3 接线与传输

| 交付 | 结论 | 实际产品路径与可删即红证据 |
| --- | --- | --- |
| 页边第三个“变更清单”页签及正文/初始描述/timePoint/三条采纳路径接线 | **已完成** | `VariantAWrite.tsx` 的 `MarginPanel` → `ChangeListTab` → `ChangeListPanel`；守卫函数 `「变更清单」这一格挂的是清单面板本身`、`卡片那一条写的是初始那一份，不是作者停着的那一刻`、`章的正文取屏幕上那一份，作者刚敲的那几个字也算数`。这些前端文件均以 `git show 6f34204:<path>` 读取。 |
| “按新原文重出”真正送入同一条对话脉络 | **已完成** | `CollabThread` 通过 `pendingAsk` 消费并复用既有 send；守卫函数 `「让 agent 按新原文重出」把拟好的那句话送进了对话`，并检查消息包含当前整段原文、不含已改文本。 |
| 不新增 endpoint、不在前端造 change item | **已完成** | 重出沿用对话发送口，采纳沿用 `session.setDraftText` / `session.updateNode` / `session.writeCardText` 与既有 queue；`writes.test.ts` 与 `ChangeListPanel.test.tsx` 的网络请求守卫会捕获新增非 GET 请求。 |
| 后端 API 四条端点客户端接线 | **已完成** | `frontend/src/api/writes.ts` 复用既有 `request()`/`checked()`；`frontend/src/api/writes.test.ts` 覆盖端点传输与 before-apply body。该文件按 `git show 6f34204:frontend/src/api/writes.ts` 读取。 |

### 4.4 波 3 主体结论

**结论：已完成。** 现行交付 sha `de03c79` 的波 3 报告、`6f34204` 的前端文件和调度员提供的 1162 条全量变异结果共同证明：波 3 的核心判定、面板、采纳/编辑/历史点、发送口、接线及刷新契约均已落地。此前“前端波 3 在做中，另行盘点”的批 3 结论在本批改判为**已完成**。

## 5. 全局合账：批 1 / 批 2 / 批 3 之后还剩什么

下表只列跨批账本中曾经未闭合、或在本批需要改判/保留状态的条目。每条都分为三档，并在未闭合时区分：

- **(甲) 还没做，需要派工**；
- **(乙) 作者明确决定本轮不做**；
- **(丙) 本层做不了，需要作者点头或额外基础设施**。

乙、丙不是缺陷，不计入“还欠多少”的甲类数字。

| 来源账本/条目 | `6f34204` 当前档位 | 未闭合分类 | 改判/保留理由 |
| --- | --- | --- | --- |
| 批 3：change-list 前端波 3 主体（作者确认、预览、编辑、再要一版、重新确认、采纳、刷新） | **已完成** | — | 本批补盘；`ChangeListPanel`、`changeList`、`VariantAWrite`、`writes.ts` 均已接入，调度员给出的 1162 条验证中核心变异均按要求变红。 |
| 批 1/批 2：一轮 N 条均不落作品、逐条确认、部分采纳保留未采纳项 | **已完成** | — | 改判自“缺”；波 3 面板的逐条 action、后端状态 PATCH 与失败守卫已形成真实产品路径。 |
| 批 3：`read_setting_card` 与 `proposal_base` 对 `card.description` 的 `target.kind` 契约不一致 | **已完成** | — | 上一账本曾误写不存在的 `read_card`；真实读取工具是 `read_setting_card`。`proposal_base` 明确拒绝未知 kind，`propose_description_change_tool` 将错误作为可见且留痕的工具结果返回，并在注册说明中写明两种 target 形状。路 A 收口提交 `e69bc17`；真实 dispatch/持久化守卫见 `test_dispatch_invalid_description_target_is_visible_and_recorded`，注册说明守卫见 `test_registered_description_tool_explains_target_shapes`。 |
| 批 1/批 2：“再要一版”对照、只采纳选中版本 | **已完成** | — | 改判自“缺”；variant group 由后端生成，面板重出走同一对话，采纳只作用于选中条目。 |
| 批 1/批 2：正文/结构目标变化或删除时的重新确认、不覆盖 | **已完成** | — | 改判自“代码在但没守卫”；判定层的 missing/ambiguous/drifted、面板三条出路、`applyAtOccurrence` 和结构字段测试均已落地。 |
| 批 1：采纳后刷新、重开后未采纳清单仍在 | **已完成** | — | 改判自“缺”；Q3 重读、服务端状态事实和页签重挂已接入，守卫函数覆盖 reload/refresh/remount。 |
| 批 1：`change-list` 前端波 3 未盘 | **已完成** | — | 本批主体完成补盘，前端必须按 `git show 6f34204:<path>` 读取的纪律已遵守。 |
| 批 1：固定 10 条工具调用回归剧本留档 | **缺** | **(丙)** | `design.md` 要求的是一组“固定的真实提问”（10 条）及其真实工具调用序列；需要真模型/真 key/作者实际运行，不能由本层用 stub 拼出可信留档。需作者决定亲自跑并留档，或批准不含真模型的替代口径。 |
| 批 1：server-owned conversation history / 三轮真实发送后关闭重开继续 | **已完成** | — | 本批 §10 改判；真实三轮、关闭、重开、继续的后端链已由 `91d39fc` / `f98bbd4` 收口，并由 e2e 守卫覆盖。 |
| 批 1/批 2：每轮上下文清单、工具调用与返回持久化并重开逐项一致 | **已完成** | — | 本批 §10 改判；SQLite 当场记录与重开投影逐项核对，`result` 原样比较，args 例外按 §10 的两条字面断言钉死；方向更正见 `25ce922` / `f07f86d`。 |
| 批 2：工具读取与前端上下文清单跨层一致 | **代码在但没守卫** | **(丙)** | 两侧各自有测试，但没有同一 fixture 的跨层响应逐项一致性守卫；需要跨层 fixture/集成框架。 |
| 批 1/批 2：应用前自动快照 `before_apply` | **已完成** | — | 记账当时：`backend/history.py` helper 与 `POST /history` source 分流存在，通用端点可触发，但没有真实“应用变更集”产品入口/整链守卫；本层无法凭单元测试宣称真实应用链已闭合。**此后**：整链守卫已经有了（`frontend/e2e/apply-change-set.spec.ts`，§13），在 `a78d9f1` 上转绿（§13.4 B），调度侧又在 `de68c9a` 上独立重跑一次转绿；档位到此才翻，理由见 §5.1 丙 #5 结案行。 |
| 批 1/批 2：导入前自动快照 `before_import` | **已完成** | — | 记账当时写的理由（「全仓没有导入产品入口」）**是错的，而且从 `da7260d` 起就错了**：`frontend/src/packages/PackagePanel.tsx` 一直在调 `importPackage()`、`frontend/src/api/writes.ts` 一直在发 `POST /packages/import`，面板由 `VariantA` 真的渲染出来。批 3（`900e989`）和批 4（`cd0e443`）都写于 2026-09-04，而入口是 2026-09-05 才落的——**两张账写下的那一天，这句话都还是真的**；它是第二天变假的，没有人在写的时候记错。**账本陈旧，不是账本记错**，和 provider-profiles 那条同一个形状。**真正缺的是守卫**：在 `3d48b7d` 之前，唯一走真路由的 `test_http_import_round_trip_drives_untyped_json_route` 只断言 `{"imported": True}`，另外两条钉次序的都注入 `before_import_hook` 假钩子——没有任何一条测试证明作者按下那颗按钮时真的存下了还原点。**现在有了**：`test_http_import_keeps_old_package_history_in_backup_and_uses_new_history` 走真 HTTP 路由、不注入钩子，断言备份包的历史索引里恰好一条 `source == "before-import"`，且它那份 `history/<id>.sqlite3` 真在磁盘上。 |
| 批 1/批 2：还原后前端刷新作品并替换 writeQueue confirmed 状态 | **代码在但没守卫** | **(丙)** | writeQueue reset/commit 代码与历史 API 路径存在，但缺后端断开/还原后的完整集成红测；需要完整服务/队列集成框架与作者验收决定。 |
| 批 2：历史 200 万字性能口径 | **代码在但没守卫** | **(丙)** | 有研究实测记录但没有删除即红的性能测试；需要作者决定是否把基准纳入自动化门禁。 |
| 批 2：`x-agent-focus` / `x-agent-now-time-id` header 原样传递 | **已完成** | — | `backend/tests/test_agent.py` 的 `test_matching_focus_header_is_used_for_the_existing_thread` 与 `test_now_time_header_reaches_a_real_read_tool` 分别钉住同值 focus header 放行和 now-time header 到达真实读工具；`7e973e8` / `089b7ad` 的 header 变异均已复跑变红。settings/revision 半条按作者裁决撤下：settings.py 不连接 sqlite，revision 只由 timeline/plan 的 work 库写入。 |
| 批 2：provider-profiles 波 3 前端档案 UI/接线 | **已完成** | — | 这条在基线 `6f34204` 上成立；`f2e1dfb` 随另一棵树随后并入才使旧账陈旧（`f2e1dfb` 不是 `6f34204` 的祖先），这是账本陈旧，不是账本记错。波 3 的档案列表/切换/新建/删除/「无需 key」勾由 `frontend/src/settings/ModelPanel.tsx`、`frontend/src/settings/AgentPicker.tsx` 落地，共同来源为 `frontend/src/settings/store.ts` 的 `useModelSettings`；`a29aaf7` 补上「已保存。」。守卫在 `frontend/src/settings/profiles.test.tsx`（基线 21 passed），四条判据经调度侧在游离树 `48e010e` 实测证伪变异变红。 |
| 批 2：`09-02-package-management` 新建包、列包、切包和隔离 | **缺** | **(乙)** | 该任务 PRD/设计明确本轮只规划不实现；底层 `create_package` 只有 CLI/测试调用，不构成产品路径。 |
| 批 2：`09-02-new-work-and-chapter` 父级 AC-P1（波 1/波 2 独立成立） | **缺** | **(乙)** | 波 2 被明确规划为不实现；父级 AC 的跨波产品闭合不是本轮交付。 |
| 批 2：父级 AC-P2 真实 seed → 服务 → 起名/建线/建章/打字整链 | **代码在但没守卫** | **(丙)** | 子任务局部测试已证明请求和状态流，但没有真实 seed 包、真实服务启动、从打开到打字的一条删除即红整链；需要作者提供/批准端到端测试基础设施。 |
| 批 2：父级 AC-P3 三处旧理由整体处理 | **缺** | **(乙)** | 父级跨波守卫未形成，且 package management 波本轮不实现；不把局部子任务测试拼成父级整体完成。 |
| 批 3：`change_set.py` 同 payload 重复 PATCH 仍设置 `edited_by_author` | **已完成** | — | 作者无改动时由前端不发送 payload PATCH；前端收口提交 `8fd6a7d`，守卫见 `sends nothing when the author saves without changing a word` 和 `keeps an already-earned mark and still sends nothing on a no-op save`（均在 `frontend/src/agent/ChangeListPanel.test.tsx`）；后端 `update_payload` 保持不改。 |
| 批 4 交叉复核：`CollabThread` 丢掉 `pendingAsk.threadId` 校验 | **已完成** | — | `pendingAsk.threadId` 守卫已由 `846889a` 收口；测试函数名见第 9 节。 |
| 批 4 交叉复核：删 `sentAskId` 去重 | **已完成** | — | `sentAskId` 去重守卫已由 `846889a` 收口；测试函数名见第 9 节。 |
| 批 4 交叉复核：`VersionDiff` / `ChangeListPanel` / 测试三份 diff 颜色手抄 | **已完成** | — | diff 颜色单一来源守卫已由 `ef92e32` 收口；测试函数名见第 9 节。 |
| 批 4 交叉复核：roundcard M1 未登记工具摘要兜底 | **已完成** | — | 未登记工具摘要守卫已由 `f36a0ed` 收口；测试函数名见第 9 节。 |
| 批 4 交叉复核：roundcard M2 多工具块倒序 | **已完成** | — | 多工具块顺序守卫已由 `f36a0ed` 收口；测试函数名见第 9 节。 |

### 5.1 合账数字（避免把状态和缺陷混成一张表）

- **甲类（还没做、需要派工）共 0 条**：
  本轮无待派甲类。
- **乙类（作者明确本轮不做）共 3 条**：
  1. package-management 产品路径；
  2. 父级 AC-P1；
  3. 父级 AC-P3。
- **丙类（本层做不了，需要作者点头/基础设施）共 3 条**（原 5 条，§14 改判掉两条）：
  1. 固定 10 条真实工具调用回归剧本留档；
  4. ~~跨层工具读取与前端上下文一致~~ → **已完成**，见 §14.1（同一 fixture 两侧逐条断言，接缝 `_tool_context_list_shape` 由 `test_context_list_tool_ids_are_consumable_by_read_tools` 钉住，两支变异各自咬红）；
  7. 还原后 writeQueue confirmed 的完整集成链；
  10. `now_time_id` 读/提议列一致性：`read_setting_card` 投影到当前时间点，而 `proposal_base`（`backend/change_set.py:274`）与 `propose_description_change`（`agent_tools.py:240`）接收初始目标列；读到 X、提议却针对 Y。**作者 2026-09-08 已裁决**（「必须写明改哪一刻，可以有 `now` 这类语法糖」），已由 64-BE 落地并由后端测试守卫；
  11. ~~`read_setting_card` 与 `proposal_base` 的 `card.kind` 跨工具合同守卫~~ → **改归甲类**，见 §14.2（合同今天成立，缺的只是守卫；不需要作者点头也不需要基础设施），派工单 65-BE。
  原第 2、第 3、第 5、第 6 条已改判为已完成，序号保留空位以免既有引用错位。

性能门禁原 #8：**作者裁决废除，不是未完成**，不再列入台账。

丙 #5 `before_apply` 真实应用变更集整链：**已完成**。fe 当初把档位留在丙类、等调度或作者点头，条件是有人自己把那条浏览器整链跑一遍。调度侧跑了：在自带 `node_modules` 的游离树上 detach 到 `de68c9a`，`npx tsc -p e2e/tsconfig.json` exit 0，`npx playwright test --config=e2e/playwright.config.ts apply-change-set.spec.ts` **exit 0 / 1 passed / 7.1s**；跑之前用例自己打的那句「[安全线] 作者真实的全局设置：…（存在，已记指纹）」也在输出里，`NAVELSTAR_CONFIG_HOME` 指的是临时目录。

fe 那句「丙类 9 → 8」是按**原始编号**写的；本表头在它写下之前就已经是 7 条（原 #8 废除、原 #9 已结案），所以这一笔实际是 **7 → 6**。

丙 #9 父级 AC-P2：**已结案（作者裁决，不是未完成）**；四条变异均变红，证据归属调度侧在游离树 `48e010e` 实测。

乙类与丙类都不是“还欠多少”的甲类缺陷数字。

## 6. 最要紧的三条

1. **change-list 前端波 3 主体已经完成并闭环。** 之前批 3 的“在做中，另行盘点”本批改判为已完成；作者确认、预览、编辑、重出、采纳前历史点、失败保护、刷新和 API 传输均有真实路径与变异证据。
2. **甲类归零，本轮没有待派的甲类。** 仍未闭合的全部是乙类（作者明确本轮不做）和丙类（需要作者点头或额外基础设施）。前端不变 payload、`pendingAsk.threadId`、`sentAskId`、diff 颜色及 roundcard 两条守卫均已由 fe 收口；provider-profiles 波 3 前端 UI 已由 `f2e1dfb` 落地，旧账陈旧而非记错。固定 10 条真实工具回归剧本属于丙类，agent header 已完成，settings/revision 半条按作者裁决撤下。
3. **丙类要作者先做决定/提供基础设施。** 尤其是跨层工具一致性和还原后 queue 集成；这些不能用更多局部单测假装完成。（原先并列在这里的「导入前自动快照的真实导入链」已在 §7 改判为**已完成**：入口一直都在，缺的是守卫，`3d48b7d` 把守卫补上了。）

## 7. 旧账改判

- 批 3 的 `08-25-change-list` 前端波 3 原先记为“在做中，另行盘点”，本批按 `git show 6f34204:<path>` 补盘，改判为**已完成**。
- 批 1/2 的 change-list “逐条确认/部分采纳/编辑/再要一版/冲突重确认/采纳后刷新”原先分别记为缺或代码在但没守卫；波 3 真实面板与判定层已落地，统一改判为**已完成**，但不替代父级端到端 AC-P2。
- 批 1/2 的“应用/导入前自动快照”必须按产品入口区分：`before_apply` 当时只有通用真实路由和 helper、没有真实应用变更集产品入口，记为**代码在但没守卫**；此后浏览器整链守卫落地并两次转绿，本批改判为**已完成**（见 §5.1 丙 #5 结案行）。`before_import` 这一条按同一把尺子重判：**入口一直都在**（`PackagePanel` → `POST /packages/import`，`da7260d` 起），旧账那句「全仓没有真实导入产品入口」在写下那天（2026-09-04）为真、第二天 `da7260d` 落地后变假，是陈旧记录不是记错；缺的从来是**真路由上的守卫**，`3d48b7d` 的 `test_http_import_keeps_old_package_history_in_backup_and_uses_new_history` 补上了，改判为**已完成**。附一条必须写明的语义变更：作者 2026-09-08 裁决「完全使用导入包的历史」，所以这个「导入前」的还原点**不再留在活着的那份历史列表里**，它跟着旧包一起进了同层的 `*_backup-<时间戳>` 目录。快照照存不误，能不能在界面上点到它是另一件事，那件事作者已经裁过了。
- 批 3 的 `change_set.py` 同 payload 重复 PATCH 无条件设置 `edited_by_author`，已由前端不变 payload 不发 PATCH 的 `8fd6a7d` 收口；后端 `update_payload` 保持不改。
- 上一张单点名的读/提议列不一致已补入本账并由 64-BE 修复：`read_setting_card` 的 `now_time_id` 投影与 `proposal_base` / `propose_description_change` 的初始列不一致，见合账表中的丙类条目。
- 上一账本把读取工具误写成不存在的 `read_card`；真实名称是 `read_setting_card`。结论不变，但理由已更正。
- 本单 Q1/Q2 实测选择路 A：错误 target 经真实 dispatch 后以可见工具错误返回，并写入 `tool_call` 与 `round`；不再无提示地耗尽 retry。
- 批 3/上一单关于 `ChangeStatus` / `STATUSES` 的两层单一来源守卫已通过后续 `01e11c2` 跨层测试与作者复验；本批不再把状态枚举单一来源列为未闭合。
- 上一单 `a5f5d0b` 的判据 3 组合描述曾由调度员指出写错；正确的可红组合是“新增来源 + 旧减法分类 + 旧 assert”，本批按这一事实记录，不制造“只换 assert”假红。
- 批 4 复核确认的五条前端守卫问题不改写为功能缺失：实现存在、变异全绿，已由 fe 另单处理，当前档位统一为“代码在但没守卫”。

## 8. 盘点限制

- 本批未运行任何测试或验证命令；行为数字和变异结果均引自调度员提供的记录。
- 前端所有源码/测试只从 `git show 6f34204:<path>` 读取；没有读取共享工作树 `frontend/`，因此不包含 fe 在当前树的中间态改动。
- 本报告中的源码行号均绑定盘点基线 `6f34204`；后续提交新增的证据改用测试函数名，避免与基线行号混用。
- 未修改任何实现文件、测试文件或前端文件；唯一写入文件是本报告。
- 全局合账的“已完成”仍要求既有测试函数名证据；对真实 seed、真实模型、真实 key、跨层集成和性能门禁，按甲/乙/丙状态保留，不把研究记录或局部 stub 测试冒充端到端完成。

## 9. 批次 4 之后的收口

以下条目均已由 fe 另单收口；本节中的前端测试名由调度侧核验并提供，写入前必须可用 `grep -rF` 证实；本节使用稳定的测试名和文件路径，不回写第 8 节绑定 `6f34204` 的快照行：

| 条目 | 收口 commit | 测试名（文件路径） |
| --- | --- | --- |
| `pendingAsk.threadId` 校验 | `846889a` | `拟给另一章的那句话，这一格一个字都不发`（`frontend/src/agent/CollabThread.test.tsx`） |
| `sentAskId` 去重 | `846889a` | `挂载时 effect 跑两遍（StrictMode），这句话也只进得去一次`（`frontend/src/agent/CollabThread.test.tsx`） |
| diff 颜色单一来源 | `ef92e32` | `和版本对照长成同一个样子——两边的「加了」「删了」类名相等`（`frontend/src/agent/ChangeListPanel.test.tsx`） |
| roundcard M1 未登记工具摘要 | `f36a0ed` | `未登记的工具只显示名字，不编一句后半句`（`frontend/src/agent/CollabThread.test.tsx`） |
| roundcard M2 多工具块顺序 | `f36a0ed` | `三种段一律按发生序落在 DOM 里`（`frontend/src/agent/CollabThread.test.tsx`） |
| `edited_by_author` 不变 payload 不发 PATCH | `8fd6a7d` | `sends nothing when the author saves without changing a word` 和 `keeps an already-earned mark and still sends nothing on a no-op save`（`frontend/src/agent/ChangeListPanel.test.tsx`） |
| 错误 proposal target 的真实 dispatch 可见且留痕 | `e69bc17` + `381379c` + `e551853` | `test_dispatch_invalid_description_target_is_visible_and_recorded`（`backend/tests/test_agent.py`） |

其中，`f36a0ed` 改写的是既有 M1/M2 守卫：它把原先依赖 testid/下标的断言改成按屏幕文字识别元素，并不是新增 `it(...)` 测试。

本单补记：判据 3 点名的 `test_invalid_description_target_is_visible_and_recorded` 已被删除，并由更强的 `test_dispatch_invalid_description_target_is_visible_and_recorded` 替换；后者一路断到 `collab.sqlite3` 的 `tool_call.result_json`，替换没有造成覆盖损失，但这是对判据本身的修改，不能默默吸收。判据 6 要求 `287+`，调度侧在游离工作树 `f2f6ae4` 上实跑 `python3 -m pytest backend -q` 得到 `287 passed`，已达标。此前把门槛写成 `288+` 是调度侧误述，现已更正；本单再次确认该数字事实无误。

## 10. e2e round 2 收口与 §六 改判

- `backend/tests/test_e2e_agent.py` 保留真实的 `"monkeypatch"` 字面量；源码中命中 **2** 处（`getfixturevalue` 一处 + 注释一处），实际 `setattr(..., "configured_model", ...)` 注入点为 **1** 处。该计量不再通过拆分字符串构造数字。
- SQLite 原始表与重开 HTTP 投影的 `result` 现在完全原样比较；不删除值为 `None` 的 result 字段，也不使用通用 result 归一化掩盖字段丢失。
- **丙 #2 改判：已完成。** 真实服务、真实库、真实工具执行和真实持久化均已覆盖；模型是脚本替身；三轮数据重开后能读回，第四轮模型能收到持久化历史。
- **丙 #3 改判：已完成，带一条写明的例外。** 条数、顺序、工具名、`result`、上下文清单、用户消息均逐项一致且有守卫（N1/N2 均能咬红）。例外是 `args`：两侧形状本来就不同，已用两条字面断言钉死，不将其误报为一致。

本轮 N1--N4 实测：

- N1：投影 `result` 改为 `None`，用例 B 红；
- N2：投影丢弃 result 内任意一个 `None` 键，用例 B 红；
- N3：只替换脚本模型自由文字，仍 **4 passed**；
- N4：全量 backend 为 **291 passed**，不少于 291。

本轮补记：`_normalize_tool_result` 已删除；N1/N2 的红均来自 B 的原样 `result` 比较，而不是无界的 `None` 豁免。

本轮新发现（独立于丙 #3）：同一次工具调用的入参被记了两份、形状不同。**本条方向曾被调度侧写反、已更正。**SQLite 侧的 `tool_call.arguments_json` 来自 `backend/agent.py:77`、`:88` 的工具包装函数手搭字典；Python 默认可选形参使其中带上 `None` 键。重开投影侧来自 `backend/collab.py:107-116` 的消息流 `part.args`，保持模型字面输入，因此省略未提供的键。`backend/collab.py:158-183` 的 `load_history` 在消息解析失败时又从 `tool_call` 表重建 segments，于是同一个 API 的 `toolCalls[].args` 会因正常/降级路径分别呈现两种形状。此前把方向写反，是调度侧先写反、账本照抄，现已更正；这不是 DTO 补值，也不是有意的序列化层设计，而是两条记录路径各自手搭/投影造成的产品级 args 口径问题，不归丙 #3 背。

## 11. 丙 #7 的一半：还原之后的接线与回执（fe）

丙 #7 是「还原后前端刷新作品并替换 writeQueue confirmed 状态」。**这一单只闭了它的
前半截——「接线 + 回执」，丙 #7 本身仍留在丙类**，因为它要的那条「后端断开／还原后
的完整集成红测」没有做，也不在这一单的范围里。

### 11.1 这一单确实闭掉的

收口 commit `b572901`（fe）。作者裁决：还原成功之后不再整页重载，改走 `session.reloadWork()`，回执直接显示。
落地在 `frontend/src/variants/VariantA.tsx` 的 `afterRestore`：成功 → 关掉历史版本
面板 + 顶栏横幅当场显示那句话；`reloadWork()` 返回 `false`（读不回来）→ 保留原来那条
兜底路（`stashRestoreNotice` + 整页重载）。

这半截的守卫（端到端组件层，`frontend/src/history/entry.test.tsx`）：

| 守的事 | 测试名（文件路径） |
| --- | --- |
| 主路：包换掉、回执到眼前、面板关掉、**一次都不重载** | `包换掉、横幅当场出现、面板关掉，整页一次都不重载`（`frontend/src/history/entry.test.tsx`） |
| 兜底路：读不回来时回执穿过重载 | `读不回来就走兜底：回执先存下，然后整页重载`（`frontend/src/history/entry.test.tsx`） |

四条变异实测，四条都红（每次只拆一处，其余原样）：退回 `stashRestoreNotice` +
`reload()`、只删「关面板」、只删「显示横幅」、删兜底路的 `stashRestoreNotice`。
另跑一条反向判据：等价改写（`then` → `async/await`、中间值改名、分支顺序对调）
**全绿**，不是靠形状钉死的假红。

### 11.2 丙 #7 仍然留在丙类的那一半，以及诚实的层次结论

**「已确认状态」这一格，组件层守得住，浏览器层看不见。**

- 组件层：`frontend/src/timeline.test.tsx`。拆掉 `reloadWork()` 里的
  `queue.resetConfirmed()` → 红 2 条（`回滚放回来的是还原后的那一份，还原前压在防抖里的字也不会再发出去`、
  `还原把还原前那次失败的痕迹一并收起来`）；拆掉十个槽 `commit(...)` 里正文那一个 →
  红 1 条（前者）。**这一组从这一单起守的不再是一段没有调用者的代码**——`reloadWork()`
  现在真的在浏览器里跑。
- 浏览器层：同样两次变异，`npm run e2e` 三条**全绿**、`PW-EXIT=0`。理由是这个洞要
  **下一次写入失败回滚**才现形，而 e2e 里没有制造写入失败的口子；制造它要么拦网络
  （那就不是 e2e），要么在产品代码里开一个只有测试用得上的失败注入口——**没有为了
  凑一个红去开那个口子**。理由与数字见 `frontend/e2e/README.md` 同名一节。

所以丙 #7 的档位仍是「代码在但集成链没守卫」，需要作者点头的那件基础设施（真实服务
断开／还原后的整链）一件都没少。这里改的只是它的成因记录：**不再是「那段代码没有
调用者」，而是「有调用者了，但这一层看不见它坏」。**

## 12. 写入链：回调抛出去了不再永久断链（fe）

基线 `48e010e`。**代码、守卫与本节在同一笔提交里。**

### 12.1 从前是什么样

`frontend/src/api/writeQueue.ts` 的 `submit` 里，排在链上的那个回调只有
`try/finally`、**没有 `catch`**。`run()` 之外任何一处意外抛出——`confirm`、
`handleSuccess`、它们调到的各槽 `restore` 与合并函数——都会让那条**全应用唯一**的
`chain` 永久 rejected：从那一刻起 `chain.then(...)` 里的回调再也不会跑，后面每一笔
写入都排在一个不会兑现的承诺后面，**一个请求都发不出去**。而 `finally` 照常把
`outstanding` 减回去，所以顶栏那颗点还会走到「已保存」，下一笔排进来之后就永远停在
「保存中」——**屏幕上没有任何一处会说出这件事**。

2026-09-04 真出过一次（e2e `restore.spec.ts` 撞出来的）：新建章之后第一次写正文，
`session.tsx` 的 `confirm` 读一个不存在的已确认格子，从这里抛，作者接着敲的字全部
丢失。那一处的洞当时补上了，形态本身留着，呈报作者定。

### 12.2 作者裁下来的两条

> **1. 并进现有失败路径，链继续走。**
> **2. 异常发生在「PUT 已经成功之后」时，屏幕不跟着回退。**

第二条的原话方向：PUT 之前抛 → 回滚（屏幕退回上一版）+ 错误横条；PUT 之后抛 →
**不回滚**（屏幕保留新字）+ 错误横条——磁盘上是新字，屏幕上也是新字，两边一致。

### 12.3 落地成了什么

判据只有一个：**这一次到底有没有发出去并被服务端点头**（`run()` 已经回来、
`result.ok` 为真、`epoch` 也还匹配）。在 `submit` 的回调里是一个 `landed` 布尔，
一处写、一处读。

| 情形 | 本地状态 | 顶栏 | 链 |
| --- | --- | --- | --- |
| **A · 点头之前抛**（`run()` 自己抛，或 epoch 检查之前的任何一处） | 照 `mode` 走**今天那条现成的失败路径**（`rollback` 回滚，`keep` 留字 + 标「等重发」） | 错误横条 | 继续走 |
| **B · 点头之后抛**（`confirm` / `handleSuccess` / `restore` / 合并函数里抛） | **一个字都不动**；绑着槽的标成「等重发」（`keepFailed`），不绑槽的（`queue.write`）只报错 | 错误横条 | 继续走 |

**B 为什么不回滚**：这一笔的 PUT 已经被点过头，磁盘上已经是新的。回滚做的事是「把
本地状态放回已确认值」，在这里等于让**屏幕比磁盘更旧**，作者会照着屏幕再敲一遍已经
在包里的字——那正是这条横条本来要防的事。

那句话也换了新的，**没有复用任何一句旧措辞**：

- 新的第三档 `LocalOutcome = FailureMode | "landed"`，`stateClauseOf` 给它自己一句
  （原文见 12.5）。复用 `keep` 那句「还没存进包里——你写的字还在」在 B 里是**错的**：
  它已经存进包里了。
- 新的 `kind`：`LOCAL_THROW_KIND = "local_exception"`，**故意不复用任何一个后端
  slug**（后端 13 个 slug 逐一比对过，无冲突）。`reasonOf` 给它自己一条分支，说清是
  程序内部出错，并照 `serviceSaid` 的既定口径把抛出来的原文缀在后面（`程序说：…`，
  不是 `服务说：…`）。落到 `default` 那句「服务返回了错误」是栽赃——这一次服务什么
  都没说过。

### 12.4 守卫

主场 `frontend/src/api/writeQueue.test.ts`，新增一节 `写入链 · 回调抛出去了`：

| 守的事 | 测试名 |
| --- | --- |
| A · 回滚这一档：`restore` 真被叫过 + 横条 + `status` 到 `error` | `点头之前抛：照现成的失败路径回滚，横条说得出话` |
| A · keep 这一档：字留着、合并器里那项等重发 | `点头之前抛的 keep 那一档：字留着，等重发` |
| B：**断言 `restore` 没被叫过**（不是只断言「没炸」）+ 那句话说的是「已经存进包里了」 | `点头之后抛：包里已经是新的了，屏幕上的字一个都不退` |
| 链继续走：用**下一笔 `send` 真的被调用**来证，不用内部状态 | `抛过一次之后，下一笔写入照样发得出去` |

那句话本身另有两条（在 `写入链 · 失败那句话在一处组装` 一节）：
`says it already landed when the throw came after the service said yes`（整句 `toBe`）、
`does not blame the service for something the code threw itself`。

**四条行为守卫每一条都同时咬住「屏幕上说得出话」**：只断言「链没断」的守卫会把最坏
的形态判成绿的——异常被吞掉、链照跑、而作者永远不知道刚才那一笔出了事。实测里
「`catch` 里只 `console.error`」这一条变异让四条全红，其中最后一条红在横条那一行、
不是红在 `send` 那一行，就是这件事的证据。

### 12.5 B 那句话的原文

```
正文「第三章」已经存进包里了，但界面这一步出错——屏幕上的字保留着，和包里那一份是一样的。原因：这一步是程序自己出错，不是服务拒绝的——这是程序的 bug，请记下当时在做什么。程序说：confirm 炸了
```

### 12.6 未决项（写下来，本单不改）

- **重发是否幂等。** B 里抛点在 `confirm` 里或它前后时，这一笔已经落库，但这一槽的
  「已确认值」可能没能推进，而它又被标成「等重发」，于是**同一份内容会再发一次**。
  重发是否幂等取决于**各槽自己的 `send`**，这一单没有去统一它。
- **还剩一层没堵。** `catch` 自己调的 `handleFailure`（它会调到各槽的 `restore`，以及
  `onFailure` / `status` 这些 React setState）如果**再**抛，链照样会断。那是比原来
  小得多的一块面，也不在这两条裁决里，**没有顺手加一层 `catch` 去吞它**——吞了就又
  回到「异常被咽掉、屏幕什么都不说」那条路上。

**别过度宣称**：这一单闭的是「链不再永久断、并且作者看得见」，**不是**「写入链的
错误处理已经完备」。

## 13. 丙 #5：`before_apply` 整链的浏览器 e2e（fe）

**结论先说：写下本节时这一条没有闭合，仍在丙类；那两处此后修好了，链通了。**
派单原本要求「改判为已完成、丙类 9 → 8」，当时照单执行会是过度宣称——**整链在本分支上
根本不通**，用例写好了、也证明了它咬得住，可它是红的，而红的那两处都在 `backend/`。
两处后来都修在了源头（`79cfd24` / `a78d9f1`，见 §13.2），这条用例在 `a78d9f1` 上是
**4 passed / `PW-EXIT=0`**（§13.4 B）。**改判本身没有由 fe 自己动**：丙 #5 的档位和
§5.1 的丙类数字仍按原样留着，等调度/作者点头再翻。

### 13.1 做成了什么

新用例 `frontend/e2e/apply-change-set.spec.ts`，一条 test：

- `在浏览器里点「应用」，磁盘上多出的那个点存的是应用之前的样子`
  （`grep -rF` 全仓：源码 1 处，在 `frontend/e2e/apply-change-set.spec.ts`；另两处是
  playwright 的报告产物，不入库）

它走的是一条完整的链：空包 → 界面上起名、建线、建章 → **界面上真的建一张设定卡** →
照产品提议路径（`backend/e2e_fixture.py` 的 `create_change_set_fixture` →
`propose_description_change`）造一条针对它的变更集 → 界面上打开「变更清单」→ 点「应用」
→ 去磁盘上看。收尾是**三件分开的事**：

1. `history/index.sqlite3` 的 `version` 表里恰好一行 `source='before-apply'`；
2. `history/<version_id>.sqlite3` 这个**文件**真的在磁盘上（索引行和快照文件是
   `create_version` 里两次独立的写，只查账等于相信一条记账说自己有货）；
3. **打开那个快照，里面那张卡的描述还是改之前那一句**——这一句才是「存的是应用
   **之前**那个点」的唯一证据。

分层的守卫本来就有：组件层 `saves a before-apply point first, and lets the backend name it`
（`grep -rF` 全仓源码 1 处，在 `frontend/src/agent/ChangeListPanel.test.tsx`），后端
`test_history_endpoint_routes_before_apply_to_server_helper`（全仓源码 1 处，在
`backend/tests/test_history.py`）。中间那一段此前没有任何东西咬着，现在有了。

### 13.2 断的那两处：是什么、怎么修的、以后靠什么咬住

（这一节原名「为什么不改判为已完成：整链断在两处，都在 `backend/`」。两处此后都修在了
源头，性质跟着变：不再是「为什么不算完成」，而是「断的是什么、怎么修的、以后靠什么
咬住」。断裂的事实原样留着——它是这一节最值钱的部分。**本节及 §13.2.1 / §13.2.2 里的
行号一律绑定 `a78d9f1`，不是本账基线 `6f34204`（§8）**，两套别混着数；跨节引用请认测试
函数名。）

两处都是在真服务上（真 uvicorn + 真包 + 真 HTTP）打出来的，不是读代码推出来的。

**其一 · `backend/change_set.py` 的行序列化没走 camelCase（已修在源头，`79cfd24`）。**

范围先纠正一处：本节初稿只点了 `GET /change-sets` 和 `GET /change-sets/<id>/items`
两条，**真实是五条，一条不落全在违约**：

| 路由 | 生产它的出口 | 前端调用点 |
| --- | --- | --- |
| `GET /change-sets` | `list_change_sets`（自己 `SELECT *`，从不过 `_row`） | `listChangeSets`（`frontend/src/api/writes.ts:910`） |
| `GET /change-sets/{id}/items` | `_row` | `listChangeItems`（同文件 `:923`） |
| `GET /change-items/{id}` | `_row` | **没有**——故意留空，理由记在 `writes.ts:53` |
| `PATCH /change-items/{id}/payload` | `_row` | `setChangeItemPayload`（`:961`，回来过 `isChangeItemView`） |
| `PATCH /change-items/{id}/status` | `_row` | `setChangeItemStatus`（`:944`，回来过 `isChangeItemView`） |

**这个「五」是打出来的，不是数代码数出来的**：五条路由各发一次真 HTTP，看回来的键是
什么。修好之后五条全是 `200`、`snake=NONE`（调度侧在游离树 `$MV` detach 到 `79cfd24`
独立重打），`target` 里仍是 `['anchor', 'chapter_id']`、`base` 里仍是 `['text']`，
**顶层翻了、里层没被误伤**。至于「修之前五条真的一条不落全在违约」，证据是 §13.2.2 那
两个变异——把修补按出口撤回原状，`_row` 撤回红 4 条、`list_change_sets` 撤回红第 5 条，
红的那一句正是「响应体键集 ≠ 模型 properties 键集」。
那两条 PATCH 尤其要紧——**作者点「应用」走的就是 PATCH**，回来的响应体照样要过
`isChangeItemView`（`frontend/src/api/writes.ts:892`），里面有一个 snake 键就整条判掉。

机制没有变：那几条路由都是 `response_model=None`（模型只挂在 `responses={200: ...}`
里作文档），FastAPI 因此不序列化，`dict(row)` 的 snake_case 原样发出去。同一个包里
`POST /history` 是 camelCase 的，因为 `backend/history.py` 自己就按 camelCase 出——
**这套的惯例是「模块出 camelCase，模型只负责写进文档」，`change_set.py` 是那个例外。**
后果是面板永远显示「清单没读出来 / 变更清单列表的响应形状不对」，作者在真服务上
**一条提议也看不到**，「应用」这三个字压根不出现。

修法（`79cfd24`）：camel 化补在**两个出口**上，因为这个模块的出口本来就是两个互不相干的
——`_row` 供上表前四条，`list_change_sets` 供第五条、它自己 `SELECT *` 从不经过 `_row`。
**只 camel 顶层**：`target` / `payload` / `base` 在合同里是不透明对象，里面的
`chapter_id` 正是前端在用的，不能跟着翻。这两笔没有改动生成的合同——`npm run api:check`
说 `schema.ts` matches：**合同一直是对的，错的一直是货。**

前端这一侧没有可改的地方——这句判断保留：加一层 snake 兜底等于替违约打掩护，而
`schema.ts` 里的类型仍然会说谎。但**真正的正主不是那十几行修复，是守卫的洞**：这套里
一整排契约测试全绿，坏的产品照样发到了作者手上。那件事写在 §13.2.1。

**其二 · `backend/e2e_fixture.py` 缺 `backend.cards` 的注册 import（已修在源头，`a78d9f1`）。**
`load_work` 的各段靠 import 副作用注册；`backend/cards.py` 那句
`aggregate_assembler.register(_load_cards)` 没跑，`storage.py` 的
`_load_unowned_sections` 就赢下来，`concepts` / `relations` 恒为空列表。`backend/app.py`
顶上有 `from . import cards as _cards  # noqa: F401  (imported for registrations)`，
`e2e_fixture.py` 没有。于是 `proposal_base` 找不到那张卡，基线落成
`{"exists": false}`，提议一生下来就是死的，面板显示「目标已经找不到」。
`backend/tests/test_e2e_agent.py` 碰不到这个坑，因为它 `from backend.app import create_app`
顺手把 `cards` 带进来了——**这个洞只在「不经过 app 直接调 fixture」的进程里张开**。

本节初稿的末一句是「`backend/` 不归本单动，所以补在调用方 `frontend/e2e/lib/world.ts` 的
`PROPOSE_SCRIPT` 里」。**那句作废了**：调用方那条绕行连同它的注释一起删掉，那一行回到了
`backend/e2e_fixture.py` 自己头上（和 `app.py` 顶上一模一样的一句）。下游那句为什么非删
不可——它只把 e2e 这一条通路擦绿了，产品模块的洞原样留着：**任何别的「不经过 `app.py`
直接 import `e2e_fixture`」的进程照样踩**，而下一个踩到的人不会想到去 e2e 脚手架里找
原因。按「泄漏修源头，别在下游擦」，`world.ts` 里现在只留一段说明那一行去哪了。

#### 13.2.1 守卫为什么全瞎

> **它查的是合同，不是货。**

- `backend/tests/test_contract.py` 的 `test_write_responses_describe_contract_shapes`
  （`:162`；期望表 `:164-238`，逐条比对 `:261-278`）只读 `GET /openapi.json`（`:163`），
  拿 `schema["components"]["schemas"][model_name]["properties"]` 比键集。change-set
  那五行（`:167-179`）写的**本来就是 camelCase**，而且从头到尾全绿——它证明的是这套 API
  **承诺**了什么，不是它**发**了什么。
- 一处口径要说准，免得记成「这个文件从来不看响应体」：`test_top_level_shape_tracks_types_ts`
  （`:35-37`）和 `test_every_row_carries_every_field`（`:40-76`）确实打真 `GET /work`
  并逐行比键集。**「查货」这个动作这套里本来就有，只是全仓只有 `/work` 一条路由享受**；
  写侧所有路由、包括 change-set 这五条，此前只被「查合同」那一条覆盖着。所以问题不是
  「这套没有查货的测试」，是**有没有守卫在看货，得一条路由一条路由地问，不能按文件问**。
- `backend/tests/test_change_set.py` 的 `test_change_set_routes_have_minimal_shapes`
  （`:218-228`）确实打真 HTTP，五条也全打到了，但只断言了 `["id"]`（`:224` / `:225`）
  和 `["status"]`（`:228`）——**恰好是两套命名里拼法完全相同的那两个字段**。

所以「合同是 camelCase、货是 snake_case」这个组合，可以在**一整套绿灯下**发到作者手上。
这是本账反复写的那条的又一例：**守卫存在 ≠ 守卫守得住。**

#### 13.2.2 现在靠什么咬住

`backend/tests/test_response_shapes.py`（`79cfd24` 新建，五条参数化）——五条路由各打一次
真 HTTP，把**响应体的键集**和 **`/openapi.json` 里那条路由指名的那个模型的 `properties`
键集**比等号。期望的键名一个都没手抄，是运行时从文档里读出来的，所以模型加一个字段而
模块没跟上，守卫自己会红，不指望谁记得来改清单。打之前先造一条真条目：**空数组会让下面
每一句断言静默通过**（`test_contract.py:41-44` 的 docstring 早写过这个坑），所以有一句
`assert rows, f"{method} {path} returned nothing to inspect"` 挡在前面。

`backend/tests/test_e2e_fixture.py`（`a78d9f1` 新建）——干净子进程里只 import
`backend.e2e_fixture`，并在 `sys.meta_path` 头上插一个见到 `backend.app` 就抛的 finder，
把「没 import app」从但愿变成做不到。必须换进程：`sys.modules` 是整个 pytest 进程共享的，
这套里十几个模块都 import `backend.app`，同进程里的断言无论 `e2e_fixture.py` 写成什么样
都是绿的。

变异复核由调度侧在游离树 `$MV` 独立重打（detach 到 `79cfd24` / `a78d9f1`，`git status`
干净）：

| 变异 | 结果 |
| --- | --- |
| `_row` 去掉 `_camel_keys` | **4 红**：`list-items` / `read-item` / `edit-payload` / `set-status` |
| `list_change_sets` 回到 `[dict(row) …]` | **1 红**：`list-sets`，**且只有它** |
| 在 `ChangeItemView` 上加一个模块不吐的字段 | **4 红**（`list-sets` 正确保持绿——它是另一个模型） |
| 让 `list-sets` 真回空数组 | **红**：`returned nothing to inspect` |

第二行是这两笔里最值钱的地方：`list_change_sets` 那个出口**此前完全没有任何守卫**，现在
它有且只有一条属于自己的。四加一等于五，**每条路由都由真正生产它的那个出口守着**，没有
重叠也没有漏。第三行说明「以后模型加字段守卫自己红」这个口径是兑现了的。

| 变异 | 结果 |
| --- | --- |
| 删掉 `e2e_fixture.py` 那句 import，单独跑这条守卫 | **1 failed** |
| 同一个变异，全套一起跑（十几个模块都 import `backend.app`） | **1 failed, 304 passed** |

第二行才是要点：**全套一起跑还是红的**，`sys.modules` 污染没能把它变绿。

修好之后的后端基线：`299 passed` → **`305 passed`**，全绿。

### 13.3 判据实测（游离树 detach 到 `6da47e9`，`backend/` 变异打完即还原、未提交）

把「其一」按同样的惯例补上（`_row` / `list_change_sets` 出 camelCase，11 行），
整链就通了，用例转绿。在那个状态下逐条打：

| 判据 | 变异 | 实测 |
| --- | --- | --- |
| 1 | `return before_apply(pkg)` → `create_version(pkg, label="x", source="manual")` | **红**，`索引里没有恰好一行 before-apply` |
| 2 | 删掉「应用」之前那次 `POST /history` | **红**，同上那一行 |
| 3 | `{source:"before-apply"}` → `{source:"before-restore"}` | **红**，同上那一行 |
| 4 | `before_apply` 只写索引、不落快照（拿掉 `VACUUM INTO`） | **红**，`history/<id>.sqlite3 不在磁盘上`——索引那一行还在、断言二照样过，是**文件**那一句红的 |
| 5 | **正主 · 顺序**：把打点挪到「变更已经写进 `work.sqlite3` 之后」 | **红**，`expect(inSnapshot?.description).toBe(before)`：快照里是新描述。断言一、二、三**全过**，只有这一句说了真话 |
| 6 | 反向 · 等价改写（前端提常量 + 反转早退；后端快照路径先落局部变量） | **4 passed 全绿**，`PW-EXIT=0` |

判据 5 是 §三.1 点名的那一条：「存了一个点」和「存的是应用之前那个点」是两件事，
只咬「多了一行 `before-apply`」的用例在这个变异下是**绿的**。

### 13.4 分支上的实测数字（两个时间点，别混着读）

**A · 写下本节时（`backend/` 那两处都还在）：**

- `npm run e2e`：**3 passed / 1 failed，`PW-EXIT=1`**，`skipped` 0 处。红的就是这条新用例，
  停在「界面上找不到『应用』这个按钮」——**红在产品上，红的位置就是要修的位置**。
  游离树上把 `change_set.py` 补好之后是 **4 passed / `PW-EXIT=0`**。
- `npm run verify`：**exit 1，卡在 `api:check`**（`src/api/schema.ts is out of date`）。
  这一条与本单无关：be 未提交的 `backend/app.py` 新加了 `POST /packages/import`，
  而 `schema.ts` 归 be 管、本单不许手改也不许跑 `api:generate`。
  证据：同样这批前端文件放到后端干净的 `6da47e9` 游离树上，
  `npm run verify` **exit 0 / 50 files / 1219 passed**；分支上单跑其余三段
  （`typecheck` + `test:run` + `build`）也是 **exit 0 / 50 files / 1219 passed**。
  这一单不新增 vitest 用例，1219 与基线持平是预期的。

**B · 两处都修好之后（`a78d9f1`）：**

- `npm run e2e`：**4 passed / `PW-EXIT=0`**，`skipped` 0 处——这条新用例在分支上转绿了。
  跑之前后按 §e2e 纪律核过真设置文件 `~/.config/navelstar/settings.json` 的指纹（md5 /
  mtime / size 三项全等），`NAVELSTAR_CONFIG_HOME` 指的是临时目录。
- `npm run verify`：**exit 0 / `schema.ts matches` / 50 files / 1219 passed / build 1.48s**。
  A 里那条 `api:check` 红是 be 当时未提交的 `POST /packages/import` 造成的，那一笔此后
  已进分支，红因随之消失；**不是本节这两笔修掉的**。
- 后端 `pytest`：**305 passed**（修前 `299 passed`）。
- 口径：以上两条前端数字由 fe 在游离树上按 `a78d9f1` 的树内容跑（`git status` 干净），
  为的是把结果和共享工作树里 be 未提交的改动隔开；§13.2.2 的变异数字由调度侧在另一棵
  游离树 `$MV` 独立重打。

**别过度宣称**：这一单当初交的是「一条能咬住整链的浏览器用例，并且逐条证明了它咬得住」；
「应用之前真的打了一个可以回去的点」这句话，在 `backend/` 那两处修好、用例在分支上转绿
之后（B）才成立，现在成立了。**但丙 #5 的改判没有由 fe 自己动**——档位和 §5.1 的丙类
数字仍按原样留着，等调度/作者点头再翻。

## 14. 丙 #4 与丙 #11 的改判（调度侧实测，2026-09-08）

清点这两条是因为 §5.1 的丙类只剩五条，而其中两条的「为什么做不了」写得不成立。
**两条都不需要作者点头，也都不需要新基础设施**——这正是当初把它们放进丙类的理由。

### 14.1 丙 #4「跨层工具读取与前端上下文一致」→ **已完成**

原账说「两侧各自有测试，但没有同一 fixture 的跨层响应逐项一致性守卫；需要跨层
fixture/集成框架」。**两句都已经不成立**：

- **同一份 fixture，两侧都读、都逐条断言。** `contracts/context-list-golden.json`
  （11 条用例）：后端 `backend/tests/test_context_list.py:17` 读它，`:24`
  `test_context_list_matches_every_golden_case` 逐条 `actual == case["expect"]`；
  前端 `frontend/src/contextList.golden.test.ts:7` 读同一个文件，`:43` 逐条
  `toEqual(one.expect)`。
- **「工具读取」那一侧也钉住了，而且钉的是真正的接缝。** 读工具不是直接把
  `build_context_list` 的结果发出去，中间隔着 `agent_tools.py:578`
  `_tool_context_list_shape`——它把 entry 的 id 换成「某个已注册读工具真能吃下的那个
  id」，吃不下的（纲目 owner）直接把 id 摘掉。这一层才是跨层合同的要害，而
  `test_context_list.py:53` `test_context_list_tool_ids_are_consumable_by_read_tools`
  正是对着它写的：把 11 条用例全走一遍 `read_context_list`，**对每一个还带 id 的
  entry 真的去调对应的读工具**并断言 `found is True`，不带 id 的那一支断言
  `"id" not in entry`，最后再用 `checked == 118` 把条数钉死，防止守卫悄悄缩水。

**守卫存在 ≠ 守卫咬人，所以变异过了。** 在游离树 `bev3`（detach 到 `9e6e6ce`）上，
基线 `backend/tests/test_context_list.py` **7 passed**；改 `_tool_context_list_shape`：

| 变异 | 改法 | 结果 |
| --- | --- | --- |
| c1 | 纲目 entry 的 id 不再摘掉 | **2 failed**（`..._ids_are_consumable_by_read_tools` + `test_outline_entries_...`） |
| c2 | 可读 entry 的 id 不换成工具能吃的那个 | **1 failed**（`..._ids_are_consumable_by_read_tools`） |

两支各自都咬。（原本还排了一个 c3「整个 reshape 变成恒等函数」，锚点文本与源码里
既有的一行重合，脚本自己的锚点检查把它挡下来了、没有写进文件——所以那一次的
「7 passed」是**没变异的基线**，不是「变异没红」。c1、c2 已经把两支都覆盖，c3 冗余，
撤掉。）

### 14.2 丙 #11「`read_setting_card` 与 `proposal_base` 的 `card.kind` 跨工具合同」→ **改归甲类，可直接派工**

先说实测的合同现状（种子包 `巡夜录.navelstar`，逐张卡跑一遍
`read_setting_card` → 把它报的 `kind` 原样当 `target.kind` 交给 `proposal_base`）：

- `k1`/`k2`/`k3`/`k4`/`k5` → `read.kind = "concept"` → `proposal_base` 收下，
  `base["kind"]` 原样回 `"concept"`；
- `rel1`/`rel2` → `read.kind = "relation"` → 同样一致；
- 计划节点 `n1`–`n8` → `read_setting_card` 回的是 **`found: false`**、
  `message: "查不到：设定卡「n1」"` 外加一份 `candidates`，**整份返回里根本没有
  `kind` 这个键**。所以模型在这里拿不到任何 kind 可以回传，
  `proposal_base` 抛的那句「这个 id 是计划节点，不能作为设定卡描述目标」是**正确
  行为，不是合同破裂**。

（这一条写下来是因为我自己第一版探针差点把它读反：探针用 `r.get("kind")` 取值，
键不存在时得到 `None`，打印出来像是「读工具报了个 proposal_base 不认的 kind」。
把 `found` 一并打出来才看清那是「读不到」的形状。同 `probe-fallback-masks-a-broken-probe`
那一族：**指向正确的结论也可能是瘸腿得出来的**。）

**所以合同今天是成立的，缺的只是钉住它的那颗钉子。** 现有最近的两条都只钉了一半：
`backend/tests/test_change_set.py:353` 钉的是**不一致时报错**；
`backend/tests/test_agent_tools.py:219` 钉的是候选表的 kind 词表是
`{"concept","relation"}`——都没有把「读工具交给模型的那个 kind，提议工具必须原样
收下」连起来断言。全仓没有任何测试把 `read_setting_card` 的 `kind` 喂回
`proposal_base` / `propose_description_change`。

这件事**不需要作者裁决，也不需要跨层框架**，就是一条普通后端测试，因此从丙类移到
甲类，派工单 65-BE。当初归丙是记账口径错了，不是条件变了。

### 14.3 改判后的丙类

原五条 → **剩三条**：#1（固定 10 条真实模型回归剧本留档，要真模型/真 key/作者亲跑）、
#7 的后半截（还原后 writeQueue 的真实服务集成链）、以及 #10（`now_time_id` 读/提议列
一致性）——#10 已由作者 2026-09-08 裁决「必须写明改哪一刻，可以有 `now` 这类语法糖」，
正在以 65 之前的 64-BE 落地，落地并复核后即从丙类销账。
