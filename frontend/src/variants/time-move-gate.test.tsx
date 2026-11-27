import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session, type WriteRefusal } from "../session";
import type { Work } from "../types";
import { TimeMoveHost, useTimeMoveAsk, useTimeMoveGate, type TimeMoveAskFn, type TimeMoveGate } from "./TimeMoveHost";

/**
 * 挪时间点会让卡的在场区间颠倒（EXP-BATCH3 单 10 · T6，单子 order-fe-structure-ops 第一条；合同 `contracts/structure-ops.json` 的 `timeMove`）。
 *
 * 真会话 + 真的那道门（`TimeMoveHost`），网络换桩：`GET …/location-impact` 回哪几张会颠倒，`PUT …/location` 记下体、照给的回话答。问的是：
 * - 会颠倒：弹框点名那张卡、说清确认以后对调成什么样（合同那一句）；取消一笔不发、时间轴原样；确认带 `confirmInverted` 去挪，那张卡起止对调；
 * - 不会颠倒：不弹框，直接挪，体里不带 `confirmInverted`；
 * - 替 AI 按的那只手：不弹框、不挪，回 `needs_author`；
 * - `PUT` 回 409（问完到挪之间别处改了）：照 409 点名的那几张再弹同一个框，确认了带上它们再发一次；取消就回滚，不挂失败横条。
 *
 * 书：「青绫纸」（k3）在场区间从「入司夜」（t1）到「名册被点」（t2）。把 t1 挪到 t2 后面（`sf2` 第 2 格）它就颠倒了。
 */

const SEED: Work = {
  ...work,
  concepts: work.concepts.map((card) => (card.id === "k3" ? { ...card, existsFrom: "t1", existsUntil: "t2" } : card)),
};
const K3 = { kind: "concept", id: "k3", title: "青绫纸" } as const;
const MOVE = { id: "t1", parentId: "sf2", position: 2 };

type Sent = { url: string; method: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const INVERTS_409 = {
  error: "card_existence_inverts",
  detail: "挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：「青绫纸」。要挪先确认；确认后「青绫纸」的在场区间改成从「名册被点」到「入司夜」。",
  cards: [K3],
};

function stub(options: { impact: readonly unknown[]; puts?: (() => Response)[] }): Sent[] {
  const sent: Sent[] = [];
  let revision = 1;
  const puts = [...(options.puts ?? [])];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined || init.body === null ? null : (JSON.parse(String(init.body)) as Record<string, unknown>);
      sent.push({ url, method, body });
      if (method === "GET" && url.includes("/location-impact")) return json(200, { invertedCards: options.impact });
      if (method === "PUT" && url.endsWith("/time-nodes/t1/location")) {
        const next = puts.shift();
        if (next !== undefined) return next();
      }
      revision += 1;
      return json(200, { revision });
    }),
  );
  return sent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

function open(): { session: () => Session; gate: () => TimeMoveGate; askOnly: () => TimeMoveAskFn } {
  let session: Session | null = null;
  let gate: TimeMoveGate | null = null;
  let askOnly: TimeMoveAskFn | null = null;
  function Probe() {
    session = useSession();
    gate = useTimeMoveGate();
    askOnly = useTimeMoveAsk();
    return null;
  }
  render(
    <SessionProvider work={SEED}>
      <TimeMoveHost>
        <Probe />
      </TimeMoveHost>
    </SessionProvider>,
  );
  return {
    session: () => {
      if (session === null) throw new Error("session missing");
      return session;
    },
    gate: () => {
      if (gate === null) throw new Error("gate missing");
      return gate;
    },
    askOnly: () => {
      if (askOnly === null) throw new Error("askOnly missing");
      return askOnly;
    },
  };
}

const puts = (sent: Sent[]) => sent.filter((one) => one.method === "PUT" && one.url.endsWith("/time-nodes/t1/location"));
const sf2Order = (session: () => Session) =>
  session()
    .planWork.timeNodes.filter((node) => node.parentId === "sf2")
    .sort((a, b) => a.position - b.position)
    .map((node) => node.id);
