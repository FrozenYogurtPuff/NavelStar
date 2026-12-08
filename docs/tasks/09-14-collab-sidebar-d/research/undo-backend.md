# 已采纳提议的撤回：后端调研

基线：当前工作树 HEAD `d73f981`。本次只读；没有访问 8000，没有改代码/测试。

## 1. 今天采纳的完整链路

1. 前端先拿变更集和条目：`frontend/src/api/writes.ts:1585-1598` 调 `GET /change-sets?threadId=...` 与 `GET /change-sets/{setId}/items`。按条目判断 `ChangeListPanel` 的 verdict；入口和动作类型在 `frontend/src/agent/ChangeListPanel.tsx:1163-1200`、`489-496`。
2. 真正写作品不是 change-set 状态接口做的。面板调用 `applyToWork`，按 proposal kind 分到章节文本、卡片字段、时间轴/计划等写入；transport wrappers 在 `frontend/src/api/writes.ts:17-47`，各写入函数从约 `:100` 起。写成功后才 PATCH 条目状态；前端明确把「写落地」作为 adopted 的凭据，`frontend/src/agent/ChangeListPanel.tsx:105-119`。
3. 状态 PATCH 是 `setChangeItemStatus`：`frontend/src/api/writes.ts:1640-1667`，请求 `PATCH /change-items/{id}/status`，body 只有状态。后端路由在 `backend/app.py:955-985` 附近注册，落库实现是 `backend/change_set.py:292-314`。
4. 后端 `update_status` 今天实际上几乎不做业务校验：验证状态属于闭集，然后直接 `UPDATE change_item`；若新状态是 adopted，再把同一 `variant_group` 中除自己外、仍未收口的条目改成 superseded，`backend/change_set.py:292-309`。因此“采纳成功”是前端跨多个请求串出来的，并非作品库与协作库事务。
5. change-set/条目在独立协作 SQLite 中：表结构在 `backend/change_set.py:49-77`；条目 payload、target、base、variant_group/index 都存 JSON/列中。proposal 产生时的 base 由 `proposal_base` 捕获，`backend/change_set.py:339-380`，原则是采纳时不重新猜 proposal 时的目标。
6. 文本类实际写整章文本；`backend/change_set.py:342-347` 的 base 保存章节原文。卡片描述/存在区间等通过 cards/manuscript 相关写入；计划节点/时间轴由 plan/timeline 写入模块负责。具体路由的统一分发在 `backend/app.py:900-945` 的写路由区，底层各模块都 bump revision（例如 `backend/cards.py:106-148`、`backend/plan.py:74-188`、`backend/manuscript.py:34-67`）。
7. `stale` 是前端 assess 得出的“当前作品不再等于 base/目标不可用”的结果，状态闭集虽允许它，后端 `update_status` 本身不依据当前作品重新判定；现有 `ChangeStatus` 只有 `pending/adopted/rejected/superseded/stale`，`backend/change_set.py:18-46`。`stale` 不等于作者主动拒绝。
8. 同组替代：采纳一个 variant 后，后端在同一事务内把其他未 adopted/rejected 的同组项变为 superseded，`backend/change_set.py:301-309`。已经 adopted 的同组项不会被这条 SQL 改回去。
9. “连同依赖一起采纳”是前端按顺序逐条走同一 adopt 通路，不是后端一次性状态：面板类型/注释在 `frontend/src/agent/ChangeListPanel.tsx:487-496`，测试标题及行为在 `frontend/src/agent/ChangeListPanel.test.tsx:724-746`、约 `:766`。中途一条失败就停止，已经落地的前项保持 adopted，未走到的仍 pending。

## 2. 撤回最少需要什么

我倾向于新增**专用 undo endpoint**，而不是把现有 `PATCH status` 扩成 `status=withdrawn`：

- 新状态 `withdrawn`/`reverted`（我更倾向产品词“已撤回”，代码值 `reverted`），加入 `ChangeStatus`、SQLite 两张表 CHECK、DTO Literal、前端生成 schema。现有迁移方式会重建两张表以更新 CHECK，`backend/change_set.py:18-18,49-123`。
- 新表记录“采纳时实际写入的版本/反向所需原值”，不能只依赖当前条目的 `base`：每条 adopted item 增加 `adopted_revision`/`adopted_at`/`applied_json`（或独立 change_application 表），并保存可逆操作的精确旧值。仅靠 proposal base 不够，因为 base 是“提议时”而不是“采纳前”快照，`backend/change_set.py:339-347`。
- 新 `POST /change-items/{id}/revert`（或 `POST /change-items/{id}/undo`）应在后端同一事务中：确认 item 是 adopted；确认目标当前仍等于该 item 当时写入的 after/applied 状态；确认依赖/同组规则；反向写 work；bump revision；标记 reverted；必要时让依赖它的已采纳项变为不可撤回/不自动反向。现有 status PATCH 不能承担这些跨数据库、跨模块校验。
- 该 endpoint 应返回更新后的 `ChangeItemView` 或专门 `UndoResult`（例如 `{item, reversible, reason, revision}`）。新增路由必须在 `backend/tests/test_contract.py:170-184` 的闭集合同步登记；新增 DTO 必须同步 `frontend/src/api/schema.ts`，然后执行 `api:generate`。前端 wrapper 也要更新 `frontend/src/api/writes.ts`。
- “连同依赖一起采纳”意味着撤回应默认要求依赖逆序撤回，或明确返回“无法撤回：后续依赖已采纳/当前目标已改变”；不能只撤父项而留下依赖项对同一目标的 after 状态。

