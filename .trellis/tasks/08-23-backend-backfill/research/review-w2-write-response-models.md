# 波 2 · 写入响应模型补丁线评审

评审对象：`28730cc`（合并点 `dfd3711`），`backend/app.py` / `backend/response_models.py` /
`backend/tests/test_contract.py`，共 +101 −24。

**我一行代码都没改。** 所有证伪都在 `git archive HEAD` 出来的 scratchpad 副本上做，每次实验后
逐文件 `diff` 回 `HEAD` 确认还原；评审 worktree 全程 `git status` 干净，没碰实现方 worktree，
也没动 `.git/worktrees`。

## 结论一览

| # | 项 | 结论 |
| --- | --- | --- |
| 1 | 23 条全是 `response_model=None` + `responses=` | **通过**（逐条核实，源码 + 运行时两遍） |
| 2 | 运行时行为零改变 | **通过**（diff 只碰装饰器；23 条端点实打请求比对） |
| 3 | 新测试能否证伪 | **通过，但漏掉了这条线存在的理由** → 小问题 |
| 4 | `cleared` 四个键 | **通过** |
| 5 | 声明形状 vs 运行时实际 | **22/23 一致，`delete-impact` 不一致** → 小问题 |
| 6 | `DeleteImpact` 键写全没有 | **少一个 `timeNodes`** → 小问题 |

`ruff check backend` / `mypy backend`（strict，22 files）/ `python3 -m pytest backend/tests`
→ **109 passed**，全绿。

需要返修的三条都是**小问题**，加起来一个模型字段 + 一条测试断言 + 两行 docstring，
全部就地改，**不需要另开 `-r<N>`**。

---

## 1. `response_model=None` + `responses={200: {"model": X}}` —— 通过，逐条核实

先按源码把 24 条 `APIRoute` 全列出来（`/work` 是补丁前就有的，其余 23 条是本次新加）：

| # | 方法 | 路径 | 模型 |
| --- | --- | --- | --- |
| — | GET | `/work` | `Work`（补丁前既有） |
| 1 | PUT | `/chapters/{chapter_id}/text` | `RevisionResponse` |
| 2 | POST | `/chapters/{chapter_id}/beats` | `RevisionResponse` |
| 3 | PATCH | `/beats/{beat_id}` | `RevisionResponse` |
| 4 | DELETE | `/beats/{beat_id}` | `DeletionResponse` |
| 5 | PUT | `/chapters/{chapter_id}/beats/order` | `RevisionResponse` |
| 6 | POST | `/story-lines` | `RevisionResponse` |
| 7 | PATCH | `/story-lines/{line_id}` | `RevisionResponse` |
| 8 | DELETE | `/story-lines/{line_id}` | `DeletionResponse` |
| 9 | PUT | `/story-lines/order` | `RevisionResponse` |
| 10 | POST | `/plan-nodes` | `RevisionResponse` |
| 11 | PATCH | `/plan-nodes/{node_id}` | `RevisionResponse` |
| 12 | DELETE | `/plan-nodes/{node_id}` | `DeletionResponse` |
| 13 | PUT | `/story-lines/{line_id}/node-order` | `RevisionResponse` |
| 14 | POST | `/plan-nodes/{node_id}/text-refs` | `RevisionResponse` |
| 15 | PATCH | `/text-refs/{ref_id}` | `RevisionResponse` |
| 16 | DELETE | `/text-refs/{ref_id}` | `DeletionResponse` |
| 17 | PUT | `/plan-nodes/{node_id}/text-refs/order` | `RevisionResponse` |
| 18 | POST | `/time-nodes` | `RevisionResponse` |
| 19 | PATCH | `/time-nodes/{node_id}` | `RevisionResponse` |
| 20 | PUT | `/time-nodes/{node_id}/location` | `RevisionResponse` |
| 21 | POST | `/time-nodes/{node_id}/dissolve` | `RevisionResponse` |
| 22 | DELETE | `/time-nodes/{node_id}` | `CascadeDeletionResponse` |
| 23 | GET | `/time-nodes/{node_id}/delete-impact` | `DeleteImpact` |

