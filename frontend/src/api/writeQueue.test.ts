import { createElement, StrictMode, type ReactNode } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  failureSentence,
  LOCAL_THROW_KIND,
  useWriteQueue,
  WRITE_DELAY,
  type WriteQueue,
  type WriteQueueHandlers,
  type WriteStatus,
} from "./writeQueue";
import type { WriteResult } from "./writes";

/**
 * 那条**全应用唯一**的写入链（规格 `write-path-contract.md`）。
 *
 * 这个文件测的是机制本身，不是任何一片的领域行为：排队、epoch、防抖、回滚、
 * 状态、把失败翻成一句话。链不认识领域类型，所以这里的槽装的是字符串数组。
 *
 * 规格第 7 节点名要有两条**能证伪**的测试，它们在最后一节，各自标了出来。
 */

const ok = (revision = 1): WriteResult => ({ ok: true, revision });
const fail = (kind = "unreachable", detail = "Failed to fetch"): WriteResult => ({
  ok: false,
  failure: { kind, detail },
});

type Harness = {
  queue: WriteQueue;
  status: WriteStatus[];
  failures: (string | null)[];
  /**
   * 每次 `onFailure` 的第二个参数，和 `failures` 一一对应、同一次调用同一个下标。
   *
   * 分开收而不是把 `failures` 改成对象数组：现存几十条断言写的是
   * `expect(failures).toEqual([...])`，那些问的是**那句话**，不该被这个新参数搅进
   * 去。问「给不给重试」的只有下面那一节，它读这一格。
   */
  retryables: boolean[];
  revisions: number[];
  /**
   * 把这一格卸掉 / 重渲染一次。
   *
   * 这两样原来没交出来，是「卸载就把引线拆掉」那一节加的：那一节问的正是**这个
   * hook 活着以外的那一刻**发生什么，够不着卸载就一句都问不出来。
   */
  unmount: () => void;
  rerender: () => void;
};

/**
 * `wrap` 只有 `StrictMode` 那一条用得上，默认原样挂。手法照抄
 * `agent/CollabThread.test.tsx` 里那条同名的先例。
 *
 * 这个文件是 `.ts` 不是 `.tsx`，所以包一层用 `createElement`，不写 JSX。
 */
function harness(wrap?: (node: ReactNode) => ReactNode): Harness {
  const status: WriteStatus[] = [];
  const failures: (string | null)[] = [];
  const retryables: boolean[] = [];
  const revisions: number[] = [];
  const handlers: WriteQueueHandlers = {
    onStatus: (next) => status.push(next),
    onFailure: (message, retryable) => {
      failures.push(message);
      retryables.push(retryable);
    },
    onRevision: (revision) => revisions.push(revision),
  };
  const { result, unmount, rerender } = renderHook(() => useWriteQueue(handlers), {
    wrapper:
      wrap === undefined
        ? undefined
        : ({ children }: { children: ReactNode }) => wrap(children),
  });
  return {
    queue: result.current,
    status,
    failures,
    retryables,
    revisions,
    unmount,
    rerender: () => rerender(),
  };
}

/** 把链上排着的都推完。链是 promise 串起来的，不 await 就什么都没发生。 */
async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

/** 一个最普通的槽：本地状态一个数组，回滚就是整个换掉。 */
function slotOf(queue: WriteQueue, initial: string[] = []) {
  const local = { current: [...initial] };
  const restored: string[][] = [];
  const slot = queue.register<string[]>({
    read: () => local.current,
    restore: (confirmed) => {
      local.current = [...confirmed];
      restored.push([...confirmed]);
    },
    initial: [...initial],
  });
  return { slot, local, restored };
}

