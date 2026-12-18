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

> 合同在 design §6.1。一步一个提交，每一步都能单独回退；一步没过门槛，不开下一步。代码位置以 `231e430` 为准。

### 每一步的门槛（照抄可跑）

```bash
T=<T5 工作树绝对路径>
PY=/Users/froyo/.local/share/mise/installs/python/3.11.15/bin
ISO=$(mktemp -d /tmp/t5-iso.XXXXXX); mkdir -p $ISO/home $ISO/config $ISO/works $ISO/xdg
cd $T && $PY/ruff check backend
cd $T && $PY/mypy backend
cd $T && env HOME=$ISO/home NAVELSTAR_CONFIG_HOME=$ISO/config NAVELSTAR_WORKS_HOME=$ISO/works \
  XDG_CONFIG_HOME=$ISO/xdg PYTHONUSERBASE=/Users/froyo/.local \
  $PY/pytest backend/tests -q -p no:cacheprovider
cd $T/frontend && PYTHON=$PY/python3 npm run verify
```

- **全量后端**：跑完 `$ISO` 里一个文件都不许有。
- **回包形状一改**：
  - 在这棵干净的树里 `cd frontend && PYTHON=$PY/python3 npm run api:generate`，重新生成 `schema.ts`；
  - `types.ts` 补对应的领域字段；
  - 以 `api:check` 绿为准，不手改 `schema.ts`。
- **`contract.ts` 只许动两条**：T5-2 给 `:96` 的 `_ChapterCreateBodyKeys` 加 `"text" | "outline"`，给 `:262` 的 `_ChapterCreateBodyValues` 只为这两个键调整（仍是精确的 `Same<…>`）。
  - `:128` 的 `_ChapterCreateBodyRequired` **不许动，而且必须照旧是绿的**：它红了就是后端把可选字段写成了有默认值的必填（design §6.1.8 第 17 条），回去改后端。
  - 别的断言一字不动。
- **登记工具**：同一个提交带上 `contracts/agent-tools.json`、`toolNames.ts`、`toolSummary.ts`（design §6.1.7）。
- **`npm run verify` 满负载时组件测试会假红**：红在没碰过的文件上，先单跑那几个文件，再复跑一次全量；两次都红才算真的。报告里两次都写。
- **交活**：写明基线 sha、显式文件清单、四条门槛的原始输出路径、变异日志。

### 每一步都补的跨层回归

放在 `backend/tests/test_change_set.py`，一步加一段，名字固定：

- **`test_t5_<kind>_dotted_proposal_adopts_with_camel_application`**（这一步的每一类各一条）：
  1. 用工具提一条点号 kind 的提议；
  2. 照 design §6.1.1 ⑥ 真的调写入口写进作品；
  3. 照 ⑥ 拼出 application；
  4. `PATCH /change-items/{item_id}/status` adopted → 200，回包的 application 原样。
- **`test_t5_<kind>_application_on_wrong_proposal_kind_is_rejected`**：这一类的 application 配到别的点号 kind 的提议上 → 422 `bad_application`，条目仍是 pending。
- **`test_collab_and_t6_kinds_still_adopt`**：协作栏 13 类、T6 三类，各一条最小可采纳样例，都回 200。T5-1 建，之后每一步都跑，不许改它的样例。
- **坏样例的造法**：只改被测的那一个字段，其余字段都和提议对得上、形状全合法。这样拦住它的只能是被测的那一道闸门。

### 变异的做法

- 在 rsync 副本里改一处，锚点必须恰好命中一次（命中 0 次或多次都记 ANCHOR-MISS，不算数）。
- 先跑这一步相关的测试，绿了再跑全量。
- 每条记：改哪一处、改成什么、红在哪条测试（`file:line` 原文）。
- 下面每一条都写到「改哪一处 → 改成什么 → 哪条测试必须红」。测试名是这一步要新写的，写完才能拿来判。

### T5-1：chapter.rename / chapter.move

