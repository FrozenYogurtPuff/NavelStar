# 浏览器端到端

这里的每一条用例都起一套**真的**：真 seed 出来的空包、真的 uvicorn、真的 vite，
真的 chromium 打开真的页面。没有 `page.route`，没有 MSW，没有任何 fetch 打桩——
拦网络就不是 e2e 了，那只是在测前端对着一个自己编的后端说话。

## 跑

```bash
cd frontend
npm run e2e
```

第一次跑之前要装一次浏览器（只装 chromium，别装三套）：

```bash
npx playwright install chromium
```

实测：耗时 586s，下了 178.7 MiB + 94.7 MiB，在 `~/Library/Caches/ms-playwright/`
留下 `chromium-1234`（364M）和 `chromium_headless_shell-1234`（196M），合计约 560M。

`npm run e2e` 里先跑一遍 `tsc -p e2e/tsconfig.json`：根 `tsconfig.json` 的
`include` 只有 `src`，`e2e/` 在 `npm run typecheck` 眼里是不存在的。所以这一层自己
带一个 tsconfig，自己检自己。

**这一套不进 `npm run verify`。** verify 是每次改完都要跑的那一道，它必须快、必须
不依赖浏览器和 Python 环境；e2e 是另一件事，单独跑。

## 每一次跑，自己起一套世界

`lib/world.ts`。一条用例一套，跑完整个删掉：

- `<tmp>/工作.navelstar` —— `python3 -m backend.seed` 出来的**空包**（不加
  `--sample`）。丙 #9 要的就是「从起名开始」，一个已经有书名有章的包会让「起名」这
  一步变成「改名」。
- `<tmp>/config` —— 见下面的安全线。
- uvicorn 和 vite 各占一个**内核现给的空端口**（`lib/ports.ts` 绑 0 号口问出来的）。

**临时目录在系统的 temp 下，不在仓库里。** 一是它压根进不了 git；二是 vite dev 盯
着自己的 root 看，包要是放在 `frontend/` 里面，后端每写一次 `work.sqlite3` 都可能
把页面刷掉——用例于是会以一种和它要问的事毫无关系的方式变红。所以 `.gitignore` 里
**没有**「临时包目录」那一条：不存在这样一个目录。

`.gitignore` 里加的是 playwright 自己留下的东西：`test-results/`、
`playwright-report/`、`.playwright-artifacts-*/`。trace 里带着页面截图，一个都不进
git。

## 安全线：绝不许碰作者真实的全局设置

`backend/settings.py` 的 `user_settings_path()` 在没有 `NAVELSTAR_CONFIG_HOME` 时
落在 `~/.config/navelstar/settings.json`。**作者真实的 provider 档案和真实的 API
key 就在那个文件里**，那个文件在这台机器上是真的存在的。一套会起真后端、界面上又
点得到设置面板的 e2e，只要继承了空环境，跑一次就把作者的真 key 改写掉。

所以起后端那一步设 `NAVELSTAR_CONFIG_HOME` 指向本次的临时目录。而这件事**不靠记
得**，有三道守卫（`lib/guards.ts`）：

1. **起跑前**（`global-setup.ts`）：问后端源码自己 `user_settings_path()` 在不设那
   个变量时是哪一条，把那份文件的 sha256 记下来。路径不在 TypeScript 里抄一遍——
   抄一遍就有了两份说法，规则改动的那天绊线会盯着一个没人写的路径。
2. **浏览器出现之前**（`lib/world.ts`）：`GET /settings/model` 拿 `configPath`，断
   言它等于 `<tmp>/config/settings.json`。断的是**那个进程拿到的环境**，不是我这边
   手里的那个字符串——问后者等于问「我记得设了吗」。
3. **真写一次**（`safety.spec.ts`）：`PUT /settings/provider`（keyless，不带任何
   key），然后看磁盘——新文件出现在临时目录里，作者那份 sha256 没变。`configPath`
   是后端**说**的，多出来的那个文件是它**做**的。
4. **跑完**（`global-teardown.ts`）：再对一次指纹。