describe("写入链 · 提交顺序即发送顺序", () => {
  it("sends one at a time, in the order they were submitted", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    const order: string[] = [];
    let releaseFirst = () => {};
    const firstAnswered = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    // 第一笔卡在服务端不回。并发的话第二笔这会儿早就发出去了。
    slot.write({
      send: async () => {
        order.push("第一笔发出");
        await firstAnswered;
        return ok(1);
      },
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    slot.write({
      send: async () => {
        order.push("第二笔发出");
        return ok(2);
      },
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(order).toEqual(["第一笔发出"]);

    releaseFirst();
    await settle();
    expect(order).toEqual(["第一笔发出", "第二笔发出"]);
  });
});

describe("写入链 · 已确认状态只由 confirm 推进", () => {
  it("advances the confirmed value with what confirm returns", async () => {
    const { queue } = harness();
    const { slot, local, restored } = slotOf(queue, ["甲"]);

    local.current = ["甲", "乙"];
    slot.write({
      send: async () => ok(2),
      confirm: (held) => [...held, "乙"],
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    // 已确认值现在是 [甲, 乙]：下一次回滚要回到这里，而不是回到载入时的 [甲]。
    local.current = ["甲", "乙", "丙"];
    slot.write({
      send: async () => fail(),
      confirm: (held) => [...held, "丙"],
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(restored.at(-1)).toEqual(["甲", "乙"]);
    expect(local.current).toEqual(["甲", "乙"]);
  });

  it("rolls every slot back together, because one chain is why they share one", async () => {
    const { queue } = harness();
    const a = slotOf(queue, ["a0"]);
    const b = slotOf(queue, ["b0"]);

    a.local.current = ["a0", "a1"];
    b.local.current = ["b0", "b1"];
    a.slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(a.local.current).toEqual(["a0"]);
    expect(b.local.current).toEqual(["b0"]);
  });
});

describe("写入链 · 合并器", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("coalesces edits of one key and sends them once after the pause", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    const sent: string[] = [];

    for (const text of ["青", "青绫", "青绫纸"]) {
      slot.patch<{ text: string }>({
        key: "k1",
        merge: () => ({ text }),
        send: async (merged) => {
          sent.push(merged.text);
          return ok();
        },
        confirm: (held) => held,
        describe: { scope: "设定卡", action: "update" },
      });
    }
    expect(sent).toEqual([]);

    await act(async () => {
      vi.advanceTimersByTime(WRITE_DELAY);
    });
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    // 三次敲键一次请求，发出去的是最后那一版。
    expect(sent).toEqual(["青绫纸"]);
  });

  it("keeps different keys apart rather than letting the later one win", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    const sent: string[] = [];
    const patch = (key: string, text: string) =>
      slot.patch<{ text: string }>({
        key,
        merge: () => ({ text }),
        send: async (merged) => {
          sent.push(`${key}=${merged.text}`);
          return ok();
        },
        confirm: (held) => held,
        describe: { scope: "设定卡", action: "update" },
      });

    patch("concept:k1:", "初始那一版");
    patch("concept:k1:t3", "t3 那一版");
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(sent).toEqual(["concept:k1:=初始那一版", "concept:k1:t3=t3 那一版"]);
  });

  it("flush() sends what is waiting without waiting for the timer", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    const sent: string[] = [];

    slot.patch<{ text: string }>({
      key: "k1",
      merge: () => ({ text: "还没停手" }),
      send: async (merged) => {
        sent.push(merged.text);
        return ok();
      },
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "update" },
    });
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(sent).toEqual(["还没停手"]);
    // 定时器不该再补发一次。
    await act(async () => {
      vi.advanceTimersByTime(WRITE_DELAY * 2);
    });
    expect(sent).toEqual(["还没停手"]);
  });
});

/**
 * 什么都没改就不发（NOWRITE，作者 12-25）：打了一个字又删掉、点开一格原样离开，合并器里那一笔套到已确认值上一样——~~照发一笔和书里一模一样的~~，
 * 后端那一下是改书（打「当天第一次改动前」的点、记今日起点）。判据在轮到它那一刻：已确认值是前面几笔落定以后的那一份。
 */
describe("写入链 · 什么都没改就不发", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function drain(queue: WriteQueue) {
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
  }
  /** 槽里是一格一格的字（下标 = 格），`confirm` 换掉改到的那一格、交回新的一份（同 session 里打字那几格）。 */
  function typeInto(slot: ReturnType<typeof slotOf>["slot"], sent: string[], cell: number, text: string) {
    slot.patch<{ text: string }>({
      key: `cell:${cell}`,
      merge: () => ({ text }),
      send: async (merged) => {
        sent.push(merged.text);
        return ok();
      },
      confirm: (held, merged) => held.map((one, index) => (index === cell ? merged.text : one)),
      describe: { scope: "设定卡", action: "update" },
    });
  }

  it("打一个字又删回原样：一笔都不发，顶栏回到已保存", async () => {
    const { queue, status } = harness();
    const { slot } = slotOf(queue, ["青绫纸", "北衙"]);
    const sent: string[] = [];
    typeInto(slot, sent, 0, "青绫纸啊");
    typeInto(slot, sent, 0, "青绫纸");
    await drain(queue);
    expect(sent).toEqual([]);
    expect(status.at(-1)).toBe("saved");
    expect(queue.unsaved()).toBe(false);
  });

  it("改了照发；先存上「啊」再删回去，第二笔比的是存上之后那一份，照发", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["青绫纸", "北衙"]);
    const sent: string[] = [];
    typeInto(slot, sent, 0, "青绫纸啊");
    await drain(queue);
    typeInto(slot, sent, 0, "青绫纸");
    await drain(queue);
    expect(sent).toEqual(["青绫纸啊", "青绫纸"]);
  });

  it("`confirm` 原样交回同一个引用（这一格的已确认值不在槽里）：判不了，照发", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["青绫纸"]);
    const sent: string[] = [];
    slot.patch<{ text: string }>({
      key: "template",
      merge: () => ({ text: "模板" }),
      send: async (merged) => {
        sent.push(merged.text);
        return ok();
      },
      confirm: (held) => held,
      describe: { scope: "设定卡分类", action: "update" },
    });
    await drain(queue);
    expect(sent).toEqual(["模板"]);
  });

  it("上一笔回包丢了（`MAYBE_WRITTEN`，回滚那一种）之后打回原样：照发——接书落地之前已确认值还是写之前那一份，不发就是屏幕旧字、库里新字", async () => {
    const { queue } = harness();
    const { slot, local } = slotOf(queue, ["青绫纸"]);
    const sent: string[] = [];
    const answers: WriteResult[] = [fail("invalid_response", "读不懂回包"), ok(), ok()];
    const type = (text: string) => {
      local.current = [text];
      slot.patch<{ text: string }>({
        key: "cell:0",
        merge: () => ({ text }),
        send: async (merged) => {
          sent.push(merged.text);
          return answers.shift()!;
        },
        confirm: (held, merged) => held.map((one, index) => (index === 0 ? merged.text : one)),
        describe: { scope: "设定卡", action: "update" },
      });
    };
    type("青绫纸啊");
    await drain(queue);
    // 回滚了：屏幕回到「青绫纸」，可库里多半已经是「青绫纸啊」。
    expect(local.current).toEqual(["青绫纸"]);
    // 接书落地之前作者把这一格打回「青绫纸」（打一个字再删掉）：照发，库里那一份才回得来。
    type("青绫纸啊");
    type("青绫纸");
    await drain(queue);
    expect(sent).toEqual(["青绫纸啊", "青绫纸"]);
    // 这一笔成了：已确认值又可信了，再打回原样就不发。
    type("青绫纸啊");
    type("青绫纸");
    await drain(queue);
    expect(sent).toEqual(["青绫纸啊", "青绫纸"]);
  });

  it("接书（`rebase`）把已确认值换成库里那一份以后：又照值比，打回库里那一份不发", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["青绫纸"]);
    const sent: string[] = [];
    const answers: WriteResult[] = [fail("invalid_response", "读不懂回包"), ok()];
    const type = (text: string) =>
      slot.patch<{ text: string }>({
        key: "cell:0",
        merge: () => ({ text }),
        send: async (merged) => {
          sent.push(merged.text);
          return answers.shift()!;
        },
        confirm: (held, merged) => held.map((one, index) => (index === 0 ? merged.text : one)),
        describe: { scope: "设定卡", action: "update" },
      });
    type("青绫纸啊");
    await drain(queue);
    slot.rebase(["青绫纸啊"]);
    type("青绫纸");
    type("青绫纸啊");
    await drain(queue);
    expect(sent).toEqual(["青绫纸啊"]);
  });

  it("keep 失败、等着重发的时候打回原样：照发（这一槽压着 keep 失败，已确认值不可信）", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["青绫纸"]);
    const sent: string[] = [];
    const answers: WriteResult[] = [fail("unreachable"), ok()];
    const type = (text: string) =>
      slot.patch<{ text: string }>({
        key: "cell:0",
        merge: () => ({ text }),
        send: async (merged) => {
          sent.push(merged.text);
          return answers.shift()!;
        },
        confirm: (held, merged) => held.map((one, index) => (index === 0 ? merged.text : one)),
        describe: { scope: "设定卡", action: "update" },
        failureMode: "keep",
      });
    type("青绫纸啊");
    await drain(queue);
    expect(sent).toEqual(["青绫纸啊"]);
    // 没存上，留在合并器里等重发；这时作者把它打回原样。
    type("青绫纸");
    await drain(queue);
    expect(sent).toEqual(["青绫纸啊", "青绫纸"]);
    expect(queue.unsaved()).toBe(false);
  });

  it("给了 `noChange` 就照它判（笔记：`confirm` 顺手换最后修改时间，只比正文）", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["正文"]);
    const sent: string[] = [];
    const typeNote = (text: string) =>
      slot.patch<{ text: string }>({
        key: "note",
        merge: () => ({ text }),
        send: async (merged) => {
          sent.push(merged.text);
          return ok();
        },
        confirm: (held, merged) => [merged.text, new Date().toISOString()],
        noChange: (held, merged) => held[0] === merged.text,
        describe: { scope: "笔记", action: "update" },
      });
    typeNote("正文");
    await drain(queue);
    typeNote("正文改了");
    await drain(queue);
    expect(sent).toEqual(["正文改了"]);
  });
});

