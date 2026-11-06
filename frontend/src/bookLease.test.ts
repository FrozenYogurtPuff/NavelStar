import { act, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { bookLockName, useBookLease } from "./bookLease";

/**
 * 同一本书开两页（EXP-BATCH2 单 4 · H5）：这一层只问锁怎么拿、怎么放。真浏览器两页那一条在 `e2e/save-reliability.spec.ts`。
 *
 * 桩一个最小的 Web Locks：同名的锁同时只给一个；`ifAvailable` 拿不到时回调收到 `null`；排队的那一个等前一个回调的承诺落定才拿到；`signal` 撤掉排队。
 * 锁的状态是整个「浏览器」共用的，每一页拿到自己的那一个 `navigator.locks`（`page()`，各是各的对象，同真浏览器）：`bookLease.ts` 按页记占用，
 * ~~两页共用一个桩~~ 就成了同一页挂两次。
 */
function fakeBrowser() {
  const held = new Set<string>();
  const waiting = new Map<string, (() => void)[]>();
  const grant = (name: string, callback: (lock: unknown) => unknown): Promise<unknown> => {
    held.add(name);
    return Promise.resolve(callback({ name })).finally(() => {
      held.delete(name);
      const next = waiting.get(name)?.shift();
      next?.();
    });
  };
  const request = (name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, callback: (lock: unknown) => unknown) => {
    if (!held.has(name)) return grant(name, callback);
    if (options.ifAvailable === true) return Promise.resolve(callback(null));
    return new Promise((resolve, reject) => {
      const go = () => resolve(grant(name, callback));
      const queue = waiting.get(name) ?? [];
      queue.push(go);
      waiting.set(name, queue);
      options.signal?.addEventListener("abort", () => {
        waiting.set(name, (waiting.get(name) ?? []).filter((one) => one !== go));
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  };
  return { page: () => ({ request }), held };
}

/** 在 jsdom 的 navigator 上挂 / 摘 `locks`（`{ ...navigator }` 展不开原型上的 getter，不用 `stubGlobal` 换整个 navigator）。 */
const setLocks = (locks: unknown) => Object.defineProperty(navigator, "locks", { value: locks, configurable: true });

afterEach(() => {
  delete (navigator as { locks?: unknown }).locks;
});

/** 等锁那几拍走完：放手推到下一拍（`setTimeout(0)`），所以先走一个宏任务，再走几轮微任务。 */
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    for (let turn = 0; turn < 6; turn += 1) await Promise.resolve();
  });

describe("这本书开着的那一把锁", () => {
  it("不认 Web Locks 的浏览器：当能写（拿不准就不挡作者写）", async () => {
    setLocks(undefined);
    const { result } = renderHook(() => useBookLease("甲.navelstar"));
    await settle();
    expect(result.current).toBe("mine");
  });

  it("先开的那一页拿着：后开的那一页只能看；先开的那一页放手（关掉），后开的那一页接过来能写", async () => {
    const browser = fakeBrowser();
    setLocks(browser.page());
    const first = renderHook(() => useBookLease("甲.navelstar"));
    await settle();
    expect(first.result.current).toBe("mine");
    expect(browser.held.has(bookLockName("甲.navelstar"))).toBe(true);
    setLocks(browser.page());
    const second = renderHook(() => useBookLease("甲.navelstar"));
    await settle();
    expect(second.result.current).toBe("elsewhere");
    first.unmount();
    await settle();
    expect(second.result.current).toBe("mine");
  });

  it("同一页卸了马上又挂上同一本（StrictMode 开发时每次挂载都这样）：一直是能写，不把自己挡成「别处开着」；真卸了才放", async () => {
    const browser = fakeBrowser();
    setLocks(browser.page());
    const seen: string[] = [];
    const page = renderHook(
      () => {
        const lease = useBookLease("甲.navelstar");
        seen.push(lease);
        return lease;
      },
      { wrapper: StrictMode },
    );
    await settle();
    expect(page.result.current).toBe("mine");
    expect(seen).not.toContain("elsewhere");
    page.unmount();
    await settle();
    expect(browser.held.has(bookLockName("甲.navelstar"))).toBe(false);
  });

  it("锁按书分：两页开不同的书互不挡；换了书放掉原来那一本", async () => {
    const browser = fakeBrowser();
    const firstPage = browser.page();
    setLocks(firstPage);
    const first = renderHook(({ book }) => useBookLease(book), { initialProps: { book: "甲.navelstar" } });
    setLocks(browser.page());
    const second = renderHook(() => useBookLease("乙.navelstar"));
    await settle();
    expect(first.result.current).toBe("mine");
    expect(second.result.current).toBe("mine");
    setLocks(firstPage);
    first.rerender({ book: "丙.navelstar" });
    await settle();
    expect(first.result.current).toBe("mine");
    expect(browser.held.has(bookLockName("甲.navelstar"))).toBe(false);
    expect(browser.held.has(bookLockName("丙.navelstar"))).toBe(true);
  });
});
