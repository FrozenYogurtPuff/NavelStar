import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  goneWhat,
  TIME_POINT_GONE,
  typedTextOf,
  useWriteQueue,
  WRITE_DELAY,
  type GoneWrite,
  type Slot,
  type WriteDescription,
  type WriteQueue,
  type WriteQueueHandlers,
  type WriteStatus,
} from "./writeQueue";
import type { WriteResult } from "./writes";

/**
 * 保存可靠性（EXP-BATCH2 单 4 · M1 / M2 / L3 / H5，单子 order-fe-save-reliability）在写入链这一层：
 * - L3：存正文失败那一瞬又拖了节拍边界——失败的正文那一笔并进新的那一笔（不被只改范围的那一笔顶掉），重试带上它，顶栏不说「已保存」；
 * - M2：别的格一笔结构写入失败，这一格打进去、还压着没发的字（keep 那一种）不丢，这一槽也不放回去；
 * - M1：存失败以后链自己过一会儿再试（退避），后端回来不打字也存得上；`unsaved()` 说得出还有没有没进包的；
 * - H5：这一页只能看（`canSend` 回 `false`）时一笔不发、照回滚退回去，不挂横条。
 */

const ok = (revision = 1): WriteResult => ({ ok: true, revision });
const down: WriteResult = { ok: false, failure: { kind: "unreachable", detail: "Failed to fetch" } };
const DESCRIBE = { scope: "正文", subject: "第3章", action: "update" } as const;

function harness(extra: Partial<WriteQueueHandlers> = {}) {
  const status: WriteStatus[] = [];
  const failures: (string | null)[] = [];
  const handlers: WriteQueueHandlers = {
    onStatus: (next) => status.push(next),
    onFailure: (message) => failures.push(message),
    onRevision: () => undefined,
    ...extra,
  };
  const { result } = renderHook(() => useWriteQueue(handlers));
  return { queue: (): WriteQueue => result.current, status, failures };
}