/**
 * 立刻发的那一路「和书里一样就不发」（NOWRITE 返工 2，`SlotWriteJob.unlessUnchanged`）：要主动开；判在轮到它那一刻，不在按下那一刻。
 */
describe("写入链 · 立刻发的那一路：开了 unlessUnchanged，和书里一样就不发", () => {
  /** 槽里是一串顺序（下标 0 的那一个在最前），`confirm` 交回新排好的那一份。 */
  function order(slot: ReturnType<typeof slotOf>["slot"], sent: string[], next: string[], answer: () => Promise<WriteResult> = async () => ok(), settled?: () => void) {
    slot.write({
      unlessUnchanged: true,
      send: async () => {
        sent.push(next.join(""));
        return answer();
      },
      confirm: () => [...next],
      describe: { scope: "卷章", action: "reorder" },
      ...(settled === undefined ? {} : { settled }),
    });
  }

  it("排成和书里一样的顺序：不发，settled 照样调到、顶栏回到已保存", async () => {
    const { queue, status } = harness();
    const { slot } = slotOf(queue, ["甲", "乙"]);
    const sent: string[] = [];
    const settled = vi.fn();
    order(slot, sent, ["甲", "乙"], undefined, settled);
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual([]);
    expect(settled).toHaveBeenCalledTimes(1);
    expect(status.at(-1)).toBe("saved");
  });

  it("前一笔把甲挪到后面还在路上、后一笔又挪回原样：两笔都发（判在轮到它那一刻，那时书里已经是挪过的那一份）", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["甲", "乙"]);
    const sent: string[] = [];
    let land: (value: WriteResult) => void = () => {};
    order(slot, sent, ["乙", "甲"], () => new Promise<WriteResult>((resolve) => (land = resolve)));
    order(slot, sent, ["甲", "乙"]);
    await act(async () => {
      for (let turn = 0; turn < 4; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["乙甲"]);
    await act(async () => {
      land(ok());
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["乙甲", "甲乙"]);
  });

  it("不开就照发（新建、删除那几种默认不判）", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["甲", "乙"]);
    const sent: string[] = [];
    slot.write({
      send: async () => {
        sent.push("照发");
        return ok();
      },
      confirm: (held) => [...held],
      describe: { scope: "卷章", action: "update" },
    });
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["照发"]);
  });

  it("`queue.write` 给了 unchanged：轮到它时交回 true 不发、false 照发", async () => {
    const { queue } = harness();
    const sent: string[] = [];
    for (const same of [true, false]) {
      queue.write({
        unchanged: () => same,
        send: async () => {
          sent.push(String(same));
          return ok();
        },
        confirm: () => {},
        describe: { scope: "时间轴", action: "move" },
      });
    }
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["false"]);
  });
});

/**
 * `settle()`：推出去，并且等它落定（145-FE）。
 *
 * 发起协作之前靠它：工具读的是包，包里还不是屏幕上的样子就不该问。这一节问的是它交回的那个承诺
 * **什么时候兑现、兑现什么**——兑现早了（没等还在飞的那一笔）、兑现错了（失败了还说 `true`）、或者
 * 没东西可等时还凭空等一拍，协作那一头都会照着它犯错。真计时器：`settle` 自己把防抖里的推出去，
 * 用不着推进 300 毫秒。
 */
describe("写入链 · settle：推出去，并且等它落定", () => {
  type PatchSlot = ReturnType<typeof slotOf>["slot"];
  const patch = (
    slot: PatchSlot,
    send: (text: string) => Promise<WriteResult>,
    failureMode?: "keep",
  ) =>
    slot.patch<{ text: string }>({
      key: "k1",
      merge: () => ({ text: "还没存的字" }),
      send: (merged) => send(merged.text),
      confirm: (held) => held,
      describe: { scope: "正文", subject: "第1章", action: "update" },
      ...(failureMode === undefined ? {} : { failureMode }),
    });

  /** 一个自己决定什么时候回话的服务端。 */
  function heldAnswer() {
    let answer: (result: WriteResult) => void = () => {};
    const answered = new Promise<WriteResult>((resolve) => {
      answer = resolve;
    });
    return { answered, answer: (result: WriteResult) => answer(result) };
  }

  it("没东西可等：同步交回 null，不凭空多等一拍", () => {
    const { queue } = harness();
    slotOf(queue);
    expect(queue.settle()).toBeNull();
  });

  it("合并器里压着一笔：当场推出去，服务端点头之前不兑现，点头之后兑现 true", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    const server = heldAnswer();
    const sent: string[] = [];
    patch(slot, async (text) => {
      sent.push(text);
      return server.answered;
    });

    const waiting = queue.settle();
    expect(waiting).not.toBeNull();
    let landed: boolean | null = null;
    void waiting?.then((value) => {
      landed = value;
    });
    await settle();
    // 没等 300 毫秒的防抖：是 settle 自己把它推出去的。
    expect(sent).toEqual(["还没存的字"]);
    expect(landed).toBeNull();

    server.answer(ok(2));
    await settle();
    expect(landed).toBe(true);
  });

  it("立刻发出去、还在飞的那一笔也等：它回来之前不兑现", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    const server = heldAnswer();
    slot.write({
      send: () => server.answered,
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });

    const waiting = queue.settle();
    expect(waiting).not.toBeNull();
    let landed: boolean | null = null;
    void waiting?.then((value) => {
      landed = value;
    });
    await settle();
    expect(landed).toBeNull();

    server.answer(ok(3));
    await settle();
    expect(landed).toBe(true);
  });

  it("等的那几笔里有一笔没存上（回滚那一种）：兑现 false", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    patch(slot, async () => fail());

    let landed: boolean | null = null;
    await act(async () => {
      landed = await queue.settle();
    });
    expect(landed).toBe(false);
  });

  it("没存上、字留在屏幕上等重发（keep 那一种）：兑现 false；重发成功之后再问才是 true", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue);
    let refuse = true;
    patch(slot, async () => (refuse ? fail() : ok(4)), "keep");

    let first: boolean | null = null;
    await act(async () => {
      first = await queue.settle();
    });
    expect(first).toBe(false);

    // keep 失败把那一笔放回了合并器，再 settle 一次就是重发；这一次服务端点头了。
    refuse = false;
    let second: boolean | null = null;
    await act(async () => {
      second = await queue.settle();
    });
    expect(second).toBe(true);
  });
});

