import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ALLOWED_WRITES, allowedWhileReadOnly, backendPath, setBookReadOnly, withBookReadOnlyGuard } from "./bookReadOnly";

/**
 * 只能看的那一页兜底那一道（`bookReadOnly.ts`，CONTROL 11-27）：默认拒。拿 OpenAPI（`api/schema.ts`，后台生成的）里全部写接口逐个过一遍——
 * 不在放行名单里的必须被挡；以后后台新加一条写接口、没登记，这里照样挡，不用谁记得来改。
 */
function openApiWrites(): { method: string; path: string }[] {
  const text = readFileSync(resolve(__dirname, "api/schema.ts"), "utf-8");
  const paths = text.slice(text.indexOf("export interface paths {"), text.indexOf("export type webhooks"));
  const found: { method: string; path: string }[] = [];
  for (const block of paths.matchAll(/^ {4}"(\/[^"]*)": \{([\s\S]*?)^ {4}\};/gm)) {
    for (const method of block[2].matchAll(/^ {8}(put|post|delete|patch): operations/gm)) found.push({ method: method[1].toUpperCase(), path: block[1] });
  }
  return found;
}

const concrete = (path: string) => path.replace(/\{[^}]+\}/g, "x1");
const listed = (method: string, path: string) => ALLOWED_WRITES.some((entry) => entry.method === method && entry.path === path);

afterEach(() => setBookReadOnly(false));

describe("只能看时哪些写请求能发", () => {
  const writes = openApiWrites();

  it("OpenAPI 里读得出写接口（读不出来这一组就是空跑）", () => {
    expect(writes.length).toBeGreaterThan(100);
    expect(writes).toContainEqual({ method: "POST", path: "/change-items/adopt" });
    expect(writes).toContainEqual({ method: "POST", path: "/packages/import" });
  });

  it("不在放行名单里的写接口一律挡，名单里的照发（走 /api 前缀、带查询串都一样）", () => {
    const wrong: string[] = [];
    for (const { method, path } of writes) {
      for (const url of [`/api${concrete(path)}`, `http://127.0.0.1:5174/api${concrete(path)}?package=x`]) {
        if (allowedWhileReadOnly(method, url) !== listed(method, path)) wrong.push(`${method} ${path}（${url}）`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("放行名单每一项都是 OpenAPI 里真有的写接口，而且写了为什么能放", () => {
    for (const entry of ALLOWED_WRITES) {
      expect(writes).toContainEqual({ method: entry.method, path: entry.path });
      expect(entry.why.length).toBeGreaterThan(8);
    }
  });

  it("改书的那几条都挡：应用、撤回删除、还原整本、全书替换、导入、发一句话", () => {
    for (const [method, path] of [
      ["POST", "/change-items/adopt"], ["POST", "/deletions/x1/restore"], ["POST", "/history/x1/restore"],
      ["POST", "/book-replace"], ["POST", "/packages/import"], ["POST", "/agent/chat"], ["PUT", "/chapters/x1/text"],
    ] as const) {
      expect(allowedWhileReadOnly(method, `/api${path}`), `${method} ${path}`).toBe(false);
    }
  });

  it("读照发；前缀只去掉开头那一段", () => {
    expect(allowedWhileReadOnly("GET", "/api/change-items/adopt")).toBe(true);
    expect(allowedWhileReadOnly("head", "/api/work")).toBe(true);
    expect(backendPath("/api/packages/select")).toBe("/packages/select");
    expect(backendPath("/apiary/x")).toBe("/apiary/x");
  });
});

describe("包在 fetch 外面的那一层", () => {
  const ok = () => new Response("{}", { status: 200 });

  it("开关立着：挡下的写请求不发出去，就地回 423 book_elsewhere 和那一句", async () => {
    const base = vi.fn(async () => ok());
    const guarded = withBookReadOnlyGuard(base);
    setBookReadOnly(true);
    const answer = await guarded("/api/change-items/adopt", { method: "POST", body: "{}" });
    expect(base).not.toHaveBeenCalled();
    expect(answer.status).toBe(423);
    expect(await answer.json()).toEqual({ error: "book_elsewhere", detail: "这本书在另一个页面里开着，这一页只能看。关掉那一页，这里就能接着写。" });
    // Request 对象带着方法的也认得
    await guarded(new Request("http://127.0.0.1:5174/api/deletions", { method: "POST", body: "{}" }));
    expect(base).not.toHaveBeenCalled();
  });

  it("开关立着：读、放行名单里的写照发", async () => {
    const base = vi.fn(async () => ok());
    const guarded = withBookReadOnlyGuard(base);
    setBookReadOnly(true);
    await guarded("/api/work");
    await guarded("/api/packages/select", { method: "POST", body: "{}" });
    await guarded("/api/settings/provider", { method: "PUT", body: "{}" });
    expect(base).toHaveBeenCalledTimes(3);
  });

  it("还没问到这一页拿没拿到这本书：写请求先等着，问到能写照发、问到只能看挡掉（页面挂上那一拍顺手发的几笔不漏）", async () => {
    const base = vi.fn(async () => ok());
    const guarded = withBookReadOnlyGuard(base);
    setBookReadOnly(null);
    const first = guarded("/api/agent/open-thread", { method: "PUT", body: "{}" });
    await Promise.resolve();
    expect(base).not.toHaveBeenCalled();
    setBookReadOnly(false);
    expect((await first).status).toBe(200);
    expect(base).toHaveBeenCalledTimes(1);

    setBookReadOnly(null);
    const second = guarded("/api/agent/open-thread", { method: "PUT", body: "{}" });
    setBookReadOnly(true);
    expect((await second).status).toBe(423);
    expect(base).toHaveBeenCalledTimes(1);
  });

  it("还没问到时读和放行名单里的写不等", async () => {
    const base = vi.fn(async () => ok());
    const guarded = withBookReadOnlyGuard(base);
    setBookReadOnly(null);
    await guarded("/api/work");
    await guarded("/api/packages/select", { method: "POST", body: "{}" });
    expect(base).toHaveBeenCalledTimes(2);
  });

  it("开关落下（接手能写了）：写请求照发", async () => {
    const base = vi.fn(async () => ok());
    const guarded = withBookReadOnlyGuard(base);
    setBookReadOnly(true);
    expect((await guarded("/api/chapters/c1/text", { method: "PUT", body: "{}" })).status).toBe(423);
    setBookReadOnly(false);
    expect((await guarded("/api/chapters/c1/text", { method: "PUT", body: "{}" })).status).toBe(200);
    expect(base).toHaveBeenCalledTimes(1);
  });
});
