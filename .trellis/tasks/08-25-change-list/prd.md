# 变更清单：agent 提议，作者逐项确认

父任务：[`08-25-the-agent-proposes`](../08-25-the-agent-proposes/prd.md)
共享合同：父 [`design.md`](../08-25-the-agent-proposes/design.md) 第 4 节

## Goal

agent 的写工具**不写，只暂存**。一轮对话产出一份变更清单，作者预览、挑拣、可手改、可要下一版，确认之后才落到作品上。

## Requirements

- **只暂存**：写工具的唯一副作用是往变更集 append 一条，永不触碰 `work.sqlite3`。
- **逐项采纳**：提 8 条可以只要 6 条；没采纳的仍在清单里，不消失。
- **可手动修改**：文本类条目就地编辑后采纳；结构类条目可改它的几个字段。改过的标出「作者已改」。
- **可评价并重新生成**：对同一处再要一版，两版逐次对照（同一套 `diffChars`），只有被选中的那版生效。
- **预览按类型分开**：
  - 文本类（正文、卡片描述、节点标题 / 正文）→ **复用 `VersionDiff.tsx` + `diff.ts`** 的字符级 diff。
  - 结构类（建 / 删 / 移时间点、改存在区间、连关系、建 / 删 / 移计划节点）→ 一句话描述 + 跳到目标的链接。
  - **不做结构类的假树预览。**
- **采纳时重新确认目标**（`08-14` PRD:270，本轮**扩大到结构类**）：原文已变 / 目标不止一处 / 目标已找不到，必须明确告诉作者，**不得覆盖后来的正文，也不得静默改掉作者后来改过的结构**。
- **走同一条写入路径**：采纳调 `session.*` 变更函数 → wtw 的 `writeQueue` → 既有端点。**不另开批量应用端点。**
- 清单存进作品包（`collab.sqlite3`），重开后仍在。

## Acceptance Criteria