- **文件**：
  - `backend/agent.py`、`agent_tools.py`、`change_set.py`；
  - `manuscript.py`（`relocate_chapter`）；
  - `app.py`（`ChapterLocation`、`PUT /chapters/{chapter_id}/location`）；
  - `contracts/agent-tools.json`；
  - `frontend/src/agent/toolNames.ts`、`toolSummary.ts`、`variants/VariantAWrite.tsx`（`lookupChapterName` 认卷 id）；
  - 生成的 `frontend/src/api/schema.ts`；
  - 测试。
- **做**：
  - design §6.1.1 的 1、2；
  - §6.1.2 里这两类的闭集、校验、映射、绑定、分组；
  - §6.1.7 这两个工具；
  - 跨层回归里的 `test_collab_and_t6_kinds_still_adopt`。
- **新写的测试**：
  - `test_chapter_location_requires_complete_target_order`：缺一个、多一个、有重复 → 422；完整 → 200。
  - `test_chapter_location_across_volumes_rewrites_both_groups`：跨卷时旧卷压实、新卷照给的顺序；挪进、挪出卷外那一组各一次。
  - `test_chapter_rename_title_is_normalized_at_proposal`：「第一章 第二章」→ `invalid_target`；普通标题的 payload == 规整后的。
  - `test_chapter_rename_adoption_binds_title`。
  - `test_chapter_move_adoption_binds_placement`：坏样例的 `after.siblings` 里这一章不紧跟 `payload.afterId`，其余全对。
  - `test_application_to_proposal_kind_chapter_pairs`：`chapterRename` 的 application 配 `chapter.rename` 过、配 `chapter.move` 拒。
  - `test_chapter_kinds_group_by_chapter`：同一章两条 rename 同组，两章各一条不同组。
- **变异**（每条都必须红）：

  | 变异 | 改哪一处 → 改成什么 | 必须红 |
  |---|---|---|
  | m1-1 location 不校验目标卷的完整顺序 | `relocate_chapter` 里「`orderedSiblingIds` 必须恰好是目标组现有 ∪ {它}」那一句 `raise` 删掉 | `test_chapter_location_requires_complete_target_order` |
  | m1-2 映射错 | `APPLICATION_TO_PROPOSAL_KIND["chapterRename"]` 的值改成 `"chapter.move"` | `test_application_to_proposal_kind_chapter_pairs` |
  | m1-3 跨组不重排旧组 | `relocate_chapter` 里「旧组去掉它后压实」那一句删掉 | `test_chapter_location_across_volumes_rewrites_both_groups` |
  | m1-4 挪章绑定只比 chapterId | chapterMove 绑定里「`after.siblings` 里紧跟 `payload.afterId`」那一句删掉 | `test_chapter_move_adoption_binds_placement` |
  | m1-5 分组键丢了 | `chapter.rename` 的 `group_target` 换成 `{}` | `test_chapter_kinds_group_by_chapter` |

- 派单点名的「撤回跳过 siblings 比对」：非删除类的撤回判定在前端（design §6.1.1 ⑦、`changeList.ts:3392` `assessUndo`），后端没有这道闸门可拆。这条移到下面「T10 继承的变异」，不在 T5-1 造一个假变异顶上。

### T5-2：chapter.add / beat.add

