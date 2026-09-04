import { type ChildProcess, spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assertConfigHome } from "./guards";
import { FRONTEND_DIR, REPO_ROOT } from "./paths";
import { freePort } from "./ports";
import { resolvePython } from "./python";

/**
 * 每一次跑，自己起一套真实世界：一个空包、一个真后端、一个真前端。
 *
 * **一个用例一套。** 两条链共用一套的话，用例 A 打进去的字会躺在用例 B 的包里，
 * 而用例 B 的整个要害是「还原之后正文回到哪一段」——被别人的字污染过的包，答案
 * 是什么都说不清。起两次的代价是几秒，说不清的代价是这条 AC 再记一批。
 *
 * **临时目录放在系统的 temp 下，不放在仓库里。** 两个理由，第二个更硬：
 * 一是它压根进不了 git；二是 vite dev 会盯着自己的 root 看，包放在 `frontend/`
 * 里面，后端每写一次 `work.sqlite3` 都可能把页面刷掉——测试于是会以一种和它要问
 * 的事毫无关系的方式变红。
 */

export type World = {
  /** 本次的临时根目录，跑完整个删掉。 */
  readonly dir: string;
  /** `<tmp>/工作.navelstar` —— 这一次的那份磁盘产物。 */
  readonly packagePath: string;
  /** `<tmp>/config` —— 安全线：后端的全局设置只许落在这里。 */
  readonly configHome: string;
  readonly backendBase: string;
  /** 浏览器要打开的地址。 */
  readonly baseURL: string;
  dispose(): Promise<void>;
};

/** 还活着的世界。`globalTeardown` 会再扫一遍，免得某次崩溃留下孤儿进程。 */
const live = new Set<World>();

type Child = { process: ChildProcess; readonly log: () => string };

function trace(child: ChildProcess): Child {
  const chunks: string[] = [];
  const keep = (data: Buffer) => {
    chunks.push(data.toString());
    // 只留末尾，够说清「它为什么没起来」就行；vite 起步会打不少行。
    if (chunks.length > 200) chunks.splice(0, chunks.length - 200);
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  return { process: child, log: () => chunks.join("") };
}

/**
 * 起一个子进程时**自己造一份环境**，不是把 `process.env` 原样递下去。
 *
 * 这是安全线落地的那一行。`NAVELSTAR_CONFIG_HOME` 指向本次的临时目录；
 * `XDG_CONFIG_HOME` 也指过去——`user_settings_path()` 有两道门，第一道没设时会走
 * 第二道，而作者本机的 `XDG_CONFIG_HOME` 是真的。两道都堵上之后，判据 6 拆掉第一
 * 行仍然会变红（后端报出来的 `configPath` 不再等于本次那条），**而拆的那一刻作者
 * 的真文件也仍然是安全的**——守卫是用来发现错误的，不是用来兜住后果的，两件事都
 * 要有人做。
 */
function childEnv(configHome: string, xdgHome: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NAVELSTAR_CONFIG_HOME: configHome,
    XDG_CONFIG_HOME: xdgHome,
  };
}

