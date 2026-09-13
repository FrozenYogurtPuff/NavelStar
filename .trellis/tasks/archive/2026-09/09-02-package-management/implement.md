# 波2 包管理：执行计划

`design.md` 第 7 节写着「这一波不写 `implement.md`」，理由是第 1–4 节还没裁。
那一节 2026-09-02 已经自己解除了前提，并留了两个前置条件：**先读 8.6（一个未封的洞）
和 8.7（一条没核的前提）**。这份文件在两个前置条件都清掉之后才写：

- **8.6 那个洞**：作者 2026-09-08 裁决 **「现在做，连 8.6 的洞一起封」**，
  封法采用 8.6 自己给的那条建议（后端切包时代次 +1，随读回传，写带上，对不上 409）。
- **8.7 那条前提**（波1 最终走的是 A-甲 还是 A-乙）：**核过了，是 A-乙**。
  `frontend/src/session.tsx` 里 `lineId` 的类型是 `string | null`（`:180`、`:839`），
  不是 A-甲 那个形态。工作量落在较轻的那一支，类型系统会把消费者一个个点出来。

另有一条要写下来的：8 节那条「**前置：删卷时把卷内章一并置 `volumeId: null`**」
的裁决，**本波无对象**——今天这棵树上根本没有「删卷」这个功能
（全仓没有 `deleteVolume`，`/volumes/{volume_id}` 底下只有一条 `PUT .../outline`）。
这条裁决要**原样搬到将来真做删卷的那张单子上**，不是在这里被砍掉的
（「延后不是取消」）。

---

## 分工与顺序

两侧并行，中间有一处**硬的**先后依赖。

```
BE ──┬─ works_root()             ─┐
     ├─ POST /packages   建包      │
     ├─ GET  /packages   列包      ├─→ 提交 ─┐
     ├─ POST /packages/select 切包 │         │
     └─ 包代次（中间件 + 全局依赖）─┘         │
                                              ↓
FE ──┬─ 第一截：判断层 + 名字校验（不碰后端形状）
     └─ 第二截：npm run api:generate → 三条路由接线 → 面板 → 排空/切包 → 代次
```

**依赖是 `api:check`。** `frontend/scripts/openapi.mjs` 直接 import 后端的 FastAPI app
导出 OpenAPI，和 `src/api/schema.ts` 比对；`npm run verify` 第一步就是它。
后端一加路由，`schema.ts` 当场过期。而 `writes.ts` 的每一个请求体都是从
`schema.ts` 上取的类型（`Body<O>`），`api/contract.ts` 还拿它和 `types.ts` 双向对齐。
所以前端第二截**必须**排在后端提交之后，第一件事是 `npm run api:generate`。

---

## 后端

### B1　作品根目录

`backend/settings.py` 里加 `works_root()`，与 `user_settings_path()`（`:28`）**形状对称**：

| 顺位 | 来源 |
| --- | --- |
| 1 | `NAVELSTAR_WORKS_HOME` 环境变量 |
| 2 | `settings.json` 里的 `worksRoot` |
| 3 | `~/NavelStar/`（首次使用时 `mkdir -p`） |

三个位置为什么被排除（仓库内 / `~/Documents/` / `~/.local/share/`），见 design 8.1，
不重新论证。覆盖口不能省：本项目自身长在 `/Volumes/YumePower/` 上。

**已知缺陷，同批修**：`normalize_user_settings()` 在 `version == 1` 那一支
（`settings.py:85`）返回的是一个只含 `version` / `activeProfile` / `profiles` 的新字典，
**原文件其余顶层键全丢**——`worksRoot` 会被静默吃掉。v2→v3 那一支用
`result = dict(value)`（`:96`），不丢。这是读代码读出来的，先写测试钉住再修。

### B2　`POST /packages`　建包

body 只给名字，后缀由程序加（`PACKAGE_SUFFIX`）。落地为
`<works_root>/<name>.navelstar`，走现成的 `storage.create_package`。
名字里自己写了 `.navelstar` → 400，话术说明后缀由程序加。

