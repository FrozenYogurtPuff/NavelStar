import { describe, expect, it, vi } from "vitest";
import { PAGE_KEY_REFRESH_URL, isPageKeyRefusal, withPageKeyRetry } from "./pageKey";

/**
 * 页面钥匙被拒时自己重拿、再发一次（MCP 第一步 1b，`pageKey.ts`）。后台那一道（`backend/page_key.py`）写接口不带对的 cookie 回 403 `{"error": "page_key"}`。
 * 这里拿一个假 `fetch` 记下每一下打了什么、按顺序交回事先排好的回包。
 */
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refused = () => json(403, { error: "page_key", detail: "这是网页用的接口；AI 工具请走 MCP（设置 · 在 AI 工具里连接）。" });

function fakeFetch(replies: Array<() => Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init });
    const next = replies.shift();
    if (next === undefined) throw new Error(`没排好第 ${calls.length} 下的回包：${String(input)}`);
    return next();
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

describe("页面钥匙被拒时重拿再发", () => {
  it("别的回包原样交回：不重拿、不重发", async () => {
    const { fetch, calls } = fakeFetch([() => json(200, { ok: true })]);
    const response = await withPageKeyRetry(fetch)("/api/chapters/c1/text", { method: "PUT", body: "{}" });
    expect(response.status).toBe(200);
    expect(calls.map((one) => one.url)).toEqual(["/api/chapters/c1/text"]);
  });

  it("别的 403（不是页面钥匙那一种）原样交回，调用的地方照样读得到回包", async () => {
    const { fetch, calls } = fakeFetch([() => json(403, { error: "locked", detail: "锁着" })]);
    const response = await withPageKeyRetry(fetch)("/api/chapters/c1/text", { method: "PUT", body: "{}" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "locked", detail: "锁着" });
    expect(calls).toHaveLength(1);
  });

  it("页面钥匙那一种：先同源 GET 一下重拿，再把原来那一下原样发一次（同一个地址、同一份请求体）", async () => {
    const { fetch, calls } = fakeFetch([refused, () => json(200, { revision: 3, generation: 1 }), () => json(200, { saved: true })]);
    const signal = new AbortController().signal;
    const response = await withPageKeyRetry(fetch)("/api/chapters/c1/text", { method: "PUT", body: '{"text":"新的一段"}', signal });
    expect(await response.json()).toEqual({ saved: true });
    expect(calls.map((one) => [one.url, one.init?.method ?? "GET"])).toEqual([
      ["/api/chapters/c1/text", "PUT"],
      [PAGE_KEY_REFRESH_URL, "GET"],
      ["/api/chapters/c1/text", "PUT"],
    ]);
    expect(calls[2].init?.body).toBe('{"text":"新的一段"}');
    expect(calls[2].init?.signal).toBe(signal);
  });

  it("只重发一次：重发还是页面钥匙那一种 403，就照原样交回去，不绕圈", async () => {
    const { fetch, calls } = fakeFetch([refused, () => json(200, {}), refused]);
    const response = await withPageKeyRetry(fetch)("/api/chapters/c1/text", { method: "PUT", body: "{}" });
    expect(response.status).toBe(403);
    expect(await isPageKeyRefusal(response)).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("几下同时被拒只重拿一次", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    const calls: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === PAGE_KEY_REFRESH_URL) {
        await held;
        return json(200, {});
      }
      return calls.filter((one) => one === url).length === 1 ? refused() : json(200, { url });
    }) as typeof globalThis.fetch;
    const wrapped = withPageKeyRetry(fetch);
    const both = Promise.all([wrapped("/api/a", { method: "POST", body: "{}" }), wrapped("/api/b", { method: "POST", body: "{}" })]);
    await vi.waitFor(() => expect(calls.filter((one) => one === PAGE_KEY_REFRESH_URL)).toHaveLength(1));
    release();
    const [a, b] = await both;
    expect([await a.json(), await b.json()]).toEqual([{ url: "/api/a" }, { url: "/api/b" }]);
    expect(calls.filter((one) => one === PAGE_KEY_REFRESH_URL)).toHaveLength(1);
  });

  it("原来那一下是 Request：重发用的是先留下的拷贝（请求体发一次就读掉了）", async () => {
    const bodies: string[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input instanceof Request) bodies.push(await input.text());
      else if (String(input) !== PAGE_KEY_REFRESH_URL) bodies.push(String(init?.body));
      return bodies.length === 1 ? refused() : json(200, {});
    }) as typeof globalThis.fetch;
    const response = await withPageKeyRetry(fetch)(new Request("http://127.0.0.1/api/x", { method: "POST", body: "原样" }));
    expect(response.status).toBe(200);
    expect(bodies).toEqual(["原样", "原样"]);
  });

  it("请求体是流的重发不了：不重发，照原样交回", async () => {
    const { fetch, calls } = fakeFetch([refused]);
    const stream = new ReadableStream({ start: (controller) => controller.close() });
    const response = await withPageKeyRetry(fetch)("/api/x", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(response.status).toBe(403);
    expect(calls).toHaveLength(1);
  });
});
