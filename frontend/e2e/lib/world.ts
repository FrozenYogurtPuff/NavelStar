import { type ChildProcess, execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { type APIRequestContext, request as playwrightRequest, test } from "@playwright/test";
import { assertConfigHome } from "./guards";
import { FRONTEND_DIR, REPO_ROOT } from "./paths";
import { freePort } from "./ports";
import { resolvePython } from "./python";
import { builtWebDir, WEB_BUILDS, WEB_DEV, type WebBuild } from "./web";
import { randomBytes } from "node:crypto";

/**
 * 页面钥匙（`backend/page_key.py`，作者 11-26 定「挡」；MCP 第一步 1a-2）：后端的写接口、会交出密钥的几个读接口只认网页带的那一把 cookie。
 *
 * 这里起的每个后端都给一把**开发钥匙**（`NAVELSTAR_DEV_PAGE_KEY`，只给测试自己起的后端；共用的开发版 8000 和便携版都不设，CONTROL 11-26 定），
 * 一次跑一把：`playwright.config.ts` 在跑测试的这个进程的环境变量里生成（各 worker 照抄），这里、`childEnv`、配置里的 `extraHTTPHeaders`、
 * 用例自己起的 python 都读同一个。用例一行不用改：
 * - 用例在 node 里直接 `fetch(world.backendBase…)` 打后端的（九十来个文件）：这个模块包一层 `fetch`，打本机的请求带上 `X-NavelStar-Page-Key` 头；
 *   要测「不带钥匙」的那一条自己用 `rawFetch`。
 * - `page.request` / 页面自己：配置里 `use.extraHTTPHeaders` 带着同一个头（不少用例开页面之前就拿 `page.request` 写，那时还没有 cookie）。
 *   页面照样会拿到 cookie，只是不靠它；真靠 cookie 的那一圈由 `mcp-push.spec.ts` 另开一个不带这个头的浏览器环境测。
 * - 造夹具的 python（`backend.e2e_fixture`、几份 spec 里内嵌的）进程内打 app：用 `backend.e2e_fixture.fixture_client`，带同一个头。
 *
 * 写接口还要带 `X-NavelStar-Write`（`WRITE_HEADER`，后端 `page_key.WRITE_HEADER`，单子 WRITEHEADER）。**页面自己的请求不替它带**：配置里的
 * `extraHTTPHeaders` 只放页面钥匙、不放这个头，e2e 照常全绿才说明前端自己真带了（漏带的那一笔是 403 `write_header`）。用例自己发的写请求替它带：
 * - node 里直接 `fetch` 的：下面这一层包装一起带上（`rawFetch` 两样都不带）；
 * - `page.request` / `request` 夹具：起第一个世界时给 Playwright 的请求上下文包一层（`carryWriteHeaderOnApiRequests`），写请求带上它——这一层
 *   只管用例自己拿 `APIRequestContext` 发的，页面里的 `fetch` 走浏览器、不经过它；
 * - 造夹具的 python：`fixture_client` 一起带上。
 */
export const E2E_PAGE_KEY: string = (process.env.NAVELSTAR_DEV_PAGE_KEY ??= randomBytes(24).toString("base64url"));
export const rawFetch: typeof fetch = globalThis.fetch.bind(globalThis);
/** 写接口要的那个头（后端 `backend/page_key.py` 的 `WRITE_HEADER`；前端 `src/api/writeHeader.ts`）。 */
export const WRITE_HEADER = "x-navelstar-write";
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (!LOCAL.test(url)) return rawFetch(input, init);
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has("x-navelstar-page-key")) headers.set("x-navelstar-page-key", E2E_PAGE_KEY);
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  if (WRITE_METHODS.has(method) && !headers.has(WRITE_HEADER)) headers.set(WRITE_HEADER, "1");
  return rawFetch(input, { ...init, headers });
}) as typeof fetch;

type ApiFetch = APIRequestContext["fetch"];
let apiRequestsCarryWriteHeader: Promise<void> | null = null;

/**
 * 用例自己拿 `page.request` / `request` 夹具（Playwright 的 `APIRequestContext`）发的写请求带上 `WRITE_HEADER`（上面文件头那一段）。不进配置的
 * `extraHTTPHeaders`：那里的头页面自己的请求也带，就验不到前端了。四十来个用例开页面之前就拿它写，逐个改不如在这一处包。
 *
 * 包的是这个类原型上的 `fetch`（`post` / `put` / `patch` / `delete` 都是转给它的，Playwright 1.62 的 `coreBundle.js`）：类本身不导出，先开一个
 * 上下文拿到原型、关掉。一个 worker 进程包一次（`startSeededWorld` 头一个调它）。只管写方法、打本机的（含相对地址，那是拼在 `baseURL` 上的）。
 */
