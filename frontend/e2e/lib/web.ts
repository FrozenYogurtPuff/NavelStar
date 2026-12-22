import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { FRONTEND_DIR } from "./paths";

/**
 * 浏览器测试发哪一种页面（单子 GATEFAST 第 2 节）。
 *
 * **缺省：开跑前从当前源码打包一次，每个世界起一个轻服务发它**（`lib/webServer.ts`，`/api` 照 vite 那样转给这个世界的后端）。
 * ~~每个世界各起一个 vite 开发服务器、页面现编译~~：同样 73 条，开发服务器 249 / 228 秒，打包好的页面 125 秒（CONTROL 12-22 试跑，
 * `worker-out/control/audit-1222/sub-*.txt`）；整套的数在 `worker-out/gatefast/report.md`。
 *
 * **不测到旧的**，靠三样：
 * - 每次开跑都重新打（`globalSetup` → `buildWebForRun`），打进这一次专用的目录：playwright 的输出目录（`test-results/`）在 `globalSetup`
 *   之前整个清空，`.web-<这一次的号>/` 只可能是这一次打的。不用 `dist/`（作者手打的、`npm run verify` 打的都在那里）。
 * - 打包失败就抛：`globalSetup` 抛出去整套一条都不跑、退出码非零。没有「退回去用上一次的」那条路——这里根本不认上一次的目录。
 * - 世界只认这一次 `globalSetup` 交下来的目录（`NAVELSTAR_E2E_WEB_ROOT` + 目录里那张 `.run` 号牌对得上 `NAVELSTAR_E2E_WEB_RUN`），
 *   对不上、没有就抛，不自己去找一份。
 *
 * 不为测试改产品的打包配置：用的就是 `vite.config.ts` 原样，只在命令行上多给 `--outDir`（打到哪）和 `--sourcemap`（红了要读得懂：
 * 开发者工具、`scripts/e2e-map-stack.mjs` 拿它把 `assets/index-….js:行:列` 换回源码位置）。产物里的代码和出包时那一份一个字节不差，
 * 只是多了 `.map` 文件和每个 js 末尾一行 `//# sourceMappingURL=`。
 *
 * **`NAVELSTAR_E2E_DEV=1` 切回开发服务器**（查问题时用：改一行源码不用重跑整套、报错直接是源码行号）：不打包，世界照旧起 vite（`lib/world.ts`）。
 */
export const WEB_DEV = process.env.NAVELSTAR_E2E_DEV === "1";

/**
 * 要打哪几份。**只有打包时写进去的环境变量不一样才另打一份**——页面是哪一版（`VITE_APP_VERSION`）是打包时定死在代码里的，开发服务器
 * 每次起都现读，打包版只能另打。用到的用例点名要哪一份（`startSampleWorld({ web: … })`）；开发服务器那一路把同一组变量交给 vite。
 */
export const WEB_BUILDS = {
  /** 产品原样：没写版本（同开发版、e2e 一向的样子，`src/staleVersion.ts` 没版本就不比）。 */
  default: {},
  /** `stale-page.spec.ts`：页面是 `local-42` 那一版（出包时 `VITE_APP_VERSION` 写进去的那种）。 */
  "version-local-42": { VITE_APP_VERSION: "local-42" },
} as const satisfies Record<string, Readonly<Record<string, string>>>;
export type WebBuild = keyof typeof WEB_BUILDS;

const RUN_FILE = ".run";
const execFileAsync = promisify(execFile);

/**
 * 从当前源码把每一份都打出来，放进 `<outputDir>/.web-<号>/<哪一份>/`，号和目录交给环境变量（`globalSetup` 之后起的 worker 照抄）。
 * 几份一起打（一份 6 秒上下）。哪一份失败都抛，带着 vite 的输出。
 */
export async function buildWebForRun(outputDir: string): Promise<string> {
  const run = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  const root = path.join(outputDir, `.web-${run}`);
  fs.mkdirSync(root, { recursive: true });
  const vite = path.join(FRONTEND_DIR, "node_modules/.bin/vite");
  const started = Date.now();
  await Promise.all(
    (Object.entries(WEB_BUILDS) as [WebBuild, Readonly<Record<string, string>>][]).map(async ([name, extra]) => {
      const out = path.join(root, name);
      try {
        await execFileAsync(vite, ["build", "--outDir", out, "--emptyOutDir", "--sourcemap", "--logLevel", "warn"], {
          cwd: FRONTEND_DIR,
          env: { ...process.env, ...extra },
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
      } catch (error) {
        const detail = error as { stdout?: string; stderr?: string; message?: string };
        throw new Error(
          [
            `打包（${name}）失败，整套不跑：浏览器测试只测这一次从当前源码打出来的页面，不退回去用上一次的。`,
            detail.message ?? String(error),
            detail.stdout ?? "",
            detail.stderr ?? "",
          ].join("\n"),
        );
      }
      if (!fs.existsSync(path.join(out, "index.html"))) throw new Error(`打包（${name}）没有出 index.html：${out}`);
      fs.writeFileSync(path.join(out, RUN_FILE), run, "utf8");
    }),
  );
  process.env.NAVELSTAR_E2E_WEB_ROOT = root;
  process.env.NAVELSTAR_E2E_WEB_RUN = run;
  console.log(`[页面] 从当前源码打包好了（${Object.keys(WEB_BUILDS).join("、")}，${((Date.now() - started) / 1000).toFixed(1)} 秒）：${root}`);
  return root;
}

/** 这一次开跑打好的那一份在哪。不是这一次打的、没打，都抛（见文件头「不测到旧的」）。 */
export function builtWebDir(name: WebBuild): string {
  const root = process.env.NAVELSTAR_E2E_WEB_ROOT;
  const run = process.env.NAVELSTAR_E2E_WEB_RUN;
  if (root === undefined || run === undefined) {
    throw new Error("没有这一次开跑打好的页面（NAVELSTAR_E2E_WEB_ROOT / _RUN 没设）：globalSetup 没跑到打包那一步？不自己去找旧的。");
  }
  const dir = path.join(root, name);
  const stamp = fs.existsSync(path.join(dir, RUN_FILE)) ? fs.readFileSync(path.join(dir, RUN_FILE), "utf8") : null;
  if (stamp !== run) throw new Error(`${dir} 不是这一次（${run}）打的（号牌：${stamp ?? "没有"}），不用。`);
  return dir;
}