守卫的失败信息里**一个字节的文件内容都不打印**——那份文件里就是不能泄出去的东西
（PRD 5.2）。只说「变了 / 从无到有 / 从有到无」。

另外 `XDG_CONFIG_HOME` 也一起指向临时目录：`user_settings_path()` 有两道门，第一道
没设时会走第二道，而作者本机的 `XDG_CONFIG_HOME` 是真的。两道都堵上之后，拆掉第一
行仍然会被第 2 道守卫抓住（后端报出来的 `configPath` 不再等于本次那条），**而拆的
那一刻作者的真文件也仍然是安全的**。守卫是用来发现错误的，不是用来兜住后果的,两件
事都要有人做。

## Python

`lib/python.ts` 读 `NAVELSTAR_PYTHON`，缺省 `python3`。起后端之前先自检一句
`-c "import fastapi, uvicorn"`，不过就**报错退出**，错误里点名这个变量和一条本机已
知能用的路径。

**不静默降级，不 skip。** 环境不对是一个要修的事实，不是一个可以跳过的格子。

## vite，不是 vite preview

选了 `vite`（dev server）。两个理由：

1. `vite.config.ts` 里只有 `server.proxy`，**没有 `preview.proxy`**。用 preview 就
   得为了测试去改产品的构建配置——那是「为了测试造产品路径」，本单明令不许。
2. dev 直接从源码起。用例红了，红的是源码，不是某个不知道什么时候构建出来的
   `dist/`。

## IPv6：127.0.0.1 就够，不需要 `[::1]`

有一条旧笔记说「vite 只听 IPv6」。**在这套里不成立**，但要说清为什么：vite 缺省
`--host localhost`，而 `localhost` 在本机先解析成 `::1`，所以从 `127.0.0.1` 敲门会
吃闭门羹——旧笔记看到的多半是这个。

这里显式起 `vite --host 127.0.0.1 --port <空口> --strictPort`，uvicorn 也是
`--host 127.0.0.1`，`page.goto` 走 `http://127.0.0.1:<port>`。多次实测直接通，**一
次都没用到 `[::1]` 兜底**。

端口是每次现问内核要的（实测拿到过 55295、55496 这种），**不碰 5173**——作者可能正
开着 dev server，而 `vite.config.ts` 是 `strictPort: true`。端口被占从来不是 skip
的理由，这里的做法是压根不去抢那一个。

## 四件不许做的事

1. **拦网络 = 没做 e2e。** 没有 `page.route`、没有 MSW、没有 fetch 打桩。每一次请
   求都真的走到 uvicorn。
2. **skip 是最贵的绿。** 浏览器没装、端口占了、python 不对、后端没起来——一律
   fail。没有 `test.skip`、没有 `test.fixme`、没有吞掉异常的 try/catch。
   `playwright.config.ts` 里 `retries: 0`：红了就是红了，不许重跑洗白。
3. **硬等时间不是等。** 除 `restore.spec.ts` 里那一处（就地写了为什么），其余一律
   等可观察状态。顶栏那颗保存点是先等「保存中」再等「已保存」——`idle` 和 `saved`
   在顶栏是同一个词，只等后者会问到一个上一秒就成立的绿。
   **但这一招不是到处能用。** `apply-change-set.spec.ts` 铺场那几步用不了它：那几步
   之前都先 `toBeVisible` 等了一下界面，等回来的时候「保存中」那一档早翻过去了（实测
   取样 44 次，44 次全是「已保存」）。那条用例改成 `expect.poll` 问磁盘——它问的仍然
   是一个真条件，成立就往下走，只是把「可观察状态」从屏幕换成了库里那一行；而那一步
   本来要的也正是「库里已经是这个样子」。
4. **认元素只认作者看得见的文字。** 没有 `nth(0)`，不按 DOM 顺序取。

## 收尾断言落在磁盘上

`lib/db.ts` 用 node 自带的 `node:sqlite` 只读打开 `<包>/work.sqlite3`（库是 WAL，
只读连接照样看得见还没 checkpoint 的提交；实测过）。不为了读一行再起一个 Python
进程。

