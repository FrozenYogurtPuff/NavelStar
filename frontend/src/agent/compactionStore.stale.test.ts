import { afterEach, describe, expect, it, vi } from "vitest";
import { compressThread, refreshThreadLength, resetCompactionStore, undoThreadCompress } from "./compactionStore";

/**
 * 点「压缩」之后界面停在旧状态（AITRUST 第 6 条；`compactionStore.ts` 的 `inFlight`）：点下去那一刻正好有一次读长度还没回来（这一轮说完读的那一次），
 * ~~点完以后的那一次读直接复用它~~——它是点之前发的，回的是「不在压」，于是不轮询、界面一直是压之前那一份。现在点完以后另读一次（`fresh`），
 * 等之前那一次回来再发。先写出必现的测试再修。
 */

function length(running: boolean) {
  return {
    tokens: 30000, source: "estimated", estimatedTokens: 30000, calibration: 1, roundTokens: [2000, 3000], requestTokens: 70000,
    fixedTokens: 40000, historySpace: 88000, limit: 128000, limitSource: "default", lines: { prompt: 10000, auto: 20000, control: 4000 },
    compressibleRounds: 3, suggestCompress: true, tightWindow: null, compaction: { running, active: null, last: null },
  };
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

/** 第一次读长度压住不回（点之前发的那一次），之后的读照后端现在的样子（`running`）回。 */
function backend() {
  let release: () => void = () => undefined;
  const held = new Promise<void>((done) => (release = done));
  const state = { running: false, reads: 0 };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/length") && method === "GET") {
        state.reads += 1;
        const before = state.running;
        if (state.reads === 1) await held;
        return json(length(state.reads === 1 ? before : state.running));
      }
      if (url.endsWith("/compress") && method === "POST") {
        state.running = true;
        return json({ status: "started" });
      }
      if (url.endsWith("/compress/undo") && method === "POST") return json({ undone: true });
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return { state, release };
}

afterEach(() => {
  resetCompactionStore();
  vi.unstubAllGlobals();
});

describe("点「压缩」时正好有一次读长度还没回来", () => {
  it("点完以后另读一次，读到「正在压」（~~复用点之前那一次、停在「不在压」~~）", async () => {
    const { state, release } = backend();
    const before = refreshThreadLength("t");
    const clicked = compressThread("t");
    await Promise.resolve();
    release();
    expect((await before)?.compaction.running).toBe(false);
    await clicked;
    expect(state.reads).toBe(2);
    const now = await refreshThreadLength("t");
    expect(now?.compaction.running).toBe(true);
  });

  it("撤回压缩同样：点完以后另读一次", async () => {
    const { state, release } = backend();
    const before = refreshThreadLength("t");
    const clicked = undoThreadCompress("t");
    await Promise.resolve();
    release();
    await before;
    await clicked;
    expect(state.reads).toBe(2);
  });
});