- **文件**：`backend/agent.py`、`agent_tools.py`、`change_set.py`、`manuscript.py`（`create_chapter` 写 text / outline；`create_beat` 插入并顺延）、`app.py`（`ChapterCreate`）、`contracts/agent-tools.json`、`frontend/src/api/contract.ts`（`_ChapterCreateBodyKeys`、`_ChapterCreateBodyValues` 两条）、`toolNames.ts`、`toolSummary.ts`、生成的 `schema.ts`、测试。
- **做**：design §6.1.1 的 3、7，§6.1.2 这两类，§6.1.7 这两个工具。
- **新写的测试**：
  - `test_chapter_add_writes_text_and_outline_in_one_post`：一次 POST 之后正文、章纲都在，`version` 为 0，revision 只 +1。
  - `test_create_beat_inserts_and_shifts`：插中间，后面的顺延；插末尾；越界 → 422。
  - `test_chapter_add_group_normalizes_title`：「 夜 雨 」和「夜  雨」同组；「夜雨」不同组。
  - `test_beat_add_group_normalizes_title`：同上。
  - `test_chapter_add_adoption_binds_all_fields`：六个字段各一个坏样例，只改那一个。
  - `test_beat_add_adoption_binds_all_fields`：八个字段各一个坏样例。
  - `test_add_ids_are_minted_at_proposal`：`_new_ulid` 桩成**计数器**（每次不同）；target 里没有 id，payload 的 id == 第一次铸的；照 ⑥ 采纳后作品里的 id 就是它。
  - `test_beat_add_range_text_must_be_paragraph_aligned`。
- **变异**：

  | 变异 | 改哪一处 → 改成什么 | 必须红 |
  |---|---|---|
  | m2-1 group_target 里的标题不做规整 | `chapter.add` 分支里的 `" ".join(title.split())` 换成原样 `title` | `test_chapter_add_group_normalizes_title` |
  | m2-1b 同上，节拍 | `beat.add` 分支同样换 | `test_beat_add_group_normalizes_title` |
  | m2-2 采纳绑定不比 id（后端这一半的「重铸 id」） | chapterAdd 绑定比较的键里去掉 `chapterId` | `test_chapter_add_adoption_binds_all_fields` 的 chapterId 那一例 |
  | m2-3 采纳绑定不比正文（后端这一半的「新增不比正文」） | chapterAdd 绑定比较的键里去掉 `text` | `test_chapter_add_adoption_binds_all_fields` 的 text 那一例 |
  | m2-4 `create_beat` 回到直接 INSERT | 去掉顺延，照原来按 `position` 直接插 | `test_create_beat_inserts_and_shifts` |
  | m2-5 建章不写正文 | `create_chapter` 的 INSERT 里去掉 text | `test_chapter_add_writes_text_and_outline_in_one_post` |
  | m2-6 提议时不铸 id | `propose_chapter_add` 的 payload 里 `chapterId` 换成 `None` | `test_add_ids_are_minted_at_proposal` |

- 派单点名的另外三条都在前端，移到「T10 继承的变异」：「采纳时重铸 id」（接线层另铸一个）、「撤回新增不比正文」、「撤回新增时去掉『没挂节拍 / 引用』那道检查」。

### T5-3：beat.move / beat.range

- **文件**：`backend/agent.py`、`agent_tools.py`、`change_set.py`、`contracts/agent-tools.json`、`toolNames.ts`、`toolSummary.ts`、测试。写入口都是现成的，不动路由。
- **做**：design §6.1.1 的 9、10，§6.1.2 这两类，§6.1.7 这两个工具。
- **新写的测试**：
  - `test_beat_move_adoption_binds_placement`。
  - `test_beat_move_rejects_after_id_in_other_chapter`。
  - `test_beat_range_adoption_binds_both_ends`：坏样例只有 `after.rangeEnd` 不同。
  - `test_beat_range_application_shape`：before 多一个键 → 422。
  - `test_beat_range_tool_requires_paragraph_aligned_unique_text`：不唯一、起点不在段首、终点不在段尾各一例。
- **变异**：

  | 变异 | 改哪一处 → 改成什么 | 必须红 |
  |---|---|---|
  | m3-1 beatRange 只比 start | beatRange 绑定里 `rangeEnd` 那一半删掉 | `test_beat_range_adoption_binds_both_ends` |
  | m3-2 beatMove 只比目标 id | beatMove 绑定里「`after.siblings` 里紧跟 `payload.afterId`」那一句删掉 | `test_beat_move_adoption_binds_placement` |
  | m3-3 beatRange 的前后键不查 | `_exact_keys(…, {"rangeStart", "rangeEnd"})` 换成 `isinstance(…, dict)` | `test_beat_range_application_shape` |
  | m3-4 range_text 不查段首 | 工具里段首那一句删掉 | `test_beat_range_tool_requires_paragraph_aligned_unique_text` |

