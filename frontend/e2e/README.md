# 浏览器端到端

这里的每一条用例都起一套**真的**：真 seed 出来的空包、真的 uvicorn、开跑前从当前源码打包好的页面，
真的 chromium 打开它。没有 `page.route`（只有一处例外，见「四件不许做的事」第 1 条），没有 MSW，没有任何 fetch 打桩——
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
带一个 tsconfig，自己检自己。紧跟着 `scripts/e2e-floating-promises.mjs`：e2e 里返回
Promise 的调用单独成句、没有 `await` 的，一处就失败（为什么见下面「worker 不许堵事件
循环」）。

开跑前 `global-setup.ts` 先从当前源码打包一次页面（`vite build`，几秒），打不出来整套一条都不跑；为什么、怎么保证不测到旧的，
见下面「页面：开跑前打包好的，不是开发服务器」。查问题时切回开发服务器：

```bash
NAVELSTAR_E2E_DEV=1 npm run e2e -- e2e/xxx.spec.ts
```

页面报错的调用栈是打包后的位置（`assets/index-….js:行:列`），换回源码行：

```bash
pbpaste | node scripts/e2e-map-stack.mjs        # 缺省读 test-results/.web-*/default 里那份 source map
```

**这一套不进 `npm run verify`。** verify 是每次改完都要跑的那一道，它必须快、必须
不依赖浏览器和 Python 环境；e2e 是另一件事，单独跑。

## 每一次跑，自己起一套世界

`lib/world.ts`。一条用例一套，跑完整个删掉：

- `<tmp>/工作.navelstar` —— 默认由 `python3 -m backend.seed` 造**空包**（不加
  `--sample`）。丙 #9 要的就是「从起名开始」，一个已经有书名有章的包会让「起名」这
  一步变成「改名」。只有必须验结构类提议的 `startSampleWorld()` 显式加 `--sample`；
  `startWorld()` 的缺省起点不变。
- `<tmp>/config` —— 见下面的安全线。
- uvicorn 和发页面的那个轻服务（`lib/webServer.ts`；`NAVELSTAR_E2E_DEV=1` 时是 vite）各占一个**内核现给的空端口**（`lib/ports.ts` 绑 0 号口问出来的）。

用例还能把这一套世界的**后端真的停掉、再原地起回来**：`world.stopBackend()` /
`world.startBackend()`。这是本套造「一笔写入没存住」的唯一办法——不许拦网络（下面第
1 条），所以只能让 `/api` 那一端真的不在。停掉之后页面照样活着（页面是那个轻服务发的，
它没停），作者照样打得了字，只是每一笔写入都撞在反代回的 503 `backend_unreachable` 上——
同 `vite.config.ts` 自己那句 `proxy.on("error")`（`lib/webServer.ts` 照它做，见下面「页面」那一节）。起回来的是同一个端口、同一个
包、同一份 env，`startBackend()` 会等到它真的应答得了 `/work` 再返回（等不到就抛，
不跳过），并且**重新核一次安全线**——那条线对每一个后端进程都成立，不是只对开场那
一个。两个方法的完整说明在 `lib/world.ts` 的 `World` 类型上。

要的是「读回来得晚」而不是「读不回来」时，用 `world.pauseBackend()` / `world.resumeBackend()`：
整个后端进程组 `SIGSTOP` / `SIGCONT`。停住的那一段请求照旧落到 uvicorn 的端口上排着，续上之后
由它原样回——同样没有一行测试代码站在请求路上，只是把「晚到多少」从运气变成用例说了算
（`proposal-groups.spec.ts`「清单还没读回来」那一条：作者机器一忙，点合成卡上一行，卡读回来之前的滚动就落空）。

**临时目录在系统的 temp 下，不在仓库里。** 一是它压根进不了 git；二是 vite dev（作者的 5174、`NAVELSTAR_E2E_DEV=1`）盯
着自己的 root 看，包要是放在 `frontend/` 里面，后端每写一次 `work.sqlite3` 都可能
把页面刷掉——用例于是会以一种和它要问的事毫无关系的方式变红。所以 `.gitignore` 里
**没有**「临时包目录」那一条：不存在这样一个目录。

`.gitignore` 里加的是 playwright 自己留下的东西：`test-results/`、
`playwright-report/`、`.playwright-artifacts-*/`。trace 里带着页面截图，一个都不进
git。

## 安全线：绝不许碰作者真实的全局设置

`backend/settings.py` 的 `user_settings_path()` 在没有 `NAVELSTAR_CONFIG_HOME` 时
落在仓库（运行文件夹）的 `data/settings.json`（2026-09-29 之前是 `~/.config/navelstar/`）。**作者真实的 provider 档案和真实的 API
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

另外 `NAVELSTAR_HOME`（运行文件夹）也一起指向临时目录：`user_settings_path()` 有两道门，
第一道没设时落到运行文件夹下的 `data/settings.json`，而仓库自己那份是真的。~~第二道原来是
`XDG_CONFIG_HOME`~~（2026-09-29 设置搬出用户目录，XDG 不再管用）。两道都堵上之后，拆掉第一
行仍然会被第 2 道守卫抓住（后端报出来的 `configPath` 不再等于本次那条），**而拆的
那一刻作者的真文件也仍然是安全的**。守卫是用来发现错误的，不是用来兜住后果的,两件
事都要有人做。

## Python

`lib/python.ts` 读 `NAVELSTAR_PYTHON`，缺省 `python3`。起后端之前先自检一句
`-c "import fastapi, uvicorn"`，不过就**报错退出**，错误里点名这个变量和一条本机已
知能用的路径。

**不静默降级，不 skip。** 环境不对是一个要修的事实，不是一个可以跳过的格子。

## 页面：开跑前打包好的，不是开发服务器

（单子 GATEFAST，CONTROL 12-22。）每个世界起一个轻服务（`lib/webServer.ts`，一个独立的 node 进程）发**这一次开跑前从当前源码打包好的**
页面，`/api` 转给这个世界自己的后端。~~每个世界起一个 vite 开发服务器、页面现编译~~：页面现编译占了整套的大头——同样 73 条，开发服务器
249 / 228 秒，打包好的页面 125 秒（CONTROL 试跑）；整套的数见 `worker-out/gatefast/report.md`。

~~选 `vite` 不选 `vite preview`~~ 的两个理由，现在各有解法：