function carryWriteHeaderOnApiRequests(): Promise<void> {
  apiRequestsCarryWriteHeader ??= (async () => {
    const probe = await playwrightRequest.newContext();
    const prototype = Object.getPrototypeOf(probe) as { fetch: ApiFetch };
    await probe.dispose();
    const original = prototype.fetch;
    prototype.fetch = function (this: APIRequestContext, urlOrRequest, options = {}) {
      const given = typeof urlOrRequest === "string" ? null : urlOrRequest;
      const url = given === null ? (urlOrRequest as string) : given.url();
      const method = (options.method ?? given?.method() ?? "GET").toUpperCase();
      if (!WRITE_METHODS.has(method) || !(LOCAL.test(url) || url.startsWith("/"))) return original.call(this, urlOrRequest, options);
      const headers: Record<string, string> = { ...(options.headers ?? given?.headers() ?? {}) };
      if (!Object.keys(headers).some((name) => name.toLowerCase() === WRITE_HEADER)) headers[WRITE_HEADER] = "1";
      return original.call(this, urlOrRequest, { ...options, headers });
    } as ApiFetch;
  })();
  return apiRequestsCarryWriteHeader;
}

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
  /**
   * `<tmp>/run-folder` —— 后端的运行文件夹（`NAVELSTAR_HOME`）。程序自己的 `data/` 在它下面，
   * 技能文件夹就是 `<runFolder>/data/skills`（`backend/skills.py` 的 `skills_root`）。
   */
  readonly runFolder: string;
  /**
   * `<tmp>/builtin-skills` —— 后端的内置技能文件夹（`NAVELSTAR_BUILTIN_SKILLS`，缺省是仓库的
   * `backend/builtin_skills`）。指到这里，仓库里的内置技能加了几个、改了什么字，都不会改变别的用例
   * 看到的技能清单和系统提示；要内置技能的用例自己往里放。
   */
  readonly builtinSkills: string;
  readonly backendBase: string;
  /** 浏览器要打开的地址。 */
  readonly baseURL: string;
  /** 仅 gated e2e 使用：模型已停在第一条提议之后。 */
  readonly gateDir?: string;
  waitForGate?(): Promise<void>;
  releaseGate?(): void;
  /**
   * 仅轮播那一套（`startCarouselWorld`）使用：模型在第 `step` 步之前停住了（第 2、3 步是第二、三条提议，第 4 步是收尾那句话；
   * `backend/e2e_fixture.py` 的 `_carousel_model`。`startCarousel4World` 多一条：第 4 步是第四条提议，第 5 步是收尾）。
   */
  waitForStep?(step: number): Promise<void>;
  /** 放第 `step` 步过去。 */
  releaseStep?(step: number): void;
  /** 停在第 `step` 步闸上的那一次被取消了没有（停止回复那一套，`startStopWorld`；桩收到取消时写一个文件）。 */
  cancelledAt?(step: number): boolean;
  /**
   * 把这一套世界的后端**真的停掉**，让 `/api` 那一端不在。
   *
   * **什么时候用它**：用例要问的是「一笔写入没存住之后会怎么样」。这一套不许拦网络
   * （README 四件不许做的事第 1 条），所以「写不进去」不能靠替换请求造出来——只能让
   * 那一端真的不在。停掉之后请求照旧走 vite 的反代，反代自己在 `vite.config.ts` 里
   * 回 503 `backend_unreachable`（那是产品的配置，不是这一层写的），前端照
   * `api/writes.ts` 把 502–504 翻成 `unreachable`，作者看到的是产品自己的那句「连不上
   * 本机服务（后端没起来？）」。从头到尾没有一行测试代码站在请求路上。
   *
   * **停掉之后浏览器还活着**：页面是 vite 发的，vite 没停。作者照样打得了字，只是每
   * 一笔写入都会失败——那正是这类用例要的那个状态。
   *
   * 停过一次再调是空操作，`dispose()` 里那一次也是。
   */
  stopBackend(): Promise<void>;
  /**
   * 把后端**原地起回来**：同一个端口、同一个包、同一份 env（`NAVELSTAR_CONFIG_HOME`
   * 那条安全线原样带过去，重起的这一个也在临时目录里写设置）。
   *
   * **什么时候用它**：`stopBackend()` 之后，用例还要问「后端回来之后这件事怎么收场」
   * ——还原点不点得动、那句失败的话收不收得起来、磁盘上最后躺着的是哪一份。
   *
   * 返回之前会一直等到它真的应答得了 `/work`，所以用例不必自己 sleep。等不到就抛，
   * 不跳过。
   *
   * 它还活着的时候调会当场抛：同一个端口上再起一个，后起的那个绑不上，而
   * `waitForHttp` 会去问那个**还没死的旧进程**，于是它「起回来了」——一条永远绿的路。
   *
   * `extraEnv`：这一次（和之后再起的）后端进程多带的环境变量，盖在原来那一份上（安全线那几格不许盖，盖了当场抛）。长对话第二步用它把三条线
   * （`NAVELSTAR_CHAT_LINES=提示,自动,控制`）按这一份书真量出来的大小放（`long-chat-compress.spec.ts`）：线是后端开机时读的环境变量，系统提示、
   * 工具说明那一截多大跟着后端改，写死的数会跟着漂。
   */
  startBackend(extraEnv?: Readonly<Record<string, string>>): Promise<void>;
  /**
   * 让后端**暂时不应答**：整个进程组 `SIGSTOP`，`resumeBackend()` 再 `SIGCONT`。
   *
   * **什么时候用它**：用例要问的是「一次读回来得晚，界面怎么收场」——作者机器一忙时那几个 GET 就是晚到的，
   * 而晚到多少是运气。停住的这一段里请求照旧走 vite 的反代、照旧落到 uvicorn 的端口上排着，续上之后由它原样
   * 一一回：没有一行测试代码站在请求路上（README 四件不许做的事第 1 条），只是把「晚到」从运气变成用例说了算。
   *
   * 停着的时候 `stopBackend()` / `dispose()` 会先续上再停（停着的进程收不到 SIGTERM）。重复停会当场抛：
   * 两次停、一次续，后端会一直停着。
   */
  pauseBackend(): void;
  resumeBackend(): void;
  /**
   * 这条用例**就是要**撞上「这一格在你编辑期间已被其他地方修改」（409 `base_changed`，BASECHECK）。不声明的用例，后端回了一次 `base_changed`，
   * `dispose()` 收尾时就红（防误报守卫，单子 order-base-check 第 4 步）：作者正常打字也弹「内容已过时」，就是这一种红。
   */
  expectBaseChanged(): void;
  dispose(): Promise<void>;
};

/**
 * BASECHECK 防误报守卫：后端每回一次 409 `base_changed` 就往这一个世界的这份日志里记一行（`backend/base_check.py` 的 `E2E_LOG_ENV`）。收尾时读它。
 * 整轮跑完各条的记录另抄一份到 `test-results/base-changed-guard.log`，报告照它数「守卫拦下几次」。
 */
const BASE_CHANGED_LOG = "base-changed.log";
const BASE_CHANGED_TALLY = path.join(FRONTEND_DIR, "test-results", "base-changed-guard.log");

/** 守卫日志里的每一行（一次 409 `base_changed`）。没有文件 = 一次都没有。 */
function readBaseChanged(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "");
}

/** 正在跑的那一条用例叫什么（守卫那一行记它）；`globalTeardown` 扫孤儿时没有。 */
function currentTitle(): string {
  try {
    return test.info().titlePath.join(" › ");
  } catch {
    return "（用例外）";
  }
}

/** 还活着的世界。`globalTeardown` 会再扫一遍，免得某次崩溃留下孤儿进程。 */
const live = new Set<World>();

type Child = { process: ChildProcess; readonly log: () => string; readonly tail: () => string };

/** 用例没过时附进 test-results 的那一截后端输出有多长（`TAIL_BYTES`，按字节截末尾）。 */
const TAIL_BYTES = 512 * 1024;

function trace(child: ChildProcess): Child {
  const chunks: string[] = [];
  const keep = (data: Buffer) => {
    chunks.push(data.toString());
    // 只留末尾，够说清「它为什么没起来」就行；vite 起步会打不少行。
    if (chunks.length > 200) chunks.splice(0, chunks.length - 200);
  };
  /*
    另一份按字节留末尾，给「用例没过」那一下附进 test-results（`attachBackendOutput`）。~~只有上面那 200 段~~：uvicorn 一笔请求一行，一条用例跑几十秒
    几百行，红之前那一下的 traceback 早被挤出去了；而那 200 段又只在起不来时才打出来——门槛 b1c2b82 那两个 500 的 traceback 就这么没了。
  */
  const tailBytes: Buffer[] = [];
  let tailSize = 0;
  const keepTail = (data: Buffer) => {
    tailBytes.push(data);
    tailSize += data.length;
    while (tailSize - tailBytes[0].length >= TAIL_BYTES) tailSize -= tailBytes.shift()!.length;
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  child.stdout?.on("data", keepTail);
  child.stderr?.on("data", keepTail);
  return { process: child, log: () => chunks.join(""), tail: () => Buffer.concat(tailBytes).toString() };
}

/**
 * 用例没按预期过（红了、超时了）：把这个世界每一次起的后端（`startBackend()` 重起的也算）的输出末尾写进它的 test-results
 * （`<那条用例的输出目录>/backend-output.txt`）并附上，名字 `backend-output`。后端那一侧的 traceback 只在它自己的 stdout / stderr 里，页面上只看得到
 * 一个 500。~~`attach(…, { body })`~~：那样不落成文件，line 报告里打出来的又是截短的，拷不出整份。
 *
 * 在 `dispose()` 里、后端停下之后调（停下那几行也在）。`test.info()` 只在一条用例跑着时有：`globalTeardown` 扫孤儿时调到这里就什么都不附。
 */
async function attachBackendOutput(runs: readonly Child[]): Promise<void> {
  let info: ReturnType<typeof test.info>;
  try {
    info = test.info();
  } catch {
    return;
  }
  if (info.status === info.expectedStatus) return;
  const body = runs
    .map((run, index) => `===== 后端第 ${index + 1} 次（pid ${run.process.pid ?? "?"}）输出末尾，至多 ${TAIL_BYTES} 字节 =====\n${run.tail()}`)
    .join("\n");
  const file = info.outputPath("backend-output.txt");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  await info.attach("backend-output", { path: file, contentType: "text/plain" });
}

/**
 * 起一个子进程时**自己造一份环境**，不是把 `process.env` 原样递下去。
 *
 * 这是安全线落地的那一行。`NAVELSTAR_CONFIG_HOME` 指向本次的临时目录；
 * `NAVELSTAR_HOME`（运行文件夹）也指过去——`user_settings_path()` 有两道门，第一道没设时
 * 落到运行文件夹下的 `data/settings.json`，而仓库自己的那份是真的（作者的 AI key）。
 * ~~第二道原来是 `XDG_CONFIG_HOME`~~：2026-09-29 设置搬出用户目录，XDG 不再管用。两道都堵上之后，判据 6 拆掉第一
 * 行仍然会变红（后端报出来的 `configPath` 不再等于本次那条），**而拆的那一刻作者
 * 的真文件也仍然是安全的**——守卫是用来发现错误的，不是用来兜住后果的，两件事都
 * 要有人做。
 */
function childEnv(configHome: string, runFolder: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NAVELSTAR_CONFIG_HOME: configHome,
    NAVELSTAR_HOME: runFolder,
    NAVELSTAR_BUILTIN_SKILLS: builtinSkillsOf(runFolder),
    // 开发钥匙（见文件头那一段）：只给测试自己起的后端。
    NAVELSTAR_DEV_PAGE_KEY: E2E_PAGE_KEY,
  };
}