const k3 = (session: () => Session) => session().planWork.concepts.find((card) => card.id === "k3");
const dialog = () => screen.queryByRole("dialog", { name: "挪时间点确认" });

/** 起一次挪（不等它）：框要等作者回话，`await` 下去就挂住了。 */
function start(
  gate: () => TimeMoveGate,
  by: "author" | "ai" = "author",
  also?: Parameters<TimeMoveGate>[2],
): Promise<boolean | WriteRefusal> {
  let running: Promise<boolean | WriteRefusal> = Promise.resolve(false);
  act(() => {
    running = gate()(MOVE, by, also);
  });
  return running;
}

describe("挪时间点：会颠倒的先问作者（作者在拖、在卡上按应用）", () => {
  it("会颠倒：问的是这一份先后；框上点名那张卡、说清确认以后对调成什么样；取消一笔 PUT 都不发、时间轴和那张卡原样", async () => {
    const sent = stub({ impact: [K3] });
    const { session, gate } = open();
    const running = start(gate);
    await waitFor(() => expect(dialog()).not.toBeNull());
    // 问的就是挪的那一份：目标那一层 + 那一层挪完以后的完整先后（同 `PUT …/location` 那两格）。
    const asked = new URL(sent.find((one) => one.url.includes("/location-impact"))?.url ?? "", "http://x");
    expect(asked.pathname).toBe("/api/time-nodes/t1/location-impact");
    expect(asked.searchParams.get("parentId")).toBe("sf2");
    expect(asked.searchParams.getAll("orderedSiblingIds")).toEqual(["t2", "t1", "sf3"]);
    const box = dialog() as HTMLElement;
    expect(box.textContent).toContain("挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：「青绫纸」。");
    expect(box.textContent).toContain("确认后「青绫纸」的在场区间改成从「名册被点」到「入司夜」。");

    fireEvent.click(within(box).getByRole("button", { name: "取消" }));
    expect(await running).toBe(false);
    expect(dialog()).toBeNull();
    expect(puts(sent)).toEqual([]);
    expect(sf2Order(session)).toEqual(["t1", "t2", "sf3"]);
    expect(k3(session)).toMatchObject({ existsFrom: "t1", existsUntil: "t2" });
  });

  it("会颠倒、作者点「仍然挪」：PUT 带 confirmInverted（那几张卡的 id），时间轴挪了，那张卡起止对调（同后端，作者 11-05 定 ③）", async () => {
    const sent = stub({ impact: [K3] });
    const { session, gate } = open();
    const running = start(gate);
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "仍然挪" }));
    expect(await running).toBe(true);
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    expect(puts(sent)[0].body).toEqual({ parentId: "sf2", orderedSiblingIds: ["t2", "t1", "sf3"], confirmInverted: ["k3"] });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(sf2Order(session)).toEqual(["t2", "t1", "sf3"]);
    expect(k3(session)).toMatchObject({ existsFrom: "t2", existsUntil: "t1" });
  });

  it("不会颠倒：不弹框，直接挪，体里不带 confirmInverted", async () => {
    const sent = stub({ impact: [] });
    const { session, gate } = open();
    expect(await start(gate)).toBe(true);
    expect(dialog()).toBeNull();
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    expect(puts(sent)[0].body).toEqual({ parentId: "sf2", orderedSiblingIds: ["t2", "t1", "sf3"] });
    expect(sf2Order(session)).toEqual(["t2", "t1", "sf3"]);
    expect(k3(session)).toMatchObject({ existsFrom: "t1", existsUntil: "t2" });
  });

  it("PUT 回 409（问完到挪之间别处改了）：照 409 点名的那几张再弹同一个框；确认就带上它们再发一次，挪成、那张卡对调、不挂失败横条", async () => {
    const sent = stub({ impact: [], puts: [() => json(409, INVERTS_409)] });
    const { session, gate } = open();
    expect(await start(gate)).toBe(true);
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect((dialog() as HTMLElement).textContent).toContain("（在场区间颠倒）：「青绫纸」。");
    expect(puts(sent)[0].body).not.toHaveProperty("confirmInverted");
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "仍然挪" }));
    await waitFor(() => expect(puts(sent)).toHaveLength(2));
    expect(puts(sent)[1].body).toMatchObject({ confirmInverted: ["k3"] });
    await waitFor(() => expect(session().saveStatus).toBe("saved"));
    expect(session().writeError).toBeNull();
    expect(sf2Order(session)).toEqual(["t2", "t1", "sf3"]);
    expect(k3(session)).toMatchObject({ existsFrom: "t2", existsUntil: "t1" });
  });

  it("PUT 回 409、再问时作者取消：时间轴回原样、那张卡不动、不挂失败横条（书本来就没动）", async () => {
    const sent = stub({ impact: [], puts: [() => json(409, INVERTS_409)] });
    const { session, gate } = open();
    expect(await start(gate)).toBe(true);
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(sf2Order(session)).toEqual(["t1", "t2", "sf3"]));
    expect(puts(sent)).toHaveLength(1);
    expect(session().writeError).toBeNull();
    expect(session().saveStatus).not.toBe("error");
    expect(k3(session)).toMatchObject({ existsFrom: "t1", existsUntil: "t2" });
  });
});