1. ~~`vite.config.ts` 里只有 `server.proxy`，没有 `preview.proxy`，用 preview 就得为了测试去改产品的构建配置~~——不用 preview，也不改
   `vite.config.ts`。`/api` 那一层由 `lib/webServer.ts` 自己转，逐格照 `server.proxy["/api"]` 做（对的是 vite 7.3 打进去的 http-proxy-3
   和 `vite.config.ts` 的 `configure`）：去掉 `/api` 再转、`Host` 换成后端的、每一笔新开一条带 `Connection: close` 的连接；后端连不上回
   503 `backend_unreachable`；回包写到一半后端断了，把浏览器那头也断掉；浏览器那头先走了，到后端那一条也断掉；body 一块一块转（推送流、
   协作那一轮的流）；不设超时（`pauseBackend()` 时请求在这里等着）。别的路径照**产品自己出页面的样子**发（`backend/app.py` 的
   `_serve_web`：是文件就出文件、不认识的回落 `index.html`，`assets/` 下 immutable、别的 no-cache + etag）。
2. ~~dev 直接从源码起；preview 跑的是 `dist/`，一条红还要先排除「构建产物是旧的」~~——不用 `dist/`，也不认上一次的：
   - `global-setup.ts` 每次开跑都重新打（`lib/web.ts` 的 `buildWebForRun`），打进 `test-results/.web-<这一次的号>/`。playwright 在
     `globalSetup` 之前把 `test-results/` 整个清空，里面只可能是这一次打的。
   - 打包失败就抛，整套一条都不跑、退出码非零。没有退回去用上一次的那条路。
   - 世界只认这一次交下来的那一份（`NAVELSTAR_E2E_WEB_ROOT`，加目录里那张号牌对得上 `NAVELSTAR_E2E_WEB_RUN`），对不上就抛。
   - 刀（`worker-out/gatefast/knife/`）：游离树里改坏一处产品源码、不手动打包直接跑对应用例 → 红；把「每次都重新打」拆成「有上一次的就用」
     再跑一遍 → 绿（测到旧的了），说明前一条红是重新打包换来的。

打包用的就是 `vite.config.ts` 原样，命令行上只多给 `--outDir` 和 `--sourcemap`：产物里的代码和出包那一份一样，多的只是 `.map` 文件。
红了要读：开着开发者工具（`--debug`、`PWDEBUG=1`）看得到源码；控制台、`pageerror` 的调用栈用 `scripts/e2e-map-stack.mjs` 换回源码行；
或者 `NAVELSTAR_E2E_DEV=1` 切回开发服务器重跑那一条。

**页面是哪一版要另打一份**：版本号（`VITE_APP_VERSION`）是打包时写死的，开发服务器每次现读。要别的版本的用例在 `lib/web.ts` 的
`WEB_BUILDS` 里登记一份（开跑前一起打），起世界时点名（`startSampleWorld({ web: "version-local-42" })`，`stale-page.spec.ts`）。

**开发版和打包版不一样的地方**（逐个看过，整套在打包版上全过；`NAVELSTAR_E2E_DEV=1` 照旧能跑）：
- `import.meta.env.DEV`：只有 `src/main.tsx` 那条标注工具栏。开发版 e2e 本来就 `VITE_AGENTATION=off` 关着，打包版里整段摇掉，一样。
- StrictMode：开发版副作用挂两遍（先卸再挂），打包版一遍。`stale-page.spec.ts`「问了几次版本」、`save-reliability.spec.ts`「只开一页那一句一次都不出现」
  本来就写成两边都成立的说法。
- vite 的 CORS 头（`Access-Control-Allow-Origin`）、热更新的 WebSocket（`/@vite/client`）：打包版没有，产品（后端同源出页面）也没有；没有用例看它们。
- 样式：开发版由 js 现插 `<style>`，打包版 `<head>` 里一条 `<link>`，页面一出来样式就在。

## IPv6：127.0.0.1 就够，不需要 `[::1]`

有一条旧笔记说「vite 只听 IPv6」。**在这套里不成立**，但要说清为什么：vite 缺省
`--host localhost`，而 `localhost` 在本机先解析成 `::1`，所以从 `127.0.0.1` 敲门会
吃闭门羹——旧笔记看到的多半是这个。

这里发页面的轻服务只听 `127.0.0.1`（开发版显式起 `vite --host 127.0.0.1 --port <空口> --strictPort`），uvicorn 也是
`--host 127.0.0.1`，`page.goto` 走 `http://127.0.0.1:<port>`。多次实测直接通，**一
次都没用到 `[::1]` 兜底**。

端口是每次现问内核要的（实测拿到过 55295、55496 这种），**不碰 5173**——作者可能正
开着 dev server，而 `vite.config.ts` 是 `strictPort: true`。端口被占从来不是 skip
的理由，这里的做法是压根不去抢那一个。

## 四件不许做的事

1. **拦网络 = 没做 e2e。** 没有 `page.route`、没有 MSW、没有 fetch 打桩。每一次请
   求都真的走到 uvicorn。
   **要一笔写入失败，就把后端真的停掉**（`world.stopBackend()`），别去替换请求。
   这不是这一条的例外：地址没换、路径没换、没有一行测试代码站在请求路上；停掉之后
   回 503 的是反代（`lib/webServer.ts`，照 `vite.config.ts` 里产品自己的 `proxy.on("error")` 做）。老实说清一件事：
   这一层的 503 是反代回的，不是 uvicorn 回的——作者在开发版（5174）上关掉后端撞见的是 vite 那一条同样的反代；
   解压即用版是后端同源出页面，后端关了页面也没了。
   **唯一一处例外**（CONTROL 10-20 认可，别处照旧不许）：`inline-edit-proposal.spec.ts` 的
   `holdListReadsAfterSave`。它问的是「存上了、清单还没读回新的那一份时点『应用』」，要把**存之后那一趟清单重读**
   拖晚：只截那一趟（`GET /change-sets?…&includeItems=true`），写的那一趟（PATCH / 恢复原稿）不碰；`route.fetch()` 当场问
   后端，回包一个字不改，晚一点再 `fulfill`；放行之后当场撤掉（`unrouteAll`），之后的请求一趟都不截。`world.pauseBackend()` 做不到：要在 PATCH 回来以后、那一趟重读被回答
   之前（几十毫秒）把后端停住，是在和后端赛跑，停早了 PATCH 也回不来，停晚了重读已经回来了。
   **BASECHECK 那几条**（CONTROL 11-25，单子 order-base-check 第 4 步明写「拦住那一笔保存」）：`base-check.spec.ts` 的 `holdNextPut` 只压住 A 那一页发出的
   **下一笔** `PUT`（章纲 / 正文那一格），等 B 在另一个浏览器环境里把同一格存上，再 `route.continue()` 原样放给后端——地址、请求体一个字不改，回包也是后端
   自己回的（409 `base_changed`）；放行以后当场 `unrouteAll`。`pauseBackend()` 做不到：B 和 A 用的是同一个后端，停住它 B 也存不上。
2. **skip 是最贵的绿。** 浏览器没装、端口占了、python 不对、后端没起来——一律
   fail。没有 `test.skip`、没有 `test.fixme`、没有吞掉异常的 try/catch。
   `playwright.config.ts` 里 `retries: 0`：红了就是红了，不许重跑洗白。
