import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BASE_CHANGED, useWriteQueue, WRITE_DELAY, type BaseCells, type BaseCheck, type Conflict, type WriteStatus } from "./writeQueue";
import type { WriteResult } from "./writes";

/*
 * 写入链带底稿、认 409 base_changed（BASECHECK，`writeQueue.ts` 的 `BaseCheck` / `holdConflict`；单子 order-base-check 第 4 步 vitest 那几条）：
 * - 发出去那一刻按 `base` 从已确认值里取底稿；
 * - 回 409：那一格扣下——不重发、不回滚、作者那一份留着，已确认值换成回包 `current`，`unsaved()` 算它；
 * - 没选之前这一格接着打字也不发；
 * - 〔保留我的修改〕拿库里那一份当底稿再存一次；〔改用最新内容〕丢掉作者那一份、屏幕换成库里那一份（`show`）；
 * - 接书换已确认值（`rebase`）时，还没发出去的那一笔钉住换之前那一份当底稿。
 */

type Row = { id: string; text: string };

const ok = (revision = 1): WriteResult => ({ ok: true, revision });
const stale = (current: BaseCells): WriteResult => ({
  ok: false,
  failure: { kind: BASE_CHANGED, detail: "这一项在你编辑期间已被其他地方修改", fields: ["text"], current },
});

function harness(initial: Row[]) {
  const status: WriteStatus[] = [];
  const conflicts: Conflict[][] = [];
  const failures: (string | null)[] = [];
  let screen: Row[] = initial.map((row) => ({ ...row }));
  const { result } = renderHook(() =>
    useWriteQueue({
      onStatus: (next) => status.push(next),
      onFailure: (message) => failures.push(message),
      onRevision: () => {},
      onConflicts: (next) => conflicts.push(next),
    }),
  );
  const queue = result.current;
  const slot = queue.register<Row[]>({
    read: () => screen,
    restore: (confirmed) => {
      screen = confirmed.map((row) => ({ ...row }));
    },
    initial: initial.map((row) => ({ ...row })),
  });
  const check = (id: string): BaseCheck<Row[], { text: string }> => ({
    cell: `row:${id}`,
    label: `「${id}」`,
    base: (confirmed) => ({ text: confirmed.find((row) => row.id === id)?.text }),
    adopt: (confirmed, current) => confirmed.map((row) => (row.id === id ? { ...row, text: String(current.text) } : row)),
    show: (current) => {
      screen = screen.map((row) => (row.id === id ? { ...row, text: String(current.text) } : row));
    },
  });
  const sent: { text: string; base: BaseCells | undefined }[] = [];
  let answer: (body: { text: string; base: BaseCells | undefined }) => WriteResult = () => ok();
  const type = (id: string, text: string) => {
    screen = screen.map((row) => (row.id === id ? { ...row, text } : row));
    slot.patch<{ text: string }>({
      key: id,
      failureMode: "keep",
      merge: () => ({ text }),
      send: async (merged, base) => {
        const body = { text: merged.text, base };
        sent.push(body);
        return answer(body);
      },
      confirm: (held, merged) => held.map((row) => (row.id === id ? { ...row, text: merged.text } : row)),
      describe: { scope: "测试", subject: id, action: "update" },
      baseCheck: check(id),
    });
  };
  return {
    queue,
    slot,
    check,
    status,
    conflicts,
    failures,
    sent,
    type,
    screen: () => screen,
    answer: (next: typeof answer) => {
      answer = next;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const drain = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WRITE_DELAY + 10);
  });
};

