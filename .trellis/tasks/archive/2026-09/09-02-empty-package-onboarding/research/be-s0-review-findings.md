# S0 后端建章端点 · 独立评审结论（Claude，2026-09-02）

**评审对象**：`42cc37e`（范围 `3191527..42cc37e`）　**评审树**：`wtw-be-w1-create-chapter-review` @ `fd53a13`
**方法**：不看 Pi 子代理的 Clean 结论，自己重推。三条后端变异逐条亲手复现，另加三条派工单没列的变异。

## 结论

**`create_chapter` 本身通过。** 契约、作用域谓词、越界口径、事务边界四条全部核过，没有找到实现缺陷。

**但有 3 条 findings，其中 1 条挡着前端的 `npm run verify`。** 另外两条一条是派工前提写错了（不是 Pi 的锅），一条是守卫咬不动。

## 验证命令与结果（基线 `fd53a13`，工作树干净）

```
ruff check backend            exit 0   All checks passed!
mypy backend                  exit 0   no issues found in 27 source files
python3 -m pytest backend/tests  exit 0   135 passed in 4.69s
```

## 逐条核过的契约（全部对上）

- `POST /chapters  body: { id, volumeId: string | null, position: int, title: str } → { revision: int }`
  —— 与 `design.md §4.1` 逐字一致。`ChapterCreate` 与既有 `TimeNodeCreate`（同为可空父 id + `Field(ge=0)`）同形。
- **作用域谓词是 `volume_id IS ?`**（`manuscript.py:85`），不是 `=`。
- **越界拒绝、不夹**：`position=99` → 422 `constraint_violated` / "position is outside the sibling
  insertion range"；`position=len(siblings)` 追加 → 200。负数被 pydantic `ge=0` 在更早一层挡下，
  返回 422 `invalid_request`（与 `TimeNodeCreate` 一致）。
- **一个事务 + 末尾 `_bump(conn)`**，中途失败回滚干净（见下 N1）。
- 派工单点名要证的那条 —— **两条 `volumeId: null` 的章抢同一个 position**：实测两次都 200，
  落库后 position 分别是 0 / 1，新章插在前、旧章顺移。插入逻辑挡得住。

## 变异复现（`python3 -m pytest backend/tests -q`，全量 135 条）

| # | 变异 | 我跑出来的结果 | 与 Pi 记录 |
| --- | --- | --- | --- |
| **M4** | `create_chapter` 去掉 `_validate_id` | 🔴 `test_create_chapter_rejects_empty_or_invalid_id`，`assert 200 == 422`，1 failed / 134 passed | 一致 |
| **M5** | `_insert_at` 越界改成夹取 | 🔴 `test_create_chapter_rejects_out_of_range_position`，`assert 200 == 422`，1 failed / 134 passed | 一致 |
| **M6** | `volume_id IS ?` 改回 `= ?` | 🔴 `test_create_chapter_separates_volume_and_volume_less_sibling_orders`，`assert 409 == 200`，1 failed / 134 passed | 一致 |
| **N1**（我加的） | `_insert_at` 之后、`_bump` 之前插一句 `conn.commit()` | 🔴 `test_create_chapter_rolls_back_sibling_parking_and_revision_on_failure` | 事务守卫**咬得动** |
| **N2**（我加的） | 删掉 `manuscript.py:76-77` 的重复 id 预检查 | 🟢 **135 全绿** | 守卫**咬不动**，见 finding 3 |
| **N3**（我加的） | 删掉 `manuscript.py:78-81` 的卷存在性检查 | 🔴 同一条测试，`assert 422 == 404` | 咬得动 |

三条 M 变异我都亲手改、亲手跑、亲手还原，失败测试名与断言原文与 `mutation-red-green.md` 记的一致。
工作树每次都用 `git checkout --` 还原，评审结束时 `git status --porcelain` 为空。

**顺带一条观察**：M5 改的是 `plan.py:_insert_at`，这条路径同时服务 `story_line` / `plan_node` /
`time_node` / `material` 的插入，可全量 135 条里**只有建章那一条红**。也就是说那四类实体的
「越界拒绝」今天没有任何测试盯着，这一波之后唯一的守卫是 Pi 新写的建章测试。属既有缺口，不算本次改动的账。

---

## Finding 1 —— `frontend/src/api/schema.ts` 与后端 OpenAPI 脱节，前端 `npm run verify` 现在是红的

**位置**：`backend/app.py:354`（新路由） / `frontend/src/api/schema.ts`（缺 `"/chapters"`）
**为什么是问题**：`frontend/scripts/openapi.mjs --check` 把后端 `create_app().openapi()` 重新生成一遍，
与**已提交的** `src/api/schema.ts` 逐字比对，不一致就 exit 1。`npm run verify` 第一步就是它
（`package.json: "verify": "npm run api:check && …"`）。42cc37e 加了路由但没有（也不许）改前端，
所以从这一笔起，前端树跑 `npm run verify` 会红在 `api:check`，红的原因跟前端自己写的代码无关。

