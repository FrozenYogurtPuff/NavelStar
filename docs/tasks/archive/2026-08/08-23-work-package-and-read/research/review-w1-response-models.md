# 波 1 · `GET /work` 响应模型补丁线评审

评审人：Claude（后端评审，worktree `bb-be-w1-response-models-review`，base `backend-backfill`）
被评审：`f6582ef feat(backend): document work response models in OpenAPI`（实现方 Pi）
时间：2026-08-24
结论：**通过**。逐字段核对无缺无错，`load_work` 形状未被改动。改了一处测试硬伤，补了一条缺失的漂移断言。

验证：`ruff check backend` 空、`mypy backend` 无问题、`python3 -m pytest backend/tests -q` **53 passed**（原 52，我加了 1 条）。
真起了一次服务（`python3 -m backend …巡夜录.navelstar --port 8731`），`curl /openapi.json` 亲眼确认 `/work` 的 200 是
`{"$ref": "#/components/schemas/Work"}`，`components.schemas` 20 个，不再是 `additionalProperties` 空壳。

---

## 1. 字段覆盖 —— 通过，且是机器证的

没有靠肉眼。用真种子跑了一次全量往返：

```python
payload = load_work(seeded)
Work.model_validate(payload).model_dump(by_alias=True) == payload   # True
```

往返相等同时挡住三类漏洞：模型少字段（多出来的键在 dump 里消失）、模型多字段（`model_validate` 直接抛）、
类型被 pydantic 宽松模式悄悄强转（转完再 dump 就不等于原值了）。这条现在是 `test_contract.py` 里的一条测试，见第 8 节。

`Work` 顶层 16 个键与 `types.ts` 的 `Work` 一一对上，多出的 `revision` 是 `research/dto-vs-types-ts.md` 第 4 节
已批准的那一个。嵌套类型 `Volume` / `Chapter` / `Beat` / `BeatTextRange` / `TimeNode` / `StoryLine` / `PlanNode` /
`TextRef` / `NarrativePoint` / `Material` 全部存在且字段齐。`Tensed` 没有单独出现在 `components` 里 —— 它是
`Concept` / `Relation` 的基类，pydantic 把父类字段展平进了子 schema，`Concept.required` 里
`description/snapshots/existsFrom/existsUntil` 都在，与 `types.ts` 的 `Tensed & {...}` 交叉类型等价。

种子里 `b2` 的 `range: null` 是真实数据，往返相等把它一并覆盖了。

## 2. 恒为空的数组 —— 没有偷懒

`concepts` / `relations` / `revisions` / `context` / `candidates` / `analysis` / `thread` 七个数组现在全是 `[]`，
但七个都声明了真实元素类型，OpenAPI 里全部是 `items: {$ref: …}`，没有一个 `list[Any]`：

```
concepts   -> Concept        relations  -> Relation      revisions -> Revision
context    -> ContextItem    candidates -> CandidateVersion
analysis   -> AnalysisPoint  thread     -> ThreadEntry
```

字段与 `types.ts` 对应类型逐个相同。这七个元素模型的**字段级**正确性目前无法被测试覆盖（没有数据），
只能靠与 `types.ts` 对读，我逐行对过了。

## 3. 不开运行时校验 —— 理由成立，而且比实现方写的更强，维持不改

实现方的理由是「兼容后续聚合 loader 扩展」。我做了实验，不是读代码猜：注册一个模拟 `08-15` 的 loader
往聚合里塞一个 `Work` 不认识的顶层键 `cards`，两种挂法各请求一次：

| 挂法 | HTTP | 响应体里还有 `cards` 吗 |
| --- | --- | --- |
| `response_model=Work` | **200** | **没有** |
| `response_model=None, responses={200: {"model": Work}}`（现状） | 200 | 有 |

失败模式不是「挡住」，是**静默截断**：FastAPI 用 response_model 序列化时把模型不认识的键直接丢掉，
仍然返回 200。`08-15` 上线那天会得到一个「一切正常」的 200，卡片却凭空消失 —— 比报错难查得多。
所以维持关闭，**不改**，也不需要 `ask`（任务书只要求「认为该开」时先问）。

考虑过第三条路并否决：`response_model=Work` + `extra="allow"`。它确实不截断，但
`extra="allow"` 会让 pydantic 给**每一个** schema 重新写回 `additionalProperties: true`
（已验证），而这正是这条补丁线要拆掉的东西 —— 用永久削弱契约来换一个能被测试覆盖的问题，不划算。

代价记在明处：关掉校验之后，「声明的模型仍然描述真实载荷」这件事在运行时无人保证。第 8 节的测试就是这笔账的对冲。

## 4. `load_work` 形状 —— 一个字没动