describe("挪时间点：替 AI 按的那只手不替作者确认（合同 timeMove.aiHand）", () => {
  it("会颠倒：不弹框、一笔 PUT 都不发，回带 needs_author 的拒绝（卡上那一句点名那张卡）", async () => {
    const sent = stub({ impact: [K3] });
    const { session, gate } = open();
    const end = await start(gate, "ai");
    expect(end).toEqual({ why: "挪了以后「青绫纸」的在场区间会颠倒，要作者自己确认", wait: false, code: "needs_author" });
    expect(dialog()).toBeNull();
    expect(puts(sent)).toEqual([]);
    expect(sf2Order(session)).toEqual(["t1", "t2", "sf3"]);
  });

  it("不会颠倒：照挪（不问作者的只是会颠倒的那一种）", async () => {
    const sent = stub({ impact: [] });
    const { gate } = open();
    expect(await start(gate, "ai")).toBe(true);
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    expect(puts(sent)[0].body).not.toHaveProperty("confirmInverted");
  });

  it("PUT 回 409（问完到挪之间别处改了）：不弹框、不再发，回滚、不挂失败横条", async () => {
    const sent = stub({ impact: [], puts: [() => json(409, INVERTS_409)] });
    const { session, gate } = open();
    expect(await start(gate, "ai")).toBe(true);
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    await waitFor(() => expect(sf2Order(session)).toEqual(["t1", "t2", "sf3"]));
    expect(dialog()).toBeNull();
    expect(session().writeError).toBeNull();
  });
});

describe("撤回一次确认过的挪（CONTROL 11-05 FSTRUCT-Q1；采纳记录的 swapped，合同 timeMove.application）", () => {
  const K2 = { kind: "concept", id: "k2", title: "巡夜司" } as const;

  it("问出来会颠倒的正好是记下的那几张：不弹框，照它带 confirmInverted 去挪，那张卡对调回去", async () => {
    const sent = stub({ impact: [K3] });
    const { session, gate } = open();
    expect(await start(gate, "author", { swapped: [{ kind: "concept", id: "k3" }] })).toBe(true);
    expect(dialog()).toBeNull();
    await waitFor(() => expect(puts(sent)).toHaveLength(1));
    expect(puts(sent)[0].body).toMatchObject({ confirmInverted: ["k3"] });
    await waitFor(() => expect(k3(session)).toMatchObject({ existsFrom: "t2", existsUntil: "t1" }));
  });

  it("多了一张（撤回之前作者又改过别的卡）：照常弹框，点名的是问出来的那几张", async () => {
    const sent = stub({ impact: [K3, K2] });
    const { gate } = open();
    const running = start(gate, "author", { swapped: [{ kind: "concept", id: "k3" }] });
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect((dialog() as HTMLElement).textContent).toContain("（在场区间颠倒）：「青绫纸」、「巡夜司」。");
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "取消" }));
    expect(await running).toBe(false);
    expect(puts(sent)).toEqual([]);
  });

  it("少了一张、或者老记录没有 swapped：照常弹框", async () => {
    stub({ impact: [K3] });
    const { gate } = open();
    let running = start(gate, "author", { swapped: [{ kind: "concept", id: "k3" }, { kind: "relation", id: "rel1" }] });
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "取消" }));
    expect(await running).toBe(false);
    running = start(gate, "author", {});
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "取消" }));
    expect(await running).toBe(false);
  });

  it("采纳那一下：挪成以后交回当场对调了哪几张（记进采纳记录用）；一张都没对调交回 []", async () => {
    stub({ impact: [K3] });
    const { gate } = open();
    const swapped: unknown[] = [];
    const running = start(gate, "author", { onSwapped: (cards) => swapped.push(cards) });
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "仍然挪" }));
    expect(await running).toBe(true);
    await waitFor(() => expect(swapped).toEqual([[{ kind: "concept", id: "k3" }]]));
  });
});