3. **硬等时间不是等。** 全套只有两处固定时长，各自就地写了为什么，而且是同一个理
   由：**要等的是「一件本不该发生的事没有发生」**——没有任何可观察状态会为「它没
   发生」变一次，只能让那一轮防抖真的过去，再回头看。一处在 `restore.spec.ts` ⑥，
   一处在 `restore-confirmed-state.spec.ts` 第二条的收尾。**要再加第三处，先证明这
   件事真的没有可观察的对应物**；其余一律等可观察状态。顶栏那颗保存点是先等「保存中」再等「已保存」——`idle` 和 `saved`
   在顶栏是同一个词，只等后者会问到一个上一秒就成立的绿。
   **但这一招不是到处能用。** `apply-change-set.spec.ts` 铺场那几步用不了它：那几步
   之前都先 `toBeVisible` 等了一下界面，等回来的时候「保存中」那一档早翻过去了（实测
   取样 44 次，44 次全是「已保存」）。那条用例改成 `expect.poll` 问磁盘——它问的仍然
   是一个真条件，成立就往下走，只是把「可观察状态」从屏幕换成了库里那一行；而那一步
   本来要的也正是「库里已经是这个样子」。
4. **认元素只认作者看得见的文字。** 没有 `nth(0)`，不按 DOM 顺序取。

## worker 不许堵事件循环

**造包、造提议、造历史的帮手（`lib/world.ts` 的 `proposeToolRounds` 之类）都是异步的，调用方一律 `await`。** 10-06 之前它们是
`execFileSync`，同步跑 python。

那样写出过一条只在并行跑满时才红的偶发红：`names-merges.spec.ts`「连同它依赖的那几条一起采纳」第 154 行，测试自己那句
``fetch(`${world.baseURL}/api/work`)`` 报 `TypeError: fetch failed`、`read ECONNRESET`（10-06 be-plan-node-move、be-diff-stacked，
加上 fe 量并行那一轮，三次都是这一行；后端日志里根本没有这一笔请求，vite 一句报错都没打）。

根因是三件事碰在一起：

1. 起世界时 `waitForHttp` 用 Node 自带的 `fetch`（undici）探过 vite，那条连接是 keep-alive，留在 worker 的连接池里。
2. 这条用例覆盖了 `baseURL`（取 `world.baseURL`），所以 world 先起、浏览器上下文后建；建上下文这几秒里事件循环在转，探针那一下
   的响应收完，连接回到池子里，闲着。
3. 用例接着同步跑 python 造提议。机器闲着时 1–2 秒；并行跑满时 5–10 秒（10-06 量的，负载 55–170）。堵着的这几秒里 vite 那头空闲 5 秒（Node http 服务
   的默认 keep-alive）就把连接关了，这一头却不知道：事件循环没转，对面的 FIN 没人处理，undici 自己那个提前一秒清掉闲连接的定时器
   也没机会跑。堵完紧接着一句 `fetch`，拿的正是那条已经关掉的连接，对面回 RST。

量出来的（10-06，4 个 worker）：

| 复现 | 改前 | 改后 |
| --- | --- | --- |
| 同一套 fixture 顺序，用例里堵 6 秒再 `fetch`（改前是同步 sleep、改后是 `await` 一个 sleep 子进程），各 20 次 | 20 / 20 红 | 0 / 20 红 |
| 对照：同步只堵 3 秒（不到 5 秒），20 次 | 0 / 20 红 | — |
| 真用例那一条，各 20 次；整套 playwright 放 `nice 19`、另起 20 个 `nice 10` 的空转进程把 python 那一步拖过 5 秒（负载 160 上下） | 19 / 20 红（全是第 154 行 `ECONNRESET`） | 0 / 20 红 |

**不是产品的毛病**：vite 是开发服务器，空闲 5 秒关连接是 Node 的默认行为；请求根本没走到后端。也**不是**「该直连后端还是经
vite」的问题——uvicorn 的 keep-alive 缺省也是空闲 5 秒，直连它是同一个道理（这一条没单独量）。毛病在这一层：worker 手里攥着连接时把自己的事件循环堵了好几秒。
`fetch` 加 `connection: close` 补不全：那个头只管「这一次用完就关」，照样会去复用池子里已有的闲连接（实测过）；`page.request`
（Playwright 自己那个 keep-alive 的 Agent，默认不重试）是同一类，也管不到。所以修在「不堵」上：帮手里的 python 改成 `await`
一个子进程（`runPython`），事件循环照转，闲连接到点由这一头自己关掉，对面关了也当场知道。

改成异步之后，漏写一个 `await` 的坏法是另一种偶发红：用例在包还没造好的时候就往下走了。`tsc` 只管「`await` 写在非 async 函数
里」，管不到「该 `await` 没写」，所以 `npm run e2e` 里多了 `scripts/e2e-floating-promises.mjs` 那一道（故意删掉第 147 行那个
`await`，它报出那一行、退出码 1）。

**10-27 又撞了一次，这回加了检查**：规矩写在这里拦不住用例自己写同步调用——`paragraph-chain.spec.ts` 造提议那一步用的是
`execFileSync`，fe 模式下拉那一轮门槛满负载时红在它后面那一句 `fetch(/work)`（`read ECONNRESET`，单跑都绿）；同一种写法当时还有
五份用例（`pending-names`、`line-fields`、`pending-time-chain`、`pending-plan-chain`、`all-kinds-adopt-undo`）。拉长量过：python 那一步
多睡 6 秒，同步写法 5 / 5 红（全是那一句 `fetch failed` / `read ECONNRESET`），改成 `await` 以后 5 / 5 绿。六份都改成了
`execFile` + `promisify` 再 `await`，`scripts/e2e-no-sync-exec.mjs` 查 e2e 里不许出现 `execFileSync` / `execSync` / `spawnSync`
（按语法树认、注释里提到不算），`npm run e2e` 和 `npm run verify` 都跑它。`lib/` 里留着的两处（`python.ts` 的解释器自检、
`guards.ts` 问设置路径）在它的 `ALLOWED` 里点名到函数、写了为什么不会堵到别人：都跑在任何连接打开之前。

## 收尾断言落在磁盘上

`lib/db.ts` 用 node 自带的 `node:sqlite` 只读打开 `<包>/work.sqlite3`（库是 WAL，
只读连接照样看得见还没 checkpoint 的提交；实测过）。不为了读一行再起一个 Python
进程。

界面说「已保存」是前端自己说的；API 回 200 是服务说的；**只有库里那一行是作品说
的**。

## 用例