### T5-4：chapter.remove / beat.remove 与墓碑

- **文件**：
  - `backend/tombstone.py`（capture / validate / restore 分派）、`manuscript.py`（两个删除加 `tombstone`）、`manuscript_structure.py`（三个行转换）；
  - `app.py`（两个 DELETE 加 Query、restore-removed 白名单）、`change_set.py`（`:497` 的墓碑集合）、`response_models.py`（`BeatDeletionResponse`、`ChapterCascadeDeletionResponse.tombstoneId`、`RestoredRows` 三格）；
  - `agent.py`、`agent_tools.py`、`contracts/agent-tools.json`、`toolNames.ts`、`toolSummary.ts`、生成的 `schema.ts`、`types.ts`；
  - 测试。
- **做**：design §6.1.6 全部，§6.1.1 的 4、8，§6.1.2 这两类，§6.1.7 这两个工具。
- **新写的测试**：
  - `test_chapter_tombstone_captures_rows_beats_and_text_refs`：payload 键恰好 `{v, chapter, beats, textRefs, siblingsAfter}`；`textRefs` 恰好是删章时被删掉的那些。
  - `test_chapter_remove_restore_round_trip`：删 → 采纳 → restore-removed → 章、节拍、引用逐行回到删前；`restored` 的三格有内容。
  - `test_chapter_restore_blocked_when_siblings_changed`：删后在同卷新建一章 → 409 `already_modified`，作品不动。
  - `test_chapter_restore_blocked_when_ref_position_taken`、`test_chapter_restore_blocked_when_time_point_gone`、`test_chapter_restore_blocked_when_other_end_beat_gone`。
  - `test_beat_restore_blocked_when_chapter_gone`：断言 409，不许是外键错或 500。
  - `test_beat_restore_blocked_when_range_overlaps`。
  - `test_restore_removed_accepts_chapter_and_beat_kinds`。
  - `test_chapter_remove_adoption_requires_matching_tombstone`。
  - `test_beat_remove_tombstone_keeps_refs_untouched`。
  - `test_delete_without_tombstone_is_unchanged`：不带参数时回包键和今天一样。
- **变异**：

  | 变异 | 改哪一处 → 改成什么 | 必须红 |
  |---|---|---|
  | m4-1 chapterRemove 的 capture 漏掉 textRefs | capture 里 `textRefs` 恒为 `[]` | `test_chapter_remove_restore_round_trip`（引用没回来） |
  | m4-2 复原时兄弟顺序校验恒真 | `validate` 章那一支的 siblings 比对换成 `pass` | `test_chapter_restore_blocked_when_siblings_changed` |
  | m4-3 restore-removed 白名单不加 chapterRemove | `app.py` 白名单去掉 `chapterRemove` | `test_restore_removed_accepts_chapter_and_beat_kinds`（回 409 `unsupported_kind`） |
  | m4-4 beatRemove 不校验所属章 | `validate` 节拍那一支「章在」那一句删掉 | `test_beat_restore_blocked_when_chapter_gone` |
  | m4-5 采纳不核章的墓碑 | `change_set.py:497` 的集合不加 `chapterRemove` | `test_chapter_remove_adoption_requires_matching_tombstone` |
  | m4-6 节拍复原不查范围 | `validate` 节拍那一支的范围检查删掉 | `test_beat_restore_blocked_when_range_overlaps` |
  | m4-7 引用空位不查 | `validate` 章那一支 `(nodeId, position)` 检查删掉 | `test_chapter_restore_blocked_when_ref_position_taken` |

### T5-5：chapter.split / beat.split 与 restore-structure