describe("只问不写（useTimeMoveAsk，第 5 批 order-adopt-b5，CONTROL 11-27 定 ②）", () => {
  function startAsk(askOnly: () => TimeMoveAskFn): Promise<{ confirmInverted?: string[] } | null> {
    let running: Promise<{ confirmInverted?: string[] } | null> = Promise.resolve(null);
    act(() => {
      running = askOnly()(MOVE);
    });
    return running;
  }

  it("会颠倒：弹框点名那几张，点「仍然挪」交回 confirmInverted，不发 PUT、不动本地时间轴", async () => {
    const sent = stub({ impact: [K3] });
    const { session, askOnly } = open();
    const running = startAsk(askOnly);
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "仍然挪" }));
    expect(await running).toEqual({ confirmInverted: ["k3"] });
    expect(puts(sent)).toEqual([]);
    expect(sf2Order(session)).toEqual(["t1", "t2", "sf3"]);
    expect(k3(session)).toMatchObject({ existsFrom: "t1", existsUntil: "t2" });
  });

  it("会颠倒、作者点取消：交回 null，不发 PUT、不动本地时间轴", async () => {
    const sent = stub({ impact: [K3] });
    const { session, askOnly } = open();
    const running = startAsk(askOnly);
    await waitFor(() => expect(dialog()).not.toBeNull());
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "取消" }));
    expect(await running).toBeNull();
    expect(puts(sent)).toEqual([]);
    expect(sf2Order(session)).toEqual(["t1", "t2", "sf3"]);
  });

  it("不会颠倒：不弹框，交回空对象，不发 PUT", async () => {
    const sent = stub({ impact: [] });
    const { askOnly } = open();
    expect(await startAsk(askOnly)).toEqual({});
    expect(dialog()).toBeNull();
    expect(puts(sent)).toEqual([]);
  });

  it("撤回时带 swapped：会颠倒的恰好是当初对调的那几张不弹框、直接交回 confirmInverted；多了一张照常弹框（CONTROL 11-05 FSTRUCT-Q1）", async () => {
    const K2 = { kind: "concept", id: "k2", title: "巡夜司" } as const;
    stub({ impact: [K3] });
    const { askOnly } = open();
    let exact: Promise<{ confirmInverted?: string[] } | null> = Promise.resolve(null);
    act(() => {
      exact = askOnly()(MOVE, [{ kind: "concept", id: "k3" }]);
    });
    expect(await exact).toEqual({ confirmInverted: ["k3"] });
    expect(dialog()).toBeNull();

    stub({ impact: [K2, K3] });
    let extra: Promise<{ confirmInverted?: string[] } | null> = Promise.resolve(null);
    act(() => {
      extra = askOnly()(MOVE, [{ kind: "concept", id: "k3" }]);
    });
    await waitFor(() => expect(dialog()).not.toBeNull());
    expect((dialog() as HTMLElement).textContent).toContain("「巡夜司」、「青绫纸」");
    fireEvent.click(within(dialog() as HTMLElement).getByRole("button", { name: "仍然挪" }));
    expect(await extra).toEqual({ confirmInverted: ["k2", "k3"] });
  });
});