/**
 * 卸载之后那条链还会不会自己动。
 *
 * 病是实测出来的，不是推的：`variants/TimelineWorkbench.test.tsx` 里有一条演完
 * 收场时，那笔改名还压在 300 毫秒的防抖里没发；测试拆掉组件，**定时器照样活着**，
 * 到点它 `flushPending`，那个 `PATCH` 就落到了**下一条测试**的 fetch 桩上。作者那
 * 边同一件事的样子是：关掉的那一屏还在往盘上写字。
 *
 * 修在源头（`writeQueue.ts` 的卸载 effect），不在下游测试里加 `afterEach` 清场——
 * 那是把影子擦掉，不是把灯关掉。所以这一节的断言全落在**有没有发请求**上。
 */
describe("写入链 · 卸载就把引线拆掉", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** 排一笔进合并器：只进防抖，不发。 */
  const queuePatch = (queue: WriteQueue, sent: string[], text: string) => {
    const { slot } = slotOf(queue);
    slot.patch<{ text: string }>({
      key: "k1",
      merge: () => ({ text }),
      send: async (merged) => {
        sent.push(merged.text);
        return ok();
      },
      confirm: (held) => held,
      describe: { scope: "时间轴", subject: text, action: "update" },
    });
  };

  it("卸载之后，还压在防抖里的那一笔一个请求都不许发出去", async () => {
    const { queue, status, unmount } = harness();
    const sent: string[] = [];
    queuePatch(queue, sent, "卷三");

    // 前提：它**真的进了合并器**。顶栏这会儿已经在说「保存中」——不然下面那句
    // 「没发出去」问的是一笔压根没排上队的写入，什么都证明不了。
    expect(status.at(-1)).toBe("saving");
    expect(sent).toEqual([]);

    unmount();
    await act(async () => {
      vi.advanceTimersByTime(WRITE_DELAY * 2);
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(sent).toEqual([]);
  });

  /**
   * 上面那一条**单靠 `pending.clear()` 就能绿**：合并器空了，定时器到点翻出来的是
   * 一个空表。所以停定时器这半边得自己有一条守着，它守的是另一句话——「这一屏关掉
   * 之后，机器上不许还留着一个到点要跑的回调」。
   *
   * 断的是环境里还剩几个定时器，不是链里那个 `timer` 变量：后者是私货，前者是这一
   * 格卸载之后**留在世界上的东西**。用差值不用绝对值，是因为 React 自己也可能排
   * 东西，那些不归这一条管。
   */
  it("卸载之后，这一格排的那个定时器不许还留在机器上", () => {
    const { queue, unmount } = harness();
    const sent: string[] = [];
    const before = vi.getTimerCount();

    queuePatch(queue, sent, "卷三");
    expect(vi.getTimerCount()).toBeGreaterThan(before);

    unmount();

    expect(vi.getTimerCount()).toBe(before);
  });

  /**
   * 清合并器那半边自己的守卫。
   *
   * 这条链的 `flush` 是交出去的（`WriteQueue.flush`，上层拿它做「别处点一下就把
   * 没发完的送走」）。卸载之后手上还攥着这个对象的那个人再调一次，压在里面的旧
   * 补丁不许被翻出来发掉。
   */
  it("卸载之后还有人拿着这条链去 flush，也不许把那一笔翻出来发掉", async () => {
    const { queue, unmount } = harness();
    const sent: string[] = [];
    queuePatch(queue, sent, "卷三");

    unmount();
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(sent).toEqual([]);
  });

  /**
   * 反过来的那一半：**别为了拆引线把还活着的链一起拆了。**
   *
   * `main.tsx` 把整个 App 包在 `StrictMode` 里，开发态下挂载那一次的 effect 会跑
   * → 清理 → 再跑一遍。那次清理落在「刚挂上、什么都还没排队」的一拍上，按说无害，
   * 但这一条不假定，它直接问：包在 `StrictMode` 里挂起来之后，一笔正常的补丁还发
   * 不发得出去。手法照抄 `agent/CollabThread.test.tsx` 里那条同名的先例。
   *
   * **它抓不住「effect 写在早退后面」那件事**，别指望它：把 effect 挪到 `queueRef`
   * 的条件早退之后跑一遍，这一条照样绿——React 19 挂载时那两遍渲染不走「更新」那
   * 条路，钩子条数对不上在那一拍不报。钉住那件事的是下面「中间重渲染过……」那一条。
   */
  it("StrictMode 下挂载那一遍的清理，不许把还活着的这条链一起拆了", async () => {
    const { queue } = harness((node) => createElement(StrictMode, null, node));
    const sent: string[] = [];
    queuePatch(queue, sent, "卷三");

    await act(async () => {
      vi.advanceTimersByTime(WRITE_DELAY);
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(sent).toEqual(["卷三"]);
  });

  /**
   * 一条测试钉两件事，都是「别拆过头」的两种拆法。
   *
   * 一：**依赖数组是空的**。省掉那个 `[]`，清理就变成每次渲染都跑一遍——作者每敲
   * 一个字触发的重渲染都会把他上一拍排进合并器的东西清掉，这条链从此一个字都发不
   * 出去，而屏幕上看不出来。
   *
   * 二：**那个 effect 注册在 `queueRef` 的条件早退之前**。写到早退后面，第一次渲染
   * 跑得到、往后每一次都跳过，这一条 `rerender()` 的时候 React 当场喊 "Rendered
   * fewer hooks than expected"。这件事**只有这一条抓得住**：上面那条 `StrictMode`
   * 实测是绿的（React 19 挂载那两遍不走「更新」那条路）。
   */
  it("中间重渲染过，压在合并器里的那一笔照样发得出去", async () => {
    const { queue, rerender } = harness();
    const sent: string[] = [];
    queuePatch(queue, sent, "卷三");

    rerender();

    await act(async () => {
      vi.advanceTimersByTime(WRITE_DELAY);
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(sent).toEqual(["卷三"]);
  });
});

describe("写入链 · keep 只给打字用", () => {
  it("throws when write() is handed failureMode keep, instead of quietly doing nothing", () => {
    // 规格 5.2 第 1 条：write 没有合并器，也就没有可重发的东西。静默接受会让
    // 调用点以为自己做了一件没做的事。
    const { queue } = harness();
    const { slot } = slotOf(queue);

    expect(() =>
      slot.write({
        send: async () => ok(),
        confirm: (held) => held,
        describe: { scope: "正文", action: "update" },
        failureMode: "keep",
      }),
    ).toThrow(/keep/);
  });

  it("leaves local state alone on a keep failure and resends on the next flush", async () => {
    const { queue } = harness();
    const { slot, local, restored } = slotOf(queue, ["磁盘上那份"]);
    const sent: string[] = [];
    let answer = fail();

    local.current = ["作者刚敲的"];
    const type = () =>
      slot.patch<{ text: string }>({
        key: "chapter",
        merge: () => ({ text: "作者刚敲的" }),
        send: async (merged) => {
          sent.push(merged.text);
          return answer;
        },
        confirm: (held, merged) => [...held, merged.text],
        describe: { scope: "正文", subject: "第三章", action: "update" },
        failureMode: "keep",
      });

    type();
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    // 字还在，没有被回滚抹掉。
    expect(local.current).toEqual(["作者刚敲的"]);
    expect(restored).toEqual([]);

    // 合并器里那一项留着，retry() 把它重发一次。
    answer = ok(9);
    await act(async () => {
      queue.retry();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["作者刚敲的", "作者刚敲的"]);
  });

  it("does not drag a keep-failed slot into somebody else's rollback", async () => {
    // 规格 5.2 第 2 条：否则一次无关的计划树写入失败，会顺手把作者刚敲的正文
    // 一起抹掉。这条是「正文不回滚」能成立的前提。
    const { queue } = harness();
    const text = slotOf(queue, ["磁盘上那份"]);
    const tree = slotOf(queue, ["树"]);

    text.local.current = ["作者刚敲的"];
    text.slot.patch<{ text: string }>({
      key: "chapter",
      merge: () => ({ text: "作者刚敲的" }),
      send: async () => fail(),
      // 同产品里每一笔 keep：confirm 把打的字放进已确认值（~~`(held) => held`~~）。回滚靠它把还压着的字叠回去（EXP-BATCH2 单 4 · M2），
      // 照搬一个不放字的 confirm，等于测一个产品里没有的槽。
      confirm: (_held, merged) => [merged.text],
      describe: { scope: "正文", action: "update" },
      failureMode: "keep",
    });
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(text.local.current).toEqual(["作者刚敲的"]);

    // 另一片写失败，触发回滚。
    tree.local.current = ["树", "新枝"];
    tree.slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "计划树", action: "create" },
    });
    await settle();

    expect(tree.local.current).toEqual(["树"]);
    // 正文那一片不参与，字还在。
    expect(text.local.current).toEqual(["作者刚敲的"]);
  });
});

/**
 * `onFailure` 的第二个参数。横条据它决定给不给那颗「重试保存」。
 *
 * 它说的是**这一刻合并器里还有没有东西**，不是「这次失败是哪一档」。两者听起来
 * 像同一件事，但在下面第三条上就分家了：一笔回滚失败，只要**别的槽**还压着一项
 * keep 失败，`retry()` 按下去就真的会重发那一项。拿 `outcome` 反推的写法在那里
 * 会把一颗能用的按钮藏掉。
 *
 * 反过来那一头更要紧：合并器空的时候摆一颗按钮出来，按下去静默地什么都不发生，
 * 读屏用户听到的却是「……按钮」。
 */
describe("写入链 · 那句话配不配一颗「重试保存」", () => {
  it("says retryable when the keep failure left the item in the merger", async () => {
    const { queue, failures, retryables } = harness();
    const { slot, local } = slotOf(queue, ["磁盘上那份"]);

    local.current = ["作者刚敲的"];
    slot.patch<{ text: string }>({
      key: "chapter",
      merge: () => ({ text: "作者刚敲的" }),
      send: async () => fail(),
      confirm: (held, merged) => [...held, merged.text],
      describe: { scope: "正文", subject: "第三章", action: "update" },
      failureMode: "keep",
    });
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(failures).toHaveLength(1);
    expect(retryables).toEqual([true]);
  });

  it("says not retryable when the rollback emptied the merger", async () => {
    const { queue, failures, retryables } = harness();
    const { slot } = slotOf(queue, ["树"]);

    // `write` 连合并器都不过，失败就是回滚——手上一定没有可重发的东西。
    slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "计划树", action: "create" },
    });
    await settle();

    expect(failures).toHaveLength(1);
    expect(retryables).toEqual([false]);
  });

  it("keeps saying retryable when a rollback lands beside somebody else's keep failure", async () => {
    const { queue, retryables } = harness();
    const text = slotOf(queue, ["磁盘上那份"]);
    const tree = slotOf(queue, ["树"]);
    const sent: string[] = [];
    let answer = fail();

    text.local.current = ["作者刚敲的"];
    text.slot.patch<{ text: string }>({
      key: "chapter",
      merge: () => ({ text: "作者刚敲的" }),
      send: async (merged) => {
        sent.push(merged.text);
        return answer;
      },
      confirm: (held) => held,
      describe: { scope: "正文", action: "update" },
      failureMode: "keep",
    });
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    // 另一片写失败，走的是回滚——但它清不掉正文那一项（`rollBack` 只删 keep 失败
    // 以外的）。
    tree.slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "计划树", action: "create" },
    });
    await settle();

    expect(retryables).toEqual([true, true]);

    // 而且这个 true 不是嘴上说说：按下去真的又发一笔。
    answer = ok(9);
    await act(async () => {
      queue.retry();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["作者刚敲的", "作者刚敲的"]);
  });
});