- **文件**：
  - `backend/manuscript_structure.py`：capture、两个拆分规划、写库、restore-structure 的逆写；
  - `manuscript.py`：`utf16_len`，`_validate_range` 改按 UTF-16；
  - `app.py`：两个 split 路由、restore-structure 路由、`:524` 跳过列表；
  - `change_set.py`、`response_models.py`、`agent.py`、`agent_tools.py`、`contracts/agent-tools.json`、`toolNames.ts`、`toolSummary.ts`、生成的 `schema.ts`、`types.ts`；
  - 测试。
- **做**：
  - design §6.1.1 的 5、11；
  - §6.1.3 的拆章、拆节拍；
  - §6.1.4 的两个拆分入口；
  - §6.1.5 的 restore-structure；
  - §6.1.2 这两类；
  - §6.1.0 的 UTF-16。
- **新写的测试**：
  - `test_chapter_split_moves_text_beats_and_refs`：§6.1.3 拆章每一条规则各一处断言。
  - `test_chapter_split_response_equals_preview`：同一作品上，提议的 preview == 采纳回包的 before / after。
  - `test_chapter_split_rejects_beat_crossing_offset`：422，且 revision 不变、作品不动。
  - `test_chapter_split_application_after_shape`：after 多一个键、少一个键、行里多一个键，各一例，其余全对 → 422。
  - `test_beat_split_moves_to_end_refs`：`toBeatId` 改到新节拍，`fromBeatId` 不动。
  - `test_restore_structure_undoes_split`：采纳 → restore-structure → 结构逐字回到 before，新章不在。
  - `test_restore_structure_blocked_when_changed`：采纳后改一字新章正文 → 409 `already_modified`，作品不动。
  - `test_restore_structure_precondition_order`：404、`already_reverted`、`not_adopted`、`no_application`、`unsupported_kind` 各一例。
  - `test_restore_structure_skips_history_guard`：调用前后，当天会话存档点的个数不变。
  - `test_split_transaction_rolls_back`：桩在写引用那一步抛错 → revision 不变、原章正文不变、没有新章。
  - `test_offsets_use_utf16`：正文含「𠀀」时，拆分点和合并平移都按 UTF-16。
- **变异**：

  | 变异 | 改哪一处 → 改成什么 | 必须红 |
  |---|---|---|
  | m5-1 chapterSplit 的 after 只判是不是 dict、不判键 | `_validate_application` 里 `_chapter_structure(application["after"])` 换成 `isinstance(application["after"], dict)` | `test_chapter_split_application_after_shape` |
  | m5-2 回包的 after 少了挪走的节拍 | split 路由取 after 时，参与的章只给 `[chapter_id]` | `test_chapter_split_response_equals_preview` |
  | m5-3 restore-structure 跳过「现状 == after」 | 那一句比对换成 `pass` | `test_restore_structure_blocked_when_changed` |
  | m5-4 restore-structure 从跳过列表里拿掉 | `app.py:524` 的元组去掉 `"/restore-structure"` | `test_restore_structure_skips_history_guard` |
  | m5-5 事务中途抛错不回滚 | split 的 `except: conn.rollback(); raise` 换成 `except: conn.commit(); raise` | `test_split_transaction_rolls_back` |
  | m5-6 偏移回到码点 | `utf16_len` 换成 `len` | `test_offsets_use_utf16` |
  | m5-7 拆节拍不改 to 端 | `plan_beat_split` 里 `toBeatId` 那一句删掉 | `test_beat_split_moves_to_end_refs` |

### T5-6：chapter.merge / beat.merge