| 文件 | 管的是 |
|---|---|
| `base-check.spec.ts` | BASECHECK（保存时检查内容有没有过时，合同 `contracts/base-check.json`）：**两个浏览器环境**开同一本样书（同一个浏览器里后开的那一页只能看，D-2），A 在章纲 / 正文里打字、那一笔压在路上（`holdNextPut`，见「四件不许做的事」第 1 条），B 改同一格存上；放行 A → 409 `base_changed`，A 上横条和原地那一行说那一句、A 的字还在、书里是 B 的；没选之前 A 接着打字也不存；〔保留我的修改〕→ 书里是 A 的；〔改用最新内容〕→ A 的屏幕换成 B 的、不再发。另一条防误报：整本还原以后在被还原的那一章、章纲里接着打字，照常存上、一次都不撞。截图 `.tmp/base-check/`。**全套另有一道防误报守卫**（`lib/world.ts` 的 `expectBaseChanged`）：没声明要撞的用例只要后端回过一次 `base_changed`，收尾时就红，记录抄在 `test-results/base-changed-guard.log` |
| `write-chain.spec.ts` | 丙 #9 / 父级 AC-P2：空包 → 起名 → 建线 → 建章 → 打字，四样都进库 |
| `restore.spec.ts` | 丙 #7 前一半：存一份 → 再改 → 还原 → 屏幕和库里都停在还原出来的那一段（还原那一刻压在防抖里的字不会到点自己发出去） |
| `restore-confirmed-state.spec.ts` | 丙 #7 后一半：**还原之后，写入链手上那份已确认状态有没有跟着换世界**。两条各起一套世界，各自把后端真的停掉一次 |
| `history-panel.spec.ts` | 「历史版本」面板重做 H2a（作者 2026-09-30）：▤ 打开 → 手动保存（默认名、真回车，`POST /history` 只听不拦）→ 还原更早那一份 → 面板不关、多出「还原前」、回执点名它；1440×900 量 1040×760 两栏、700 宽单栏；几天前的那几份由 `lib/world.ts` 的 `seedHistory` 走后端自己的 `create_version` 造，量日期抬头吸顶、键盘走到的那一行滚进可视区；截图 `.tmp/history-h2a/` |
| `history-changes.spec.ts` | 「历史版本」H2b（后端 H1 的摘要 / 对照）：样例包上改一章 →「当前」那一行写着这一章 → 手动保存 → 再改 → 选刚存那一份、展开那一章看逐字对照（只有新加那一句带底色）→「和当前比」→ 还原 → 多出「还原前」；再切「本章」→ 只拿回这一章：非 GET 的请求**只有**两笔、先后不许反——先 `POST /history` 存一份「还原前」、再 `PUT /chapters/c1/text`（`page.on("request")` 只听），索引里多一份「还原前」、回执点名它，磁盘上别的章原样；改名、删掉一份手动的（索引那一行、快照文件都没了）。第二条造齐五种摘要（有改动、没差别、最早、前一份不在了、自己的文件不在了——最后一种是真删快照文件造的，要在第一次列出来之前删）；截图 `.tmp/history-h2b/` |
| `safety.spec.ts` | 安全线本身 |
| `apply-change-set.spec.ts` | 丙 #5：真的建一张设定卡 → 真的提一条改描述的议 → 点「应用」→ `history/` 里那个快照**里的卡还是旧描述**。曾经在本分支上是红的（红在 `backend/change_set.py` 的行序列化上，见「撞出来的两处」）；**2026-09-08 复量：已经绿了**，那一头修好了 |
| `all-kinds-adopt-undo.spec.ts` | T11-b：all-kinds 真 agent 轮生成合同里的 15 类卡；15 类逐张「应用 → 撤回」并用 `GET /api/work` 逐字段对回应用前；合并类也从真实 payload 与当前作品推导可见标题，不靠 DOM 顺序 |
| `collab-empty-book.spec.ts` | 空书也能协作（作者 2026-10-01）：新建的空包（`startEchoWorld`：后端是 `backend/e2e_fixture.py` 的 `echo-server`，回声模型的答话里说「这一轮钉在哪」，读的是后端真拼的开场）→ 创作页右边协作栏在 → 发两句、回答出来（钉在整本书上）→ 故事计划页同一条还在 → 建第一章 → 同一条接着发（钉在那一章上）→ 抬头只在第一轮和换了焦点的那一轮印「整本书 / 那一章」、库里三轮各带各的焦点 → 重开从目录点回来照样；截图 `.tmp/collab-empty-book/` |
| `collab-markdown.spec.ts` | 协作记录的 markdown 补全（作者 2026-10-02：「协作中markdown格式，支持渲染表格，支持四级小标题等」）：回声世界（`startEchoWorld`）里先发一段 `#`~`######` → 真排版量字号 / 字重，1→4 一级比一级弱、4 级不比正文小且比正文粗、5 / 6 级和 4 级同一档；再发一段 `###` 下 `####`、`*` 套 `  *`、6 列对齐表格（格子里粗体、`<br>`）的回答 → 正常宽（316）和把右栏那条线拖到最窄（260）时：表格那一层 `overflow-x: auto` 且 `scrollWidth > clientWidth`，页面 `document.scrollingElement` 不横滚，往上每一层会滚的都不横滚；最后开一个浮窗、透明度 50%、拉大压住表格。第二条：换过位置、窗口 1100、协作栏在中间只有 288 宽，同一套量法。截图（2 倍像素）`.tmp/collab-markdown/` |
| `probe-after-pick.spec.ts` | 底栏换成能用的模型之后停用告示当场消失（作者 10-05：「切换下侧选择新的正常可用的模型后，这个暂时停用的显示不会马上消失，需要再切换转移焦点才能消失」）：接口铺两档（keyless、连不上的地址）、把这本书钉在第一档的模型上、停用第一档 → 开页等探测回来（`modelProbeSettled`）→ `data-model-probe=unavailable`、「对话暂时停用」在 → 底栏选择器换到第二档的模型（磁盘上核）→ 不点别处，`data-model-probe=configured`、告示和「前往设置」都没了 |
| `effort-slider.spec.ts` | 协作框底栏的思考深度改成五档滑动条（作者 10-05：「将对话的思维强度列表改为：low, mid, high, xhigh, max。不用列表，用一个滑动条的方式显示」）：接口铺一档、思考深度存 `null`（旧设置）→ 按钮写 `mid` → 点开浮层（五个词都在）→ 真拿鼠标从 mid 拖到 xhigh 停住（旁边写 xhigh、盘上还是 null——松手才保存）→ 拖到 max 松手 → 全局设置文件里是 `max` → 刷新还写 `max` → 再点开，键盘左移两格是 high、再一格是 mid，文件里是 `medium` → Esc 关掉、焦点回按钮、不再发；按钮宽 ≤ 64；截图 `.tmp/effort-slider/`（浮层刚打开连着按钮、拖到 xhigh 那一刻） |
| `model-select-restart.spec.ts` | 重启后模型下拉不掉（作者 2026-10-02：「每次重启的时候，模型选项都会掉错，丢失provider名」）：两档都有 `shared-model`，协作框里选第二档那一个 → 磁盘上存的是 `{profileId, model: 裸名}` → **真停真起**后端（`stopBackend` / `startBackend`）→ 刷新 → 下拉停在「deepseek · shared-model」、选项里没有孤儿项 → 换思考深度（10-05 起是点开五档滑动条、键盘左移一格），存下的还是第二档、没有「没能换」；截图 `.tmp/model-select-restart/` |
| `profile-view-edit.spec.ts` | 项目设置「模型」服务商档案的「看」和「编辑」（作者 2026-10-04：「隔离开档案item和下面的BASE URL、API key和模型列表…点击现有档案的时候，模型列表可以编辑，BASE URL、API KEY是disabled field」）：服务商是用例自己起的本地 HTTP 服务（只答 `GET /v1/models`，记下被敲的路径和带的 key）。全新设置一档都没有、下面没有地址框 → 新建直接落在「编辑」→ 填地址和 key 保存 → 回到「看」、两格锁上、临时设置文件里是那个地址和那把 key →「编辑档案」改地址 →「取消」→ 框里和磁盘上都还是原来那个 →「看」里「获取模型列表」，服务商收到的是存着的地址和 `Bearer <存着的 key>` → 勾一个保存（地址和 key 原样留着）→ 刷新：谁都没选、没有地址框 → 点那一行，勾还在、三格锁着；截图 `.tmp/profile-view-edit/`（谁都没选 / 看 / 编辑） |
| `plan-empty-others.spec.ts` | 故事计划页另两处空架子（作者 10-05 同意）：空包的时序图只有「还没有故事线。先到「故事线」里〔新建故事线〕建一条…」、没有选线下拉 / 两种排法 / 图例 / 「这条线上还没有节点」→ 去「故事线」建一条线（库里核）→ 回时序图，选线下拉出现、停在这条线上、正文「这条线上还没有节点。」；时间轴空包左边「还没有时间点。」、没有筛选框和那一排筛选、中间说第一个从哪儿来 →〔新建时间点〕→ 筛选回来、库里多一个 point → 筛「有快照」一个不剩，说的是「没有符合的时间点。」；截图 `.tmp/plan-empty-others/` |
| `plan-empty-lines.spec.ts` | 故事计划页「故事线」视图空包时不画节点层次（作者 2026-10-04：「没有添加故事线的时候，不要显示中间的故事线层次，会让人困惑」；09-02 岔路 E-甲 作废）：空包 → 中间只有「还没有故事线。先在左边〔新建故事线〕建一条…」、没有添节点的钮 / 大纲 / 节点详情、库里一条线一个节点都没有 → 左栏建一条线 → 中间当场换成大纲、画着这条线（~~「<线名> · 根层」那一组~~，2026-10-06 故事线换成大纲）→ 点「这条线还没有节点，从这里写第一个」（~~插入位~~）→ 库里多一行、挂在这条线的根层。顺带拍大纲 / 时间轴 / 时序图在空包上的样子（只拍不断言）；截图 `.tmp/plan-empty-lines/` |
| `skills.spec.ts` | 项目设置「技能」一栏（技能设计 §4 §5；10-11 分割线以下并排「内置技能」「外部技能」两颗、缺省内置、不记，写作守则那一项两类里都不列）。第一条：临时运行文件夹（`world.runFolder`）里还没有 `data/skills` → 照样写路径、说「建一个就行」、不替作者建、「外部技能」那一类说怎么加 → 往里放两个好技能 + 一个没有 SKILL.md 的 →「重新读取」→ 外部那一类按拼音排、认不出的写后端那句原因且开关灰着、内置那一类里没有它们 → 关掉「对话」（`waitForRequest` 只听：请求体只有 `{enabled:false}`）→ 全局设置文件里 `skills.disabled` 记下 → 在写作守则那一栏加一条、等库里有了、`GET /skills` 里写作守则那一项数到 1 → 回到技能：缺省又是「内置技能」，两类里都没有写作守则那一项、没有「去管理」（~~「去管理」跳过去、回来写「启用了 1 条」~~）→ 展开看正文（开头那段去掉了）和 `refs/招式.md` → 主页上（后端手里还开着书）同样没有写作守则那一项。第二条：列出来之后在磁盘上删掉说明（422，后端那句原样上屏）、挪走一个文件夹（404，说「已经不在了」），开关都退回去、设置文件里什么都没记。第三条：内置技能（`world.builtinSkills`，`NAVELSTAR_BUILTIN_SKILLS` 指着本次的临时目录，前两条里是空的）来源写「内置」、展开看得到 `refs/`、关掉按 id 落进设置再开回来；作者放一个同名文件夹 → 内置那一类里没了它、作者那份在「外部技能」那一类（`skills/fight-scenes`、作者的正文）。截图 `.tmp/skills-ui/` |
| `wrap-up.spec.ts` | 「让 AI 收尾这一章」（单子 WRAPUP）：样书 + 离线桩模型（`startDecideWorld`，收尾那一句只在技能「本章收尾」正文到了模型手上时才提）。仓库里的 `backend/builtin_skills/本章收尾` 拷进本次的内置技能目录 → 章树右键空章「南市」那一项灰着、悬停「这一章还没有正文」→ 右键「青绫纸」点那一项 → 输入框里是「@第3章 青绫纸 写完了，帮我收尾这一章。」、光标在框里、技能那一枚出来，一笔对话请求都没发 → 发送 → 四类提议各一条（章纲、设定卡这一刻的描述、新建设定卡、计划节点对应正文）→ 逐条应用、书里逐条变 → 倒着逐条撤回、书回到原样。截图 `.tmp/wrapup/` |
| `skills-builtin-external.spec.ts` | 技能分「内置 / 外部」两类（作者 10-11）。上下文「技能」那一块底下两颗「＋ 添加内置技能」「＋ 添加外部技能」：外部框一项都没有时说怎么加（带技能文件夹的完整路径）→ 往临时 `data/skills` 放两项 → 内置框只列内置的、「内置技能总览」第一个，外部框只列外部的 → 两颗各带一项、再带一项内置的满 3 项，两个框里其余的都灰「一轮最多带 3 项」→ 发一轮（回声模型）：请求里三项、模型读到三项正文。项目设置「技能」：缺省「内置技能」、「内置技能总览」第一个、没有写作守则；点「外部技能」只列外部的。截图 `.tmp/fe-skills-builtin-external/` |
| `add-chapter-rename.spec.ts` | 左栏「＋ 添加章」点一下就建（作者 2026-10-04：「先创建好新章节（默认名 未命名）、再进入章名编辑模式 默认全选文本，可以直接输入文字替换，旁边仍然有 ✅ 号」）：样例包上点卷一末尾「＋ 添加章」→ 库里多一章「未命名」、新那一行的章名框拿到焦点、`selectionStart/End` 是 0 / 3、旁边 ✓ 看得见（截图）→ 真键盘直接敲「雨夜」回车 → 左栏「7 雨夜」、库里「雨夜」→ 刷新还是 → 再点一次、敲字、Esc → 「8 未命名」→ 第三次敲「霜降」真鼠标点 ✓（按下那一刻框会失焦，守的是 ✓ 不跟着撤掉）→ 收尾问磁盘：Esc 那一章还叫「未命名」，改名请求（`page.on("request")` 只听）只有「雨夜」「霜降」两笔。截图 `.tmp/add-chapter-rename/` |
| `live-fields-placement.spec.ts` | live mode 的改动画在哪（作者 2026-10-05，世界观 → 参考资料：「左侧参考资料列表应该只显示标题与何时参考的diff。正文部分要显示正文的diff。并且不管是文本框（缩小）情况还是放大正文全屏情况，都应该有diff显示」）：样例包上真提一条「改参考资料」（`propose_material` edit，正文改成三段、何时参考补一截）→ 侧栏点开那一轮、进 live mode → 左栏那一行的红绿全在何时参考那一行里、正文里的字一个都不在 → 详情的何时参考框、正文框各有红绿、没有可写的框 → 放大全屏正文照样有红绿。补充（作者同一天：「diff情况下也应该正常显示换行」）：正文框和全屏那一块的计算样式 `white-space` 是 `pre-wrap`、三段量出来的纵坐标依次往下、加上的四处换行各有一枚绿「↵」。自查那几页各一条（同一条规矩）：改计划节点正文画在节点详情的正文框里、没有可写的框；改章名画在正文抬头的名字上、侧栏那一行同一份；改时间点的描述画在详情的描述框里、左边那一行只有名字的 diff。截图 `.tmp/live-fields-placement/` |
| `first-chapter.spec.ts` | 空书引导那颗「建第一章」和「＋ 添加章」一样（作者 2026-10-05：「可以」；~~建出来叫「新的一章」、正文抬头进编辑态~~）：空包上点「建第一章」→ 建章那一笔发出去的名字是「未命名」（听请求，不拦）、左栏那一行是章名框、拿到焦点、`selectionStart/End` 是 0 / 3、旁边 ✓ 看得见、正文抬头没有章标题输入框（截图 `1-clicked.png`）→ 真键盘直接敲「序章」回车 → 左栏「1 序章」、抬头「序章」→ 库里只有这一章、叫「序章」（截图 `2-renamed.png`）。截图放 `.tmp/first-chapter/` |
| `outline-beats.spec.ts` | 故事计划「大纲」里列出当前章的节拍（作者 10-06：「大纲界面现在应该也要在界面中列举显示当前章的节拍」）：样例包上创作页开第 3 章「青绫纸」→ 故事计划 → 大纲：左边章树这一章那一行旁写「正在写」、底下按正文次序列着雨停 / 未拆的信 / 南市火光，右边这一章的章卡章纲下面同样三拍，整页只有这一份章树列表、一份章卡列表（别的章不列）→ 章纲单编抬头底下「本章节拍」那一行同样三拍 → 收起、点章树里的第二拍 → 回到创作页、还是这一章、进了「未拆的信」的节拍模式（起止把手是它的、顶上「完成节拍范围调整」写着它），它的起点把手在正文看得见的那一截里。截图 `.tmp/outline-beats/`（章树、章卡——先滚到协作栏上面、单编、点完第二拍） |
| `beat-drag-autoscroll.spec.ts` | 节拍模式里拖到正文上 / 下沿外，正文跟着滚（作者 10-06：「节拍编辑模式中，向上、向下拖动超出边界的时候，需要跟着滚动」）：样例包第 3 章用真写入端点写成 40 段长章、第一拍范围放在开头 / 结尾、别的拍清空 → 进节拍模式 → 按下之前先问那一点上最上面的是不是这颗把手（`elementFromPoint`：这本书没配模型，协作栏连「对话暂时停用」那一块盖着正文下面两百多像素，按到它上面拖动就没开始）→ 终点把手拖到正文**看得见的**下沿外（协作栏上）停住不动，`scrollTop` 连着两段各涨 400 以上（不动鼠标没有 pointermove，只能是 rAF 在滚）→ 松手 → 库里（`readBeatsFromDisk`）这一拍终点落在原本看不见、松手那一刻看得见的那一段、按整段吸附，起点没动 → 再过 20 帧不再滚；起点把手往上拖出上沿同理。截图 `.tmp/beat-drag-autoscroll/` |
| `node-refs-ai.spec.ts` | AI 给计划节点加一段对应正文（作者 2026-10-05：「要加上」）：样例包上让 AI 真提一条 `propose_text_ref` add（给「当众揭穿」加「第3章 青绫纸 · 雨停 – 第4章 南市」）→ 协作栏那张卡是「对应正文 · 新增」、标题是那个节点、那一行说的是这一段（截图 `1-card.png`）→ 进 live mode，落到故事计划页选中这个节点，详情里「对应正文」那一块一行绿影、真实那一列一行都没多，大纲那一行的对应正文小签画「旧 → 新」（「尚未对应正文」→ 这一段；`2-live-ghost.png`、`2b-live-row.png`）→ live 那一栏「应用」→ 库里 `text_ref` 多这一行，id 是提议铸好的那一个（读库核），详情里成了真的一行（`3-adopted.png`）→ 侧栏「撤回」→ 那一行没了、条目回到待处理。截图放 `.tmp/node-refs-ai/`。逐类应用撤回那三类（加、改、删）在 `all-kinds-adopt-undo.spec.ts` |
| `outline-formal.spec.ts` | 故事计划「故事线」换成正式版大纲（作者 10-06：原型第二版「没问题，可以先合并了」，横向「当前层」卡片取消）。真包、真后端，每一条问书里变成了什么：回车新建 + 打字 → 刷新还在；Tab / Shift+Tab → 书里换上级（`POST /plan-nodes/{id}/move`），刷新层级照旧；把「青绫私信」拖到北衙旧案 → 连子节点换线，刷新照旧；删有子节点的那一个 → 确认框只说「连同 1 个子节点」→ 另开一页看书里没了 → ⌘Z 照墓碑原样回来（`POST /tombstones/{id}/restore`，对应正文一段没丢），刷新还在；大纲里选中一个节点 → 协作栏「上下文」的「计划」那一段里有它；后端真停掉时缩进没存住 → 大纲回滚、一句人话；live：AI 一轮提新添 / 删除 / 挪动故事节点、故事线改名，逐条画在大纲（和线胶囊）上，应用三条落盘对、放弃那条原样，之后大纲里 ⌘Z 一个复原请求都不发（AI 那一笔的墓碑归提议卡）。截图 `.tmp/outline-formal/`：全部、编辑中、拖动中、删除确认、live 新增 / 删除 / 挪动 |
| `diff-stacked.spec.ts` | diff 预览里一段改得太碎就整段先红后绿（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加一段的形式。」）：样例包上各真提一条，进 live 看三处——正文改写跨两段（第 5 段「看见」→「看清」、第 6 段是 09-14 那个反例）：正文预览上第 6 段是「原文」「改后」两块（读屏名字），原文量出来在上、改后在下、不叠、中间那道间距真有高度，原文计算样式带删除线、改后不带；第 5 段删的「见」和加的「清」在同一行上；整章就这一处对照。章纲（先真 `PUT /chapters/c1/outline` 写上三行）：live 默认开的单编里同样，第二行改一个字逐字。参考资料正文（先真 `PATCH /materials/m1` 写成两段）：详情那一框同样。截图 `.tmp/diff-stacked/`（正文预览、全屏单编、窄框） |
| `plan-node-proposals.spec.ts` | AI 提议调整故事线大纲（作者 10-07）：样例包上让 AI 真提（`propose_plan_node` 的 indent / relocate / set_title / set_time），进 live、读库核：缩进那一条原位压淡挂「将挪到 青绫私信 下」、绿影圆点和 2.1 同一横坐标（缩进照目标层级）；改时间那一枚小签旧的划掉新的绿（行上、详情）；跨线连子树那一条原位「将挪到 北衙旧案 · 顶层」、子树跟着压淡、绿影只在北衙旧案那一块并说「连同 1 个子节点」；改标题逐字。每条「应用」→ 库里对（子节点跟着换线）→ 侧栏「撤回」→ 库里逐行回到原样。另一条：提议之后作者自己挪过它 → 卡上「原文已变」+「覆盖应用」照给采纳、落到提议那一处；采纳之后作者在大纲里 Shift+Tab 再挪 →「已经修改，无法撤回」。逐类「应用 → 撤回 → 再应用」（同层、跨线两条挪动、改标题）在 `all-kinds-adopt-undo.spec.ts`。截图 `.tmp/plan-node-proposals/` |
| `data-migration.spec.ts` | 数据迁移（作者 10-11：一次导出 / 导入全部数据，换新版本用）：运行文件夹的 data 里两本书（`makeSamplePackage` 的《巡夜录》、`makeTitledPackage`）→ 选书页右上角「数据迁移」→ 框的两块都在 →「导出全部数据」浏览器下载到 `NavelStar-数据迁移-<时间>.zip`、里面有说明和那两本（`zipEntryNames`）→ 另起一个**全新运行文件夹**的世界（`startWorld()`，用完 `dispose`）→ 选书页「数据迁移」选那个 zip → 摘要列出那两本、这时书架上还只有新建那一格、`迁移备份/` 还没有 →「导入」→ 框里说导入了 2 本、备份的完整路径（那个文件真在）→ 书架上那两本 → 点开《巡夜录》正文在。第二条：旧版本的 data 文件夹压成的 zip（`makeLegacyDataZip`：最上层 `data/`、书名是 GBK 字节不打 UTF-8 标记、作品名留空、带 `__MACOSX/`、旧设置的作品文件夹指着 `D:\…`）→ 摘要认出是旧版 data、书名对、提醒那里的书不在 → 导入后书架印的文件夹名对、磁盘上那本在、设置里没有 `worksRoot`。截图 `.tmp/be-data-migration/` |
| `works-root-gone.spec.ts` | 作品文件夹找不到了（作者朋友 10-11 换版本：旧设置里的作品文件夹跟着 data 复制过来，指的地方没了，选书那一页一本都没有）：设置里的作品文件夹指着不存在的地方（走产品的 `PUT /settings/works-root`）、运行文件夹的 data 里两本书（`makeTitledPackage`）→ 回到书架：上方那句「作品文件夹 … 找不到了。这台电脑上 data 里有 2 本书，要改回用 data 吗？」逐字在、书架上只有新建那一格、一笔改设置的请求都没发 → 点「改回用 data」→ 两本书上架、那句话没了、只发了一次 `PUT` 传空、设置文件里那一项删了、旧路径没被建出来。CONTROL 10-11 加：找不到那一态「新建作品」灰着、底下那句逐字在、点了不开起名小窗，`POST /packages` 回 409 `works_root_missing`、旧路径没被建出来；改回之后新建「新书」照常、落在 data 里；截图 `.tmp/be-portable-data-safety/` |
| `bubble-quote.spec.ts` | 对话气泡顶上的引用块（作者 10-11：重新抽卡、选方向发出去的那一轮标明引用的是上文哪一块，点了跳回去）：样例书 + 回声模型（`startSampleEchoWorld`），库里由产品路径造一条对话（`proposeToolRounds`：第 1 轮提一张改「沈砚」描述的卡、第 2 轮 `offer_directions` 给两个方向、后面 8 轮空话垫高）→ 卡上「在此基础上修改」写「还是个二次元社恐笨蛋宅女」送出去 → 新那一轮气泡顶上「卡片：沈砚」、同一个气泡里下面是那句话 → 对话那一栏滚到底、那张卡不在视野里 → 点引用块 → 那张卡回到视野里 → 点第 2 轮的「收在动作上」→ 新那一轮「方向：收在动作上 / 保留心理」+「按『收在动作上』这个方向写」→ 同样滚开再点，那一块方向回到视野里 → 刷新、从目录点回来：两条引用块还在、别的轮没有，方向块「已按这个方向」还标在「收在动作上」上，引用块照样点得动。截图 `.tmp/be-bubble-quote/` |
| `live-chain-dup.spec.ts` | live 里一串挂着待定上级 / 排在待定兄弟后面的新添，前面那条应用之后后面那条不许把已经落下的再画一遍（作者 10-11：「从建线开始重新再显示一遍新增+现在已有的，导致重复两次」）：样例包上由产品路径提一轮（同 `pending-plan-chain.spec.ts`：模型按步写死、后一步用前一步铸好的 id）——新线 L「第一卷感情线」、L 上的 A「初遇」、排在 A 后面的 B「误会」；进 live mode。三条都待定、胶囊走到 B：故事线大纲上看得见的行里 L、A、B 各一次、都是绿影（新线那一块 + 两行）→ 另一场：✓ L → 亮 A：只有「+初遇」一行绿影、挂在真线 L 那一块里、没有第二个 L → ✓ A → 亮 B：只有「+误会」、排在真节点「初遇」后面，三个标题各一次。时间点同样两场（T「北上」排在 sf4 后、t1「渡河」排在 T 后、t2「入京」排在 t1 后，数的是时间轴左栏看得见的行）。每一步看到的那几行记在 `.tmp/be-live-chain-dup/seen-*.json`，截图（亮 B / 亮 t2）同一个目录 |
| `live-versions-tally.spec.ts` | 同一处有两版、采纳一版另一版作废之后，live 胶囊的计数、拖动条、各档的数不乱（作者 10-11：「接纳新出的修改，导致旧修改作废之后，好像livemode胶囊里的状态会错乱，索引数和滑动条里的分类都会错误」）：样书 + 每一轮都提议的确定模型（`startReviseWorld`，`backend/e2e_fixture.py` 的 `_revise_model`）→ 发一句，第 3 章三处各流过来一条、live 自己进预览 → 胶囊走到第 2 处「在此基础上修改」、话里带着那一句 → 这一轮流过来第 2 版、并进那一处（「版 1 2」）→ 第 1 轮切到「过程」（那一轮的卡卸掉）、胶囊上采纳第 2 版 → 胶囊「n/3」、各档的数「待处理 2 · 已采纳 1 · 已拒绝 0 · 失败 0」（没有「已作废」那一档）、队列第 2 处「已采纳」、拖动条还是同一章一段 → 第 1 轮切回「回复」（那几张卡重挂、重读、再报一遍）照旧 → 胶囊上「撤销」（会问一句，按「是」）→ 回到「待处理 3」。另两场：切回第 1 版采纳（第 2 版作废；10-12 起第 1 版是更早一轮处理过的，这一处整格拿掉、总数 3 → 2）、第 2 轮那张卡重挂重读；两处的队列里第 2 处有两版。每一步记在 `.tmp/be-live-versions-tally/seen-*.json`，截图同一个目录 |
| `live-queue-recompute.spec.ts` | live 的队列随时重算（作者 10-12：「最近一轮已经确认接受/拒绝的仍然保留，此前所有轮次接受/拒绝的从队列（胶囊数字以及清单）中移除，所有已作废的移除」）：样书 + 每一轮都提议的确定模型（`startReviseWorld`）→ 第 1 轮点两句、A B 流过来、采纳 A（最近一轮的，留着，2 处）→ 第 2 轮点「浆色也对不上」「南市方向有火光」，B2（同一句第 2 版，同组但不是重新抽卡改出来的，各占一格）、C 流过来 → 生成完 A 不在了：胶囊「n/3」、拖动条 3 格、清单 3 行（B B2 C）、各档的数「待处理 3」→ 采纳 B2，B 作废拿掉：2 处；页面里挂一个 MutationObserver 记每一次 DOM 变动，胶囊上的总数、清单行数、各档的数加起来每一笔都相等（同一拍）。截图 `.tmp/fe-live-queue-recompute/` |