写端点 22 条（第 1–22 行），加上 `delete-impact` 这条 GET 共 23 条，与
`write-api-contract.md` 的逐线清单一条不多一条不少，与测试里的 `assert len(expected) == 23`
对得上。

**没有一条写成 `response_model=X`。** 源码侧 `grep -c 'response_model=None'` = 24；
运行时侧我把 `app.routes` 里每个 `APIRoute` 的 `response_model` 与 `response_field` 都打了出来，
24 条全是 `None` / `None`。`response_field is None` 就是 FastAPI 判断「要不要过滤」的那个开关，
所以这不是「看起来没写错」，是**运行时确实没有装过滤器**。

我另外正面验证了不过滤这件事真的成立：在副本里给 `plan.py` 的一处 `return {"revision": revision}`
塞一个 `"cards": ["from-08-15"]`，`POST /story-lines` 原样返回
`{'revision': 1, 'cards': ['from-08-15']}`。`08-15` 将来往写响应里塞字段不会被截断。

`test_contract.py` 里 `additionalProperties is not True` + `$ref` 相等两条断言的取法，与
w1 给 `/work` 定的写法一致，没有各写一套。

## 2. 运行时行为零改变 —— 通过

`git diff 28730cc^ 28730cc -- backend/app.py` 里，除掉 23 行 `@app.*` 装饰器和顶部
`from .response_models import (...)` 的展开，**没有任何一行 `+`/`-`**。函数体、状态码、
请求模型、异常处理器一个字没动。`response_models.py` 是纯追加（5 个新类，`Work` 之前插入），
`test_contract.py` 是纯追加（一个新函数）。

行为侧我起 `TestClient` 对全部 23 条端点打了真请求（建 / 改 / 重排 / 删 / 级联删 / 影响面），
23 条全 200，响应体与补丁前的领域函数返回逐字节一致。既有 108 条测试没有一条被删、被跳过、
被改松：`test_contract.py` 只新增函数不改旧函数，其余测试文件 diff 为空，108 → 109。

## 3. 新加的 45 行契约测试能否证伪 —— 通过，但它没有守住这条线存在的理由 →【小问题】

### 3.1 断言是活的（w1 那种「死断言」没有重演）

逐个试，不是只试一条：

| 变异 | 结果 |
| --- | --- |
| 摘掉 `PUT /chapters/{chapter_id}/text` 的 `responses=` | **红** |
| 摘掉 `DELETE /beats/{beat_id}` 的 `responses=` | **红** |
| 摘掉 `POST /plan-nodes` 的 `responses=` | **红** |
| 摘掉 `DELETE /time-nodes/{node_id}` 的 `responses=` | **红** |
| 摘掉 `GET /time-nodes/{node_id}/delete-impact` 的 `responses=` | **红** |
| `DeletionResponse` 拿掉 `deleted` 字段 | **红** |
| `Cleared` 拿掉 `cards` 字段 | **红** |
| `DELETE /beats` 声明成错的模型（`RevisionResponse`） | **红** |

八发八中。这条测试有牙。

### 3.2 但是：把 23 条全翻成 `response_model=X`，109 条测试**全绿**

这是我这次评审最重要的一条。我在副本里做了一次精确实验：只把 23 条新路由从

```python
response_model=None, responses={200: {"model": RevisionResponse}}
```

改成

```python
response_model=RevisionResponse
```

（`/work` 原样不动，避免它自己的 `test_a_later_module_can_add_and_override_sections` 干扰结果）。

结果：

- `test_write_responses_describe_contract_shapes` —— **绿**。
- `backend/tests` 全量 —— **109 passed**。

原因是 FastAPI 两种写法在 OpenAPI 文档里产出的 200 响应**长得一模一样**（都是
`$ref: #/components/schemas/X`）。这条测试只读文档，所以它看不出过滤开关的死活。