- **文件**：`backend/manuscript_structure.py`（两个合并规划与写库）、`app.py`（两个 merge 路由）、`change_set.py`、`response_models.py`、`agent.py`、`agent_tools.py`、`contracts/agent-tools.json`、`toolNames.ts`、`toolSummary.ts`、生成的 `schema.ts`、测试。
- **做**：design §6.1.1 的 6、12，§6.1.3 的合章、合节拍，§6.1.4 的两个合并入口，§6.1.2 这两类。restore-structure 已在 T5-5，这一步只补合并的逆写与测试。
- **新写的测试**：
  - `test_chapter_merge_keeps_requested_chapter`：keep 取组里第二个。
  - `test_chapter_merge_requires_given_order`：倒序给 → 422。
  - `test_chapter_merge_adoption_binds_order`：application 的 `chapterIds` 顺序和 payload 不同、集合相同 → 422。
  - `test_chapter_merge_response_equals_preview`。
  - `test_chapter_merge_shifts_beat_ranges_and_refs`：§6.1.3 合章每一条规则各一处。
  - `test_restore_structure_undoes_merge`：被并的章连同节拍、引用逐行回来。
  - `test_restore_structure_blocked_after_merge_when_changed`：合并后在保留章加一个节拍 → 409。
  - `test_beat_merge_rejects_overlap_outside_group`、`test_beat_merge_rejects_descending_ranges`。
- **变异**：

  | 变异 | 改哪一处 → 改成什么 | 必须红 |
  |---|---|---|
  | m6-1 merge 忽略 keepChapterId | `plan_chapter_merge` 里保留章一律取 `chapter_ids[0]` | `test_chapter_merge_keeps_requested_chapter` |
  | m6-2 chapterIds 当成无序集合（规划） | 规划前按库里的顺序重排 `chapter_ids` | `test_chapter_merge_requires_given_order` |
  | m6-2b chapterIds 当成无序集合（绑定） | 绑定里 `==` 换成 `set(…) == set(…)` | `test_chapter_merge_adoption_binds_order` |
  | m6-3 回包的 after 少了挪走的节拍 | merge 路由取 after 时只取保留章原有的节拍 | `test_chapter_merge_response_equals_preview` |
  | m6-4 合并后撤回跳过 after 比对 | restore-structure 在 chapterMerge 上的比对换成 `pass` | `test_restore_structure_blocked_after_merge_when_changed` |
  | m6-5 合节拍不查组外重叠 | `plan_beat_merge` 里重叠检查删掉 | `test_beat_merge_rejects_overlap_outside_group` |
  | m6-6 合章平移量用码点 | `off_i` 里 `utf16_len` 换成 `len` | `test_offsets_use_utf16`（合章那一例） |

### T10 继承的变异

非删除类的撤回判定在前端。T10 写 `assessUndo` / `applicationOf` 时照做，不许丢（延后，不是取消）：

| 原派在 | 变异 | 改哪一处 → 改成什么 | 必须红 |
|---|---|---|---|
| T5-1 | 撤回跳过 siblings 比对 | `assessUndo` 的 chapterMove 分支里「目标组现在的顺序 == `after.siblings`」换成 `true` | T10 的 chapterMove 撤回测试（采纳后再挪一次别的章 → 必须 `MODIFIED`） |
| T5-2 | 采纳时重铸 id | 接线层写 `POST /chapters` 时用新铸的 id | T10 的 chapterAdd 采纳测试（断言写入口收到的 id == payload 的） |
| T5-2 | 撤回新增不比正文 | `assessUndo` 的 chapterAdd 分支里 `text` 比较删掉 | T10 的 chapterAdd 撤回测试（采纳后改一字 → `MODIFIED`） |
| T5-2 | 撤回新增时去掉「没挂节拍 / 引用」 | chapterAdd、beatAdd 分支里那道检查删掉 | T10 的撤回测试（采纳后给新章加一个节拍 → `MODIFIED`） |
| T5-3 | beatMove / beatRange 撤回只比一半 | 分支里只比目标 id / 只比 start | T10 的对应撤回测试 |

## 3. 回退点

- T1/T2/T3/T4：可分别 revert；提示变更与工具注册可整体退回，不影响作品数据。
- T5/T6：合同或数据库迁移出错时回退整个块；禁止只回滚 DTO 而保留写入路由。
- T7–T10：前端块按文件所有权回退；若协作栏或 live mode 合同变化，先停并更新设计，不临时兼容两套状态。
- T11 只产生验收记录，不回退功能；发现提示退化则回退 T1 并重新跑样例。