界面说「已保存」是前端自己说的；API 回 200 是服务说的；**只有库里那一行是作品说
的**。

## 用例

| 文件 | 管的是 |
|---|---|
| `write-chain.spec.ts` | 丙 #9 / 父级 AC-P2：空包 → 起名 → 建线 → 建章 → 打字，四样都进库 |
| `restore.spec.ts` | 丙 #7：存一份 → 再改 → 还原 → 屏幕和库里都停在还原出来的那一段 |
| `safety.spec.ts` | 安全线本身 |
| `apply-change-set.spec.ts` | 丙 #5：真的建一张设定卡 → 真的提一条改描述的议 → 点「应用」→ `history/` 里那个快照**里的卡还是旧描述**。**当前在本分支上是红的**，红在 `backend/change_set.py` 的行序列化上（不归本单动），见「撞出来的两处」 |

## 还原之后写入链手里那份已确认状态：组件层守得住，浏览器层看不见

**先说变了什么。** 这一节上一版写着「`reloadWork` 在产品代码里零调用者」——**那句话
从这一笔起不成立了**。作者裁下来把还原接成 `session.reloadWork()`（`VariantA.tsx` 的
`afterRestore`），整页重载退成「读不回来」时的兜底路。所以下面这两条变异重新量过一遍。

| 变异 | 浏览器（`npm run e2e`） | 组件（`src/timeline.test.tsx`） |
| --- | --- | --- |
| 拆掉 `session.reloadWork()` 里的 `queue.resetConfirmed()` | 3 条**全绿**，`PW-EXIT=0` | **红 2 条** |
| 拆掉十个 `commit(...)` 里正文那一个（`chapterTextSlot.commit`） | 3 条**全绿**，`PW-EXIT=0` | **红 1 条** |

组件层红的是这两条：

- `回滚放回来的是还原后的那一份，还原前压在防抖里的字也不会再发出去`（两次变异都红）
- `还原把还原前那次失败的痕迹一并收起来`（拆 `resetConfirmed()` 时红）

**为什么浏览器这一层看不见。** 两条独立的理由，少哪一条都不足以解释：

1. **这个洞要「下一次写入失败」才现形。** 已确认状态错了，本身不改屏幕也不改磁盘；
   它错在**回滚的落点**上——回滚做的事就是「把本地状态放回已确认值」。
   `restore.spec.ts` 里没有一次写入是失败的，而且**不该**有：制造一次失败要么拦网络
   （那就不是 e2e 了，见上面「四件不许做的事」第 1 条），要么在产品代码里开一个只有
   测试用得上的失败注入口子（那是「为了测试造产品路径」，本套明令不许）。
   **为了让一条变异变红去开那个口子，代价比它买到的东西大。**
2. **还原那一刻链上是空的。** 用例第 ③ 步之后 `waitSaved` 已经等到「已保存」，合并器
   里没有压着的东西、也没有在途的请求。`resetConfirmed()` 里「作废在途 + 清合并器」
   那半，在这条用例里本来就没有可作废的东西。

所以结论是**分层的**，不是「没人守」：

- 这一格由 `src/timeline.test.tsx` 那一组守着。它们从这一笔起守的**不再是一段不会执行
  的代码**——`reloadWork()` 现在真的会在浏览器里跑。
- 浏览器这一层守的是**另一件事**：「还原之后，压在防抖里的旧内容没有把新包盖回去」。
  那一条是真的红过——丢字 bug 就是它撞出来的。

（上一版这里还记着一条：`VariantA.tsx` 的注释说「把 `reload()` 换成 `reloadWork()`，
这个文件其余一行都不用动」是错的。**那句话已经跟着这一笔删掉了**，实际要动的是横幅
的 state 提到 `TopBar`、成功之后关面板、以及保留兜底路——记在这里，免得下一个人以为
它当初就是对的。）

## `apply-change-set.spec.ts`：变更集从哪来，卡从哪来