/** 内置技能文件夹和运行文件夹并排放在本次的临时根目录里（`World.builtinSkills`）。 */
function builtinSkillsOf(runFolder: string): string {
  return path.join(path.dirname(runFolder), "builtin-skills");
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

const execFileAsync = promisify(execFile);

/**
 * 起后端最多等多久（开场那一次、`startBackend()` 重起那一次）。`waitForHttp` 每 100ms 问一次，应答了就往下走，正常情况不多等一毫秒。
 *
 * ~~30 秒~~（通读清单 E2，单子 GATEFAST 第 3 节）：11-22 以来 8 轮整门槛红在「后端（uvicorn）在 30000ms 内没有应答」上，7 轮白跑——整门槛
 * 并行跑满时 python 冷起（导入 FastAPI 和后端那一串模块）被饿着，30 秒不够；这一下红的不是产品。90 秒仍在用例的 180 秒以内。
 * `waitForGate` / `waitForStep` 那两处 30 秒不是这一类：等的是页面发出去的那一轮走到模型桩的闸上，不是进程冷起，历次门槛输出里一次都没红过。
 */
const BACKEND_START_MS = 90_000;

/**
 * 在这一套世界上跑一段 python（造包、造提议、造历史）。**异步跑，不堵这个 playwright worker 的事件循环。**
 *
 * ~~`execFileSync`~~（10-06 拆了）。python 那一步闲着 1–2 秒、并行跑满时 5–10 秒（10-06 量的：负载 55–170），同步跑就把 worker 的事件循环整段
 * 堵住；而 worker 手里攥着 keep-alive 的连接——起世界时 `waitForHttp` 探 vite 那一下、用例自己发过的 `fetch` / `page.request`。
 * 堵着的这几秒里，对面空闲 5 秒（Node 的 http 服务和 uvicorn 的默认 keep-alive）就把连接关了，这一头却不知道：事件循环没转，
 * 对面的 FIN 没人处理，undici 自己那个提前一秒清掉闲连接的定时器也没机会跑。堵完紧接着一句请求，拿的正是那条已经关掉的连接，
 * 对面回 RST——`TypeError: fetch failed`、`read ECONNRESET`（`names-merges`「连同它依赖的那几条一起采纳」第 154 行，10-06 在
 * 三个分支上各撞过一次；后端日志里根本没有那一笔请求）。机器闲着时 python 不到 5 秒，所以只在并行跑满时红。复现与数字见
 * `e2e/README.md`「worker 不许堵事件循环」。
 *
 * 异步跑，堵的只是这一条用例自己的 `await`：事件循环照转，闲连接到点由这一头自己关掉、对面关了也当场知道，下一句请求开新连接。
 * **调用方一律 `await`**——忘了的话用例会在包还没造好时往下走。
 */
async function runPython(args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await execFileAsync(resolvePython(), [...args], { cwd: REPO_ROOT, env, encoding: "utf8" });
  return stdout;
}

/**
 * 停一个子进程（整个进程组），**等它真的退出了**才回。先 SIGTERM，5 秒没走再 SIGKILL，SIGKILL 以后照样等 `exit` 到了才回——`exitCode` /
 * `signalCode` 是 `exit` 那一下才填上的。~~SIGKILL 发出去就回~~：紧跟着的 `startBackend()` 一看两格都还是 null，扔「后端还活着」（MCP1B 门槛
 * @bd9430e 红 5 条的第二层；第一层是开着的推送流挡住了 uvicorn 退出，`backend/events.py` 修了，CONTROL 11-27）。再等 5 秒还没走就报错，
 * 不让下一步拿着一个半死的进程往下走。
 */
async function stop(child: Child): Promise<void> {
  const { process: proc } = child;
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const ended = new Promise<true>((resolve) => proc.once("exit", () => resolve(true)));
  const within = async (ms: number): Promise<boolean> => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    try {
      return await Promise.race([ended, late]);
    } finally {
      clearTimeout(timer);
    }
  };
  // `detached` 起的，杀的是整个进程组：`vite` 会自己再拉起 esbuild 之类的孩子，
  // 只杀父进程会留下一串还占着端口的孤儿。
  try {
    if (proc.pid !== undefined) process.kill(-proc.pid, "SIGTERM");
  } catch {
    proc.kill("SIGTERM");
  }
  if (await within(5_000)) return;
  try {
    if (proc.pid !== undefined) process.kill(-proc.pid, "SIGKILL");
  } catch {
    /* 进程组已经没了：`exit` 马上就到，下面照样等它 */
  }
  if (!(await within(5_000))) throw new Error(`进程（pid ${proc.pid}）SIGKILL 以后 5 秒还没退出`);
}

export async function startWorld(): Promise<World> {
  return startSeededWorld(false, "plain");
}

export async function startGatedWorld(): Promise<World> {
  return startSeededWorld(true, "gated");
}

/**
 * 一份**新建的空包**，后端换成一个会说话的确定模型（`backend/e2e_fixture.py` 的 `echo-server`：每一轮回「收到：<那一句>（这一轮
 * 钉在哪）」）。空书协作那一条（`collab-empty-book.spec.ts`）用：要真的发一句、真的回答出来，又不许起真模型。
 */
export async function startEchoWorld(): Promise<World> {
  return startSeededWorld(false, "echo");
}

/**
 * 样例书（同 `startSampleWorld()`）+ 回声模型（同 `startEchoWorld()`）：库里先用 `proposeToolRounds` 造好提议和方向，再在浏览器里
 * 真发几轮、真回答出来（气泡引用块，作者 10-11：继续抽卡、选方向发出去的那一轮要真落库，刷新之后读回来）。
 */
export async function startSampleEchoWorld(): Promise<World> {
  return startSeededWorld(true, "echo");
}

/**
 * 需要真实既有结构的浏览器链从这里起步。默认的 `startWorld()` 仍然是一份空包：
 * 写入链 E2E 要从「给作品起名」开始，不能被这一类结构提议用例改掉起点。
 */
export async function startSampleWorld(options: { readonly web?: WebBuild } = {}): Promise<World> {
  return startSeededWorld(true, "plain", options.web);
}

/**
 * 样书 + 轮播那一份确定模型（`backend/e2e_fixture.py` 的 `_carousel_model`）：一轮里流过来三条正文改写（第 3 章那三处），每一条之间、收尾
 * 那句话之前各停一下，等用例放行（`waitForStep` / `releaseStep`）。~~live 生成时的轮播（作者 2026-10-11）用~~——轮播 10-15 拿掉了（作者：「live mode
 * 不自动跳转，只要用户不点击，永远停留在第一条。」），现在用它的是生成中换页（`live-page-switch.spec.ts`）、旧设置里 false 照样进 live
 * （`live-capsule-bar.spec.ts`）。
 */
