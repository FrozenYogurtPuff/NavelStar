import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { bookLockName, useBookLease } from "./bookLease";

/**
 * 同一本书开两页（EXP-BATCH2 单 4 · H5）：这一层只问锁怎么拿、怎么放。真浏览器两页那一条在 `e2e/save-reliability.spec.ts`。
 *
 * 桩一个最小的 Web Locks：同名的锁同时只给一个；`ifAvailable` 拿不到时回调收到 `null`；排队的那一个等前一个回调的承诺落定才拿到；`signal` 撤掉排队。
 */
function fakeLocks() {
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
  return { request, held };
}

/** 在 jsdom 的 navigator 上挂 / 摘 `locks`（`{ ...navigator }` 展不开原型上的 getter，不用 `stubGlobal` 换整个 navigator）。 */
const setLocks = (locks: unknown) => Object.defineProperty(navigator, "locks", { value: locks, configurable: true });

afterEach(() => {
  delete (navigator as { locks?: unknown }).locks;
});

const settle = () =>
  act(async () => {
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
    const locks = fakeLocks();
    setLocks(locks);
    const first = renderHook(() => useBookLease("甲.navelstar"));
    await settle();
    expect(first.result.current).toBe("mine");
    expect(locks.held.has(bookLockName("甲.navelstar"))).toBe(true);
    const second = renderHook(() => useBookLease("甲.navelstar"));
    await settle();
    expect(second.result.current).toBe("elsewhere");
    first.unmount();
    await settle();
    expect(second.result.current).toBe("mine");
  });

  it("锁按书分：两页开不同的书互不挡；换了书放掉原来那一本", async () => {
    const locks = fakeLocks();
    setLocks(locks);
    const first = renderHook(({ book }) => useBookLease(book), { initialProps: { book: "甲.navelstar" } });
    const second = renderHook(() => useBookLease("乙.navelstar"));
    await settle();
    expect(first.result.current).toBe("mine");
    expect(second.result.current).toBe("mine");
    first.rerender({ book: "丙.navelstar" });
    await settle();
    expect(first.result.current).toBe("mine");
    expect(locks.held.has(bookLockName("甲.navelstar"))).toBe(false);
    expect(locks.held.has(bookLockName("丙.navelstar"))).toBe(true);
  });
});