**后果**：这条补丁线的全部理由——「绝不能打开响应过滤，否则 `08-15` 往写响应里塞的字段会被
静默截断」——目前**没有任何一条测试守着**。今天写对了，明天任何人（包括自动重构、包括一个
好心的「这里为什么不用 `response_model`」的 PR）把它翻过去，CI 一声不吭。

对比一下 `/work` 那半边：w1 补了
`test_work_model_still_describes_what_load_work_returns`，正是为了给「不校验」这笔账付钱。
写端点这半边**没有对应的那笔付款**。

### 3.3 附带：新加一条没声明的写路由，整套测试也照样绿

`expected` 是一张写死的表，循环只遍历表里的键。我在副本里加了一条
`@app.post("/brand-new-write-endpoint")`（既无 `response_model=` 也无 `responses=`），
`test_write_responses_describe_contract_shapes` 绿，全量 109 passed。

也就是说这条测试守的是「表里这 23 条别退化」，守不住「以后新加的写端点也得声明」。而波 3 与
`08-15` 都还要往这里加写端点。

### 3.4 建议怎么改（**小问题**，就地加，约 10 行）

不要动现有的 45 行，在它旁边补一条**遍历 `app.routes` 而不是遍历写死表**的守卫：

```python
def test_write_routes_never_enable_response_filtering(seeded: Path) -> None:
    """`response_model=` would make FastAPI silently drop 08-15's extra keys."""
    for route in create_app(seeded).routes:
        if isinstance(route, APIRoute):
            assert route.response_field is None, route.path   # 过滤器没装
            assert 200 in route.responses, route.path          # 但形状声明了
```

- 第一条断言把 3.2 补上：翻成 `response_model=X` 时 `response_field` 立刻变成非 `None`
  （我实测过：`POST /story-lines` 翻过去后 `response_field is None` → `False`）。
- 第二条断言把 3.3 补上：以后新加的写端点漏了 `responses=` 会当场红。

两条都是纯新增测试，不改实现、不改既有断言、不改响应形状。

## 4. `cleared` 的四个键 —— 通过

`Cleared` 四个字段齐全，`ResponseModel` 的 alias 生成器把它们转成
`planNodes` / `textRefs` / `chapters` / `cards`；测试里是**精确相等**
（`assert set(cleared["properties"]) == {...}`），不是子集，所以少一个会红（3.1 已实测）。

`cards: list[str]` 恒为空数组但字段在，与 `timeline.py:277` 的 `"cards": []` 对得上，也与
`write-api-contract.md` 硬要求 3「字段必须在——它回来时不该改本树」一致。`08-15` 回来时只需要
往这个数组里填 id，模型和路由都不用动。

`DELETE /time-nodes/{node_id}` 的真实响应做过往返校验：
`CascadeDeletionResponse.model_validate(body).model_dump(by_alias=True) == body`，
`revision` / `deleted` / `cleared` 三层全等。

## 5. 声明形状 vs 运行时实际 —— 22/23 一致，`delete-impact` 不一致 →【小问题】

我没有只看 OpenAPI。起 `TestClient`、按依赖顺序对 23 条端点打真请求、拿到真响应体，再对每条做：

1. 响应体的键集合 vs 模型声明的键集合（双向取差）；
2. `Model.model_validate(body).model_dump(by_alias=True) == body` 往返相等
   （w1 给 `Work` 定的那个判据）。

**22 条完全一致。** 唯一一条不一致：

```
GET /time-nodes/{node_id}/delete-impact
  运行时返回 : {timeNodes, planNodes, textRefs, chapters, cards}   ← 5 个键
  DeleteImpact: {planNodes, textRefs, chapters, cards}             ← 4 个键
  往返相等    : False（timeNodes 在 dump 里消失）
```

详见第 6 节。

## 6. `DeleteImpact` 少一个 `timeNodes` —— 【小问题】

`backend/timeline.py:261` 的 `time_node_impact` 实际返回五个键：

