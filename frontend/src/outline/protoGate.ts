import { useSyncExternalStore } from "react";

/**
 * 大纲原型（作者 10-06）开着时的写入闸：**任何非 GET 的请求一律拦下，不发出去**，记一笔、在页面顶上那一条报出来。
 *
 * 原型读的是作者的真书（经 8000），改动只活在页面内存里（`OutlineDraftProvider`）。大纲那几下按理一个写请求都不会发；这道闸
 * 防的是别的入口——作者顺手点到创作页打了几个字、协作栏开页探模型（`probeModel` 是一个 POST）——那些在原型里同样不许落盘。
 *
 * **闸挂在全局 `fetch` 上，不挂在 `api/writes.ts` 那一层**：前端碰网络的路不止那一条（协作栏的 AG-UI、探模型、读回轮次都直接
 * 用全局 `fetch`）。挂在最底下，哪条路都绕不过去。`XMLHttpRequest` 和 `sendBeacon` 今天没人用，也一并挂上——一个新依赖悄悄用
 * 了它们，闸不该因此漏掉。
 *
 * 只放行一处：Agentation 标注工具栏（dev 才挂、`main.tsx`）发往它自己那台本机服务的请求。那是作者给页面留意见的路，和书无关；
 * 拦了它作者就没法在原型上圈毛病。
 */
export type BlockedWrite = {
  method: string;
  /** 同源的只留路径（`/api/...`），别的留整个地址。 */
  url: string;
  at: number;
  via: "fetch" | "xhr" | "beacon";
};

/** 放行的地址前缀。只有 Agentation 那一处，理由见上。 */
export const GATE_PASS_THROUGH: readonly string[] = ["http://localhost:4747"];

let blocked: readonly BlockedWrite[] = [];
const listeners = new Set<() => void>();

function record(entry: BlockedWrite) {
  blocked = [...blocked, entry];
  console.warn(`[原型] 拦下了写请求：${entry.method} ${entry.url}`);
  for (const listener of listeners) listener();
}

export function blockedWrites(): readonly BlockedWrite[] {
  return blocked;
}

export function subscribeBlockedWrites(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 只给测试用：两条测试之间清账。 */
export function clearBlockedWrites() {
  blocked = [];
  for (const listener of listeners) listener();
}

export function useBlockedWrites(): readonly BlockedWrite[] {
  return useSyncExternalStore(subscribeBlockedWrites, blockedWrites, blockedWrites);
}

function absoluteUrl(raw: string, base: string | undefined): string {
  try {
    return new URL(raw, base).href;
  } catch {
    return raw;
  }
}

function shownUrl(absolute: string, origin: string | undefined): string {
  if (origin !== undefined && absolute.startsWith(`${origin}/`)) return absolute.slice(origin.length);
  return absolute;
}

/** 闸要的那一小块全局：真浏览器里是 `window`，测试里是一个假的。 */
export type GateTarget = {
  fetch: typeof fetch;
  XMLHttpRequest?: typeof XMLHttpRequest;
  navigator?: { sendBeacon?: (url: string | URL, data?: BodyInit | null) => boolean };
  location?: { href: string; origin: string };
};

export const WRITE_BLOCKED_MESSAGE = "原型模式：这个写请求被拦下了，没有发出去，改动不会保存。";

/**
 * 装上闸，交回一个拆闸的函数（测试用；页面上装了就不拆）。
 */
export function installWriteGate(target: GateTarget): () => void {
  const base = target.location?.href;
  const origin = target.location?.origin;
  const passes = (absolute: string) => GATE_PASS_THROUGH.some((prefix) => absolute.startsWith(prefix));
  const verdict = (method: string, raw: string, via: BlockedWrite["via"]): boolean => {
    const absolute = absoluteUrl(raw, base);
    if (method.toUpperCase() === "GET" || passes(absolute)) return true;
    record({ method: method.toUpperCase(), url: shownUrl(absolute, origin), at: Date.now(), via });
    return false;
  };

  const originalFetch = target.fetch;
  const gatedFetch: typeof fetch = (input, init) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const raw = input instanceof Request ? input.url : String(input);
    if (verdict(method, raw, "fetch")) return originalFetch.call(globalThis, input, init);
    // 和「网络不通」同一种失败：各个调用方本来就接得住（写入链记成 unreachable、探模型记成连不上），不会有谁当成后端答应了。
    return Promise.reject(new TypeError(WRITE_BLOCKED_MESSAGE));
  };
  target.fetch = gatedFetch;

  const XHR = target.XMLHttpRequest;
  const originalOpen = XHR?.prototype.open;
  const originalSend = XHR?.prototype.send;
  const opened = new WeakMap<XMLHttpRequest, { method: string; url: string }>();
  if (XHR !== undefined && originalOpen !== undefined && originalSend !== undefined) {
    XHR.prototype.open = function open(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      opened.set(this, { method, url: String(url) });
      return (originalOpen as (...args: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XHR.prototype.open;
    XHR.prototype.send = function send(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      const request = opened.get(this);
      if (request !== undefined && !verdict(request.method, request.url, "xhr")) {
        throw new TypeError(WRITE_BLOCKED_MESSAGE);
      }
      return originalSend.call(this, body);
    };
  }

  const nav = target.navigator;
  const originalBeacon = nav?.sendBeacon;
  if (nav !== undefined && originalBeacon !== undefined) {
    nav.sendBeacon = (url, data) => (verdict("POST", String(url), "beacon") ? originalBeacon.call(nav, url, data) : false);
  }

  return () => {
    target.fetch = originalFetch;
    if (XHR !== undefined && originalOpen !== undefined && originalSend !== undefined) {
      XHR.prototype.open = originalOpen;
      XHR.prototype.send = originalSend;
    }
    if (nav !== undefined && originalBeacon !== undefined) nav.sendBeacon = originalBeacon;
  };
}
