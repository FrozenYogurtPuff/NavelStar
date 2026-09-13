// 用 CDP 驱动缓存的 headless chromium：等真 webfont 落地后再取测量值。
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const [, , pageUrl, port = "9333"] = process.argv;
const BIN =
  process.env.HEADLESS_SHELL ??
  `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1228/chrome-headless-shell-mac-arm64/chrome-headless-shell`;

const child = spawn(
  BIN,
  [
    `--remote-debugging-port=${port}`,
    "--window-size=1280,900",
    "--allow-file-access-from-files",
    "--disable-gpu",
    "--no-first-run",
    `--user-data-dir=${process.env.TMPDIR ?? "/tmp"}/label-gap-measure-profile`,
    pageUrl,
  ],
  { stdio: ["ignore", "ignore", "ignore"] },
);

async function targets() {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return res.json();
}

let page = null;
for (let i = 0; i < 60; i++) {
  try {
    const list = await targets();
    page = list.find((t) => t.type === "page" && t.url.startsWith("file:"));
    if (page) break;
  } catch {}
  await sleep(250);
}
if (!page) {
  child.kill();
  throw new Error("no page target");
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
});
await new Promise((res, rej) => {
  ws.addEventListener("open", res, { once: true });
  ws.addEventListener("error", rej, { once: true });
});
const send = (method, params = {}) =>
  new Promise((res) => {
    const n = ++id;
    pending.set(n, res);
    ws.send(JSON.stringify({ id: n, method, params }));
  });

// 等页面里的脚本挂上 __measure（file:// 加载很快，但别赌）
let ready = false;
for (let i = 0; i < 60; i++) {
  const r = await send("Runtime.evaluate", {
    expression: "typeof window.__measure === 'function'",
    returnByValue: true,
  });
  if (r.result?.result?.value === true) {
    ready = true;
    break;
  }
  await sleep(250);
}
if (!ready) {
  child.kill();
  throw new Error("__measure never appeared");
}

const out = await send("Runtime.evaluate", {
  expression: "window.__measure()",
  awaitPromise: true,
  returnByValue: true,
});
console.log(JSON.stringify(out.result?.result?.value ?? out, null, 2));
ws.close();
child.kill();