**能复现的最小办法**：
```
python3 -c "from backend.app import create_app; d=create_app().openapi(); print('/chapters' in d['paths'])"
# True，并且 components.schemas 里有 ChapterCreate
grep -n '"/chapters"' frontend/src/api/schema.ts
# 无输出（只有 /chapters/{chapter_id}/text 等既有路径）
```
修法是在前端树跑一次 `npm run api:generate` 并把 `schema.ts` 一起提交。

**这不是 Pi 的锅**：`be-s0-create-chapter.md` 第 48 行明写「不许碰前端目录」。
**但今天没人认领它** —— S1 的清单（`implement.md`）里没有「重生成 schema.ts」这一条。
需要 FC 指派给前端树，否则前端一开工第一条命令就红，会先花时间怀疑自己。

*我没有在本树跑 `npm run api:check` 验证 exit code*：这个评审树没装 `frontend/node_modules`
（`ERR_MODULE_NOT_FOUND: openapi-typescript`），而装依赖超出评审范围。两侧的事实都单独核过了，
上面两条命令就是证据。

## Finding 2 —— 「卷外章 position 没有 schema 级保护」这个前提是错的

**位置**：`be-s0-create-chapter.md:35-39`、`be-s0-review.md:27-29`、`design.md:75`（B-甲 代价栏）、
`implement.md:35-37`（S0 的注意框）—— 四处写了同一句错话。

**为什么是问题**：`backend/storage.py:116-117` 里有一条 partial unique index

```
CREATE UNIQUE INDEX IF NOT EXISTS ux_chapter_no_volume_position
  ON chapter(position) WHERE volume_id IS NULL;
```

它**早在基线之前就存在**（`git log -S` → `b3286a4`，`3191527:backend/storage.py:116` 已有），
`.trellis/spec/backend/database-guidelines.md:26-34` 把「可空父 id 的表要同时配一条 partial index」
写成了明文规范，`backend/tests/test_schema.py:42 test_volume_less_chapters_cannot_share_a_position`
从那时起就一直在盯着它。

**能复现的最小办法**（我在 `/tmp/wtw-be-w1-create-chapter-review-probe.navelstar` 上跑的，已删）：
```
python3 -m backend.seed --sample /tmp/<你的树名>.navelstar
sqlite3 …/work.sqlite3 "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='chapter'"
# → ux_chapter_no_volume_position 在
# 直接 INSERT 第二条 volume_id NULL、position 相同的行：
# sqlite3.IntegrityError: UNIQUE constraint failed: chapter.position
```

**影响**：实现没有因此写错（Pi 的插入逻辑本来就保证了顺序，schema 只是第二道网）。
但闸门 7 的推理站在一个不成立的前提上，`design.md` B-甲 的代价栏也记错了。
**这条前提被抄了四遍**，不更正的话下一个碰卷外章的人会继续照抄。
建议把四处都改成「表级 `UNIQUE(volume_id, position)` 对 NULL 不生效，
所以 schema 用 partial index `ux_chapter_no_volume_position` 兜住；插入逻辑仍须自己保证顺序」。

## Finding 3 —— 重复 id 预检查是死代码：删掉它，135 条测试全绿

**位置**：`backend/manuscript.py:76-77`
**为什么是问题**：把这两行删掉，全量测试**一条都不红**（N2）。原因是 `_insert_at` 内部的
`_insert_unique` 撞上 `chapter.id` 主键时抛 `DuplicatePlanIdError("id already exists")`，
经 `app.py:256` 的 handler 出来是 409 `{"error":"duplicate_id","detail":"id already exists"}`
—— 与预检查抛 `DuplicateIdError` 走 `app.py:251` 出来的响应**逐字节相同**。
`test_create_chapter_rejects_duplicate_id_and_unknown_volume` 断的是 409 + `error == "duplicate_id"`，
两条路径都满足，所以它对这两行**永远红不起来**。

**唯一可观测的差异**（也是唯一能让它咬住的判据）：重复 id **与**越界 position 同时出现时，
有预检查 → 409 duplicate_id；没有 → 位置先被拒 → 422。我实测过有预检查时的那一半：
```
POST /chapters {id: <已存在>, volumeId: null, position: 99}
→ 409 {"error":"duplicate_id","detail":"id already exists"}
```
**建议二选一**：补一条测试把这个次序钉死（那两行就有了存在理由），或者删掉这两行、
让 `_insert_unique` 统一兜（少两行、少一个错误类型的分叉）。选哪个都行，
但让一条永远红不起来的守卫留在写入路径上，下一个人会以为它被验证过。

---

## 我没做的事

- 一行代码都没改（三条 M + 三条 N 全部 `git checkout --` 还原，结束时工作树为空）。
- 没合任何分支，没 push。
- 没碰 `frontend/`（只读过 `package.json` / `scripts/openapi.mjs` / `src/api/schema.ts`，为了核 Finding 1）。
- 没起 5173，没起 8000。探测包建在 `/tmp/wtw-be-w1-create-chapter-review-probe*.navelstar`，用完已删。
  全程没有把 `demo.navelstar` 传给任何命令。
