import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetChangeListReads, readChangeList, wroteChangeList } from "./changeListReads";

/**
 * 同一条对话的清单共用一趟读（`changeListReads.ts`）——**够新才共用**。这一份问的是「够新」那几条规矩；「一次决定只读一趟」
 * 在真挂载点上问（`variants/shared-list-reads.test.tsx`）。
 */

afterEach(() => {
  forgetChangeListReads();
});

/** 读清单的桩：每一趟「列出变更集」都记一笔，由测试决定什么时候回来。 */
function gatedBackend() {
  const pending: (() => void)[] = [];
  let version = 0;
  const listGets: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.includes("/change-sets?")) {
        // 发出去那一刻服务端是第几版：回来的那一份就是那一版。
        const seen = version;
        listGets.push(seen);
        await new Promise<void>((resolve) => pending.push(resolve));
        return json([{ id: `s${seen}`, threadId: "t1", roundId: "r1", createdAt: "2026-09-23T00:00:00Z", status: "pending" }]);
      }
      return json([]);
    }),
  );
  return {
    listGets,
    /** 服务端变了一版。 */
    change: () => {
      version += 1;
    },
    /** 让在路上的读都回来。 */
    release: async () => {
      while (pending.length > 0) pending.shift()?.();
      for (let tick = 0; tick < 5; tick += 1) await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

const setOf = async (read: ReturnType<typeof readChangeList>) => {
  const result = await read;
  return result.ok ? result.sets.map((one) => one.id) : null;
};

describe("同一条对话的清单：够新才共用", () => {
  it("同一次动静、同时要的几份：只发一趟，拿到同一份、同一个号", async () => {
    const backend = gatedBackend();
    const reads = [0, 1, 2].map(() => readChangeList("t1", { since: 3 }));
    await backend.release();
    const results = await Promise.all(reads);
    expect(backend.listGets).toHaveLength(1);
    const numbers = results.map((one) => (one.ok ? one.readAt : null));
    expect(new Set(numbers).size).toBe(1);
  });

  it("在路上那一趟不够新（发出去之后又有一次动静）：不搭它，等它回来再发一趟；后来要的都搭这一趟", async () => {
    const backend = gatedBackend();
    const old = readChangeList("t1", { since: 3 });
    // agent 刚提了一条：服务端变了，动静 +1。
    backend.change();
    const fresher = [readChangeList("t1", { since: 4 }), readChangeList("t1", { since: 4 })];
    await backend.release();
    await backend.release();
    expect(await setOf(old)).toEqual(["s0"]);
    expect(await setOf(fresher[0])).toEqual(["s1"]);
    expect(await setOf(fresher[1])).toEqual(["s1"]);
    // 同一时刻只有一趟在路上：第二趟是等第一趟回来才发的。
    expect(backend.listGets).toEqual([0, 1]);
  });

  it("读回来的那一份：同一次动静的重读复用，不再发", async () => {
    const backend = gatedBackend();
    const first = readChangeList("t1", { since: 5 });
    await backend.release();
    await first;
    const again = readChangeList("t1", { since: 5 });
    expect(await setOf(again)).toEqual(["s0"]);
    expect(backend.listGets).toHaveLength(1);
  });

  it("卡刚挂上来：读回来的那一份不复用，照旧重读（重挂就重读，这一单不改）", async () => {
    const backend = gatedBackend();
    const first = readChangeList("t1", { since: 5 });
    await backend.release();
    await first;
    backend.change();
    const mounted = readChangeList("t1", { since: 5, mount: true });
    await backend.release();
    expect(await setOf(mounted)).toEqual(["s1"]);
    expect(backend.listGets).toHaveLength(2);
  });

  it("本机写过：手上那份、在路上那一趟都作废，同一次动静的重读也要重发", async () => {
    const backend = gatedBackend();
    const first = readChangeList("t1", { since: 5 });
    await backend.release();
    await first;
    backend.change();
    wroteChangeList("t1");
    const after = readChangeList("t1", { since: 5 });
    await backend.release();
    expect(await setOf(after)).toEqual(["s1"]);
    expect(backend.listGets).toHaveLength(2);
  });

  it("刚做了决定的那一趟（`after: now`，算作 +1）：其余几张卡听到 +1 重读，搭它，不另发", async () => {
    const backend = gatedBackend();
    backend.change();
    wroteChangeList("t1");
    const decided = readChangeList("t1", { after: "now", tag: 6 });
    const others = [readChangeList("t1", { since: 6 }), readChangeList("t1", { since: 6 })];
    await backend.release();
    expect(await setOf(decided)).toEqual(["s1"]);
    expect(await setOf(others[0])).toEqual(["s1"]);
    expect(backend.listGets).toHaveLength(1);
    // 读回来之后才听到的也一样。
    expect(await setOf(readChangeList("t1", { since: 6 }))).toEqual(["s1"]);
    expect(backend.listGets).toHaveLength(1);
  });

  it("`after: now` 不搭在路上那一趟（它发出去的时候还没写）", async () => {
    const backend = gatedBackend();
    const early = readChangeList("t1", { since: 1 });
    backend.change();
    const late = readChangeList("t1", { after: "now", tag: 1 });
    await backend.release();
    await backend.release();
    expect(await setOf(early)).toEqual(["s0"]);
    expect(await setOf(late)).toEqual(["s1"]);
  });

  it("两条对话各算各的", async () => {
    const backend = gatedBackend();
    const one = readChangeList("t1", { since: 0 });
    const two = readChangeList("t2", { since: 0 });
    await backend.release();
    await Promise.all([one, two]);
    expect(backend.listGets).toHaveLength(2);
  });
});