/** 一格「打字」的状态：本地值、放回去的次数。 */
function cell(initial: string) {
  const state = { local: initial, restores: 0 };
  return {
    state,
    spec: {
      read: () => state.local,
      restore: (confirmed: string) => {
        state.local = confirmed;
        state.restores += 1;
      },
      initial,
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const flushTimers = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

type Change = { textChanged: boolean; text: string; ranges: string };

describe("L3：失败的正文那一笔不被只改范围的那一笔顶掉", () => {
  it("正文存失败那一瞬又拖了边界：正文那一笔并进新的那一笔，重试时发出去的带着正文；中间顶栏一次都不说「已保存」", async () => {
    const h = harness();
    const chapter = cell("旧");
    const slot = h.queue().register(chapter.spec);
    let release: (result: WriteResult) => void = () => undefined;
    const sent: Change[] = [];
    const send = vi.fn((merged: Change) => {
      sent.push(merged);
      if (sent.length === 1) return new Promise<WriteResult>((resolve) => (release = resolve));
      return Promise.resolve(ok(2));
    });
    const patch = (change: Partial<Change>) =>
      slot.patch<Change>({
        key: "c3",
        merge: (previous) => ({
          textChanged: (previous?.textChanged ?? false) || (change.textChanged ?? false),
          text: change.text ?? previous?.text ?? "旧",
          ranges: change.ranges ?? previous?.ranges ?? "r0",
        }),
        send,
        confirm: (held) => held,
        describe: DESCRIBE,
        failureMode: "keep",
      });
    act(() => patch({ textChanged: true, text: "新的正文" }));
    await flushTimers(WRITE_DELAY);
    expect(sent).toHaveLength(1);
    // 那一笔还在路上，作者拖了一下边界（只改范围，不带正文）。
    act(() => patch({ ranges: "r1" }));
    await act(async () => {
      release(down);
      await Promise.resolve();
    });
    // 失败了：重试（不管是防抖到点还是自动退避）发出去的那一笔带着正文。
    await flushTimers(WRITE_DELAY + 2_000);
    const retried = sent.at(-1) as Change;
    expect(retried.textChanged).toBe(true);
    expect(retried.text).toBe("新的正文");
    expect(retried.ranges).toBe("r1");
    expect(h.status.slice(0, h.status.indexOf("error") + 1)).not.toContain("saved");
  });
});

describe("M2：一格失败不许动别的格", () => {
  it("别的格一笔结构写入失败：这一格还压着没发的字留在屏幕上（不放回去），之后照样发出去", async () => {
    const h = harness();
    const outline = cell("章纲旧");
    const tree = cell("树旧");
    const outlineSlot = h.queue().register(outline.spec);
    const treeSlot = h.queue().register(tree.spec);
    const outlineSend = vi.fn(async () => ok(3));
    // 章纲里打了一句，还压在防抖里。
    outline.state.local = "章纲新";
    act(() =>
      outlineSlot.patch<string>({
        key: "o1",
        merge: () => "章纲新",
        send: outlineSend,
        confirm: (_held, merged) => merged,
        describe: DESCRIBE,
        failureMode: "keep",
      }),
    );
    // 树上一笔结构写入（回滚那一种）失败。
    tree.state.local = "树新";
    act(() =>
      treeSlot.write({ send: async () => down, confirm: (held) => held, describe: DESCRIBE }),
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(tree.state.local).toBe("树旧");
    // 这一槽放回的是「已确认值 + 还压着的那一笔」，就是作者打的那一份（~~一次都不放回~~：同一槽里还有结构写入时得放回，见下一条）。
    expect(outline.state.local).toBe("章纲新");
    await flushTimers(WRITE_DELAY);
    expect(outlineSend).toHaveBeenCalledWith("章纲新");
  });

  it("同一槽里既有打字又有结构写入（章名 + 建章）：建章失败，新那一章退回去，打的章名留着、之后照样发；章名先存失败过也一样", async () => {
    type Chapters = { readonly title: string; readonly added: readonly string[] };
    for (const titleFailsFirst of [false, true]) {
      const h = harness();
      const state: { local: Chapters } = { local: { title: "旧名", added: [] } };
      const slot = h.queue().register<Chapters>({
        read: () => state.local,
        restore: (confirmed) => {
          state.local = confirmed;
        },
        initial: { title: "旧名", added: [] },
      });
      let reachable = !titleFailsFirst;
      const titleSend = vi.fn(async () => (reachable ? ok(6) : down));
      state.local = { ...state.local, title: "新名" };
      act(() =>
        slot.patch<string>({
          key: "title",
          merge: () => "新名",
          send: titleSend,
          confirm: (held, merged) => ({ ...held, title: merged }),
          describe: DESCRIBE,
          failureMode: "keep",
        }),
      );
      if (titleFailsFirst) {
        await flushTimers(WRITE_DELAY);
        expect(titleSend).toHaveBeenCalledTimes(1);
        expect(state.local.title).toBe("新名");
      }
      // 建一章（结构，回滚那一种）：屏幕上先有，发出去失败。
      state.local = { ...state.local, added: ["第7章"] };
      act(() => slot.write({ send: async () => down, confirm: (held) => ({ ...held, added: ["第7章"] }), describe: DESCRIBE }));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(state.local, `章名先失败过：${titleFailsFirst}`).toEqual({ title: "新名", added: [] });
      reachable = true;
      await flushTimers(2_000 + WRITE_DELAY);
      expect(titleSend).toHaveBeenLastCalledWith("新名");
      expect(h.queue().unsaved()).toBe(false);
    }
  });

  it("这一格的字已经排在链上、还没轮到发（前面一笔结构写入在路上）：那一笔失败，这一格的字不作废，过一拍照样发出去", async () => {
    const h = harness();
    const outline = cell("章纲旧");
    const tree = cell("树旧");
    const outlineSlot = h.queue().register(outline.spec);
    const treeSlot = h.queue().register(tree.spec);
    let release: (result: WriteResult) => void = () => undefined;
    tree.state.local = "树新";
    act(() =>
      treeSlot.write({ send: () => new Promise<WriteResult>((resolve) => (release = resolve)), confirm: (held) => held, describe: DESCRIBE }),
    );
    const outlineSend = vi.fn(async () => ok(7));
    outline.state.local = "章纲新";
    act(() =>
      outlineSlot.patch<string>({ key: "o1", merge: () => "章纲新", send: outlineSend, confirm: (_held, merged) => merged, describe: DESCRIBE, failureMode: "keep" }),
    );
    // 防抖到点：章纲那一笔排到链上，等树那一笔回来。
    await flushTimers(WRITE_DELAY);
    expect(outlineSend).not.toHaveBeenCalled();
    await act(async () => {
      release(down);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(tree.state.local).toBe("树旧");
    expect(outline.state.local).toBe("章纲新");
    await flushTimers(WRITE_DELAY);
    expect(outlineSend).toHaveBeenCalledWith("章纲新");
    expect(h.queue().unsaved()).toBe(false);
  });
});

describe("M1：存失败以后自己再试；unsaved 说得出还有没进包的", () => {
  it("keep 那一种存失败：不打字，过一会儿链自己再发一次；存上以后 unsaved 是 false", async () => {
    const h = harness();
    const text = cell("旧");
    const slot = h.queue().register(text.spec);
    let reachable = false;
    const send = vi.fn(async () => (reachable ? ok(4) : down));
    act(() =>
      slot.patch<string>({ key: "c3", merge: () => "新", send, confirm: (_held, merged) => merged, describe: DESCRIBE, failureMode: "keep" }),
    );
    await flushTimers(WRITE_DELAY);
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.queue().unsaved()).toBe(true);
    reachable = true;
    await flushTimers(2_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(h.queue().unsaved()).toBe(false);
    expect(h.status.at(-1)).toBe("saved");
  });

  it("再发也一样的失败（404、422）不自动重试：只有连不上、忙、5xx 才过一会儿再试", async () => {
    for (const [kind, retried] of [
      ["not_found", false],
      ["invalid_request", false],
      ["write_busy", true],
      ["http_500", true],
    ] as const) {
      const h = harness();
      const text = cell("旧");
      const slot = h.queue().register(text.spec);
      const send = vi.fn(async (): Promise<WriteResult> => ({ ok: false, failure: { kind, detail: "boom" } }));
      act(() =>
        slot.patch<string>({ key: "c3", merge: () => "新", send, confirm: (_held, merged) => merged, describe: DESCRIBE, failureMode: "keep" }),
      );
      await flushTimers(WRITE_DELAY);
      expect(send).toHaveBeenCalledTimes(1);
      await flushTimers(61_000);
      expect(send.mock.calls.length > 1, kind).toBe(retried);
      act(() => h.queue().resetConfirmed());
    }
  });
});

describe("H5：这一页只能看时一笔不发", () => {
  it("canSend 回 false：请求一个都不发，本地照回滚退回去（打字的格子也退：这一页只能看，不留着等发），不挂横条；settle 交回 false", async () => {
    const h = harness({ canSend: () => false });
    const title = cell("旧名");
    const outline = cell("章纲旧");
    const slot = h.queue().register(title.spec);
    const outlineSlot = h.queue().register(outline.spec);
    const send = vi.fn(async () => ok(5));
    const outlineSend = vi.fn(async () => ok(5));
    outline.state.local = "章纲新";
    act(() =>
      outlineSlot.patch<string>({ key: "o1", merge: () => "章纲新", send: outlineSend, confirm: (_held, merged) => merged, describe: DESCRIBE, failureMode: "keep" }),
    );
    title.state.local = "新名";
    let settled: Promise<boolean> | null = null;
    act(() => {
      slot.write({ send, confirm: (held) => held, describe: DESCRIBE });
      settled = h.queue().settle();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(send).not.toHaveBeenCalled();
    expect(outlineSend).not.toHaveBeenCalled();
    expect(title.state.local).toBe("旧名");
    expect(outline.state.local).toBe("章纲旧");
    expect(h.queue().unsaved()).toBe(false);
    expect(h.failures.filter((one) => one !== null)).toEqual([]);
    expect(h.status).not.toContain("error");
    expect(await (settled as unknown as Promise<boolean>)).toBe(false);
  });
});

/**
 * 打字那一笔指着的东西被后端删了（EXP-BATCH7 单 25 · R5，单 4 M2 带来的回归）：~~keep 那一笔回 404 照旧放回合并器~~——横条收不掉、`unsaved()` 一直真
 * （关页一直问）、`settle` 一直 `false`（导出 / 导入 / 还原 / 切书全被拦）、失焦又发一次。现在扔掉：不放回、不重试、不算还有没存上的；横条说一次，字交给
 * `onGone`。连不上、忙照旧留着等重发（上面 M1 那两条）；回滚那一种回 404 照旧回滚。
 */
describe("R5：打字那一笔回「找不到」就扔掉，字交出去", () => {
  const NODE = { scope: "计划树", subject: "青绫私信", action: "update" } as const;
  const gone: WriteResult = { ok: false, failure: { kind: "not_found", detail: "plan node not found" } };

  it("keep 那一笔回 404：不放回合并器、不自动重试、失焦再冲也不发；unsaved 是 false、settle 没东西可等；横条说一次；字交给 onGone；顶栏回到「已保存」", async () => {
    const handed: { key: string; label: string; text: string }[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const node = cell("旧摘要");
    const slot = h.queue().register(node.spec);
    const send = vi.fn(async () => gone);
    node.state.local = "旧摘要补的一句。";
    act(() =>
      slot.patch<{ body: string }>({
        key: "n3",
        merge: () => ({ body: "旧摘要补的一句。" }),
        send,
        confirm: (_held, merged) => merged.body,
        describe: NODE,
        failureMode: "keep",
      }),
    );
    await flushTimers(WRITE_DELAY);
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.queue().unsaved()).toBe(false);
    expect(h.queue().settle()).toBeNull();
    await flushTimers(61_000);
    act(() => h.queue().flush());
    act(() => h.queue().retry());
    await flushTimers(WRITE_DELAY);
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.failures).toEqual([
      // 不缀「服务说：…」（CONTROL 11-06：后端那句是英文，漏到屏幕上；为什么前面已经说清了）。
      "计划树「青绫私信」已经不在书里了（可能刚被 AI 或在别处删掉），最后打的那几个字存不进去，不再重试。字留在下面，可以复制走。",
    ]);
    expect(handed).toEqual([{ key: expect.stringMatching(/ n3$/), label: "计划树「青绫私信」", text: "旧摘要补的一句。" }]);
    // 本地那一格不动（接过书的话那一项已经拿掉了；没接的话字还在格子里）。
    expect(node.state.local).toBe("旧摘要补的一句。");
    expect(node.state.restores).toBe(0);
    // 顶栏那颗点照「书里该存的都存了」算（作者 11-06 定 B）：~~红着的「未保存」等下一笔存成~~。
    expect(h.status.at(-1)).toBe("saved");
  });

  it("扔掉的那一笔不算失败：在 settle 里冲出去回 404，settle 照样兑现 true（导出那一道不被一笔存不进去的字拦住）", async () => {
    const h = harness();
    const node = cell("旧");
    const slot = h.queue().register(node.spec);
    act(() =>
      slot.patch<{ body: string }>({ key: "n3", merge: () => ({ body: "新" }), send: async () => gone, confirm: (held) => held, describe: NODE, failureMode: "keep" }),
    );
    let settled: Promise<boolean> | null = null;
    act(() => {
      settled = h.queue().settle();
    });
    await flushTimers(0);
    expect(await settled).toBe(true);
  });

  it("把一格清空的那一笔回 404：没有字可交，onGone 不叫，横条不说「字留在下面」", async () => {
    const handed: unknown[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const slot = h.queue().register(cell("旧").spec);
    act(() =>
      slot.patch<{ body: string }>({ key: "n3", merge: () => ({ body: "" }), send: async () => gone, confirm: (held) => held, describe: NODE, failureMode: "keep" }),
    );
    await flushTimers(WRITE_DELAY);
    expect(handed).toEqual([]);
    expect(h.failures).toEqual(["计划树「青绫私信」已经不在书里了（可能刚被 AI 或在别处删掉），这一笔存不进去，不再重试。"]);
  });

  it("连不上照旧不扔：留在合并器里、自己再试、存上（同 M1）；onGone 不叫", async () => {
    const handed: unknown[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const slot = h.queue().register(cell("旧").spec);
    let reachable = false;
    const send = vi.fn(async () => (reachable ? ok(3) : down));
    act(() =>
      slot.patch<{ body: string }>({ key: "n3", merge: () => ({ body: "新" }), send, confirm: (held) => held, describe: NODE, failureMode: "keep" }),
    );
    await flushTimers(WRITE_DELAY);
    expect(h.queue().unsaved()).toBe(true);
    reachable = true;
    await flushTimers(2_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(h.queue().unsaved()).toBe(false);
    expect(handed).toEqual([]);
  });

  it("回滚那一种回 404 照旧回滚、不交字", async () => {
    const handed: unknown[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const node = cell("旧");
    const slot = h.queue().register(node.spec);
    node.state.local = "新";
    act(() =>
      slot.patch<{ body: string }>({ key: "n3:once", merge: () => ({ body: "新" }), send: async () => gone, confirm: (held) => held, describe: NODE, failureMode: "rollback" }),
    );
    await flushTimers(WRITE_DELAY);
    expect(node.state.local).toBe("旧");
    expect(handed).toEqual([]);
    expect(h.failures.at(-1)).toContain("的改动没能存进包里，刚才的改动已经还原。");
  });
});

/**
 * 打字那一笔写在的那个时间点被后端删了（EXP-BATCH8 单 26 · R6，单 25 没盖到的一种）：卡还在，回 404 `TIME_POINT_GONE`。同 R5 扔掉、字交出去，
 * 交出来的那一份带着那一刻（`describe.moment`），横条说的是那个时间点。422（填错了，比如指着一个文件夹）照旧放回合并器；回滚那一种照旧回滚。
 */
describe("R6：打字那一笔写在的那个时间点不在了（回 TIME_POINT_GONE）就扔掉，横条说时间点", () => {
  const CARD = { scope: "设定卡", subject: "沈砚", action: "update", moment: { name: "青绫抵司", cell: "描述" } } as const;
  const timeGone: WriteResult = { ok: false, failure: { kind: TIME_POINT_GONE, detail: "card time reference must name an existing time point" } };
  const patchCard = (slot: Slot<string>, send: () => Promise<WriteResult>, text: string, mode: "keep" | "rollback" = "keep", describe: WriteDescription = CARD) => {
    slot.patch<{ timePointId: string; text: string }>({
      key: mode === "keep" ? "concept:k1:t3" : "concept:k1:t3:once",
      merge: () => ({ timePointId: "t3", text }),
      send,
      confirm: (_held, merged) => merged.text,
      describe,
      failureMode: mode,
    });
  };

  it("keep 那一笔回 TIME_POINT_GONE：不放回、不重试、unsaved false、settle 没东西可等；字交给 onGone 带那一刻；横条说「「青绫抵司」这个时间点已经不在书里了」", async () => {
    const handed: GoneWrite[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const slot = h.queue().register(cell("旧").spec);
    const send = vi.fn(async () => timeGone);
    act(() => patchCard(slot, send, "那一刻补的一句。"));
    await flushTimers(WRITE_DELAY);
    expect(h.queue().unsaved()).toBe(false);
    expect(h.queue().settle()).toBeNull();
    await flushTimers(61_000);
    act(() => h.queue().flush());
    act(() => h.queue().retry());
    await flushTimers(WRITE_DELAY);
    expect(send).toHaveBeenCalledTimes(1);
    expect(h.failures).toEqual([
      "设定卡「沈砚」在「青绫抵司」那一刻的描述没地方存了：「青绫抵司」这个时间点已经不在书里了（可能刚被 AI 或在别处删掉），最后打的那几个字存不进去，不再重试。字留在下面，可以复制走。",
    ]);
    expect(handed).toEqual([
      { key: expect.stringMatching(/ concept:k1:t3$/), label: "设定卡「沈砚」", text: "那一刻补的一句。", moment: { name: "青绫抵司", cell: "描述" } },
    ]);
    expect(h.status.at(-1)).toBe("saved");
  });

  it("not_found（卡自己不在了）照旧说卡、不带那一刻（单 25）", async () => {
    const handed: GoneWrite[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const slot = h.queue().register(cell("旧").spec);
    act(() => patchCard(slot, async () => ({ ok: false, failure: { kind: "not_found", detail: "no such card" } }), "补的一句。"));
    await flushTimers(WRITE_DELAY);
    expect(handed.map((one) => one.moment)).toEqual([undefined]);
    expect(h.failures).toEqual(["设定卡「沈砚」已经不在书里了（可能刚被 AI 或在别处删掉），最后打的那几个字存不进去，不再重试。字留在下面，可以复制走。"]);
  });

  it("422（时间点在、填错了）照旧不扔：放回合并器等重发，onGone 不叫", async () => {
    const handed: unknown[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const slot = h.queue().register(cell("旧").spec);
    act(() => patchCard(slot, async () => ({ ok: false, failure: { kind: "constraint_violated", detail: "card time reference must name a time point" } }), "补的一句。"));
    await flushTimers(WRITE_DELAY);
    expect(handed).toEqual([]);
    expect(h.queue().unsaved()).toBe(true);
  });

  it("回滚那一种（采纳 / 撤回改描述）回 TIME_POINT_GONE：照旧回滚、不交字；原因说时间点不在了，不缀后端那句英文", async () => {
    const handed: unknown[] = [];
    const h = harness({ onGone: (one) => handed.push(one) });
    const card = cell("旧");
    const slot = h.queue().register(card.spec);
    card.state.local = "新";
    act(() => patchCard(slot, async () => timeGone, "新", "rollback"));
    await flushTimers(WRITE_DELAY);
    expect(card.state.local).toBe("旧");
    expect(handed).toEqual([]);
    expect(h.failures.at(-1)).toBe("设定卡「沈砚」的改动没能存进包里，刚才的改动已经还原。原因：要写的那个时间点已经不在书里了（可能刚被 AI 或在别处删掉）。");
  });

  it("写那一笔时本地也查不到那一刻叫什么：不编名字，说「那个时间点已经不在书里了」", () => {
    expect(goneWhat({ label: "设定卡「沈砚」", moment: { name: "", cell: "描述" } })).toBe("设定卡「沈砚」那一刻的描述没地方存了：那个时间点已经不在书里了");
  });
});

describe("R5：typedTextOf 从打字那几格的请求体里取作者打的字", () => {
  it("字符串那几格；id 那几格不要；别名那种数组用「、」接；空的不要；几格之间空一行", () => {
    expect(typedTextOf({ body: "摘要" })).toBe("摘要");
    expect(typedTextOf({ title: "标题", body: "摘要" })).toBe("标题\n\n摘要");
    expect(typedTextOf({ timePointId: "t1", text: "那时候的样子" })).toBe("那时候的样子");
    expect(typedTextOf({ aliases: ["小沈", "沈大人"] })).toBe("小沈、沈大人");
    expect(typedTextOf({ title: "", description: "  " })).toBe("");
    expect(typedTextOf("一整段")).toBe("一整段");
    expect(typedTextOf(null)).toBe("");
    expect(typedTextOf({ fieldValues: { a: "x" } })).toBe("");
  });
});