「应用」这三个字只有在屏幕上真有一条提议时才出现，而 `/change-sets` **只有 GET**，
没有任何 POST 路由能造一条出来——正常情况下它只能由真模型跑出来。这套里不许起模型：
要 key、要网络、要钱，而且它每次说的话都不一样，那样的「初始状态」没法拿来当断言的
参照物。

### 变更集：走 `backend/e2e_fixture.py`，**这不算打桩**

`lib/world.ts` 的 `proposeDescriptionChange()` 起一个 python，import
`backend/e2e_fixture.py` 的 `create_change_set_fixture`。那个模块自己的 docstring 立
了一条纪律：**必须调 agent 用的同一个提议函数（`propose_description_change`），不许
自己拼 `collab.sqlite3` 的行或 SQL**。所以这里造出来的提议，和真模型提出来的那一条
**走的是同一条代码路径**——包括 `proposal_base` 在提议时刻抓下来的那份基准。

对着上面「四件不许做的事」逐条过：没有拦网络（这条提议是真的写进包里的，界面照样得
自己发 `GET /change-sets` 去取）、没有替换任何模块、没有 skip、没有按 DOM 顺序取元素。
它造的是一个**真的初始状态**，和 `python3 -m backend.seed` 造一个空包是同一类事。

**没用它的 CLI。** `python3 -m backend.e2e_fixture <包> <target> <新描述>` 的 `main()`
没有 `--thread-id`，`thread_id` 会落成一个随机的 `e2e-fixture-<uuid4>`。而变更清单那
一格是**按脉络取的**——`listChangeSets(threadId)` → `GET /change-sets?threadId=…`，
后端 `list_change_sets` 直接 `WHERE thread_id=?`；面板的焦点是章，
`threadIdForFocus(chapterFocus(id))` 拼出来的是 `chapter:<encodeURIComponent(id)>`。
脉络对不上，那条提议在界面上根本不出现。所以这里改的是**调用方式**（`python3 -c`
直接调那个函数，把 `thread_id` 递进去），不是那个模块——`backend/` 不归这一单动。

### 那张设定卡：在界面上真的建一张，不换带样本的 seed

两条路都行得通，挑了走界面，两个理由：

1. **`startWorld()` 的空包是共用的。** 换成 `--sample` 就得给这一条用例开一个岔，而
   「空包」这件事是 `write-chain.spec.ts`（父级 AC-P2「从起名开始」）压着的——一个已
   经有书名有章的包会让「起名」变成「改名」。为一条用例去松另一条用例的地基，不划算。
2. **「旧描述」得有确切所指。** 这条链最后一句问的是「快照里那张卡的描述**还是不是
   改之前那一句**」。那一句由用例自己敲进界面，它就是这条断言的参照物；换成样本包
   自带的一句，参照物就落在别人手里，样本改一个字这条断言的含义就跟着变。

代价是多走三步界面（世界观 → ＋ 新建设定 → 填标题和描述）。这三步本来也是作者的真实
路径，红了也是有意义的红。

## 这条用例撞出来的两处：整链根本不通

**写它之前预期的是「分层都有、整链没人咬」。实测不是——整链根本不通，而且断在两处。**

两处都是先在真服务上打出来的（真 uvicorn + 真包 + 真 HTTP），不是读代码读出来的。
两处都补上之后，这条用例在游离树上 **4 passed / PW-EXIT=0**；只补一处，它还是红的。

### 其一：变更清单在真服务上读不出来（**已修在源头**）

界面上那一格显示的是「清单没读出来 / 变更清单列表的响应形状不对」。原因不在前端：

| 路由 | 真服务实际回的键 | 生成的契约（`src/api/schema.ts`）声明的键 |
| --- | --- | --- |
| `GET /change-sets` | `thread_id` `round_id` `created_at` | `threadId` `roundId` `createdAt` |
| `GET /change-sets/<id>/items` | `set_id` `variant_group` `variant_index` `edited_by_author` | `setId` `variantGroup` `variantIndex` `editedByAuthor` |
| `GET /change-items/<id>` | 同上 | 同上 |
| `POST /history`（对照） | `createdAt` `packageTitle` | 一致，所以 `restore.spec.ts` 是绿的 |

