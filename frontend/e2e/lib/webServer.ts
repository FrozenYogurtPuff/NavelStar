/**
 * e2e 发打包好的页面用的那个轻服务（单子 GATEFAST 第 2 节）：一个世界一个，`lib/world.ts` 起、停，自己是一个独立进程。
 *
 *   node --experimental-strip-types e2e/lib/webServer.ts --root <打包产物> --port <端口> --api <这个世界的后端>
 *
 * 两件事，各照一个「本来的样子」做：
 *
 * **一、`/api` 转给这个世界的后端：照 `vite.config.ts` 的 `server.proxy["/api"]` 做**——开发版浏览器那一路本来就走它，这一层换掉的是
 * vite，不是那条路的行为。逐格对的是 vite 7.3 打进去的 http-proxy-3（`node_modules/vite/dist/node/chunks/config.js` 的 `setupOutgoing`、
 * `stream$1`、`OUTGOING_PASSES`）加上 `vite.config.ts` 里 `configure` 挂的那两个钩子：
 * - 认 `/api` 开头（同 vite 的 `url.startsWith(context)`），去掉开头的 `/api` 再转（`rewrite`）；`Host` 换成后端的（`changeOrigin`）。
 * - 每一笔新开一条连接、带 `Connection: close`（http-proxy 不给 agent 时就这样），不复用到后端的连接。
 * - 请求头原样带过去，只去掉 `trailer`；DELETE / OPTIONS 没带长度时补 `content-length: 0`（`deleteLength`）。
 * - 回包：状态码、状态短语、头原样（去掉 `transfer-encoding`，分块由这一头自己重新做；后端没给 `connection` 时补浏览器那一头的），
 *   body 一块一块往下转，不攒——推送流（`GET /api/events`）、协作那一轮的流照样一块一块到浏览器。
 * - 后端连不上（停掉了、还没起来）：回 503 `{"error":"backend_unreachable","detail":…}`（`vite.config.ts` 的 `proxy.on("error")`）。
 *   浏览器那头先断了引起的 ECONNRESET 不回，只把到后端那一条也断掉。
 * - 回包写到一半后端断了：把浏览器那头也断掉（`vite.config.ts` 的 `proxy.on("proxyRes")`，前端读流时才看得见「连接中途断了」）。
 * - 浏览器那头没收完就关了：到后端那一条也断掉（http-proxy 的 `res.on("close")`），后端看得见对面走了。
 * - 没有超时：后端停住（`pauseBackend()`）时请求就在这里等着，续上之后原样回（同 vite）。
 *
 * **二、别的 GET / HEAD 发打包产物：照产品自己出页面的样子做**——解压即用版是后端同源出这一份产物（`backend/app.py` 的 `_serve_web`）：
 * 是文件就出文件，不认识的路径一律回落 `index.html`；`assets/` 下（文件名带内容哈希）`public, max-age=31536000, immutable`，别的
 * `no-cache`、带 etag，对得上回 304。source map（`assets/*.js.map`）一起发，开着开发者工具查红时看得到源码。
 *
 * 不监视文件、不编译：发的是开跑前打好的那一份（`lib/web.ts`），这一次跑完就扔。
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

function argument(name: string): string {
  const at = process.argv.indexOf(`--${name}`);
  const value = at >= 0 ? process.argv[at + 1] : undefined;
  if (value === undefined || value === "") {
    console.error(`webServer：少了 --${name}`);
    process.exit(2);
  }
  return value;
}

const root = path.resolve(argument("root"));
const port = Number(argument("port"));
const api = new URL(argument("api"));
const apiPort = Number(api.port || 80);
const index = path.join(root, "index.html");
const assets = path.join(root, "assets");
if (!fs.statSync(index, { throwIfNoEntry: false })?.isFile()) {
  console.error(`webServer：${root} 里没有 index.html，不是一份打包产物`);
  process.exit(2);
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

// ---- 一、/api 反代 ----

function proxy(request: http.IncomingMessage, response: http.ServerResponse): void {
  const rest = (request.url ?? "").replace(/^\/api/, "");
  const headers: http.OutgoingHttpHeaders = { ...request.headers };
  delete headers.trailer;
  if ((request.method === "DELETE" || request.method === "OPTIONS") && headers["content-length"] === undefined) {
    headers["content-length"] = "0";
    delete headers["transfer-encoding"];
  }
  headers.host = `${api.hostname}:${apiPort}`;
  headers.connection = "close";
  const upstream = http.request({
    host: api.hostname,
    port: apiPort,
    method: request.method,
    path: rest.startsWith("/") ? rest : `/${rest}`,
    headers,
    agent: false,
  });
  response.on("close", () => {
    if (!response.writableFinished) upstream.destroy();
  });
  const failed = (error: NodeJS.ErrnoException) => {
    if (request.socket.destroyed && error.code === "ECONNRESET") {
      upstream.destroy();
      return;
    }
    console.error(`webServer：转 ${request.method} ${request.url} 到后端失败：${error.message}`);
    if (response.headersSent || response.writableEnded) return;
    response.writeHead(503, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "backend_unreachable", detail: error.message }));
  };
  request.on("error", failed);
  upstream.on("error", failed);
  upstream.on("response", (answer) => {
    answer.on("close", () => {
      if (!answer.complete) response.destroy();
    });
    if (response.headersSent || response.writableEnded) return;
    const passed = { ...answer.headers };
    delete passed["transfer-encoding"];
    if (request.httpVersion === "1.0") passed.connection = request.headers.connection ?? "close";
    else if (passed.connection === undefined) passed.connection = request.headers.connection ?? "keep-alive";
    for (const [key, value] of Object.entries(passed)) if (value !== undefined) response.setHeader(key, value);
    response.statusCode = answer.statusCode ?? 502;
    if (answer.statusMessage) response.statusMessage = answer.statusMessage;
    answer.pipe(response);
  });
  request.pipe(upstream);
}

// ---- 二、打包产物 ----

function etagOf(stat: fs.Stats): string {
  return `"${createHash("md5").update(`${stat.mtimeMs}-${stat.size}`).digest("hex")}"`;
}

function serveFile(request: http.IncomingMessage, response: http.ServerResponse): void {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD" });
    response.end();
    return;
  }
  let wanted: string;
  try {
    wanted = decodeURIComponent(new URL(request.url ?? "/", "http://web").pathname);
  } catch {
    wanted = "/";
  }
  const candidate = path.resolve(root, `.${wanted}`);
  const inside = candidate === root || candidate.startsWith(`${root}${path.sep}`);
  const stat = inside ? fs.statSync(candidate, { throwIfNoEntry: false }) : undefined;
  const found = stat?.isFile() === true ? candidate : index;
  const foundStat = found === candidate && stat !== undefined ? stat : fs.statSync(index);
  const hashed = found !== index && found.startsWith(`${assets}${path.sep}`);
  const etag = etagOf(foundStat);
  const head: http.OutgoingHttpHeaders = {
    "Content-Type": TYPES[path.extname(found).toLowerCase()] ?? "application/octet-stream",
    "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    ETag: etag,
    "Last-Modified": foundStat.mtime.toUTCString(),
  };
  const asked = request.headers["if-none-match"];
  if (typeof asked === "string" && asked.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag)) {
    response.writeHead(304, head);
    response.end();
    return;
  }
  response.writeHead(200, { ...head, "Content-Length": foundStat.size });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  fs.createReadStream(found).on("error", () => response.destroy()).pipe(response);
}

const server = http.createServer((request, response) => {
  if ((request.url ?? "").startsWith("/api")) proxy(request, response);
  else serveFile(request, response);
});
server.on("error", (error) => {
  // 端口被抢走：当场退出，不换一个端口（同 vite 的 strictPort）。`world.ts` 的 `waitForHttp` 看到它退了就把这几行打出来。
  console.error(`webServer：起不来：${error.message}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`webServer：http://127.0.0.1:${port} ← ${root}；/api → ${api.origin}`);
});
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => process.exit(0));