## 3. “已经修改，无法撤回”的判定

### 现有数据能直接判断的

- **目标消失**：文本所属 chapter、卡片、计划节点或时间点已被删除，可由当前 work 查不到；proposal base 已有 `exists`，不同 kind 的判断在 `backend/change_set.py:342-380`。但“删了又用同 id 重建”不能只看 id，必须比较实体身份/创建代次或版本。
- **当前值不再等于采纳后的 after**：文本比较当前章节文本；卡片字段比较当前字段/快照；节点/时间点比较当前父级、顺序、字段。若不等，说明作者或别的提议已改过，应拒绝 undo，而不是覆盖最新编辑。
- **同 variant group 的其他 item 已 adopted**：现有 `variant_group`、status 列可查；同组替代逻辑见 `backend/change_set.py:301-309`。不过现有代码允许多个同组 item 先后 adopted，不能假设永远只有一个。
- **依赖条目已 adopted**：现有表只明确 `variant_group`，从当前已读 schema/表结构 `backend/change_set.py:60-73` 看不到通用 dependency 列；若依赖只藏在 payload，后端不能可靠地做通用逆序判定。

### 采纳时必须新增记录的

- 采纳前精确旧值与采纳后精确新值，以及目标的身份/定位（chapter id + 原文指纹、card id + field + time point、node id + parent/after/position 等）。否则不能区分“采纳前 base”与“真正写入前”的当前值，也不能安全反向写。
- 采纳产生的 work revision，以及每个 item 的 application id/时间；用于确认当前仍是该次应用或其后没有别的写入。全局 `work.revision` 只有单调数，不能单独证明是哪一处没变；revision bump 的例子见 `backend/cards.py:106-108`。
- 若一个采纳动作含多条依赖，记录同一 application/batch id、顺序和每条的 before/after；撤回必须逆序且整体原子化。
- 若需要判断“作者后来手改”与“另一提议改”，当前 work 只提供结果，不提供写入来源；应记录 application provenance，或统一按“当前不等于 after 即不可撤回”，产品上不区分来源。

## 4. 与全局历史、守卫、协作记录的关系

- 撤回是写入，不能被当成只改协作 SQLite 的状态操作。它应走和普通正文写入相同的 package generation 与 history guard。全局写路由依赖顺序在 `backend/app.py:462-510`；`history_write_guard` 会在写入前制造 session snapshot，且 package generation 保护旧前端页签。
- 应在实际 work 反向写入前创建“撤回前”历史版本（可复用 `before_apply` 的语义，`backend/history.py:430-455`）。快照必须 SQLite-aware `VACUUM INTO`，不能复制主 db；实现和理由在 `backend/history.py:151-164`。
- 成功撤回 bump work revision，并在同一写请求内更新 change item application/status；若跨 work DB 与 collab DB 无法单事务，至少采用“先历史快照，再严格校验，再 work 写入，再状态更新”的补偿策略，失败不能把 item 误标 withdrawn。现有采纳已经是前端分开的跨库链路，撤回不应复制它的乐观漏洞。
- 失败的撤回不应创建空/无效历史版本；因此最好把可撤回性校验放在历史 guard 之前，或让 guard 的 snapshot 创建能在业务校验失败时不留下可见版本。这里与当前“守卫先于路由”的既有顺序有冲突，需设计确认。
- 协作 SQLite 不进全局 work 快照：`backend/history.py:1-6` 说明 history index 在快照外，`backend/storage.py:259-265` 说明只恢复可恢复的 work/derived 内容。撤回后的协作 status/application 记录应继续独立保存，不随 restore 回滚；否则同一条会出现 work 已恢复但协作状态倒退的矛盾。
- 全局 restore 后，旧 adopted item 的 application provenance 可能不再对应当前 work。撤回必须重新检查当前 after/identity；最安全是统一回答“无法撤回：作品已被还原或已修改”，不能盲目把旧 before 写回。

## 5. 结构类与文本类的差异