`backend/response_models.py` 的 `ResponseModel` 带一个 camelCase 的 `alias_generator`，
契约因此声明的是 camelCase；但那几条路由都是 `response_model=None`（只在
`responses={200: ...}` 里挂模型作文档），FastAPI 于是不做序列化，直接把
`backend/change_set.py` 里 `dict(row)` 出来的 snake_case 发出去。同一个包里
`POST /history` 是 camelCase，因为 `backend/history.py` 自己就按 camelCase 出——
**这套的惯例是「模块出 camelCase，模型只负责写进文档」，`change_set.py` 是那个例外。**

前端这一侧没有可改的地方：`isChangeSetView` 逐字段查的正是契约声明的那些键，
给它加一层 snake 兜底等于让前端替后端的违约打掩护，而 `schema.ts` 里的类型仍然会
说谎。**修在源头**——`backend/change_set.py` 的行序列化。

**已修**：`change_set.py` 两个互不相干的出口（`_row()` 和 `list_change_sets()`，后者
根本不走 `_row`）各自补上 `_camel_keys()`，只改顶层——`target` / `payload` / `base`
在契约里是不透明对象，里面的 `chapter_id` 是前端依赖的，一个字没动。真正咬住这件事的
是 `backend/tests/test_response_shapes.py`：对这五条路由打真 HTTP，把响应体的键集和
`openapi.json` 里那条路由**指名的模型**的 `properties` 键集比。期望的键名一个都没手抄，
是运行时从 `/openapi.json` 读出来的。契约测试只读 `openapi.json`、从没看过响应体——
这就是一整套守卫在真实产品损坏上全绿的原因。

### 其二：`e2e_fixture` 单独起进程时，`load_work` 看不见任何设定卡（**已修在源头**）

`load_work` 的各段是**靠 import 副作用注册**的：`backend/cards.py` 末尾那句
`aggregate_assembler.register(_load_cards)` 只有在 `backend.cards` 被 import 过之后才
跑；没跑，`backend/storage.py` 的 `_load_unowned_sections` 那份占位就赢下来，
`concepts` / `relations` **恒为空列表**。

服务进程里这件事有人管：`backend/app.py` 顶上写着
`from . import cards as _cards  # noqa: F401  (imported for registrations)`。
但 `backend/e2e_fixture.py` 这条路进来的**没有**。于是 `proposal_base` 去
`load_work` 里找那张卡永远找不到，基线落成 `{"exists": false}`——提议一生下来就是死的，
面板照 `changeList.ts` 的 `missing` 那一档显示「目标已经找不到」，连「应用」都不出现。

实测（真服务上 `GET /change-sets/<id>/items`）：

```
"base": {"description": null, "exists": false, "id": "01M1…", "kind": "concept"}
```

而同一时刻磁盘上那张卡是在的，`id` 一模一样。

`backend/tests/test_e2e_agent.py` 碰不到这个坑，因为它第 13 行 `from backend.app import
create_app` 顺手把 `backend.cards` 带进来了——**这个洞只在「不经过 app 直接调 fixture」
的进程里张开**，而浏览器 e2e 正是那种进程。

**已修**：`backend/e2e_fixture.py` 自己补上了 `app.py` 那一行（那个模块本来就是 e2e
脚手架、不在产品路径上），`lib/world.ts` 的 `PROPOSE_SCRIPT` 里那句调用方绕行随之删掉。

守卫是 `backend/tests/test_e2e_fixture.py`，它**必须**起一个干净子进程：`sys.modules` 是
整个 pytest 进程共享的，这套里十来个测试模块都 import `backend.app`，谁先跑谁就把
`backend.cards` 塞进 `sys.modules` 给所有人用——同进程里断言这件事，无论
`e2e_fixture.py` 里有没有那句 import 都是绿的。那个子进程只 import
`backend.e2e_fixture`，并且在 `sys.meta_path` 头上插了一个见到 `backend.app` 就抛的
finder，让「没 import app」是**做不到**而不是「但愿没有」。