## 还原之后写入链手里那份已确认状态：现在两层都守得住

**这一节上一版说的是「浏览器层看不见」，而且给了两条理由。第一条理由是错的，第二条
只对一条用例成立。两条都已经在 `restore-confirmed-state.spec.ts` 里被推翻，量出来的
数字在下面。**

| 变异（拆 `session.reloadWork()` 里的一样东西） | 浏览器（`npm run e2e`） | 组件（`src/timeline.test.tsx`） |
| --- | --- | --- |
| 拆掉 `queue.resetConfirmed();` | **红 2 条**（新那条 spec 两条全红），`PW-EXIT=1` | **红 2 条** |
| 拆掉十个 `commit(...)` 里正文那一个（`chapterTextSlot.commit`） | **红 1 条**（新那条 spec 的第二条），`PW-EXIT=1` | **红 1 条** |

不做变异：6 条全绿，`PW-EXIT=0`（连跑两遍）。

组件层红的仍是这两条：

- `回滚放回来的是还原后的那一份，还原前压在防抖里的字也不会再发出去`（两次变异都红）
- `还原把还原前那次失败的痕迹一并收起来`（拆 `resetConfirmed()` 时红）

**上一版那两条理由，错在哪。**

1. 上一版写：「制造一次写入失败，要么拦网络，要么在产品代码里开一个失败注入的口子。」
   **它只数了两条路。第三条是把后端真的关掉**——`world.stopBackend()`。地址、路径、
   反代、翻译 502–504 的那段代码全是原来那一套，没有一行测试代码站在请求路上，也没有
   一行产品代码为测试改过。上一版那个「代价比它买到的东西大」的结论因此不成立：那个
   代价压根不必付。（该付的另一笔说清楚：这一层的 503 是 vite 反代回的，不是 uvicorn
   回的，见「四件不许做的事」第 1 条底下那一句。）