describe("写入链带底稿（BASECHECK）", () => {
  it("发出去那一刻按已确认值取底稿：第一笔是载入那一份，第二笔是第一笔存上的那一份（写入链串行，不会误报）", async () => {
    const h = harness([{ id: "a", text: "原来的" }]);
    act(() => h.type("a", "第一笔"));
    await drain();
    act(() => h.type("a", "第二笔"));
    await drain();
    expect(h.sent).toEqual([
      { text: "第一笔", base: { text: "原来的" } },
      { text: "第二笔", base: { text: "第一笔" } },
    ]);
  });

  it("回 409 base_changed：扣下等作者选——不重发、不回滚、作者那一份留在屏幕上；已确认值换成库里那一份；unsaved() 算它；顶栏停在没存上；不挂通用失败横条", async () => {
    const h = harness([{ id: "a", text: "原来的" }]);
    h.answer(() => stale({ text: "别处改的" }));
    act(() => h.type("a", "我打的"));
    await drain();
    expect(h.sent).toHaveLength(1);
    expect(h.screen()[0]?.text).toBe("我打的");
    expect(h.queue.conflicts()).toEqual([{ key: expect.any(String), cell: "row:a", label: "「a」", mine: "我打的", current: { text: "别处改的" } }]);
    expect(h.conflicts.at(-1)).toHaveLength(1);
    expect(h.queue.unsaved()).toBe(true);
    expect(h.status.at(-1)).toBe("error");
    expect(h.failures.filter((one) => one !== null)).toEqual([]);
    // 过很久也不自己重发（不同于 unreachable 那一种的自动重试）。
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(h.sent).toHaveLength(1);
    // 已确认值换成了库里那一份：别人的回滚放回去的是它，作者那一份照旧套在上面（还在屏幕上）。
    let confirmed: Row[] = [];
    h.slot.amend((held) => {
      confirmed = held;
      return held;
    });
    expect(confirmed[0]?.text).toBe("别处改的");
    // settle 照「还有没存上的」交回 false。
    let settled: boolean | null = null;
    await act(async () => {
      settled = await (h.queue.settle() ?? Promise.resolve(null));
    });
    expect(settled).toBe(false);
  });

  it("没选之前这一格接着打字也不发：并进扣着的那一份", async () => {
    const h = harness([{ id: "a", text: "原来的" }]);
    h.answer(() => stale({ text: "别处改的" }));
    act(() => h.type("a", "我打的"));
    await drain();
    act(() => h.type("a", "我打的，又补一句"));
    await drain();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(h.sent).toHaveLength(1);
    expect(h.queue.conflicts()[0]?.mine).toBe("我打的，又补一句");
  });

  it("〔保留我的修改〕：拿库里那一份当底稿，把作者那一份（连扣着时接着打的）再存一次；存上了那一格就不扣了、顶栏回到已保存", async () => {
    const h = harness([{ id: "a", text: "原来的" }]);
    h.answer(() => stale({ text: "别处改的" }));
    act(() => h.type("a", "我打的"));
    await drain();
    act(() => h.type("a", "我打的，又补一句"));
    h.answer(() => ok(9));
    const key = h.queue.conflicts()[0]?.key ?? "";
    act(() => h.queue.keepMine(key));
    await drain();
    expect(h.sent.at(-1)).toEqual({ text: "我打的，又补一句", base: { text: "别处改的" } });
    expect(h.queue.conflicts()).toEqual([]);
    expect(h.queue.unsaved()).toBe(false);
    expect(h.status.at(-1)).toBe("saved");
  });

  it("〔改用最新内容〕：丢掉作者那一份，屏幕上那一格换成库里那一份，什么都不发", async () => {
    const h = harness([{ id: "a", text: "原来的" }]);
    h.answer(() => stale({ text: "别处改的" }));
    act(() => h.type("a", "我打的"));
    await drain();
    const key = h.queue.conflicts()[0]?.key ?? "";
    act(() => h.queue.takeLatest(key));
    await drain();
    expect(h.screen()[0]?.text).toBe("别处改的");
    expect(h.sent).toHaveLength(1);
    expect(h.queue.conflicts()).toEqual([]);
    expect(h.queue.unsaved()).toBe(false);
  });

  it("接书换已确认值（rebase）时还没发出去的那一笔：钉住换之前那一份当底稿（不带后端刚写的那一份，后端才拦得住）", async () => {
    const h = harness([{ id: "a", text: "原来的" }, { id: "b", text: "另一格" }]);
    act(() => h.type("a", "我打的"));
    // 合并器里排着、还没发：后端把 a 改了（AI 那一路），页面接书。b 那一格后端没动。
    act(() => {
      h.slot.rebase([
        { id: "a", text: "AI 改的" },
        { id: "b", text: "另一格" },
      ]);
    });
    await drain();
    expect(h.sent).toEqual([{ text: "我打的", base: { text: "原来的" } }]);
    // b 后端没动：照常现取（就是它自己那一份）。
    act(() => h.type("b", "改另一格"));
    await drain();
    expect(h.sent.at(-1)).toEqual({ text: "改另一格", base: { text: "另一格" } });
  });

  /**
   * 立刻发那一路开了 `unlessUnchanged`（NOWRITE 返工 2），先看这一格是不是扣着等作者选、再判「没改」（返工 3 第 2 条，CONTROL 12-25）：前一笔 A→B 回来 409、库里是 C
   * （已确认值换成 C、B 扣着）；排在后面的那一笔正好选了 C。~~先判没改~~：它判成「和书里一样」不发，扣着的还是 B，作者按〔保留我的修改〕存进去的是 B、屏幕上却是 C。
   * 现在它并进扣着的那一格；按〔保留我的修改〕重发的是这一笔（C），库里本来就是 C，写入链判「和书里一样」不再发——B 一次都不会被存进去。
   */
  it("立刻发那一路：前一笔 409 扣着、后一笔正好选了库里那一份 → 并进扣着的那一格；〔保留我的修改〕不会把前一笔存进去", async () => {
    const h = harness([{ id: "a", text: "A" }]);
    const put = (text: string) =>
      h.slot.write({
        unlessUnchanged: true,
        send: async (base) => {
          const body = { text, base };
          h.sent.push(body);
          return text === "B" ? stale({ text: "C" }) : ok();
        },
        confirm: (held) => held.map((row) => (row.id === "a" ? { ...row, text } : row)),
        describe: { scope: "测试", subject: "a", action: "update" },
        baseCheck: h.check("a") as unknown as BaseCheck<Row[], undefined>,
      });
    act(() => {
      put("B");
      put("C");
    });
    await drain();
    expect(h.sent.map((one) => one.text)).toEqual(["B"]);
    const [held] = h.queue.conflicts();
    expect(held?.current).toEqual({ text: "C" });
    act(() => h.queue.keepMine(held!.key));
    await drain();
    // 没有第二笔 B：重发的是并进来的那一笔（C），库里已经是 C，不再发。
    expect(h.sent.map((one) => one.text)).toEqual(["B"]);
    expect(h.queue.conflicts()).toEqual([]);
    expect(h.queue.unsaved()).toBe(false);
  });

  it("不带 baseCheck 的写法照旧：send 拿不到底稿（老写法、范围那几笔）", async () => {
    const h = harness([{ id: "a", text: "原来的" }]);
    const seen: (BaseCells | undefined)[] = [];
    act(() =>
      h.slot.patch<{ text: string }>({
        key: "plain",
        merge: () => ({ text: "x" }),
        send: async (_merged, base) => {
          seen.push(base);
          return ok();
        },
        confirm: (held) => held,
        describe: { scope: "测试", action: "update" },
      }),
    );
    await drain();
    expect(seen).toEqual([undefined]);
  });
});