- [x] 一轮对话提出 N 条改动，**一条都没落到作品上**，直到作者逐条确认。 （2026-09-13 核过勾上，引的是后端那一层：`backend/tests/test_change_set.py::test_proposal_tools_only_append_and_use_required_wording`——正文与卡片描述各提一条之后 `assert after_work == before_work` 与 `assert after_revision == before_revision`，只多了清单里那两条。在 `73b009a` 的游离树里让 `propose_text_change` 顺手改一下作品 → 这条红。）
- [x] 提 8 条只采纳 6 条：另外 2 条不生效、仍可回看。 （2026-09-13 核过勾上：`frontend/src/agent/ChangeListPanel.test.tsx`::「adopting the first step writes only the first step」——两条里只点第一条，`expect(seen.applied).toEqual([{ to: "chapter", chapterId: "c1", text: "开头丁戊己结尾。" }])`、`expect(JSON.stringify(seen.applied)).not.toContain("庚辛壬")`；没点的那一条仍在：同文件「keeps every decision at the same grain it had before」，两条各自的「应用」「放弃」和理由都还在。后端 `test_change_set.py::test_change_items_route_lists_all_statuses_across_threads` 把 `pending` 的与已处理的一并列得出来。这个文件由「改一改」那条变异证过会红。）
- [x] 文本类条目就地编辑后采纳，进作品的是**编辑后**的文字。 （2026-09-13 核过勾上，守卫是这一次补的：原有的「edits the item in place instead of minting another variant」只问到改完之后屏幕上是新的那一句，停在采纳之前。补 `ChangeListPanel.test.tsx`::「改过再应用：写进作品的是改过的那一句，不是 agent 原样提的那一句」，`expect(seen.applied).toEqual([{ to: "chapter", chapterId: "c1", text: "开头庚辛壬结尾。" }])`。变异：「存下改动」存的还是 agent 那句 → 这条和原有那条红。）
- [x] 文本类预览是字符级 diff，用的是 `diff.ts`（与设定卡版本对照同一套）。 （2026-09-13 核过勾上：`ChangeListPanel.test.tsx` 的 `describe("面板 · 着色复用现成那一套")`::「和版本对照长成同一个样子——两边的「加了」「删了」类名相等」，`expect(panelAdded.className).toBe(diffAdded.className)` 与 `expect(panelRemoved.className).toBe(diffRemoved.className)`。）
- [ ] 结构类预览是一句话 + 跳转链接，**没有任何形式的假树**。
- [x] 「再要一版」：两版能逐次对照，只有被选中的生效。 （2026-09-13 核过勾上：`ChangeListPanel.test.tsx`::「blows the preview out when the sibling variant gets adopted instead」——同一处两版都在清单上、各有各的「这一段可以照原样替换」预览，采纳第二版之后第一版 `findByText("已被同组另一条顶掉")`；后端 `test_change_set.py::test_adopting_variant_supersedes_only_pending_variants`，采纳第二版之后第三版 `assert third_stored["status"] == "superseded"`、被拒的那一版仍是 `rejected`。）
- [x] **正文类重新确认**：提议后作者自己改了那段原文，再采纳 → 明确告知「原文已变」，作者写的字**没被覆盖**；三条路（仍然应用 / 放弃 / 让 agent 按新原文重出）都可用。 （2026-09-13 核过勾上：`ChangeListPanel.test.tsx` 的 `describe("面板 · 已变的那一档留着三条出路")`——「offers all three ways out, not just apply-or-lose-it」，作者改过锚点那一段之后 `findByText("原文已变")`，「仍然应用」「放弃」「让 agent 按新原文重出」三颗都在；「asks again by talking, and carries the new wording along」，走重出那条路 `expect(seen.applied).toHaveLength(0)`、带上的是现在那一段。）
- [x] **锚定原文在正文里找到 0 处** → 「目标已经找不到」，**不自动找相近的**。 （2026-09-13 核过勾上：`ChangeListPanel.test.tsx`::「hands back the proposed wording when the target is gone」，锚点整段删掉之后 `findByText("目标已经找不到")`，提议那句照给（`getByText("换成这一句")`），面板不替作者指一个落点。）
- [x] **找到 >1 处** → 列出各处位置让作者选，**不猜**。 （2026-09-13 核过勾上，「选」这一半的守卫是这一次补的：`ChangeListPanel.test.tsx`::「lists every hit with its own context when the anchor is not unique」`expect(await screen.findByText("目标不止一处"))`、`expect(screen.getAllByText("锚点在这里")).toHaveLength(2)`——只问到列出来；补同文件「点第二处的「就用这一处」：换掉的是第二处，第一处原样」，点第二颗「就用这一处」之后 `expect(seen.applied).toEqual([{ to: "chapter", chapterId: "c1", text: "第一段有锚点在这里，收尾。\n第二段又有换成这一句，也收尾。" }])`。变异：作者点哪一处都落在第一处 → 只红这一条。）
- [x] **结构类重新确认**：提议后作者自己改了那个节点 / 卡 / 时间点，再采纳 → 明确告知变的是哪一项，**没有静默覆盖**。 （2026-09-13 核过勾上：`ChangeListPanel.test.tsx` 的 `describe("面板 · 结构族摆出来的样子")`::「已经变过：让 agent 重出的那句话摆的是这几行字段现在的样子」，时刻标题在提议之后被改过 → `findByText("已经变过 · 标题")`（点名变的是「标题」），重出那句话里是现在的标题。）
- [x] 目标已被删除时采纳 → 「目标已经找不到」，不崩。 （2026-09-13 核过勾上：`ChangeListPanel.test.tsx`::「目标已经找不到：只摆「本来想改成什么样」，没有「前」那一侧、也没有「应用」」，那条时刻已经不在 → `findByText("目标已经找不到")`、`expect(screen.queryByRole("button", { name: "应用" })).toBeNull()`、「放弃」还在。）
- [x] 采纳后刷新页面，改动还在。 （2026-09-13 核过勾上，浏览器那一层：`frontend/e2e/apply-change-set.spec.ts`::「在浏览器里点「应用」，磁盘上多出的那个点存的是应用之前的样子」——点完「应用」直接读磁盘上的 `work.sqlite3`，`expect(applied.concepts.find((one) => one.id === card.id)?.description).toBe(after)`。在游离树里让采纳写进去的不是提议那一句 → 红在这一行（Received 少了第一个字）。）
- [x] 采纳失败（后端不可达）：走的是四片共用的错误横条，说得出**是哪一条**没存进去。 （2026-09-13 核过勾上，守卫是这一次补的：`ChangeListPanel.test.tsx` 那几条把保存状态桩掉了，走不到真的横条。补 `frontend/src/variants/VariantAWrite.test.tsx`::「采纳时那一笔写不进去：四片共用的那条横条点得出是哪张卡，这一条仍然等着」——整页上采纳一条卡片提议、卡片那一笔回 503，`const banner = await screen.findByRole("alert")`、`expect(banner.textContent).toContain(k3.title)`，清单上没有「已采纳」、「应用」还在。变异：横条的主语换成笼统的「一张卡」→ 只红这一条。）
- [x] 关掉浏览器重开，未采纳的清单还在。 （2026-09-13 核过勾上，引的是后端那一层：`backend/tests/test_change_set.py::test_change_items_route_lists_all_statuses_across_threads`——条目写进包之后另起一个 `create_app(seeded)`，`GET /change-items?status=pending` 回的正是那两条 `pending`，不带参数回全部（`assert {item["id"] for item in client.get("/change-items").json()} == set(items)`）。清单存在包里，浏览器关掉与否不牵涉它。这个文件由第一格那条变异证过会红。）
- [x] `npm run verify` / `backend/` 四步全绿。 （2026-09-13 在 `73b009a` 上真跑：前端导出树原样 `npm run verify` → 全过，vitest 89 个文件 / 2476 条；后端同一份导出树 `ruff check backend`（All checks passed）、`mypy backend`（67 个源文件无问题）、`python3 -m pytest backend/tests`（643 passed），HOME / 配置目录 / 作品目录都隔离在临时目录。「四步」在 `.trellis/spec/backend` 里我只找到这三条命令，照三条跑。）

## Out of Scope

- **结构类提议（批 3）延后到作者 review 之后**（2026-08-25 拍板）——本轮交到「对话 + 文本类提议 + 逐项采纳」为止。**延后不是取消**：需求、数据模型与重新确认规则都已在父 design 第 4 节写全，结构类落地时直接用。
- **自动应用**：本轮不留这个入口，一个开关都不留。
- 结构类的假树 / 沙盘预览。
- 跨库事务（内容写入与条目状态写入分两次；重复采纳会撞上「原文已变」，退化成安全追问——见父 design 4.4）。