```python
return {
    "timeNodes": len(doomed),                                    # ← 模型里没有
    "planNodes": len(_referencing_ids(conn, "plan_node", doomed)),
    "textRefs":  len(_referencing_ids(conn, "text_ref", doomed)),
    "chapters":  len(_referencing_ids(conn, "chapter", doomed)),
    "cards": 0,
}
```

`timeNodes` 不是可有可无的：`test_timeline_writes.py:143` 用**精确相等**把它钉住了
（`assert impact == {"timeNodes": 1, "planNodes": 1, "textRefs": 1, "chapters": 1, "cards": 0}`），
`test_aggregate.py:81` 也断言 `impact["timeNodes"] == 7`。它是运行时契约的一部分。

**为什么现有测试抓不到**：`test_contract.py:203` 那句是子集断言
（`assert keys <= set(model_schema["properties"])`），而 `expected` 里给的期望键正好就是那四个。
模型少一个真实存在的键，子集关系依然成立，所以绿。

**为什么这条必须修**：这条线的产出物是「OpenAPI 文档不再撒谎」。现在文档说
`delete-impact` 的响应是 `DeleteImpact`（4 键），前端 `npm run api:generate` 生成出来的 DTO
就会**没有 `timeNodes`**——而后端每次都在返回它。这正是这条线要消灭的那种谎，只是换了个方向：
w1 消灭的是「什么都不说」，这里剩下的是「说少了」。

因为 `response_model=None`，运行时不会截断，前端拿得到 `timeNodes`，只是 TS 里访问不到它、
或者需要 `as any` 绕过——静默的错。

**改法**（一行）：

```python
class DeleteImpact(ResponseModel):
    time_nodes: int      # ← 加这行，alias 自动是 timeNodes
    plan_nodes: int
    text_refs: int
    chapters: int
    cards: int
```

顺手把 `test_contract.py` 里那条的期望键从
`{"planNodes", "textRefs", "chapters", "cards"}` 补成五个。我在副本里试过：加了 `time_nodes`
之后 `test_write_responses_describe_contract_shapes` 仍然绿（子集断言不介意多的），全量仍然
109 passed——所以这个修法不会连带碰倒别的东西。

**建议顺便把子集断言收紧成精确相等**（像 `Cleared` 那条那样）。子集断言正是这个 bug 能溜过去的
原因；`Cleared` 用了精确相等就没出事，两条应该一致。这一步会让 `RevisionResponse` 等模型
「多长一个字段」也变红，是想要的。

## 7. 与 `write-api-contract.md` 的逐行对照

响应形状表三行全部落地，无遗漏、无发明：

| 契约 | 模型 | 路由数 |
| --- | --- | --- |
| 创建 / 更新 / 重排 → `{revision}` | `RevisionResponse` | 17 |
| 删除（无级联）→ `{revision, deleted}` | `DeletionResponse` | 4 |
| 删除（有级联）→ `{revision, deleted, cleared}` | `CascadeDeletionResponse` | 1 |

`DeletionResponse` 继承 `RevisionResponse`、`CascadeDeletionResponse` 继承 `DeletionResponse`，
继承链正好复刻契约表的三层递进，OpenAPI 里展开成完整属性表（不是 `allOf`），
前端生成的 DTO 是平的。这个选型是对的。

**一处措辞我请协调端确认**（不阻塞，本线无需改动）：契约硬要求 3 写的是「`delete-impact`
的响应里**卡片那两项**恒为 0」。运行时只有一个 `cards` 键。我的读法是「两项」指
`delete-impact` 的 `cards: 0` 与 `DELETE` 的 `cleared.cards: []` 这两处，都是卡片相关、
都恒空——这个读法与运行时完全自洽，且运行时是波 2 时间轴线既有产物、不在本补丁线范围内。
若「两项」原意是**两个字段**（比如卡片数 + 卡片链接数），那是时间轴线的事，不是这条线的事。

## 8. 两处 docstring 已过时 —— 【小问题，可选】

