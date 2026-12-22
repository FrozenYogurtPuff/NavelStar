import { randomBytes } from "node:crypto";
import { defineConfig } from "@playwright/test";

// 页面钥匙的开发钥匙（`backend/page_key.py`，MCP 第一步 1a-2；详见 `lib/world.ts` 文件头）：一次跑一把，放在跑测试的这个进程的环境变量里，
// 各 worker 照抄；`lib/world.ts` 起后端时交给后端，下面 `extraHTTPHeaders` 让浏览器和 `page.request` 带上。只在测试里。
const DEV_PAGE_KEY: string = (process.env.NAVELSTAR_DEV_PAGE_KEY ??= randomBytes(24).toString("base64url"));

/**
 * 浏览器端到端。整套东西都在 `frontend/e2e/` 底下，不往仓库根上撒。
 *
 * **没有 `webServer`。** playwright 的 `webServer` 是一整套跑一个服务，而这里每条
 * 用例要自己的包、自己的后端、自己的前端（见 `lib/world.ts`）——共用一个的话，用例 A
 * 写进去的字会躺在用例 B 的包里。起服务这件事因此落在 fixture 上。
 *
 * **页面是开跑前从当前源码打包好的，每个世界起一个轻服务发它**（单子 GATEFAST，`lib/web.ts`、`lib/webServer.ts`）。
 * ~~`vite` 而不是 `vite preview`~~，当初的两个理由现在各有解法：
 * 一，~~`vite.config.ts` 只有 `server.proxy`、没有 `preview.proxy`，用 preview 就得为了测试去改产品的构建配置~~——不用 preview，
 * 也不改 `vite.config.ts`：`/api` 由 `lib/webServer.ts` 转，逐格照 `server.proxy["/api"]` 那一套做（换路径、换 Host、连不上回 503
 * `backend_unreachable`、回包写到一半断了把浏览器那头也断掉、流一块一块转、不设超时），停后端 / 停住后端 / 慢回应那几类用例走的还是同一条路；
 * 二，~~preview 跑的是 `dist/`，一条红还要先排除「构建产物是旧的」~~——不用 `dist/`：`globalSetup` 每次开跑都重新打，打进 `test-results/`
 * 底下这一次专用的目录（那个目录在 `globalSetup` 之前整个清空），打包失败整套不跑；世界只认这一次交下来的那一份。
 * 红了要读：打包带 source map（`scripts/e2e-map-stack.mjs` 把 `assets/….js:行:列` 换回源码行），或者 `NAVELSTAR_E2E_DEV=1` 切回开发服务器重跑。
 */
export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",

  // 每条用例要起一套真服务、开一个真浏览器、真的打字，比单元测试慢一个量级。
  timeout: 180_000,
  // 等界面状态的那些 `expect(...).toBeVisible()` 之类，给够真实网络往返的时间。
  // 这不是「硬等」——到了就往下走，超了才红。
  expect: { timeout: 20_000 },

  // ~~一次一个。两个 vite 会抢 `node_modules/.vite` 那份依赖预构建缓存，抢起来的红和
  // 这套东西要问的事毫无关系。~~ —— 作者 10-05：「现在整套检查有点太慢了感觉，为啥要20分钟啊」。抢缓存这件事从根上拆了：
  // 每个 worker 的 vite 用自己那一份缓存（`lib/world.ts` 的 `viteCacheDir`，`vite.config.ts` 的 `cacheDir` 只在 e2e 起 vite 时才指过去）。
  // 每条用例本来就各起一套包 + 后端 + vite + 浏览器、端口都是现要的（`lib/ports.ts`），互相不共用任何东西。
  //
  // 几个：量出来的。~~4~~（报告 `report-fe-e2e-parallel.md`，那时每个世界起一个 vite）→ 6（单子 GATEFAST 改跑打包好的页面以后重量，
  // `worker-out/gatefast/report.md`）。`NAVELSTAR_E2E_WORKERS` 可以临时换一个数（量、或者机器上别的东西正忙）。
  workers: Number(process.env.NAVELSTAR_E2E_WORKERS ?? 6),
  // 文件之间并行，**同一个文件里照旧一条接一条**：十几份 spec 在模块顶上存着东西（`let …`），拆开跑等于替它们改了前提。
  fullyParallel: false,

  // **不重试。** 重试会把「第一次红、第二次绿」记成绿，而这一单里每一条红都是要拿去
  // 读的证据（判据 1–6 全靠红说话）。把红洗掉的机制在这里是负资产。
  retries: 0,

  globalSetup: "./global-setup.ts",
  globalTeardown: "./global-teardown.ts",

  reporter: [["list"], ["html", { open: "never" }]],

  use: {
    // 只装了 chromium（`npx playwright install chromium`），所以只声明 chromium。
    // 不写 `devices["Desktop Chrome"]`：那个描述符会带上 `channel: "chrome"`，要求
    // 本机装着正式版 Chrome——装的不是它，跑起来会以「找不到浏览器」的样子失败。
    browserName: "chromium",
    // 写作界面左右都有侧栏，视口太窄会把「+ 新增卷」「建第一章」之类挤没；给一个像样的
    // 桌面尺寸。（~~「新建章」~~ 那颗按钮 2026-09-12 撤了。）
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // 不少用例开页面之前就拿 `page.request` 写（那时还没有 cookie）：一律带开发钥匙。靠 cookie 的那一圈在 `mcp-push.spec.ts`。
    extraHTTPHeaders: { "x-navelstar-page-key": DEV_PAGE_KEY },
  },
});
