import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { floatAlphaCss } from "./src/floatAlphaCss";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  /*
    浮窗里的整页跟着透明度走（作者 11-17，单子 order-float-page-alpha）：每条设了底色 / 描边色 / 投影的规则配一条只在浮窗里、滑条不到 100% 时对得上的孪生规则，
    颜色乘上 `--float-bg-in-text`。为什么在这一步做、怎么配的写在 `src/floatAlphaCss.ts`。Tailwind 生成样式那一步是 `enforce: "pre"`，先于这里，
    所以这里看得到生成好的每一个工具类。**改了这里，开着的 dev server 要重起才吃得到。**
  */
  css: { postcss: { plugins: [floatAlphaCss()] } },
  /*
    依赖预构建缓存放哪。**只在 e2e 起 vite 时给**（`e2e/lib/world.ts` 按 playwright 的 worker 槽位给每个 worker 一份）：几个 worker 并行
    时各起各的 vite，共用 `node_modules/.vite` 那一份会互相抢着重写（作者 10-05 嫌整套检查慢，e2e 从一次一个改成并行）。没设这个变量
    时是 `undefined`，vite 照旧用缺省的 `node_modules/.vite`——作者本机的 dev、生产构建、vitest 一个字节都不变。
  */
  cacheDir: process.env.NAVELSTAR_E2E_VITE_CACHE_DIR || undefined,
  server: {
    // 黄金合同 contracts/projection-golden.json 在仓库根，而 vite 的 root 是
    // frontend/——默认的 fs.allow 到 frontend/ 为止（package-lock.json 在这里），
    // model.test.ts 读它会被拦成 "Denied ID"。
    //
    // 不把它复制进 frontend/：那份用例表前后端各跑一遍，一复制就有了两份说法，
    // 而挡住两份说法正是它存在的全部理由。
    //
    // 只放行 contracts/，不是 ".."：开得比需要的宽，是下一个人误以为「这里本来
    // 就什么都能读」的起点。给了数组就替换默认值，所以 "." 必须留着。
    fs: { allow: [".", "../contracts"] },
    // 在这个 frontend/ 里跑一次 `npm run e2e`，playwright 就把 html 报告写进
    // playwright-report/；vite 见 root 里的 .html 变了就整页刷新，开着的页面跟着
    // 刷掉（5174 的日志里 159 次 page reload，157 次是它）。test-results/ vite
    // 默认就不盯，这里补上报告那一份。给的列表是追加在默认值后面，不是替换。
    //
    // .worktree/ 在 root 之外，本来就不在盯的范围里，不用排除。
    //
    // **e2e 起的 vite 不监视文件**（`e2e/lib/world.ts` 给 `NAVELSTAR_E2E_VITE_NO_WATCH`；单子 order-themes 第 0 节，CONTROL 11-17）：`null` 是 vite 的
    // 空监视器，项目根、配置依赖（`src/floatAlphaCss.ts`）、.env 都不盯。热更新、整页重载、改到配置依赖时整个重启，都是文件事件推出来的；测试不改源码，
    // 用不着，监视着只会被外来的文件事件推着中途换模块——11-17 @d10e9bc 整门槛 11:31 那一下，几个 e2e vite 同一刻热更新 30 个模块、整页重载、
    // 一个重启后再没起来（strictPort），两条红、白掉一轮 75 分钟。**热更新那条通道（`server.hmr`）留着**：依赖预构建半路发现新依赖时要靠它
    // 叫页面整页刷新，关了反而可能卡在旧的依赖块上。没设这个变量（作者的 5174、生产构建、vitest）照旧。
    watch: process.env.NAVELSTAR_E2E_VITE_NO_WATCH === "1" ? null : { ignored: ["**/playwright-report/**"] },
    port: 5173,
    strictPort: true,
    proxy: {
      // The work is served by the local backend, started against one package:
      //   python3 -m backend <包>.navelstar --port 8000
      // Proxied rather than called cross-origin so the browser sees one origin
      // and the app never has to know the port. Override with VITE_API_BASE.
      "/api": {
        target: process.env.VITE_API_TARGET ?? "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
        configure: (proxy) => {
          // Left alone, a dev proxy answers 500 when nothing is listening,
          // which reads to the app as a broken server rather than an absent
          // one. 503 lets the shell say "start the backend" instead.
          proxy.on("error", (error, _request, response) => {
            if (!("writeHead" in response) || response.headersSent) return;
            response.writeHead(503, { "Content-Type": "application/json" });
            response.end(
              JSON.stringify({
                error: "backend_unreachable",
                detail: error.message,
              }),
            );
          });
          // 回包写到一半后端断了（停掉、重载、崩了）：反代不报 error，只是把浏览器那头一直挂着，
          // 协作栏那一轮就永远「在想」。上游没收完就关了，把浏览器那头也断掉，前端读流时才看得见，
          // 摆「连接中途断了」（`src/agent/errors.ts` 的 streamInterrupted）。同源出界面（打包版）没有这一层，本来就看得见。
          proxy.on("proxyRes", (proxyRes, _request, response) => {
            proxyRes.on("close", () => {
              if (!proxyRes.complete) response.destroy();
            });
          });
        },
      },
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    /*
      样式文件在单元测试里一律是空的（jsdom 不算样式，快）。~~`css: false`~~ 只放行一个：主题读调色板用的 `index.css?raw`（原文字符串，`src/theme/palette.ts`）——
      不放行的话那张表是空的，主题算法的测试问的是一张空表。只是原文，不过 Tailwind、不进 jsdom 的样式。
    */
    css: { include: [/index\.css\?raw$/] },
    /**
     * 满负载下别把「还没跑完」判成「失败」。
     *
     * 这台机器是共用的（5174 / 8000、以及后端那边的门槛都在上面）。全量跑起来时
     * load average 到过 88–191，那一刻一条本来几十毫秒的等待会被拉到几秒；vitest
     * 默认 `testTimeout` 是 5000ms，于是红的不是断言，是机器忙——`margin-panel`
     * 的「采纳落到 agent 说的那一刻」和 `card-existence-gate` 的「在门上取消」都
     * 这样假红过（`Unable to find role="button" and name "应用"`），单跑 24/24。
     *
     * **放宽的只有「等多久」，一个断言都没动**：真失败照旧失败，只是慢的那一次
     * 不再被误判成红。余量是量出来的，不是拍的——把 testing-library 的默认异步
     * 等待压到 150ms 时红 80 条、压到 300ms 时红 37 条、默认 1000ms 全绿（数字与
     * 名单见这一笔的提交说明）。
     *
     * **总时限 60 秒**（SWITCHPOINT，CONTROL 12-23；~~30 秒~~）：一条测试里常有连着好几次等待，每一次的上限是
     * `test-setup.ts` 的 `asyncUtilTimeout`（15 秒）。整段都慢的时候，每一次都只慢一点、加起来就过了 30 秒：
     * 12-23 那一轮 `VariantAWrite.test.tsx`「使用新版重做」撞了 30 秒——单独拖慢约 20 倍 6/6 过，整段都拖着的三次
     * 24 / 32 / 44 秒，话每次恰好发一次（不是等不到，是总数超了；原始记录 `worker-out/control/redo-timeout/`）。
     * 60 秒是四次 15 秒的等待：连着四次每次都等满，先报的是最后那一次等待自己那一句（`Unable to find …`），
     * 不会被总时限的「Test timed out」盖掉、看不出卡在哪一句。`hookTimeout` 不跟着动（`beforeEach` 里没有连着的长等待）。
     */
    testTimeout: 60000,
    hookTimeout: 30000,
  },
});