`git diff 7974db2..HEAD -- backend/` 只有三个文件：`app.py`（+8/-2）、`response_models.py`（+174/-0）、
`test_contract.py`（+16/-0）。`storage.py` 完全未被触碰，8 个 loader 与 `load_work` 逐字未改。
`app.py` 那 2 行删除就是原来的 `@app.get("/work")` 装饰器行和被换行重排的 `def get_work(...)` 签名行，
函数体唯一的语句仍是 `return load_work(selected)`。

## 5. 可证伪测试 —— **原来那条断言是死的，已修**

任务书点名的那条是 `assert response_schema != {"type": "object", "additionalProperties": True}`。
我按要求亲手证伪：把装饰器改回 `@app.get("/work")`。结果是这条断言**照样通过** ——
补丁前的真实 schema 是

```json
{"type": "object", "additionalProperties": true, "title": "Response Get Work Work Get"}
```

多一个 `title` 键，跟那个两键字面量永远不相等。也就是说，这条读起来像「守住了空壳」的断言，
在补丁前和补丁后都为真，**永远不可能失败**。当时救场的只有下一行的 `$ref` 断言（它确实红了）。

`research/openapi-dto-gap.md` 里那句「一个恒真的断言比没有断言更糟，因为它看起来像保护」——
同一个坑，在挡这个坑的测试里又踩了一次。

已改成对实质取值断言：

```python
assert response_schema.get("additionalProperties") is not True
```

重新证伪：摘掉模型注册后，这一行报 `AssertionError: assert True is not True`。现在两行都有牙。

## 6. camelCase alias 与 `Literal` —— 正确

alias 由 `ResponseModel` 的 `alias_generator` 统一生成，输出 schema 里逐个核过：
`packageName` / `timeNodes` / `volumeId` / `wordCount` / `timePointId` / `tailFollowing` / `lineId` /
`parentId` / `textRefs` / `chapterId` / `beatId` / `useWhen` / `existsFrom` / `existsUntil` / `aId` / `bId`，
与 `load_work` 实际发出的键一致（往返相等已经机器证过一遍）。

`TextRef.from_` 用 `Field(alias="from")` 显式指定。这里有个容易踩空的细节：pydantic v2 中显式 `alias`
默认带 `alias_priority=2`，不会被 `alias_generator` 覆盖；而且就算被覆盖，
`"from_".split("_") == ["from", ""]` 生成出来也还是 `"from"`，两条路都对。输出 schema 里确认是 `from`。

有限取值全部收成了 `Literal`，schema 里是真 `enum` 而不是裸 `string`：

```
TimeNode.kind    -> ["point", "folder"]
ContextItem.kind -> ["focus", "neighbor", "retrieval", "setting", "material", "plan"]
ThreadEntry.role -> ["author", "assistant"]
ThreadEntry.kind -> ["note", "candidate", "analysis"]
```

四处与 `types.ts` 的字面量联合逐个相同，没有遗漏。`Concept.type` / `Relation.type` 在 `types.ts` 里就是
开放的 `string`，保持 `str` 正确。

## 7. 测试数 51 → 52 —— 没有既有测试被改松

`test_contract.py` 的 diff 是纯 `+16/-0`，整个 `backend/` 的 diff 只有 `app.py` 里那 2 行删除（见第 4 节）。
没有断言被删、被放宽或被改成更弱的比较。

## 8. 我做的改动

只动了 `backend/tests/test_contract.py`，两处，53 passed：

1. **修死断言**（第 5 节）。`!= {两键字面量}` → `.get("additionalProperties") is not True`。
2. **补 `test_work_model_still_describes_what_load_work_returns`**。这是第 3 节那笔账的对冲：
   既然运行时不校验，就必须有一个地方保证「OpenAPI 文档没有在说谎」。做法是第 1 节的往返相等。
   已证伪：从 `Beat` 拿掉 `color` 一个字段，这条立刻红。

两处都是测试层，不改响应形状、不改产品行为、不动 `response_model` 的取舍，按第二条判据自行决定并在此记账。

## 9. 交给前端评审线的一件事（我不能动 `frontend/`）

后端这半边完成了，**前端那半边还没跟上**，当前 `backend-backfill` 上是红的：

- `frontend/src/api/schema.ts` 仍是补丁前生成的，`/work` 200 还是 `{ [key: string]: unknown }`。
  后端 OpenAPI 已经变成 `$ref: Work`，所以 `npm run api:check` 必然失败，`npm run verify` 连带红。
- `frontend/src/api/contract.ts:46` 的绊线 `_TransportShapeIsStillUntyped` 仍然武装着。它的设计就是
  「后端一加响应模型就编译失败，提示删掉我」—— 现在正是那一刻。

需要前端跑 `npm run api:generate`，删掉绊线，让 `_WorkFitsTheTransportShape` 第一次真正有牙。
我没有在这个 worktree 里跑 `npm run api:check` 实证 —— 这里没装 `node_modules`，装它会写进
`frontend/`，而这条线不准动 `frontend/`。以上是按两侧文件内容对读得出的结论。