**两道守卫，缺一不可**：

1. 名字必须真的是名字：含 `/`、`\`、`os.sep`、`os.altsep`，或等于 `.` / `..`，
   或空串 / 纯空白，或以 `.` 开头 → 400。
2. 文件系统兜底：`root = works_root().resolve()`，
   `candidate = (root / f"{name}{PACKAGE_SUFFIX}").resolve()`，
   `candidate.parent != root` → 400。

第 2 道不是第 1 道的重复：`root` 或 `name` 底下有软链时，只有 `resolve()` 之后比
父目录才看得出来它落在别处。**守卫不能只放在 `storage._package_root()`（`:185`）里**
——那个函数只检查后缀，`../evil.navelstar` 照样过。

### B3　`GET /packages`　列包

design 8.3 的四条边界，一条都不许少：只列一层不递归；只回以 `.navelstar` 结尾的
**目录**；只回名字（不回绝对路径）；不接受任何来自请求的路径参数。
works root 不存在时回空列表，不 500，也不在 GET 里 `mkdir`（读不该有副作用）。

### B4　`POST /packages/select`　切包

**包身份走 body，不走 query string。** 这是 design 8.4 钉死的一条，
兑现的是 `.trellis/spec/backend/logging-guidelines.md:24-26` 那条
「Known gap: uvicorn's access log」——它当初就写明了要在这一波还掉。
兑现之后回去把那段改写成已关闭，保留「当初为什么留着」的那半句。

名字过 B2 同一套守卫（同一个函数，不抄第二份）。目标必须已经是一个包：
走 `storage.package_db_path()`，`PackageNotFoundError` 由现成的全局处理器翻成 404。
**切包绝不建包**——名字打错的后果是 404，不是磁盘上多一本空书。
成功后设 `app.state.default_package`，并把代次 +1。

### B5　包代次（封 8.6）

- `app.state.package_generation`，`create_app` 里初始化为 `0`，切包成功时 +1；
  进程内的，不落盘。
- **走请求头 / 响应头**，名字 `X-NavelStar-Package-Generation`，两个方向同名。
  为什么不是 body：写请求的模型全是 `extra="forbid"`，加字段等于改五十多个模型。
  为什么不是 query：等于改五十多个路由签名。
  为什么头是现成的路：`app.py:635-639` 已经有 `x-agent-thread-id` /
  `x-agent-now-time-id` / `x-agent-focus` 三个自定义头的先例。
  头里只有一个整数，不含包名，access log 照不到。
- **回**：一个中间件，给每个响应盖上这个头。
- **收**：一个新的全局依赖，形状照抄 `history_write_guard`（`app.py:381`），
  与它并列挂在 `create_app` 的 `dependencies=[...]`：
  - 只管 `POST` / `PUT` / `PATCH` / `DELETE`；
  - 路径以 `/packages` 开头的豁免（切包那一笔天生带的是旧代次）；
  - **头缺席就放行**——有意的，不是漏：curl、测试、任何不参与这套约定的客户端照旧能用。
    它挡的是「同一个前端的另一个标签页」，那个标签页一定会带。**这条代价写进代码注释**；
  - 带了但对不上：**409**，`{"error": "package_switched", "detail": "…"}`，
    detail 是给作者看的人话（前端原样显示），不许出现「generation mismatch」；
  - 带了但不是整数：400，不要 500。

### B6　路由普查

`backend/tests/test_contract.py:262-283` 是一条**集合相等**断言，今天钉住 75 条路由，
本波之后是 **78**。优先给三条新路由真的响应模型、进 `:230-258` 那个 `expected` 字典
（那个循环会顺带检查 `additionalProperties is not True`）；退回 `:269-283` 的显式集合
时要在提交说明里写清为什么退回。

---

## 前端

### F1　第一截（不依赖后端）

- **切包能不能按**：纯函数，放 `packages/` 下的判断文件，**不放 `.tsx`**
  （`PackagePanel.tsx:20-33` 把这条规矩写死了：判断和界面分开，
  同 `history/HistoryPanel.tsx`）。规则：切到自己身上 → 不能；
  `saveStatus === "saving"` → 不能（正在排空）；`saveStatus === "error"` → 不能，
  并说明「还有内容没保存成功」。
- **新建的名字校验**（前端这一侧）：空 / 纯空白 / 含 `/` `\` / 以 `.` 开头 /
  自己写了 `.navelstar` → 当场说话，不发请求。**前端挡不住的不假装挡住**
  （重名、works root 不存在、磁盘满），一律等后端说话并原样显示。

### F2　第二截（后端提交之后）

1. `npm run api:generate`，把重新生成的 `src/api/schema.ts` 一起提交。**不许手改。**
2. 三条路由接进写入层，请求体类型从 `schema.ts` 取。**包名只在 body，任何一处
   都不许拼进 URL。**
3. `PackagePanel.tsx` 上加一段「当前作品」：现在开着哪一部 + works root 里的名单 +
   一颗「切换」+ 一个新建（建完直接切过去）。
   **屏幕上不出现绝对路径**，也不做文件对话框（design 8.3 由 8.2 消解）。
4. 切包那条路，顺序不许改：`queue.flush()` → 等 `saveStatus` 回到 `saved` / `idle`
   （这期间按钮禁用，`error` 就停下说话）→ `POST /packages/select` →
   走 **`afterWorkReplaced`**（`variants/VariantA.tsx:503`）当它的**第四个调用方**
   （前三个是还原 `:518`、包导入 `:525`、TXT 导入 `:563`），`undoInHistory: false`。
   **不另起一条重载的路**：`reloadWork()` 里那十个槽一个不落地换已确认值
   （`session.tsx:3243-3246` 说了漏一个的后果），重写一条一定会漏。
   `Work.packageName`（`types.ts:362`）从路径派生、从不存储，
   由那次 `fetchWork()` 带回新的一份（design 6）。
5. 代次，只碰两个文件：`client.ts:68` 读回来时从响应头取那个整数存起来
   （头缺席就当没有，**别存 `0`**——`0` 是一个真的代次）；
   `writes.ts:183` 那唯一一个写用的 `fetch` 把它挂上（手里没有就不挂）；
   `writes.ts` 的失败分类里加一条 409，话术是人话
   （参照 `writes.ts:201-213 failureOf` 和 `writeQueue.ts:336 failureSentence`）。

### F3　被本波推翻的那条理由

design 第 0 节点名了这件事。**只有三处**说的是同一句话：
`api/searchIndex.ts:115-116`、`api/settings.ts:379`、`api/settings.ts:521-522`
——「`?package=` 不传：后端有默认选中包，多传一个参数就是多一处能和它分家的地方」。

**结论没被推翻，理由被推翻了**：依然不传，但那个包不再是启动时定死的，
可以在运行中被切包请求换掉；而「多一处能和它分家」这个担心**变大了**，
另一头由代次兜着（真分了家就是 409，不是默默写进另一部书）。改的时候保留
「当初为什么这么写」的那半句再接上新的。

另有四处**没有被推翻，不动**（说的是后端那个参数存在，本波不取消它）：
`writes.ts:831`、`settings.ts:111`、`settings/panel.ts:350`、
`manuscriptExport.test.tsx:16`。

---

## 判据

一律写成「**让它发生，测试必须红**」，不是「加一个关于它的断言」。
把守卫拆掉/改坏，对应那条测试必须当场红；做不到红的，这条判据没被钉住。

### 后端

1. 逐个喂 `..`、`.`、`/`、`\`、`../evil`、`/etc/x`、空串、纯空白、`.hidden`、
   以及带 `.navelstar` 的名字 —— 每一个都 400，**而且磁盘上没有任何东西被创建**
   （跑前跑后各抄一份 works root 的 `iterdir()`，两份必须一样）。
   只查响应码的那一版，把守卫删掉照样是绿的。
2. 软链单独一条：works root 里放一个指向外面的软链目录，拿它的名字去建/切 →
   400，外面那个目录里什么都没多。
3. 列包四条边界各一个反例：二层的 `.navelstar`（不出现）、不带后缀的目录（不出现）、
   叫 `x.navelstar` 的**文件**（不出现）、正常的包（出现，且回的字符串里没有 `/`）；
   再加：请求里塞任何路径参数都不改变结果。
4. 切一个不存在的名字 → 404，works root 里没多出任何目录。
5. 切完 `GET /work` 回的是新包（断言 `title`）。
6. 读一次拿到代次 N → 切包 → **用 N 发一笔普通写入 → 409，且那笔没落到任何一个包的
   磁盘上**（断言数据，不只断言状态码）；用 N+1 发 → 成功。把代次守卫删掉，这条必须红。
7. 豁免面不许扩大：用过期代次发 `POST /packages/select` → 成功（否则切包自己锁死自己）；
   用过期代次发一条 `/settings/*` 的写 → 409（它是包内的东西）。
8. `worksRoot` 三层解析各一条；同时给环境变量和 settings.json 时取环境变量那个。
   **测试里不许真去碰 `~`。**
9. `settings.py:85` 那个丢键缺陷的测试（不管红绿，结果都要报）。
10. 路由普查从 75 更新到 78。

### 前端

11. 有一笔压在防抖里 → 点切换 → **那一笔必须在 `POST /packages/select` 之前发出去**
    （断言请求顺序，不是断言「flush 被调用过」）。删掉 `queue.flush()` → 红。
12. `saveStatus === "saving"` 时按钮禁用；删掉这个条件 → 红。
13. 有没保存成功的东西时不切。
14. 切完顶栏的作品名换成新那部；把 `reloadWork()` 降级成「只把横幅摆出来」 → 红
    （照 `packages/entry.test.tsx:302` 的写法）。
15. `reloadWork()` 回 `false` → 存好横幅 → 整页重载（照 `history/entry.test.tsx:269`）。
16. 切包的回执上**不许**长出「去历史版本里撤销」那颗按钮；改成 `true` → 红。
17. 代次对不上时那句人话出现在屏幕上，**且本地状态回滚到已确认值**。
18. 响应里没有那个头 → 后续的写不带这个头，一切照常。
    把「缺席就不挂」改成「缺席挂 0」 → 红。
19. 屏幕上任何一处都不出现绝对路径或包目录后缀。
20. 发出去的请求 URL 里不含包名（8.4 那条裁决的看门狗）；挪回 query string → 红。

---

## 验证命令

```
# 后端（NAVELSTAR_CONFIG_HOME 不能省：不给它会读到作者本人的真实服务商档案和 API key）
NAVELSTAR_CONFIG_HOME=$(mktemp -d) python3 -m pytest backend -q
ruff check backend

# 前端（第二截才跑得动 api:check）
cd frontend && npm run verify        # api:check → typecheck → test:run → build
```

**两套测试不许同时跑**：这台机器十个核，后端 pytest 和前端 vitest 并跑会出假红。

`NAVELSTAR_WORKS_HOME` 在测试里必须指到 `tmp_path`；**任何一条测试都不许在作者的
`~/NavelStar/` 底下建东西。**

---

## 回滚点

三个，每一个都是一次独立提交，单独回退不会让别的东西红：

1. **B1**（`works_root()` + `settings.py:85` 丢键修复）—— 没有路由，纯新增；
2. **B2–B4 + B6**（三条路由 + 普查更新）—— 回退它等于回到「只有开包没有建包」；
3. **B5**（代次）—— 中间件 + 一个全局依赖，回退它 8.6 那个洞重新打开，
   但其余功能照常工作（头缺席即放行，前端带着头也不会出错）。

前端两截各自一次提交，第二截依赖后端已提交（见开头的依赖说明）。