- `backend/response_models.py:1`：`"""Typed response models for the read-only ``GET /work`` aggregate."""`
  —— 现在这个模块也装写入响应模型了，「read-only `GET /work`」不再成立。
- `backend/tests/test_contract.py:1`：`"""`GET /work` against the shape the browser actually consumes."""`
  —— 现在也测写端点。

纯文字，一行一改。放在这里是因为这个仓库的 docstring 一贯是被当作契约在读的（`Work` 那条测试的
docstring 就承担了「为什么不校验」的全部论证），让它们烂掉会比别处更贵。

## 9. 不算问题的两件事

**装饰器行超过 100 字符**：新加的 20 行在 101–120 字符之间，`backend/pyproject.toml` 写着
`line-length = 100`。但 ruff 默认规则集不含 `E501`，`ruff check backend` 通过；而且
`plan.py` 早就有 123 字符的行、`test_plan.py` 有 171 字符的行。这是仓库既有状态，不是本次回归，
**不必改**。

**前端 `schema.ts` 又欠了一次生成**：`frontend/src/api/schema.ts` 里没有
`RevisionResponse` / `DeletionResponse` / `CascadeDeletionResponse` / `DeleteImpact` 任何一个，
所以 `npm run api:check` 会红（w1 的绊线 `_TransportShapeIsStillUntyped` 已经拆掉了，
`_WorkFitsTheTransportShape` 还在）。这是本线的**预期后果**、不是缺陷，但前端线需要再跑一次
`npm run api:generate`。我没在这个 worktree 装 `node_modules`（这条线不准动 `frontend/`），
以上是对读两侧文件得出的结论。**建议等第 6 节的 `timeNodes` 修完再让前端生成**，
否则要生成两次。

## 10. 返修清单（交回原实现方，改完交回我复审）

按重要性：

1. **【必改】`DeleteImpact` 加 `time_nodes: int`**，并把 `test_contract.py` 里
   `delete-impact` 那条的期望键补成五个。（第 6 节）
2. **【必改】补一条遍历 `app.routes` 的守卫测试**，钉住 `response_field is None` 与
   `200 in route.responses`。这是这条线唯一没上保险的地方，也是它存在的全部理由。（第 3.4 节）
3. **【建议】把第 203 行的子集断言 `keys <= set(...)` 收紧成 `==`**，与 `Cleared` 那条一致。
   （第 6 节末）
4. **【可选】两处 docstring**。（第 8 节）

四条全是**小问题**：一个模型字段、一条新测试、一处断言收紧、两行注释。**不需要另开 `-r<N>`。**

改完请跑 `ruff check backend && mypy backend && python3 -m pytest backend/tests`
（**别加 `-q`**，本机包装器会把 `-q` 输出截成误导性摘要），预期 110 passed。

## 11. 我做的决策（记账）

- **一行代码没改。** 按 2026-08-24 起的评审返修规矩，reviewer 只出意见。所有证伪在
  `git archive HEAD` 的 scratchpad 副本上做，每次实验后逐文件 diff 回 `HEAD` 确认还原，
  实现方 worktree 与 `.git/worktrees` 全程没碰。
- **没有执行 `task.py start`。** 开工前清单里给的是
  `.trellis/tasks/08-23-work-package-and-read`（那是波 1 的任务），而本次 Active task 是
  `08-23-backend-backfill`——后者是父任务、状态 `planning`。把父任务翻成 `in_progress` 会污染
  协调端看到的任务树，而我这次只产出一份报告、不改代码，没有需要 task 状态背书的东西。
  纯记账，按第二条判据自行决定。
- **`.trellis/.developer` 已创建**（`name=froyo` / `initialized_at=2026-08-24T15:20:56Z`）。
- **没装 `frontend/node_modules`**（本线不碰前端），所以第 9 节前端那段是对读结论、不是实证。
- **第 7 节末「卡片那两项」的措辞疑问写进报告而不是 `ask`**：它不改变本线的任何返修动作，
  且指向的是波 2 时间轴线的既有运行时，不在本补丁线范围内。