- **文本**：通常是整章文本 before/after 比较；只要当前文本等于当时 after，可以把整章恢复为 before。但若同章中作者后来只改了别的段，整章字符串也会不等，现有粒度不足以安全合并；倾向直接判不可撤回，除非把应用记录细化到段/范围并做三方合并。
- **卡片字段/快照**：要记录具体 kind、id、field、time point，以及快照是否存在。卡片可在不同 time point 有版本；当前投影由 `backend/projection.py:76-90` 按时间点选最新可用快照，撤回不能只覆盖当前描述而忽略作者后来新增的快照。删除不存在的卡片/快照还要防止重建错误对象。
- **计划节点/时间轴**：移动不只是字段值，还涉及 sibling 顺序、parent/line 约束；应记录原 parent、原 after_id/position 与采纳后的值，逆操作必须验证同一 sibling group。删除/新增还涉及级联 text refs/children，必须记录完整级联集合，不能凭 id 猜恢复。当前 proposal base 对 move 的 sibling 计算见 `backend/change_set.py:365-373`；计划删除会返回级联 ids，例 `backend/plan.py:216-217`。
- **结构 proposal 的 payload id 由后端在 proposal 时生成并保持不变**（项目架构记忆 #628）；撤回可用该 id 定位，但仍需验证对象未被删除/重建以及当前结构未漂移。

## 6. 建议动到的测试与方案

### 我倾向的实现方案

采用 `change_application`（或每 item 一份 application JSON）+ 专用 `POST /change-items/{id}/undo`：后端在一个受守卫保护的写事务中保存 before/after、验证 adopted/current-after、写反向变更、bump revision、标记 `reverted`；多 item 采纳用 batch id 串起来，撤回按依赖逆序，任何漂移都明确返回不可撤回而不覆盖作者新内容。状态只允许 `pending → adopted → reverted`；rejected/superseded/stale 不可撤回。历史保留撤回前快照，collab 记录不进快照。

### 后端测试

- `backend/tests/test_change_set.py:18-123,292-522`：状态闭集、SQLite CHECK 迁移、采纳后的 superseded。新增状态迁移、合法/非法状态流转、adopted 才能 undo、重复 undo 幂等/拒绝、同组和依赖策略。
- `backend/tests/test_agent.py:262-309`：现有真实 proposal→PATCH adopted 链。扩成真实 apply→undo，断言章节/卡片/节点实际恢复、状态只在写成功后变 reverted。
- `backend/tests/test_response_shapes.py:29-35` 与 `backend/tests/test_contract.py:170-184`：新 endpoint/DTO/响应字段闭集；不能只让类型通过，必须登记合同。
- 各写入模块的测试：文本/卡片用 `backend/tests/test_cards.py`、`test_manuscript.py`（若存在对应用例）；计划/时间轴用 `test_plan.py`、`test_timeline_writes.py`。新增“作者后来改一字/结构漂移/目标删除/重建”的负例。
- `backend/tests/test_history.py:151-202,351-?`：撤回前产生正确 `before-apply`/撤回标签快照；失败校验不留快照；快照用 WAL 情况能读到提交内容。
- `backend/tests/test_package_management.py:266-276`：旧 generation 的 undo 返回 409、不改 work；当前 generation 成功。
- `backend/tests/test_agent_tools.py`：如果撤回状态/应用记录改变工具读取或状态投影，确认 tool 不能把 reverted 当 pending/adopted；否则不应为后端纯 endpoint 强行改工具测试。
- 若新状态让前端契约变化，还应同步前端 `frontend/src/api/schema.ts` 生成并更新 `frontend/src/agent/ChangeListPanel.test.tsx` 的 settled 状态、awaiting 计数与按钮可见性；但本单不改前端。

### 仍拿不准、必须在设计阶段裁决

1. 产品词/枚举用 `reverted`（已撤回）还是 `withdrawn`；“撤回”是否进入历史筛选的 settled 集合。
2. undo 的原子边界：单 item、整次连带采纳、还是允许作者逐条逆序；依赖关系现在是否存在于 payload，是否要先建立显式 dependency 表。
3. 文本是否允许“同章别段没改”的局部撤回，还是整章任何漂移都不可撤回；这决定 application before/after 粒度。
4. 卡片时间点语义：撤回的是当前投影、proposal 指定的历史快照，还是删除采纳时新建的那一版快照。
5. 删除/新增结构对象是否需要可逆 tombstone/完整级联快照，还是一律在目标不存在时显示“已经修改，无法撤回”。
6. history guard 在业务可撤回性校验前创建快照的现有顺序是否允许调整；否则失败 undo 会产生无意义历史版本。
7. 全局 restore 后原 adopted application 如何标记：动态判不可撤回，还是 restore 时批量失效；后者会触碰 history/协作跨库一致性。
8. 是否要求后端区分“作者手改”与“另一条提议改过”；现有数据不足，若不要求，统一以当前不等于 after 判不可撤回最安全。
9. 新 endpoint 是直接返回 409 + reason，还是 200 返回 `{reversible:false, reason}`；我倾向 409 表示当前状态冲突，reason 使用稳定错误码并给作者文案。
10. undo 是否要为每次实际 work 写入单独历史版本，还是与采纳共用一条可追溯 application 记录；我倾向每次撤回都是一次 `before-apply` 类版本，便于作者恢复。