async function waitForHttp(
  url: string,
  child: Child,
  what: string,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "还没试过";
  while (Date.now() < deadline) {
    if (child.process.exitCode !== null || child.process.signalCode !== null) {
      throw new Error(
        [
          `${what}自己退了（code=${child.process.exitCode} signal=${child.process.signalCode}），这一套跑不下去。`,
          "它临死前说的话：",
          child.log(),
        ].join("\n"),
      );
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      // 200 之外的码也算「它在听」——探针问的是「有没有人应答」，不是「这条路由对
      // 不对」。把两件事混在一起，一条 404 会被读成「服务没起来」。
      if (response.status > 0) return;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    [
      `${what}在 ${timeoutMs}ms 内没有应答 ${url}，这一套跑不下去。`,
      "**这里不跳过。** 起不来就是红的——一套会自己跳过的 e2e 永远是绿的，而它一条都没跑过。",
      `最后一次的错：${lastError}`,
      "它说过的话：",
      child.log(),
    ].join("\n"),
  );
}

async function stop(child: Child): Promise<void> {
  const { process: proc } = child;
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const ended = new Promise<void>((resolve) => proc.once("exit", () => resolve()));
  // `detached` 起的，杀的是整个进程组：`vite` 会自己再拉起 esbuild 之类的孩子，
  // 只杀父进程会留下一串还占着端口的孤儿。
  try {
    if (proc.pid !== undefined) process.kill(-proc.pid, "SIGTERM");
  } catch {
    proc.kill("SIGTERM");
  }
  const forced = new Promise<void>((resolve) => setTimeout(resolve, 5_000)).then(() => {
    try {
      if (proc.pid !== undefined) process.kill(-proc.pid, "SIGKILL");
    } catch {
      /* 已经走了 */
    }
  });
  await Promise.race([ended, forced]);
}

export async function startWorld(): Promise<World> {
  const python = resolvePython();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navelstar-e2e-"));
  const configHome = path.join(dir, "config");
  const xdgHome = path.join(dir, "xdg");
  const packagePath = path.join(dir, "工作.navelstar");
  fs.mkdirSync(configHome, { recursive: true });
  fs.mkdirSync(xdgHome, { recursive: true });
  const env = childEnv(configHome, xdgHome);

  // 空包。**不加 `--sample`**：AC-P2 要的就是「从起名开始」，一个已经有书名有章
  // 的包会让「起名」这一步变成「改名」，而那是另一件事。
  execFileSync(python, ["-m", "backend.seed", packagePath], {
    cwd: REPO_ROOT,
    env,
    stdio: "pipe",
  });

  const backendPort = await freePort();
  const backendBase = `http://127.0.0.1:${backendPort}`;
  const backend = trace(
    spawn(python, ["-m", "backend", packagePath, "--host", "127.0.0.1", "--port", String(backendPort)], {
      cwd: REPO_ROOT,
      env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );

  let vite: Child | null = null;
  const dispose = async () => {
    live.delete(world);
    if (vite !== null) await stop(vite);
    await stop(backend);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const world: World = { dir, packagePath, configHome, backendBase, baseURL: "", dispose };

  try {
    await waitForHttp(`${backendBase}/work`, backend, "后端（uvicorn）", 30_000);

    // **安全线，在浏览器打开之前。** 界面上点得到设置面板，而设置面板会写这个文件。
    // 所以这一句必须在任何一个页面存在之前跑完；它红了，这个世界就不该有浏览器。
    await assertConfigHome(backendBase, path.join(configHome, "settings.json"));

    const vitePort = await freePort();
    const baseURL = `http://127.0.0.1:${vitePort}`;
    vite = trace(
      spawn(
        path.join(FRONTEND_DIR, "node_modules/.bin/vite"),
        [
          // 显式 `--host 127.0.0.1`：vite 缺省 `localhost` 在本机解析成 `::1`，
          // 而这两个服务和 playwright 之间统一走 v4，省掉一整类「明明起来了却连不
          // 上」。实测见 e2e/README.md。
          "--host", "127.0.0.1",
          "--port", String(vitePort),
          // `vite.config.ts` 已经是 strictPort；再写一遍是为了把话说死：端口被别人
          // 抢走时要当场失败，不许悄悄换一个然后让浏览器打开一个空白页。
          "--strictPort",
        ],
        {
          cwd: FRONTEND_DIR,
          // `/api` 的反代目标从这里进去（`vite.config.ts` 读 `VITE_API_TARGET`）。
          // 页面因此只看见一个源，和作者本机跑起来时是同一条路。
          env: { ...env, VITE_API_TARGET: backendBase },
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      ),
    );
    await waitForHttp(baseURL, vite, "前端（vite）", 60_000);

    const ready: World = { ...world, baseURL, dispose };
    live.add(ready);
    return ready;
  } catch (error) {
    await dispose();
    throw error;
  }
}

/** `globalTeardown` 的兜底：谁没关干净，在这里关掉。 */
export async function disposeAllWorlds(): Promise<void> {
  for (const world of [...live]) await world.dispose();
}

/**
 * 判据 1 要的那个「另一个新建的空包」。**服务照旧起在正确那一个上**——这个包只是
 * 一份新鲜的、没人写过的磁盘产物，用来问一句：那段 sqlite 断言到底钉在哪一份上。
 */
export function makeEmptyPackage(world: World, name: string): string {
  const packagePath = path.join(world.dir, name);
  execFileSync(resolvePython(), ["-m", "backend.seed", packagePath], {
    cwd: REPO_ROOT,
    env: childEnv(world.configHome, path.join(world.dir, "xdg")),
    stdio: "pipe",
  });
  return packagePath;
}