export async function startCarouselWorld(): Promise<World> {
  return startSeededWorld(true, "carousel");
}

/**
 * 同 `startCarouselWorld`，一轮里流过来**四条**（第 4 条改「远处隐约的铜铃声」，`backend/e2e_fixture.py` 的 `CAROUSEL_FOURTH`）：第 2、3、4 步是
 * 第二、三、四条提议，第 5 步是收尾那句「四处都提好了。」。~~生成中点卡停轮播（作者 2026-10-14）用——轮播跟到第 3 条之后作者点卡，还得再流过来
 * 一条，才看得出它没被拽走~~（那一单随轮播 10-15 拆了，`live-card-stops-carousel.spec.ts` 删了）。现在是 `live-carousel.spec.ts` 用：不自动跳，
 * 一轮流 4 条，计数 1/1 → 1/4、光标一直在第 1 条；作者点到第 3 条后还有一条流过来，看得出没被拽走。
 */
export async function startCarousel4World(): Promise<World> {
  return startSeededWorld(true, "carousel4");
}

/**
 * 样书 + 产品原样的后端，只是 `PUT /settings/agent` 晚 1.5 秒才落地（`backend/e2e_fixture.py` 的 `slow-settings-server`）：作者的设置在外置盘上，
 * 写一次可能要好一会儿。模型切换（作者 2026-10-15）用：选择器先改屏幕、再排队写，那一会儿里发出去的这一轮用的必须是屏幕上那一个。
 * 浏览器那一路一条不拦，请求原样到产品、原样写盘。
 */
export async function startSlowSettingsWorld(): Promise<World> {
  return startSeededWorld(true, "slow-settings");
}

/**
 * 样书 + 停止回复那一份确定模型（`backend/e2e_fixture.py` 的 `_stop_model`）：第一次请求提一条节拍「节拍甲」，工具回来之后那一次说到一半
 * 停在第 2 步的闸上（`waitForStep(2)`）；作者这时点停止，桩收到取消（`cancelledAt(2)` 为真）。下一轮当场答「第二轮正常回答。」。
 */
export async function startStopWorld(): Promise<World> {
  return startSeededWorld(true, "stop");
}

/**
 * 样书 + 每一轮都提议的那一份确定模型（`backend/e2e_fixture.py` 的 `_revise_model`）：作者那句话里用「」点到第 3 章那三处里的哪几句，就给
 * 那几句各提一版，一句都没点就三处各提一版；同一句再提一次，改成的字带「（第 n 版）」。在卡上「在此基础上修改」时话里带着那一句，
 * 新一版就真流过来、并进原来那一处（live 计数和版本，作者 2026-10-11）。
 */
export async function startReviseWorld(): Promise<World> {
  return startSeededWorld(true, "revise");
}

/**
 * 样书 + 产品原样的后端，只是删章那一笔（采纳那一路，`adopt.ADOPT_KINDS["chapter.remove"]`）写完第一条以后停在闸上（`backend/e2e_fixture.py` 的
 * `_hold_after_first_chapter_remove`）：`waitForStep(1)` 等到书里已经没了那一章、还没记成已采纳，`releaseStep(1)` 放。模型照设置里选的那一档（本机的
 * 假服务商）。全自动 / 聊天停在写书那一下（单子 order-fe-auto-stop）。
 */
export async function startAdoptGateWorld(): Promise<World> {
  return startSeededWorld(true, "adopt-gate");
}

/**
 * 样书 + 照作者的话拍板的那一份确定模型（`backend/e2e_fixture.py` 的 `_decide_model`）：作者话里有「可以」「就这个」就采纳开场「还在待定的
 * 提议」那一段里第一条、有「不要」「太差」就拒绝它（`decide_proposals`），别的话在第 3 章提一处改写。AI 照作者的话采纳 / 拒绝（作者 2026-10-11）用。
 */
export async function startDecideWorld(): Promise<World> {
  return startSeededWorld(true, "decide");
}

/**
 * 样书 + 产品原样的后端，只是索引器看书的间隔和防抖调短了（`backend/e2e_fixture.py` 的 `organizer-server`：每 0.5 秒看一次书、一章改完 10 秒
 * 没再动就重做；原样是 10 秒、3 分钟）。设置里的索引层（作者 10-26，单子 order-fe-step1c-index-ui）用：索引模型照旧是作者在设置里选的那一档
 * （用例里指到本机的假服务商，`fakeChatProvider.ts` 认得出索引那一次），浏览器那一路一条不拦。
 */
export async function startOrganizerWorld(): Promise<World> {
  return startSeededWorld(true, "organizer");
}

/**
 * 后端跑哪一种：产品原样（`plain`）、停在第一条提议之后的 gated 模型、回声模型（`echo`）、一步一停的轮播模型（`carousel`；流四条的是
 * `carousel4`）、每一轮都提议的模型（`revise`）、照作者的话拍板的模型（`decide`）、`PUT /settings/agent` 晚落地的产品原样（`slow-settings`）、
 * 停止回复那一份（`stop`）、索引器调快了的产品原样（`organizer`）、删章写完第一条停在闸上的产品原样（`adopt-gate`）。
 */
type BackendMode =
  | "plain" | "gated" | "echo" | "carousel" | "carousel4" | "revise" | "decide" | "slow-settings" | "stop" | "organizer" | "adopt-gate";