/**
 * 回调里抛出去的那一档（作者 2026-09-04 裁的两条，见 `writeQueue.ts` 里 `submit`
 * 上面那段）。
 *
 * **这四条每一条都同时咬住「屏幕上说得出话」**：只断言「链没断」的守卫会把最坏的
 * 形态判成绿的——异常被吞掉、链照跑，而作者永远不知道刚才那一笔出了事。「不炸」
 * 不是「做对了」。
 */
describe("写入链 · 回调抛出去了", () => {
  it("点头之前抛：照现成的失败路径回滚，横条说得出话", async () => {
    const { queue, failures, status } = harness();
    const { slot, local, restored } = slotOf(queue, ["磁盘上那份"]);

    local.current = ["磁盘上那份", "还没落库的"];
    slot.write({
      // 服务端一个字都没说过——是 `send` 自己抛的。
      send: async () => {
        throw new Error("boom");
      },
      confirm: (held) => [...held, "不该出现"],
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    // 没点头，照 mode 走今天那条现成的路：回滚。
    expect(restored).toEqual([["磁盘上那份"]]);
    expect(local.current).toEqual(["磁盘上那份"]);
    // 顶栏真的挂上了横条，而不是只有链没断。
    expect(failures.at(-1)).toContain("刚才的改动已经还原");
    expect(failures.at(-1)).toContain("程序说：boom");
    expect(status.at(-1)).toBe("error");
  });

  it("点头之前抛的 keep 那一档：字留着，等重发", async () => {
    const { queue, failures, status } = harness();
    const { slot, local, restored } = slotOf(queue, ["磁盘上那份"]);
    const sent: string[] = [];
    let explode = true;

    local.current = ["作者刚敲的"];
    slot.patch<{ text: string }>({
      key: "chapter",
      merge: () => ({ text: "作者刚敲的" }),
      send: async (merged) => {
        sent.push(merged.text);
        if (explode) throw new Error("merge 函数炸了");
        return ok(9);
      },
      confirm: (held, merged) => [...held, merged.text],
      describe: { scope: "正文", subject: "第三章", action: "update" },
      failureMode: "keep",
    });
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });

    expect(local.current).toEqual(["作者刚敲的"]);
    expect(restored).toEqual([]);
    expect(failures.at(-1)).toContain("还没有保存——你写的字还在");
    expect(status.at(-1)).toBe("error");

    // keep 的另一半：那一项还留在合并器里，retry() 把它重发一次。
    explode = false;
    await act(async () => {
      queue.retry();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual(["作者刚敲的", "作者刚敲的"]);
  });

  it("点头之后抛：包里已经是新的了，屏幕上的字一个都不退", async () => {
    const { queue, failures, status } = harness();
    const { slot, local, restored } = slotOf(queue, ["磁盘上那份"]);

    local.current = ["磁盘上那份", "作者刚敲的"];
    slot.write({
      // PUT 回来了、服务端点了头，抛在后面那一步。
      send: async () => ok(7),
      confirm: () => {
        throw new Error("confirm 炸了");
      },
      describe: { scope: "正文", subject: "第三章", action: "update" },
    });
    await settle();

    // 磁盘上已经是新的了。回滚会让屏幕比磁盘更旧，作者会照着屏幕重敲一遍已经
    // 在包里的字——这一条断言的是 `restore` **没有**被叫过，不是「没炸」。
    expect(restored).toEqual([]);
    expect(local.current).toEqual(["磁盘上那份", "作者刚敲的"]);

    // 那句话必须是真的：已经进包里了，不是「还没存进包里」。
    expect(failures.at(-1)).toContain("已经存进包里了");
    expect(failures.at(-1)).not.toContain("还没有保存");
    expect(failures.at(-1)).toContain("程序说：confirm 炸了");
    expect(status.at(-1)).toBe("error");
  });

  it("抛过一次之后，下一笔写入照样发得出去", async () => {
    // **证据是下一笔 `send` 真的被调用**，不是「chain 不是 rejected」——那是拿
    // 实现证实现。从前这里没有 `catch`，一次抛出就让链永久 rejected，此后一个
    // 请求都发不出去，而屏幕上没有任何一处会说出这件事。
    const { queue, failures, revisions } = harness();
    const { slot } = slotOf(queue, ["磁盘上那份"]);
    const sent: string[] = [];

    slot.write({
      send: async () => {
        sent.push("抛的那一笔");
        throw new Error("boom");
      },
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();
    // 先确认作者看见了——链继续走而作者不知道，是比断链更坏的形态。
    expect(failures.at(-1)).toContain("这是程序的 bug");

    slot.write({
      send: async () => {
        sent.push("后面那一笔");
        return ok(2);
      },
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(sent).toEqual(["抛的那一笔", "后面那一笔"]);
    expect(revisions).toEqual([2]);
  });
});

describe("写入链 · 顶栏那三档", () => {
  it("goes saving then saved, and lands on error when a write fails", async () => {
    const { queue, status } = harness();
    const { slot } = slotOf(queue);

    slot.write({
      send: async () => ok(3),
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();
    expect(status).toEqual(["saving", "saved"]);

    slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();
    expect(status.at(-1)).toBe("error");
  });

  it("does not let a late saved paper over an error", async () => {
    // error 表达的是「屏幕上的东西和磁盘上的不一样」，它要一直挂着。
    const { queue, status } = harness();
    const { slot } = slotOf(queue);

    slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(status.at(-1)).toBe("error");
    expect(status).not.toContain("saved");
  });

  it("hands the revision out on success and clears the banner", async () => {
    const { queue, revisions, failures } = harness();
    const { slot } = slotOf(queue);

    slot.write({
      send: async () => ok(42),
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(revisions).toEqual([42]);
    expect(failures.at(-1)).toBeNull();
  });
});

/**
 * 已经登记、但这一片还没接上变更函数的槽。
 *
 * 这是 `wire-the-writes` 波 1 给波 2/3/4 留的位置，也是一个**测试抓不到的回归**
 * 曾经藏身的地方：这样的槽如果参与回滚，一次毫不相干的写入失败就会把作者在那一
 * 片上的改动整片打回载入时的样子——因为它的已确认值靠自己的写入推进，而它还没有
 * 写入，所以永远停在载入那一刻。
 */
describe("写入链 · 还没接上的片不参与别人的回滚", () => {
  it("leaves a reserved slot alone when someone else's write fails", async () => {
    const { queue } = harness();
    const { slot, restored } = slotOf(queue, ["磁盘上那份"]);

    const reservedRestores: string[][] = [];
    queue.register<string[]>({
      read: () => ["作者这一场改出来的样子"],
      restore: (confirmed) => reservedRestores.push([...confirmed]),
      initial: ["载入那一刻的样子"],
      live: false,
    });

    slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "资料", action: "create" },
    });
    await settle();

    // 接上了的那一片照常回滚——否则这条测试是靠「什么都没发生」通过的。
    expect(restored).toEqual([["磁盘上那份"]]);
    expect(reservedRestores).toEqual([]);
  });

  /** 没有 `write` / `patch` / `commit`——一个发不出写入的槽拿着这些方法只会误导人。 */
  it("hands back no way to write through a slot that is not wired yet", () => {
    const { queue } = harness();
    const reserved = queue.register<string[]>({
      read: () => [],
      restore: () => {},
      initial: [],
      live: false,
    });

    expect(reserved).toEqual({ reserved: true });
    expect("write" in reserved).toBe(false);
    expect("patch" in reserved).toBe(false);
    expect("commit" in reserved).toBe(false);
  });
});

describe("写入链 · 失败那句话在一处组装", () => {
  const card = { scope: "设定卡", subject: "青绫", action: "update" } as const;

  it("answers 哪一样东西 · 什么状态 · 为什么, in that order", () => {
    expect(
      failureSentence(card, { kind: "unreachable", detail: "x" }, "rollback"),
    ).toBe(
      "设定卡「青绫」的改动没能保存，刚才的改动已经还原。原因：无法连接本机服务。",
    );
  });

  it("says the words are still there when the write kept them", () => {
    expect(
      failureSentence(
        { scope: "正文", subject: "第三章", action: "update" },
        { kind: "unreachable", detail: "x" },
        "keep",
      ),
    ).toBe(
      "正文「第三章」还没有保存——你写的字还在，没有丢。原因：无法连接本机服务。",
    );
  });

  /**
   * 情形 B 的那一句。**它不许借 keep 那一句**：keep 说的是「还没存进包里」，
   * 而 B 里它已经存进去了。照 keep 那句说，作者会去重敲一遍已经在包里的字——
   * 一句说错的提示比不提示更贵。
   */
  it("says it already landed when the throw came after the service said yes", () => {
    expect(
      failureSentence(
        { scope: "正文", subject: "第三章", action: "update" },
        { kind: LOCAL_THROW_KIND, detail: "confirm 炸了" },
        "landed",
      ),
    ).toBe(
      "正文「第三章」已经存进包里了，但界面这一步出错——屏幕上的字保留着，和包里那一份是一样的。原因：这一步是程序自己出错，不是服务拒绝的——这是程序的 bug，请记下当时在做什么。程序说：confirm 炸了",
    );
  });

  /**
   * 程序自己抛的那一档有自己的 `kind`，也有自己的一条 `reasonOf` 分支。落到
   * `default` 那句「服务返回了错误」是栽赃：这一次服务什么都没说过。
   */
  it("does not blame the service for something the code threw itself", () => {
    const reason = failureSentence(
      card,
      { kind: LOCAL_THROW_KIND, detail: "boom" },
      "rollback",
    ).split("原因：")[1];

    expect(reason).not.toContain("服务返回了错误");
    expect(reason).not.toContain("服务说：");
    expect(reason).toBe(
      "这一步是程序自己出错，不是服务拒绝的——这是程序的 bug，请记下当时在做什么。程序说：boom",
    );
  });

  it("names what the action was, so a failed delete does not read like a failed edit", () => {
    expect(
      failureSentence(
        { ...card, action: "delete" },
        { kind: "not_found", detail: "x" },
        "rollback",
      ),
    ).toContain("没能从包里删掉");
  });

  it("falls back to the scope alone when the thing has no name of its own", () => {
    expect(
      failureSentence(
        { scope: "设定卡", action: "create" },
        { kind: "unreachable", detail: "x" },
        "rollback",
      ),
    ).toBe("设定卡没能建进包里，刚才的改动已经还原。原因：无法连接本机服务。");
  });

  it("translates each failure kind rather than dumping the server's English", () => {
    const reason = (kind: string, detail = "boom") =>
      failureSentence(card, { kind, detail }, "rollback").split("原因：")[1];

    expect(reason("not_found")).toContain("包里已经没有这个对象了");
    // 照 A 段补 2（CONTROL 11-12）：后端那句纯 ASCII 不上屏（~~服务拒绝了这次写入：boom~~），有中文照旧接在这一个前缀后面。
    expect(reason("invalid_request")).toBe("服务拒绝了这次写入。");
    expect(reason("invalid_package")).toBe("服务拒绝了这次写入。");
    expect(reason("invalid_request", "标题不能超过 200 个字。")).toBe("服务拒绝了这次写入：标题不能超过 200 个字。");
    expect(reason("duplicate_id")).toContain("这是程序的 bug");
    // 忙要说忙、用屏幕上的词，不缀后端那句英文（EXP-BATCH2 单 4 · L4；~~「包正被别的写入占着」~~）。
    expect(reason("write_busy")).toBe("这本书这会儿正忙着存别的东西，过一会儿再试就好，不用刷新。");
    expect(reason("http_500")).toBe("请求失败（500），请重试。");
    expect(reason("cascade_mismatch")).toBe("请求失败，请重试。");
  });

  /**
   * 人话是主句；服务端那句话有中文才跟在后面（「服务说：」一个前缀）。纯 ASCII 的（英文内部话）照 A 段补 2 不上屏（CONTROL 11-12，
   * ~~服务说：no such material~~ / ~~服务说：id already exists~~）。
   */
  it("keeps the service's own words after the plain-language reason only when they are not English", () => {
    const reason = (kind: string, detail: string) =>
      failureSentence(card, { kind, detail }, "rollback").split("原因：")[1];

    expect(reason("not_found", "no such material")).toBe(
      "包里已经没有这个对象了，可能在别处被删过。建议重新载入。",
    );
    expect(reason("duplicate_id", "id already exists")).toBe(
      "这个 id 在包里已经存在——这是程序的 bug，请记下当时在做什么。",
    );
    expect(reason("not_found", "设定卡「青岚」不在书里。")).toBe(
      "包里已经没有这个对象了，可能在别处被删过。建议重新载入。服务说：设定卡「青岚」不在书里。",
    );
    expect(reason("duplicate_id", "设定卡 id 重复。")).toBe(
      "这个 id 在包里已经存在——这是程序的 bug，请记下当时在做什么。服务说：设定卡 id 重复。",
    );
    // 没有 detail 的时候不要留一个空的「服务说：」挂在句尾。
    expect(reason("not_found", "")).toBe(
      "包里已经没有这个对象了，可能在别处被删过。建议重新载入。",
    );
  });

  /**
   * **`unreachable` 是唯一不缀 detail 的一档。** 它的 detail 是网络栈的字符串，
   * 说的是浏览器里发生了什么，不是包里发生了什么。
   */
  it("never puts the network stack's own error in front of the author", () => {
    const sentence = failureSentence(
      card,
      { kind: "unreachable", detail: "connect ECONNREFUSED 127.0.0.1:8000" },
      "rollback",
    );
    expect(sentence).toContain("无法连接本机服务");
    expect(sentence).not.toContain("ECONNREFUSED");
  });
});

// ---------------------------------------------------------------------------
// 规格第 7 节点名的两条能证伪的测试
// ---------------------------------------------------------------------------

describe("写入链 · 两条证伪测试", () => {
  /**
   * **证伪一：把 epoch 检查删掉，这条必须变红。**
   *
   * 回滚之后，排在失败那笔后面的写入是对着一份**刚被扔掉的状态**算出来的。
   * 照发不误的话，服务端会收到一笔基于幻影状态的写入，而且它多半会成功——
   * 于是磁盘上留下一个作者从没同意过的中间态。
   */
  it("drops what was queued behind a failure instead of sending it", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["磁盘上那份"]);
    const sent: string[] = [];

    slot.write({
      send: async () => {
        sent.push("第一笔");
        return fail();
      },
      confirm: (held) => held,
      describe: { scope: "设定卡", action: "create" },
    });
    slot.write({
      send: async () => {
        sent.push("第二笔");
        return ok();
      },
      confirm: (held) => [...held, "不该出现"],
      describe: { scope: "设定卡", action: "create" },
    });
    await settle();

    expect(sent).toEqual(["第一笔"]);
  });

  /**
   * **证伪二：把「confirm 只在成功后跑」改成无条件跑，这条必须变红。**
   *
   * 已确认值是「包里最后确认的样子」，回滚要回到它。失败也推进它，等于让
   * 「已确认」跑到磁盘前面去——之后每一次回滚都会回到一个磁盘上从来没有过的
   * 值，而且**回滚本身看起来还是好的**，这才是它难查的地方。
   */
  it("leaves the confirmed value where it was when the service said no", async () => {
    const { queue } = harness();
    const { slot, local, restored } = slotOf(queue, ["磁盘上那份"]);
    const failing = (mark: string) => {
      local.current = ["磁盘上那份", mark];
      slot.write({
        send: async () => fail(),
        confirm: (held) => [...held, mark],
        describe: { scope: "设定卡", action: "create" },
      });
    };

    failing("没存住的那份");
    await settle();

    // **要失败两次才问得出来。** 第一次回滚发生在 confirm 之前，所以就算
    // confirm 跑了，第一次的落点也还是对的——只验一次的话，这条测试看不到自己
    // 要守的那个东西。已确认值被推歪了没有，要由**下一次**回滚的落点来招供。
    failing("又一次没存住");
    await settle();

    expect(restored).toEqual([["磁盘上那份"], ["磁盘上那份"]]);
    expect(local.current).toEqual(["磁盘上那份"]);
  });
});

/**
 * 包被整个换掉之后：`resetConfirmed()`。
 *
 * 来源是全局历史版本的「还原」——它替换的是 `work.sqlite3` 本身。还原之后链手里
 * 的已确认状态属于**还原前的世界**，而回滚是「把本地状态放回已确认值」，于是下一
 * 次写入失败会把还原前的内容写回去，静默覆盖作者刚还原的东西。
 *
 * 那张单说的是「缺任何一件不变量就不成立」，所以这里**四件各一条**，而不是一条把
 * 四件都盖住的大测试：一条大的只要有一件还在就还是绿的，那样「四件缺一不可」这句
 * 话就没有任何一条测试真的守着。下面每一条都逐个打掉验过：去掉它守的那一件必须
 * 红，去掉另外三件里的任意一件仍然绿。
 */
describe("写入链 · 包被整个换掉", () => {
  /** 还原前发出去、还原后才回来的那一笔。 */
  function inFlight(slot: ReturnType<typeof slotOf>["slot"]) {
    let release = () => {};
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    slot.write({
      send: async () => {
        await answered;
        return ok(2);
      },
      // 这一笔是对着**还原前那个包**算出来的：它往已确认值里塞的是旧世界的东西。
      confirm: (held) => [...held, "还原前的成果"],
      describe: { scope: "时间轴", action: "create" },
    });
    return release;
  }

  it("epoch +1：还原之后才回来的那一笔不再推进已确认值", async () => {
    const { queue } = harness();
    const { slot, local, restored } = slotOf(queue, ["还原前"]);
    const release = inFlight(slot);
    await settle();

    act(() => {
      queue.resetConfirmed();
      slot.commit(["还原后"]);
    });
    local.current = ["还原后"];

    release();
    await settle();

    // 让一次写入失败，看回滚放回来的是哪个世界的那一份。
    local.current = ["还原后", "还原之后改的"];
    slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "时间轴", action: "update" },
    });
    await settle();

    expect(restored).toEqual([["还原后"]]);
    expect(local.current).toEqual(["还原后"]);
  });

  it("清合并器：还原前压在防抖里的补丁不会再发出去", async () => {
    const { queue } = harness();
    const { slot } = slotOf(queue, ["还原前"]);
    const sent: string[] = [];

    slot.patch<{ text: string }>({
      key: "t1",
      merge: () => ({ text: "还原前的字" }),
      send: async (merged) => {
        sent.push(merged.text);
        return ok(2);
      },
      confirm: (held) => held,
      describe: { scope: "时间轴", subject: "腊月初七", action: "update" },
    });

    act(() => {
      queue.resetConfirmed();
      slot.commit(["还原后"]);
    });

    // flush 就是「把等着的全发出去」。合并器真清了，它手上就没有东西可发——留着
    // 的话，还原前那句话会被写进**新包的磁盘**。
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(sent).toEqual([]);
  });

  it("清 keepFailed：还原前那次 keep 失败不再让这一槽躲开回滚", async () => {
    const { queue } = harness();
    const text = slotOf(queue, ["还原前"]);
    const other = slotOf(queue, ["别的一片"]);

    // 还原之前，正文那一片挂着一次 keep 失败——它从此不参与别人触发的回滚
    // （规格 5.2 第 2 条）。那次失败属于旧世界。
    text.local.current = ["还原前", "作者刚敲的"];
    text.slot.patch<{ text: string }>({
      key: "c3",
      merge: () => ({ text: "作者刚敲的" }),
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "正文", action: "update" },
      failureMode: "keep",
    });
    await act(async () => {
      queue.flush();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(text.restored).toEqual([]);

    act(() => {
      queue.resetConfirmed();
      text.slot.commit(["还原后"]);
      other.slot.commit(["别的一片"]);
    });
    text.local.current = ["还原后"];

    // 还原之后作者又改了正文那一片，然后一次不相干的写入失败。
    text.local.current = ["还原后", "还原之后改的"];
    other.local.current = ["别的一片", "新的"];
    other.slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "计划树", action: "create" },
    });
    await settle();

    // 旧世界那次 keep 没清掉的话，这一槽会继续躲开回滚，和磁盘越走越远。
    expect(text.restored).toEqual([["还原后"]]);
    expect(text.local.current).toEqual(["还原后"]);
  });

  it("收起失败的痕迹：还原之后不再挂着一句讲旧包的话", async () => {
    const { queue, failures, status } = harness();
    const { slot } = slotOf(queue, ["还原前"]);

    slot.write({
      send: async () => fail(),
      confirm: (held) => held,
      describe: { scope: "时间轴", subject: "腊月初七", action: "delete" },
    });
    await settle();
    expect(failures.at(-1)).toContain("腊月初七");
    expect(status.at(-1)).toBe("error");

    act(() => {
      queue.resetConfirmed();
      slot.commit(["还原后"]);
    });

    // 新包是刚从磁盘读出来的，屏幕上每一个字都在包里——横条与顶栏都不该再说
    // 「未保存」，那句话讲的是一个已经不存在的包。
    expect(failures.at(-1)).toBeNull();
    expect(status.at(-1)).toBe("idle");
  });

  it("一个请求都不发", async () => {
    const { queue, revisions } = harness();
    const { slot } = slotOf(queue, ["还原前"]);
    const sent: string[] = [];

    slot.patch<{ text: string }>({
      key: "t1",
      merge: () => ({ text: "还原前的字" }),
      send: async (merged) => {
        sent.push(merged.text);
        return ok(2);
      },
      confirm: (held) => held,
      describe: { scope: "时间轴", action: "update" },
    });

    act(() => queue.resetConfirmed());
    await settle();

    expect(sent).toEqual([]);
    expect(revisions).toEqual([]);
  });
});