2. 上一版写：「还原那一刻链上是空的。」**那是在说 `restore.spec.ts` 那条用例的走法，
   不是一条定律。** 新那条 spec 的前半段就是专门去把链装上东西的：后端关着的时候打一
   段字，正文那一笔按 keep 失败、原样回到合并器里等重发——还原发生的时候，链手上真的
   压着一段属于旧包的字。`resetConfirmed()` 里「作废在途 + 清合并器」那半，在这里有
   实实在在的东西可作废。

**新那条 spec 抓的是什么。** 两条用例，各起一套世界：

- `还原前那批发不出去的字，还原之后不会再钻进包里` —— 抓 `resetConfirmed()`。链上那批
  旧字要是没被作废，还原之后光标一离开正文，它就会被 flush 进**还原出来的**那个包，
  把作者刚还原回来的那一段盖掉。**屏幕上什么都不变**（正文槽的已确认值不上屏），所以
  收尾那一句问磁盘：变异之后磁盘上躺着的是还原前那三段。
- `还原把还原前那次失败的痕迹收起来，链手上那份已确认值也跟着换了世界` —— 前半段抓
  `resetConfirmed()`（那道失败痕迹留在屏幕上），后半段抓 `chapterTextSlot.commit`。
  后半段绕了一下，因为**这条变异不是磁盘可见的**：还原干净的时候，那笔多出来的正文
  写入带的正是屏幕上的字，而屏幕上的字已经等于磁盘上的字，写进去也看不出区别。它唯一
  的签名是「多了一笔本不该有的写入」。所以那一段再关一次后端、去改**作品名**：作品名
  失败会整链回滚，回滚拿各槽的已确认值去对屏幕的账，已确认值要是还停在还原前就会对不
  上，于是排一笔正文写入——横条上那句话于是从「作品……」变成「正文……」。作者只动了
  作品名却读到一句讲正文的话，这就是那个洞在屏幕上的样子。

（上一版这里还记着一条：`VariantA.tsx` 的注释说「把 `reload()` 换成 `reloadWork()`，
这个文件其余一行都不用动」是错的。**那句话已经跟着更早那一笔删掉了**，实际要动的是横
幅的 state 提到 `TopBar`、成功之后关面板、以及保留兜底路——记在这里，免得下一个人以为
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