/** `web`：页面发哪一份（`lib/web.ts` 的 `WEB_BUILDS`）；缺省是产品原样那一份。 */
async function startSeededWorld(sample: boolean, mode: BackendMode, web: WebBuild = "default"): Promise<World> {
  await carryWriteHeaderOnApiRequests();
  const gated = mode === "gated";
  const stepped = mode === "carousel" || mode === "carousel4" || mode === "stop" || mode === "adopt-gate";
  const python = resolvePython();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navelstar-e2e-"));
  const configHome = path.join(dir, "config");
  const runFolder = path.join(dir, "run-folder");
  const packagePath = path.join(dir, "工作.navelstar");
  const gateDir = gated || stepped ? path.join(dir, "gate") : undefined;
  fs.mkdirSync(configHome, { recursive: true });
  fs.mkdirSync(runFolder, { recursive: true });
  const env = childEnv(configHome, runFolder);
  env.NAVELSTAR_E2E_BASE_CHANGED_LOG = path.join(dir, BASE_CHANGED_LOG);
  let expectsBaseChanged = false;

  // 默认仍是空包。**只有显式的 `startSampleWorld()` 才加 `--sample`**：AC-P2 要的
  // 是「从起名开始」，一个已经有书名有章的包会让「起名」变成「改名」。
  const seedArgs = ["-m", "backend.seed", packagePath];
  if (sample) seedArgs.push("--sample");
  await runPython(seedArgs, env);

  const backendPort = await freePort();
  const backendBase = `http://127.0.0.1:${backendPort}`;
  // 起后端这件事有两个调用点了（开场一次，`startBackend()` 每次一遍），所以那一串
  // 参数只写一份：端口、包、env 里但凡有一样在重起的那一次悄悄换了，用例问的就不
  // 再是同一个世界，而那种偏差不会红，只会让结论变得说不清。
  const backendArgs = gated
    ? ["-m", "backend.e2e_fixture", "gated-server", packagePath, "--gate-dir", gateDir!, "--host", "127.0.0.1", "--port", String(backendPort)]
    : mode === "echo"
      ? ["-m", "backend.e2e_fixture", "echo-server", packagePath, "--host", "127.0.0.1", "--port", String(backendPort)]
      : stepped
        ? [
            "-m", "backend.e2e_fixture", mode === "stop" ? "stop-server" : mode === "adopt-gate" ? "adopt-gate-server" : "carousel-server", packagePath,
            "--gate-dir", gateDir!, ...(mode === "carousel4" ? ["--four"] : []), "--host", "127.0.0.1", "--port", String(backendPort),
          ]
        : mode === "revise"
          ? ["-m", "backend.e2e_fixture", "revise-server", packagePath, "--host", "127.0.0.1", "--port", String(backendPort)]
          : mode === "decide"
            ? ["-m", "backend.e2e_fixture", "decide-server", packagePath, "--host", "127.0.0.1", "--port", String(backendPort)]
            : mode === "slow-settings"
              ? ["-m", "backend.e2e_fixture", "slow-settings-server", packagePath, "--delay-ms", "1500", "--host", "127.0.0.1", "--port", String(backendPort)]
              : mode === "organizer"
                ? ["-m", "backend.e2e_fixture", "organizer-server", packagePath, "--host", "127.0.0.1", "--port", String(backendPort)]
                : ["-m", "backend", packagePath, "--host", "127.0.0.1", "--port", String(backendPort)];
  // 每起一次后端记一份（`attachBackendOutput`）：用例停了又起回来，红在前一个后端上的那一下也要在。
  const backendRuns: Child[] = [];
  const spawnBackend = () => {
    const run = trace(
      spawn(python, backendArgs, {
        cwd: REPO_ROOT,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
    backendRuns.push(run);
    return run;
  };
  let backend = spawnBackend();

  let paused = false;
  const signalBackend = (signal: NodeJS.Signals) => {
    const pid = backend.process.pid;
    if (pid === undefined) throw new Error("后端进程没有 pid，停不住也续不上");
    // `detached` 起的，信号发给整个进程组（同 `stop()`）。
    process.kill(-pid, signal);
  };
  const pauseBackend = () => {
    if (paused) throw new Error("后端已经停着了：两次 pauseBackend() 只配一次 resumeBackend()");
    signalBackend("SIGSTOP");
    paused = true;
  };
  const resumeBackend = () => {
    if (!paused) return;
    paused = false;
    const { exitCode, signalCode } = backend.process;
    if (exitCode === null && signalCode === null) signalBackend("SIGCONT");
  };

  const stopBackend = () => {
    resumeBackend();
    return stop(backend);
  };
  const startBackend = async (extraEnv?: Readonly<Record<string, string>>) => {
    const { exitCode, signalCode } = backend.process;
    if (exitCode === null && signalCode === null) {
      throw new Error(
        `后端还活着（端口 ${backendPort}）就调 startBackend()：先 stopBackend()。`,
      );
    }
    if (extraEnv !== undefined) {
      const guarded = ["NAVELSTAR_CONFIG_HOME", "NAVELSTAR_HOME", "NAVELSTAR_BUILTIN_SKILLS"].filter((key) => key in extraEnv);
      if (guarded.length > 0) throw new Error(`startBackend(extraEnv) 不许盖安全线那几格：${guarded.join("、")}`);
      Object.assign(env, extraEnv);
    }
    backend = spawnBackend();
    await waitForHttp(`${backendBase}/work`, backend, "后端（uvicorn · 起回来那一次）", BACKEND_START_MS);
    // 安全线对**每一个**后端进程都成立，不是只对开场那一个。重起的这一个照样点得到
    // 设置面板，照样会写那个文件。
    await assertConfigHome(backendBase, path.join(configHome, "settings.json"));
  };

  let front: Child | null = null;
  const dispose = async () => {
    live.delete(world);
    if (front !== null) await stop(front);
    // 用例可能已经自己停过一次了。`stop()` 开头那一句（`exitCode` / `signalCode`
    // 有一个不是 null 就直接回）让这一次成为空操作——不报错，也没有第二个进程组
    // 可留。要是用例停完又起回来了，这里杀的就是新那一个，`backend` 指的一直是当
    // 下活着的那个。走 `stopBackend()` 是为了先续上：用例红在 `pauseBackend()` 之后时，后端还停着。
    await stopBackend();
    await attachBackendOutput(backendRuns);
    const refusals = readBaseChanged(path.join(dir, BASE_CHANGED_LOG));
    fs.rmSync(dir, { recursive: true, force: true });
    if (refusals.length > 0) {
      const title = currentTitle();
      fs.mkdirSync(path.dirname(BASE_CHANGED_TALLY), { recursive: true });
      fs.appendFileSync(
        BASE_CHANGED_TALLY,
        refusals.map((line) => `${expectsBaseChanged ? "expected" : "UNEXPECTED"}\t${title}\t${line}\n`).join(""),
        "utf8",
      );
      if (!expectsBaseChanged) {
        throw new Error(
          `BASECHECK 防误报守卫：这条用例没声明要撞 base_changed（world.expectBaseChanged()），后端却回了 ${refusals.length} 次 409 base_changed：\n${refusals.join("\n")}`,
        );
      }
    }
  };
  const world: World = {
    dir,
    packagePath,
    configHome,
    runFolder,
    builtinSkills: builtinSkillsOf(runFolder),
    backendBase,
    baseURL: "",
    gateDir,
    waitForGate: gated ? async () => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !fs.existsSync(path.join(gateDir!, "paused"))) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!fs.existsSync(path.join(gateDir!, "paused"))) {
        throw new Error("gated model did not reach paused state");
      }
    } : undefined,
    releaseGate: gated ? () => {
      fs.writeFileSync(path.join(gateDir!, "release"), "release", "utf8");
    } : undefined,
    waitForStep: stepped ? async (step: number) => {
      const paused = path.join(gateDir!, `paused-${step}`);
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !fs.existsSync(paused)) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      if (!fs.existsSync(paused)) throw new Error(`carousel model did not pause before step ${step}`);
    } : undefined,
    cancelledAt: stepped ? (step: number) => fs.existsSync(path.join(gateDir!, `cancelled-${step}`)) : undefined,
    releaseStep: stepped ? (step: number) => {
      fs.writeFileSync(path.join(gateDir!, `release-${step}`), "release", "utf8");
    } : undefined,
    stopBackend,
    startBackend,
    pauseBackend,
    resumeBackend,
    expectBaseChanged: () => {
      expectsBaseChanged = true;
    },
    dispose,
  };

  try {
    await waitForHttp(`${backendBase}/work`, backend, "后端（uvicorn）", BACKEND_START_MS);

    // **安全线，在浏览器打开之前。** 界面上点得到设置面板，而设置面板会写这个文件。
    // 所以这一句必须在任何一个页面存在之前跑完；它红了，这个世界就不该有浏览器。
    await assertConfigHome(backendBase, path.join(configHome, "settings.json"));

    const frontPort = await freePort();
    const baseURL = `http://127.0.0.1:${frontPort}`;
    front = WEB_DEV ? startVite(frontPort, backendBase, env, web) : startWebServer(frontPort, backendBase, env, web);
    await waitForHttp(baseURL, front, WEB_DEV ? "前端（vite）" : "前端（打包好的页面）", 60_000);

    const ready: World = { ...world, baseURL, dispose };
    live.add(ready);
    return ready;
  } catch (error) {
    await dispose();
    throw error;
  }
}

/**
 * 发页面的那个进程（单子 GATEFAST，`lib/web.ts`）：缺省是 `lib/webServer.ts`，发这一次开跑打好的那一份、`/api` 转给 `backendBase`。
 *
 * 和原来的 vite 一样是**独立进程、自己一个进程组**（`stop()` 整组杀），不在这个 worker 里：用例自己同步读盘、`node:sqlite` 等锁那几下堵的是
 * worker 的事件循环，堵不到发页面、转 `/api` 这一路。停后端时它照旧活着（页面还在、`/api` 回 503），后端停住时请求在它这里等着。
 */
function startWebServer(port: number, backendBase: string, env: NodeJS.ProcessEnv, web: WebBuild): Child {
  return trace(
    spawn(
      process.execPath,
      [
        // 这份是 .ts：Node 22 去掉类型就能跑（只用了能直接去掉的写法）。警告那一行不打，免得混进「它说过的话」。
        "--experimental-strip-types",
        "--disable-warning=ExperimentalWarning",
        path.join(FRONTEND_DIR, "e2e/lib/webServer.ts"),
        "--root", builtWebDir(web),
        "--port", String(port),
        "--api", backendBase,
      ],
      { cwd: FRONTEND_DIR, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    ),
  );
}

/** `NAVELSTAR_E2E_DEV=1`：照原来那样起 vite 开发服务器（查问题用）。打包时才写进去的那几个变量（`WEB_BUILDS`）在这里交给 vite 现读。 */
function startVite(port: number, backendBase: string, env: NodeJS.ProcessEnv, web: WebBuild): Child {
  return trace(
    spawn(
      path.join(FRONTEND_DIR, "node_modules/.bin/vite"),
      [
        // 显式 `--host 127.0.0.1`：vite 缺省 `localhost` 在本机解析成 `::1`，
        // 而这两个服务和 playwright 之间统一走 v4，省掉一整类「明明起来了却连不
        // 上」。实测见 e2e/README.md。
        "--host", "127.0.0.1",
        "--port", String(port),
        // `vite.config.ts` 已经是 strictPort；再写一遍是为了把话说死：端口被别人
        // 抢走时要当场失败，不许悄悄换一个然后让浏览器打开一个空白页。
        "--strictPort",
      ],
      {
        cwd: FRONTEND_DIR,
        // `/api` 的反代目标从这里进去（`vite.config.ts` 读 `VITE_API_TARGET`）。
        // 页面因此只看见一个源，和作者本机跑起来时是同一条路。
        //
        // `VITE_AGENTATION=off`：dev 下那条标注工具栏（`src/main.tsx`）一挂载就去敲
        // `localhost:4747`，那不是这套世界的前后端，`no-outbound.spec.ts` 会把它记成外发。
        // 只在这里关——作者本机默认照开，那是作者给页面留意见的工具；生产构建里它本来就被
        // 摇掉，所以关掉之后这里看到的正是生产的样子。
        //
        // `NAVELSTAR_E2E_VITE_CACHE_DIR`：这个 worker 自己那一份依赖预构建缓存（`viteCacheDir`）。
        //
        // `NAVELSTAR_E2E_VITE_NO_WATCH`：这个 vite 不监视文件（`vite.config.ts` 的 `server.watch`）。测试不改源码，用不着；监视着反而会被外来的文件事件
        // 推着中途热更新、整页重载、改到配置依赖就整个重启（11-17 @d10e9bc 整门槛 catalog-short-float / card-jump-history 两条就红在这上面，白掉一轮）。
        env: {
          ...env,
          ...WEB_BUILDS[web],
          VITE_API_TARGET: backendBase,
          VITE_AGENTATION: "off",
          NAVELSTAR_E2E_VITE_CACHE_DIR: viteCacheDir(),
          NAVELSTAR_E2E_VITE_NO_WATCH: "1",
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ),
  );
}

/**
 * 这个 playwright worker 的 vite 依赖预构建缓存（`vite.config.ts` 的 `cacheDir` 读它）。只在 `NAVELSTAR_E2E_DEV=1` 时用。
 *
 * **一个 worker 一份，按槽位（`TEST_PARALLEL_INDEX`）分**：几个 worker 并行时各起各的 vite，共用 `node_modules/.vite` 那一份会互相
 * 抢着重写——~~`workers: 1`~~ 当初就是为这个。同一个 worker 里的用例是一条接一条跑的，这一份同一时刻只有一个 vite 在用；下一条
 * 接着用前一条留下的，不必每条都冷起一遍。槽位号在 worker 换人（某条用例崩了重开一个 worker）时照旧，缓存也就接得上。
 *
 * 放在 `node_modules/` 底下：仍在 vite 的根里（`fs.allow` 的 `"."`），也不进 git。**不放到系统临时目录**：根外面的缓存要另开
 * `fs.allow`，而这一套里放宽 `fs.allow` 吃过亏（自带字体被拒、悄悄掉回系统字）。
 */
function viteCacheDir(): string {
  const slot = process.env.TEST_PARALLEL_INDEX ?? "0";
  return path.join(FRONTEND_DIR, "node_modules", ".vite-e2e", `w${slot}`);
}

/** `globalTeardown` 的兜底：谁没关干净，在这里关掉。 */
export async function disposeAllWorlds(): Promise<void> {
  for (const world of [...live]) await world.dispose();
}

/**
 * 判据 1 要的那个「另一个新建的空包」。**服务照旧起在正确那一个上**——这个包只是
 * 一份新鲜的、没人写过的磁盘产物，用来问一句：那段 sqlite 断言到底钉在哪一份上。
 */
export async function makeEmptyPackage(world: World, name: string): Promise<string> {
  const packagePath = path.join(world.dir, name);
  await runPython(["-m", "backend.seed", packagePath], childEnv(world.configHome, path.join(world.dir, "run-folder")));
  return packagePath;
}

/**
 * 在任意一个地方建一本带书名的空书（`create_package(<路径>, {"title": <书名>})`，同 `POST /packages` 建书那一句）。
 * 造的是磁盘上的初始状态，同 `makeEmptyPackage`；用在「书在运行文件夹的 data 里、作品文件夹却指着别处」这类用例：
 * 走 `POST /packages` 的话书会建进作品文件夹，而那正是这类用例要它找不到的地方。
 */
export async function makeTitledPackage(world: World, packagePath: string, title: string): Promise<void> {
  await runPython(
    ["-c", "import sys\nfrom backend.storage import create_package\ncreate_package(sys.argv[1], {'title': sys.argv[2]})", packagePath, title],
    childEnv(world.configHome, world.runFolder),
  );
}

/** 在任意一个地方建一本带示例内容的书（`python3 -m backend.seed <路径> --sample`：《巡夜录》，有章有正文）。同 `makeEmptyPackage`。 */
export async function makeSamplePackage(world: World, packagePath: string): Promise<void> {
  await runPython(["-m", "backend.seed", packagePath, "--sample"], childEnv(world.configHome, world.runFolder));
}

/**
 * 同 `makeSamplePackage`，换一个作品名（书架上两本示例内容的书要分得开，`today-words.spec.ts` 切书那一条）。直接建，不经路由：
 * ~~建完再 `PATCH /work` 改名~~——那是一笔写入，会替这本书记下今天的起点，用例要的正是「这本今天没改过」。
 */
export async function makeSamplePackageTitled(world: World, packagePath: string, title: string): Promise<void> {
  await runPython(
    ["-c", "import sys\nfrom backend.storage import create_package, sample_seed\ncreate_package(sys.argv[1], {**sample_seed(), 'title': sys.argv[2]})", packagePath, title],
    childEnv(world.configHome, world.runFolder),
  );
}

/**
 * 造一份**旧版本的 data 文件夹压成的 zip**（数据迁移要认的那种，作者 10-11）：最上层 `data/`；一本书 `data/<书名>.navelstar/`，
 * 书里作品名留空（书架上印的就是文件夹名）；设置里的作品文件夹指着 `oldWorksRoot`；带一份 `__MACOSX/`。
 *
 * 名字照 Windows 自带的「压缩到 zip」那样写：**GBK 字节，不打 UTF-8 标记**。`zipfile` 自己写不出来（非 ASCII 的名字一律当 UTF-8
 * 写、打上标记），所以换掉 `ZipInfo` 那一步编码。
 */
export async function makeLegacyDataZip(
  world: World,
  zipPath: string,
  bookName: string,
  oldWorksRoot: string,
): Promise<void> {
  const script = `
import json, pathlib, sys, tempfile, zipfile
from backend.storage import create_package

zip_path, book_name, old_root = sys.argv[1:4]

class GbkName(zipfile.ZipInfo):
    def _encodeFilenameFlags(self):
        return self.filename.encode("gbk"), self.flag_bits & ~0x800

with tempfile.TemporaryDirectory() as scratch:
    book = pathlib.Path(scratch) / book_name
    create_package(book, {"title": ""})
    settings = {"version": 3, "profiles": [], "worksRoot": old_root, "lastPackage": book_name}
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr(GbkName("data/settings.json"), json.dumps(settings, ensure_ascii=False).encode())
        archive.writestr(GbkName(f"data/{book_name}/work.sqlite3"), (book / "work.sqlite3").read_bytes())
        archive.writestr("__MACOSX/data/._settings.json", b"apple double")
`;
  await runPython(["-c", script, zipPath, bookName, oldWorksRoot], childEnv(world.configHome, world.runFolder));
}

/** 一个 zip 里的条目名（按 zip 里的顺序）。只读，不解开。 */
export async function zipEntryNames(world: World, zipPath: string): Promise<string[]> {
  const out = await runPython(
    ["-c", "import json, sys, zipfile\nprint(json.dumps(zipfile.ZipFile(sys.argv[1]).namelist(), ensure_ascii=False))", zipPath],
    childEnv(world.configHome, world.runFolder),
  );
  return JSON.parse(out) as string[];
}

/** zip 里一个文件的文字（UTF-8）；没有这个条目是 `null`。只读，不解开到盘上。 */
export async function zipEntryText(world: World, zipPath: string, name: string): Promise<string | null> {
  const out = await runPython(
    [
      "-c",
      "import json, sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nprint(json.dumps(z.read(sys.argv[2]).decode('utf-8') if sys.argv[2] in z.namelist() else None))",
      zipPath,
      name,
    ],
    childEnv(world.configHome, world.runFolder),
  );
  return JSON.parse(out) as string | null;
}

/**
 * 导出的 zip 里那份协作库有几条对话、几轮（单 34：不带协作对话 → 一条都没有；不带已删除的 → 删掉的那几轮 / 那几条不在）。解到 zip 旁边的临时
 * 目录里读，读完删掉；不碰这一套世界的包。
 */
export async function collabCountsInZip(
  world: World,
  zipPath: string,
): Promise<{ shownRounds: number; deletedRounds: number; threads: number; deletedThreads: number }> {
  const out = await runPython(["-c", COLLAB_COUNTS_SCRIPT, zipPath], childEnv(world.configHome, world.runFolder));
  return JSON.parse(out) as { shownRounds: number; deletedRounds: number; threads: number; deletedThreads: number };
}

const COLLAB_COUNTS_SCRIPT = `
import json, shutil, sqlite3, sys, tempfile, zipfile
from contextlib import closing

where = tempfile.mkdtemp()
try:
    path = zipfile.ZipFile(sys.argv[1]).extract("collab.sqlite3", where)
    with closing(sqlite3.connect(path)) as conn:
        one = lambda sql: conn.execute(sql).fetchone()[0]
        print(json.dumps({
            "shownRounds": one("SELECT count(*) FROM round r JOIN thread t ON t.id = r.thread_id WHERE r.deleted_at IS NULL AND t.status != 'deleted'"),
            "deletedRounds": one("SELECT count(*) FROM round r JOIN thread t ON t.id = r.thread_id WHERE r.deleted_at IS NOT NULL OR t.status = 'deleted'"),
            "threads": one("SELECT count(*) FROM thread"),
            "deletedThreads": one("SELECT count(*) FROM thread WHERE status = 'deleted'"),
        }))
finally:
    shutil.rmtree(where, ignore_errors=True)
`;

/**
 * 这一段 python 只做一件事：**照产品路径提一条描述修改的议**。
 *
 * 它 import 的是 `backend/e2e_fixture.py`（`create_change_set_fixture`），而那个
 * 函数自己的 docstring 立了一条纪律：**必须调 agent 用的同一个提议函数，不许自己
 * 拼 `collab.sqlite3` 的行或 SQL**。所以这里造出来的变更集，和真模型提出来的那一条
 * 走的是同一条代码路径。
 *
 * **为什么不用它的 CLI**（`python3 -m backend.e2e_fixture <包> <target> <新描述>`）：
 * 那个 `main()` 没有 `--thread-id`，`thread_id` 会落成一个随机的
 * `e2e-fixture-<uuid4>`。而变更清单面板是**按脉络取的**——
 * `listChangeSets(threadId)` → `GET /change-sets?threadId=…`，后端
 * `list_change_sets` 直接 `WHERE thread_id=?`。脉络对不上，那条提议在界面上根本
 * 不出现，「点应用」这一步就无从谈起。所以这里选的是 import 而不是那个 CLI。
 */
const PROPOSE_SCRIPT = `
import json, sys

# 这里一度补过一句 \`from backend import cards as _cards\`：\`load_work\` 的
# \`concepts\` / \`relations\` 靠 import 副作用注册，少了它 \`proposal_base\` 找不到那张
# 卡，提议一生下来就是死的，界面上连「应用」都不出现。那是补在调用方的绕行。
# 现在那一行回到了它该在的地方——\`backend/e2e_fixture.py\` 自己写上了 \`app.py\` 顶上
# 的同一句，守卫在 \`backend/tests/test_e2e_fixture.py\`（干净子进程里跑，因为
# \`sys.modules\` 是整个 pytest 进程共享的）。调用方不替产品模块补注册。
from backend.e2e_fixture import create_change_set_fixture

package, target, description, thread_id = sys.argv[1:5]
print(json.dumps(create_change_set_fixture(
    package, target=json.loads(target), new_description=description,
    thread_id=thread_id,
), ensure_ascii=False))
`;

/**
 * 在这一套世界的包里造一条真的「改描述」提议，落在指定脉络上。
 *
 * **这不是打桩。** 没有拦网络、没有替换任何模块、没有 skip：它是在造一个**真的
 * 初始状态**，和 `python3 -m backend.seed` 造一个空包是同一类事。差别只在于这一条
 * 状态平时由模型跑出来，而这一套里不许起模型（要 key、要网络、要钱，而且它每次
 * 说的话都不一样）。
 *
 * `threadId` 要和界面上那一格算出来的那一条对上：面板的焦点是章，
 * `threadIdForFocus(chapterFocus(id))` 拼出来的是 `chapter:<encodeURIComponent(id)>`。
 */
export async function proposeDescriptionChange(
  world: World,
  options: {
    readonly target: Record<string, string>;
    readonly newDescription: string;
    readonly threadId: string;
  },
): Promise<void> {
  await runPython(
    [
      "-c",
      PROPOSE_SCRIPT,
      world.packagePath,
      JSON.stringify(options.target),
      options.newDescription,
      options.threadId,
    ],
    childEnv(world.configHome, path.join(world.dir, "run-folder")),
  );
}

const HISTORY_SCRIPT = `
import json, sys
from datetime import UTC, datetime, timedelta
from backend.history import create_version

package, rows = sys.argv[1], json.loads(sys.argv[2])
now = datetime.now(UTC)
for row in rows:
    at = datetime.fromisoformat(row["createdAt"]) if "createdAt" in row else now - timedelta(minutes=row["minutesAgo"])
    create_version(package, label=row["label"], source=row["source"], created_at=at)
`;

/**
 * 在这一套世界的包里存几份**过去某个时刻**的历史版本（「历史版本」面板按日期分段、段抬头吸顶那几条要用）。
 *
 * 同 `proposeDescriptionChange`：不是打桩，是造一个真的初始状态——走的是后端自己的 `backend.history.create_version`
 * （和 `POST /history`、当天第一次改动前那一份同一个函数，`VACUUM INTO` 出真的快照文件），只是多给一个 `created_at`：
 * 界面上「昨天」「9月27日 周日」那几段，要真的有昨天、几天前存下的东西才画得出来，而这一套里没法等上一天。
 *
 * **在页面打开之前调**：后端这时候活着但闲着，它每次请求都重开历史索引，这里写进去的它下一次读就看得见。
 * 自动的那几种别给超过 7 天前的：清理规则（`_cleanup`）会把 7 天以前的自动存档按天、按周删掉；手动的一直留着。
 *
 * 时刻两种给法：`minutesAgo`（从后端此刻往回数），或者 `createdAt`（ISO 时刻，原样存）。后一种给要拨钟的用例：种子和浏览器
 * （`page.clock`）钉在同一个「现在」上，不跟后端那块真表走（`history-panel.spec.ts`，单子 order-be-small-bundle-1028）。
 */
export async function seedHistory(
  world: World,
  rows: readonly ({ readonly label: string; readonly source: string } & (
    | { readonly minutesAgo: number }
    | { readonly createdAt: string }
  ))[],
): Promise<void> {
  await runPython(
    ["-c", HISTORY_SCRIPT, world.packagePath, JSON.stringify(rows)],
    childEnv(world.configHome, path.join(world.dir, "run-folder")),
  );
}

const TEXT_ROUNDS_SCRIPT = `
import json, sys
from backend.e2e_fixture import create_text_rounds_fixture

package, thread_id, chapter_id, rounds = sys.argv[1:5]
print(json.dumps(create_text_rounds_fixture(
    package, thread_id=thread_id, chapter_id=chapter_id, rounds=json.loads(rounds),
)))
`;

/**
 * 在这一套世界的包里造**同一段对话的几轮**正文改写提议（`replace_exact`）。
 *
 * 同 `proposeDescriptionChange`：不是打桩，是造一个真的初始状态——走的是
 * `backend/e2e_fixture.py` 的 `create_text_rounds_fixture`，用脚本模型真跑 `/agent/chat`，
 * 轮次、变更集、卡片挂在底下的那几次工具调用全由产品路径写出来。回的是每一轮造出来的条目 id。
 */
export async function proposeTextRounds(
  world: World,
  options: {
    readonly threadId: string;
    readonly chapterId: string;
    readonly rounds: readonly (readonly { readonly exact: string; readonly text: string }[])[];
  },
): Promise<string[][]> {
  const out = await runPython(
    [
      "-c",
      TEXT_ROUNDS_SCRIPT,
      world.packagePath,
      options.threadId,
      options.chapterId,
      JSON.stringify(options.rounds),
    ],
    childEnv(world.configHome, path.join(world.dir, "run-folder")),
  );
  return JSON.parse(String(out).trim().split("\n").pop() ?? "[]") as string[][];
}

const TOOL_ROUNDS_SCRIPT = `
import json, sys
from backend.e2e_fixture import create_tool_rounds_fixture

package, thread_id, chapter_id, rounds = sys.argv[1:5]
focus = json.loads(sys.argv[5]) if len(sys.argv) > 5 else None
print(json.dumps(create_tool_rounds_fixture(
    package, thread_id=thread_id, chapter_id=chapter_id, rounds=json.loads(rounds), focus=focus,
)))
`;

/**
 * 同 `proposeTextRounds`，但每一次调用自己说调哪个提议工具、带什么参数（`{tool, args}`）——「一轮里几条同类提议」
 * 那种夹具要混着好几种工具。走的是 `backend/e2e_fixture.py` 的 `create_tool_rounds_fixture`，同样真跑 `/agent/chat`。
 */
export async function proposeToolRounds(
  world: World,
  options: {
    readonly threadId: string;
    readonly chapterId: string;
    readonly rounds: readonly (readonly { readonly tool: string; readonly args: Record<string, unknown> }[])[];
    /**
     * 这一条对话钉在哪。缺省是 `chapterId` 那一章；空书上没有章可钉，对话说的是整本书：给 `{ kind: "work" }`，`threadId` 用
     * `work~…` 那种（同 `focus.ts` 的 `newThreadId`）。
     */
    readonly focus?: { readonly kind: "work" };
  },
): Promise<string[][]> {
  const out = await runPython(
    [
      "-c",
      TOOL_ROUNDS_SCRIPT,
      world.packagePath,
      options.threadId,
      options.chapterId,
      JSON.stringify(options.rounds),
      ...(options.focus === undefined ? [] : [JSON.stringify(options.focus)]),
    ],
    childEnv(world.configHome, path.join(world.dir, "run-folder")),
  );
  return JSON.parse(String(out).trim().split("\n").pop() ?? "[]") as string[][];
}

const STACKED_ROUND_SCRIPT = `
import json, sys
from backend.e2e_fixture import create_tool_rounds_fixture
from backend.manuscript import save_chapter_text
from backend.storage import load_work

package, thread_id, chapter_id, calls, landed = sys.argv[1:6]
original = next(c for c in load_work(package)["chapters"] if c["id"] == chapter_id)["text"]
save_chapter_text(package, chapter_id, original + "\\n\\n" + landed)
created = create_tool_rounds_fixture(
    package, thread_id=thread_id, chapter_id=chapter_id, rounds=[json.loads(calls)],
)
save_chapter_text(package, chapter_id, original)
print(json.dumps(created))
`;

/**
 * 一轮提议，其中后一条改的是**前一条写出来的字**——「连同它依赖的那几条一起采纳」要的那个形状。
 *
 * **产品路径一轮里提不出这个形状**：`propose_text_change` 只收当前正文里恰好一处的原文（「当前正文里没有这段原文，先重读
 * 这一章」），而前一条还没采纳，它写出来的字不在正文里。作者手上真会遇到它的那条路是：先在 live 里采纳了第一条（字进了
 * 正文）→ AI 接着那一句提第二条 → 作者又撤销了第一条（正文回到原样、第一条回到待处理）。
 *
 * 这里照那个结果造：提议之前把 `landed`（第一条写出来的那一句）另起一段接在这一章末尾，让第二条的原文在正文里恰好一处；
 * 提完再把这一章写回原样。两条都是真跑 `/agent/chat` 的产品工具记下的（`create_tool_rounds_fixture`），都待处理；第二条
 * 单独判是「目标已经找不到」，叠在第一条后面才落得下去。
 */
export async function proposeStackedRound(
  world: World,
  options: {
    readonly threadId: string;
    readonly chapterId: string;
    readonly calls: readonly { readonly tool: string; readonly args: Record<string, unknown> }[];
    readonly landed: string;
  },
): Promise<string[]> {
  const out = await runPython(
    [
      "-c",
      STACKED_ROUND_SCRIPT,
      world.packagePath,
      options.threadId,
      options.chapterId,
      JSON.stringify(options.calls),
      options.landed,
    ],
    childEnv(world.configHome, path.join(world.dir, "run-folder")),
  );
  return (JSON.parse(String(out).trim().split("\n").pop() ?? "[]") as string[][])[0] ?? [];
}
