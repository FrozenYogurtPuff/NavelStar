import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { BeatNow, ChapterNow, UndoApply, UndoWork, WorkText } from "../changeList";
import type { RemoteAdoptEnd, RemoteBatchUndoEnd, RemoteRun, RemoteUndoEnd } from "../session";
import type { LiveDeckHandle } from "./cardDecisions";
import {
  batchUndoConfirm,
  ChangeListPanel,
  forgetBatchMemberships,
  type ApplyEcho,
  type ChangeListPanelProps,
  type RemoteHands,
} from "./ChangeListPanel";

/*
 * 卡上「应用」「撤回」名单里的那几类走后端那一趟（采纳搬到后端第 1 批，`ChangeListPanel` 的 `adoptRemotely`、`undo` 里那一支、`adoptTogether`）：
 * 先问作者（删章影响框挪到调后端之前）→ 会话那一层落定、冻结、调后端、接书（这里是假的那几只手，记下每一次怎么调的）→ 重读清单。前端那条老路
 * （`applyToWork`、`PATCH …/status`、打点 `POST /history`）一样都不走；名单外的类照旧走老路。会话那一层的落定、冻结、接书在 `session.landRemote.test.tsx`。
 */

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Sent = { url: string; method: string; body: unknown };

const SET: ChangeSetView = { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-11-02T00:00:00Z", status: "pending" };

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: overrides.id ?? "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "chapter.remove",
    target: { chapterId: "c2" },
    payload: { chapterId: "c2" },
    rationale: "",
    base: { title: "渡口", volumeId: "v1" },
    variantGroup: overrides.id ?? "i1",
    variantIndex: 0,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 清单那几条读、写的后端：条目是服务端的事实，后端（假的那几只手、老路的 PATCH）改了它，重读回来看得见。 */
function backend(
  items: ChangeItemView[],
  tombstones: Record<string, unknown> = {},
  /** 给了：`PATCH …/status` 回 409 `not_pending`，那一条照它记成这个结论（作者按下去之前 AI 已经拍了板）。 */
  decidedFirst?: ChangeItemView["status"],
  /** 按条目 id：`GET …/undo-check` 回的那一批（BATCHDELETE 第 3 步）。没给的照旧落到最后那一支（形状不对，读成不在哪一批）。给函数：每问一次现算。 */
  batches:
    | Record<string, { batchId: string | null; batchSize: number }>
    | ((itemId: string) => { batchId: string | null; batchSize: number } | undefined) = {},
): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      sent.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/change-sets?")) return json([SET]);
      if (url.endsWith("/items")) return json(items);
      if (url.includes("/tombstones/")) {
        const found = Object.entries(tombstones).find(([key]) => url.endsWith(`/tombstones/${key}`));
        return found === undefined ? json({ error: "not_found", detail: "没有" }, 404) : json(found[1]);
      }
      if (method === "PATCH" && url.endsWith("/status") && decidedFirst !== undefined) {
        const target = items.find((one) => url.includes(`/change-items/${one.id}/`));
        if (target !== undefined) target.status = decidedFirst;
        return json({ error: "not_pending", detail: "已经有结论了（已采纳）" }, 409);
      }
      if (method === "PATCH" && url.endsWith("/status")) {
        const target = items.find((one) => url.includes(`/change-items/${one.id}/`));
        const body = JSON.parse(String(init?.body ?? "{}")) as { status: ChangeItemView["status"] };
        if (target !== undefined) target.status = body.status;
        return json(target);
      }
      if (url.endsWith("/history")) return json({ id: "h1", createdAt: "", label: "应用变更前", packageTitle: "", source: "before-apply" });
      const checked = /\/change-items\/([^/]+)\/undo-check$/.exec(url);
      const answer = checked === null ? undefined : typeof batches === "function" ? batches(checked[1]) : batches[checked[1]];
      if (method === "GET" && answer !== undefined) {
        return json({ canUndo: true, code: null, why: null, reasons: [], plain: null, ...answer });
      }
      return json({ revision: 1 });
    }),
  );
  return sent;
}

const CHAPTERS: Record<string, string> = { c1: "雨夜", c2: "渡口", c3: "回城" };
const BEATS: Record<string, string> = { b1: "c1", b9: "c1" };

function work(): WorkText {
  return {
    chapters: { c1: "雨下了一夜。", c2: "船到渡口。", c3: "进城。" },
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: (id) => (id in CHAPTERS ? ({ id, title: CHAPTERS[id], label: `第1章 ${CHAPTERS[id]}`, volumeId: "v1" } as ChapterNow) : undefined),
    beat: (id) => (id === "b1" ? ({ id, chapterId: BEATS[id], title: "等信" } as BeatNow) : undefined),
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

const UNDO_WORK: UndoWork = {
  chapterTexts: { c1: "雨下了一夜。" },
  chapters: [
    {
      id: "c1",
      title: "雨夜",
      volumeId: "v1",
      position: 0,
      timePointId: null,
      outline: "",
      beats: [{ id: "b1", position: 0, title: "等信", range: null, color: "", tailFollowing: false }],
    },
  ],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  volumes: [{ id: "v1", position: 0, title: "第一卷", outline: "" }],
  materials: [],
  writingRules: [],
};

type Calls = {
  gate: UndoApply[];
  /** 开跑之前一次问完的那几次（`gateMany`，BATCHDELETE 第 0 步）：问了哪几条、另外几条。 */
  gateMany: { asked: UndoApply[]; others: number }[];
  adopt: { itemId: string; seen: unknown; chapters: readonly string[]; batch: readonly string[] | null; batchId: string | null }[];
  opened: number;
  closed: number;
  undo: { itemId: string; chapters: readonly string[] }[];
  applied: UndoApply[];
  order: string[];
};

/**
 * 假的那几只手：`adopt` 照后端那样把那一条记成已采纳（清单重读回来看得见），交回 `answer` 给的那一种；`undo` 同理记回待处理。
 */
function hands(
  items: ChangeItemView[],
  options: {
    gate?: boolean;
    gateMany?: boolean;
    answer?: (itemId: string) => RemoteAdoptEnd | Promise<RemoteAdoptEnd>;
    undo?: (itemId: string) => RemoteUndoEnd;
    /** 「撤回这一批」回什么；回包里撤回了的那几条照后端那样记回待处理。没给：没回话。 */
    undoBatch?: (batchId: string) => RemoteBatchUndoEnd;
  } = {},
): { remote: RemoteHands; calls: Calls } {
  const calls: Calls = { gate: [], gateMany: [], adopt: [], opened: 0, closed: 0, undo: [], applied: [], order: [] };
  const adopted = (itemId: string): RemoteAdoptEnd => ({
    sent: true,
    response: { results: [{ itemId, outcome: "adopted", code: null, why: null, item: null }], stoppedAt: null, revision: 2, historyVersionId: "h1" },
  });
  const remote: RemoteHands = {
    open: (batchId = null) => {
      calls.opened += 1;
      calls.order.push("open");
      return { since: { text: {}, outline: {} }, frozen: new Set(), adopted: 0, lost: false, batchId } satisfies RemoteRun;
    },
    adopt: async (run, itemId, seen, chapters, batch) => {
      calls.adopt.push({ itemId, seen, chapters, batch, batchId: run.batchId });
      calls.order.push(`adopt:${itemId}`);
      const end = await (options.answer ?? adopted)(itemId);
      if (end.sent && end.response.results.some((one) => one.outcome === "adopted")) {
        run.adopted += 1;
        const target = items.find((one) => one.id === itemId);
        if (target !== undefined) target.status = "adopted";
      }
      return end;
    },
    close: async () => {
      calls.closed += 1;
      calls.order.push("close");
      return true;
    },
    undo: async (itemId, chapters) => {
      calls.undo.push({ itemId, chapters });
      const end: RemoteUndoEnd = options.undo?.(itemId) ?? {
        sent: true,
        response: { outcome: "reverted", code: null, why: null, item: null, revision: 3, historyVersionId: "h2" },
      };
      if (end.sent && end.response.outcome === "reverted") {
        const target = items.find((one) => one.id === itemId);
        if (target !== undefined) target.status = "pending";
      }
      return end;
    },
    undoBatch: async (batchId) => {
      calls.order.push(`undoBatch:${batchId}`);
      const end: RemoteBatchUndoEnd = options.undoBatch?.(batchId) ?? { sent: false, failure: "这一组用例不撤批" };
      if (end.sent) {
        for (const itemId of end.response.undone) {
          const target = items.find((one) => one.id === itemId);
          if (target !== undefined) target.status = "pending";
        }
      }
      return end;
    },
    gate: async (apply) => {
      calls.gate.push(apply);
      calls.order.push(`gate:${apply.to}`);
      return options.gate ?? true;
    },
    gateMany: async (asked, others) => {
      calls.gateMany.push({ asked: [...asked], others });
      calls.order.push(`gateMany:${asked.map((one) => one.to).join("+")}`);
      return options.gateMany ?? true;
    },
  };
  return { remote, calls };
}

function mount(onlyItemId: string, remote: RemoteHands, calls: Calls, extra: Partial<ChangeListPanelProps> = {}) {
  render(
    <ChangeListPanel
      threadId="t1"
      onlyItemId={onlyItemId}
      work={work()}
      undoWork={UNDO_WORK}
      timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
      applyToWork={async (apply: UndoApply, _echo: ApplyEcho) => {
        calls.applied.push(apply);
        calls.order.push(`old:${apply.to}`);
        return true;
      }}
      settleWork={() => Promise.resolve(true)}
      remote={remote}
      saveStatus="idle"
      preview={{ itemId: null, toggle: () => undefined, clear: () => undefined }}
      activity={0}
      {...extra}
    />,
  );
}

const oldPath = (sent: Sent[]) =>
  sent.filter((one) => (one.method === "PATCH" && one.url.endsWith("/status")) || one.url.endsWith("/history") || one.url.endsWith("/restore-removed") || one.url.endsWith("/revert"));

describe("卡上「应用」名单里的类：走后端那一趟", () => {
  it("删章：先问删章影响框，再调后端（带 seen、冻住那一章、这一趟剩下的几条）；不经 applyToWork、不发 PATCH、不打点", async () => {
    const items = [item({ id: "i1" })];
    const sent = backend(items);
    const { remote, calls } = hands(items);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("已采纳")).toBeTruthy();
    expect(calls.order).toEqual(["gate:chapterRemove", "open", "adopt:i1", "close"]);
    // 单点「应用」不带批号（不记批，BATCHDELETE 第 3 步）。
    expect(calls.adopt).toEqual([{ itemId: "i1", seen: { outcome: "ready" }, chapters: ["c2"], batch: ["i1"], batchId: null }]);
    expect(calls.applied).toEqual([]);
    expect(oldPath(sent)).toEqual([]);
  });

  it("删章：框上按取消——什么都不发（不调后端、不打点），条目照旧待处理", async () => {
    const items = [item({ id: "i1" })];
    const sent = backend(items);
    const { remote, calls } = hands(items, { gate: false });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(calls.gate).toHaveLength(1));
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(calls.adopt).toEqual([]);
    expect(calls.opened).toBe(0);
    expect(oldPath(sent)).toEqual([]);
    expect(items[0].status).toBe("pending");
    expect(screen.getByRole("button", { name: "应用" })).toBeTruthy();
  });

  it("后端说没成（判不过：找不到了）：卡上照它那一句说（书没动），条目照旧待处理", async () => {
    const items = [item({ id: "i1", kind: "beat.remove", target: { beatId: "b1" }, payload: { beatId: "b1" }, base: { chapterId: "c1", title: "等信" } })];
    backend(items);
    const { remote, calls } = hands(items, {
      answer: (itemId) => ({
        sent: true,
        response: { results: [{ itemId, outcome: "refused", code: "target_missing", why: "这个节拍已经不在了。", item: null }], stoppedAt: 0, revision: 1, historyVersionId: null },
      }),
    });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("这个节拍已经不在了，这一条没有写进作品、也没有记成已采纳。")).toBeTruthy();
    // 删节拍不弹框：卡上本来就把后果写清了。冻的是那一拍所在的那一章。
    expect(calls.adopt).toEqual([{ itemId: "i1", seen: { outcome: "ready" }, chapters: ["c1"], batch: ["i1"], batchId: null }]);
    expect(items[0].status).toBe("pending");
  });

  it.each([
    ["locked", "已锁定，解锁后才能应用。"],
    ["readonly", "只读锁定中，换到「允许修改」才能应用。"],
  ] as const)("后端回 %s：卡上照前端自己那一句说（后端那一句是写给模型的）", async (code, sentence) => {
    const items = [item({ id: "i1" })];
    backend(items);
    const { remote, calls } = hands(items, {
      answer: (itemId) => ({
        sent: true,
        response: {
          results: [{ itemId, outcome: "refused", code, why: "这一条动到的东西锁着，别再对它提议。", item: null }],
          stoppedAt: 0,
          revision: 1,
          historyVersionId: null,
        },
      }),
    });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(screen.queryByText(/别再对它提议/)).toBeNull();
  });

  it("书已经写了、记「已采纳」那一步没成（record_failed）：照实说，不接「没有写进作品」那半句", async () => {
    const items = [item({ id: "i1" })];
    backend(items);
    const { remote, calls } = hands(items, {
      answer: (itemId) => ({
        sent: true,
        response: {
          results: [{ itemId, outcome: "refused", code: "record_failed", why: "书已经改了，记「已采纳」那一步没成。", item: null }],
          stoppedAt: 0,
          revision: 2,
          historyVersionId: "h1",
        },
      }),
    });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("书已经改了，记「已采纳」那一步没成。")).toBeTruthy();
    expect(calls.closed).toBe(1);
  });

  it("有改动没存上（会话那一层没发出去）：卡上说等它存好再应用", async () => {
    const items = [item({ id: "i1" })];
    backend(items);
    const { remote, calls } = hands(items, { answer: () => ({ sent: false, refusal: { why: "刚才的改动还没存进包里", wait: true } }) });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("刚才的改动还没存进包里，等它存好再应用。")).toBeTruthy();
  });
});

describe("一起采纳：名单内外混着走（设计 5.3）", () => {
  it("名单内的走后端、整本只在轮到老路那一条之前接一次；老路那一条照旧写、记账，不再另打一个「应用变更前」的点", async () => {
    const items = [
      item({ id: "i1", position: 0 }),
      item({ id: "i2", position: 1, kind: "chapter.remove", target: { chapterId: "c3" }, payload: { chapterId: "c3" }, base: { title: "回城", volumeId: "v1" } }),
      item({
        id: "i3",
        position: 2,
        kind: "chapter.rename",
        target: { chapterId: "c1" },
        payload: { chapterId: "c1", title: "新名字" },
        base: { title: "雨夜" },
      }),
    ];
    const sent = backend(items);
    const { remote, calls } = hands(items);
    const registered = new Map<string, LiveDeckHandle>();
    mount("i3", remote, calls, {
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get("i3")?.adoptTogether ?? null).not.toBeNull());

    let ended: unknown = null;
    act(() => registered.get("i3")?.adoptTogether?.(["i1", "i2", "i3"], (end) => (ended = end)));
    // 走不完时红在这一句上、带着走到了哪（`calls.order`），不是挂满测试的时限。
    await waitFor(() => expect({ ended, order: calls.order }).toMatchObject({ ended: { written: ["i1", "i2", "i3"], stop: null } }),);
    // 两条删章带着同一趟、一次接书；轮到改章名（名单外）之前接上，它走老路。
    // 两条删章开跑之前一次问完（`gateMany`，BATCHDELETE 第 0 步；~~框照旧在每一条调后端之前问~~），之后各自不再走单个那一个框；
    // 这一趟在头一条之前开（只是记下这一刻各章动过几次，没有副作用）。
    expect(calls.order).toEqual(["gateMany:chapterRemove+chapterRemove", "open", "adopt:i1", "adopt:i2", "close", "old:chapterRename"]);
    expect(calls.gateMany).toEqual([{ asked: [{ to: "chapterRemove", id: "c2" }, { to: "chapterRemove", id: "c3" }], others: 1 }]);
    expect(calls.gate).toEqual([]);
    expect(calls.adopt.map((one) => one.batch)).toEqual([["i1", "i2", "i3"], ["i2", "i3"]]);
    // 一趟一起采纳带同一个批号（BATCHDELETE 第 3 步，「撤回这一批」认它）：前端起的 ULID，逐条每一次都带它。
    const batchIds = calls.adopt.map((one) => one.batchId);
    expect(batchIds[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(new Set(batchIds).size).toBe(1);
    // 老路那一条：写进作品、记成已采纳；「应用变更前」的点后端打过了（同一个变更集），这一头不另打。
    expect(sent.filter((one) => one.method === "PATCH" && one.url.endsWith("/change-items/i3/status"))).toHaveLength(1);
    expect(sent.filter((one) => one.url.endsWith("/history"))).toEqual([]);
  });

  it("后端、老路、后端：轮到老路那一条之前收一趟、之后再开一趟，两趟带同一个批号（BATCHDELETE 第 3 步）", async () => {
    const items = [
      item({ id: "i1", position: 0 }),
      item({ id: "i2", position: 1, kind: "chapter.rename", target: { chapterId: "c1" }, payload: { chapterId: "c1", title: "新名字" }, base: { title: "雨夜" } }),
      item({ id: "i3", position: 2, kind: "chapter.remove", target: { chapterId: "c3" }, payload: { chapterId: "c3" }, base: { title: "回城", volumeId: "v1" } }),
    ];
    backend(items);
    const { remote, calls } = hands(items);
    const registered = new Map<string, LiveDeckHandle>();
    mount("i3", remote, calls, {
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get("i3")?.adoptTogether ?? null).not.toBeNull());
    let ended: unknown = null;
    act(() => registered.get("i3")?.adoptTogether?.(["i1", "i2", "i3"], (end) => (ended = end)));
    await waitFor(() => expect({ ended, order: calls.order }).toMatchObject({ ended: { written: ["i1", "i2", "i3"], stop: null } }));
    expect(calls.order.filter((one) => one === "open" || one === "close" || one.startsWith("adopt:") || one.startsWith("old:"))).toEqual([
      "open",
      "adopt:i1",
      "close",
      "old:chapterRename",
      "open",
      "adopt:i3",
      "close",
    ]);
    const [first, second] = calls.adopt.map((one) => one.batchId);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
  });
});

/*
  BATCHDELETE 第 0 步（单子「PLAN 回复」）：一趟「一起采纳」（多选「全部应用」、✓✓、多选 ✓）里要问作者的（删章、删时间点）有两条以上时，开跑之前
  一次问完（`gateMany`，产品里是一个 `ConfirmDeleteDialog`）；点了「删除」照旧逐条采纳，问过的那几条不再走单个那一个框（`gate`）。
*/
describe("一趟里要问的有两条以上：开跑之前一次问完", () => {
  const removeChapter = (id: string, chapterId: string, position: number, title: string) =>
    item({ id, position, kind: "chapter.remove", target: { chapterId }, payload: { chapterId }, base: { title, volumeId: "v1" } });
  const removeTime = (id: string, position: number) =>
    item({
      id,
      position,
      kind: "time.point.remove",
      target: { id: "t1" },
      payload: { id: "t1" },
      base: { exists: true, title: "入司夜", description: "", parent_id: null, after_id: null },
    });
  const rename = (id: string, position: number) =>
    item({ id, position, kind: "chapter.rename", target: { chapterId: "c1" }, payload: { chapterId: "c1", title: "新名字" }, base: { title: "雨夜" } });
  const withTime = (): WorkText => ({
    ...work(),
    timePoint: (id) => (id === "t1" ? { id, kind: "point", title: "入司夜", description: "", parentId: null, afterId: null } : undefined),
  });
  async function together(items: ChangeItemView[], onlyItemId: string, remote: RemoteHands, calls: Calls) {
    const registered = new Map<string, LiveDeckHandle>();
    mount(onlyItemId, remote, calls, {
      work: withTime(),
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get(onlyItemId)?.adoptTogether ?? null).not.toBeNull());
    let ended: unknown = null;
    act(() => registered.get(onlyItemId)?.adoptTogether?.(items.map((one) => one.id), (end) => (ended = end)));
    return () => ended;
  }

  it("两条删章 + 一条删时间点 + 一条改章名：三条一次交给 gateMany（另外 1 条），单个那一个框一次都不弹；照旧逐条采纳、一趟接一次书", async () => {
    const items = [removeChapter("i1", "c2", 0, "渡口"), removeTime("i2", 1), removeChapter("i3", "c3", 2, "回城"), rename("i4", 3)];
    backend(items);
    const { remote, calls } = hands(items);
    const ended = await together(items, "i4", remote, calls);
    await waitFor(() => expect({ ended: ended(), order: calls.order }).toMatchObject({ ended: { written: ["i1", "i2", "i3", "i4"], stop: null } }));
    expect(calls.gateMany).toEqual([
      { asked: [{ to: "chapterRemove", id: "c2" }, { to: "timePointRemove", id: "t1" }, { to: "chapterRemove", id: "c3" }], others: 1 },
    ]);
    expect(calls.gate).toEqual([]);
    expect(calls.order).toEqual([
      "gateMany:chapterRemove+timePointRemove+chapterRemove",
      "open",
      "adopt:i1",
      "adopt:i2",
      "adopt:i3",
      "close",
      "old:chapterRename",
    ]);
  });

  it("框上按取消：一条都不采纳——不开这一趟、不调后端、单个那一个框也不弹；停在第 1 条「已取消」，几条都还是待处理", async () => {
    const items = [removeChapter("i1", "c2", 0, "渡口"), removeChapter("i2", "c3", 1, "回城"), rename("i3", 2)];
    const sent = backend(items);
    const { remote, calls } = hands(items, { gateMany: false });
    const ended = await together(items, "i3", remote, calls);
    await waitFor(() => expect(ended()).toEqual({ written: [], stop: { index: 0, why: "已取消" } }));
    expect(calls.gateMany).toHaveLength(1);
    expect(calls.order).toEqual(["gateMany:chapterRemove+chapterRemove"]);
    expect(calls.opened).toBe(0);
    expect(calls.applied).toEqual([]);
    expect(oldPath(sent)).toEqual([]);
    expect(items.map((one) => one.status)).toEqual(["pending", "pending", "pending"]);
  });

  it("只有一条要问：照旧单个那一个框，不走 gateMany", async () => {
    const items = [removeChapter("i1", "c2", 0, "渡口"), rename("i2", 1)];
    backend(items);
    const { remote, calls } = hands(items);
    const ended = await together(items, "i2", remote, calls);
    await waitFor(() => expect(ended()).toMatchObject({ written: ["i1", "i2"], stop: null }));
    expect(calls.gateMany).toEqual([]);
    expect(calls.order).toEqual(["open", "gate:chapterRemove", "adopt:i1", "close", "old:chapterRename"]);
  });

  it("问过的只管这一趟：这一趟停在第 1 条（后端没采纳成），再单点第 2 条「应用」照旧问单个那一个框", async () => {
    const items = [removeChapter("i1", "c2", 0, "渡口"), removeChapter("i2", "c3", 1, "回城")];
    backend(items);
    const { remote, calls } = hands(items, {
      answer: (itemId) =>
        itemId === "i1"
          ? {
              sent: true,
              response: { results: [{ itemId, outcome: "refused", code: "target_missing", why: "这一章已经不在了。", item: null }], stoppedAt: 0, revision: 1, historyVersionId: null },
            }
          : {
              sent: true,
              response: { results: [{ itemId, outcome: "adopted", code: null, why: null, item: null }], stoppedAt: null, revision: 2, historyVersionId: "h1" },
            },
    });
    const ended = await together(items, "i2", remote, calls);
    await waitFor(() => expect(ended()).toMatchObject({ written: [], stop: { index: 0 } }));
    expect(calls.gateMany).toHaveLength(1);
    expect(calls.gate).toEqual([]);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(calls.adopt.map((one) => one.itemId)).toEqual(["i1", "i2"]));
    expect(calls.gate).toEqual([{ to: "chapterRemove", id: "c3" }]);
    expect(calls.gateMany).toHaveLength(1);
  });
});

describe("撤回名单里的那一条：后端一趟做完（第七节）", () => {
  const stone = {
    id: "stone-1",
    kind: "beatRemove",
    targetId: "b9",
    createdAt: "2026-11-02T00:00:00Z",
    payload: {
      beat: { id: "b9", chapterId: "c1", position: 1, title: "敲门", rangeStart: null, rangeEnd: null, color: "", tailFollowing: false },
      siblingsAfter: ["b1"],
    },
  };
  const adoptedBeat = () =>
    item({
      id: "i1",
      kind: "beat.remove",
      status: "adopted",
      target: { beatId: "b9" },
      payload: { beatId: "b9" },
      base: { chapterId: "c1", title: "敲门" },
      application: { kind: "beatRemove", targetId: "b9", tombstoneId: "stone-1" },
    });

  it("先问「撤回这一条？」，再调后端（冻住节拍放回的那一章）；不打点、不 restore-removed、不 revert", async () => {
    const items = [adoptedBeat()];
    const sent = backend(items, { "stone-1": stone });
    const { remote, calls } = hands(items);
    const asked = vi.spyOn(window, "confirm").mockReturnValue(true);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(calls.undo).toEqual([{ itemId: "i1", chapters: ["c1"] }]));
    expect(asked).toHaveBeenCalledTimes(1);
    // 回到待处理：清单重读回来，卡上不再是「已采纳」（这份夹具里那个节拍没放回书里，卡判它找不到——这里只问走的是哪一条路）。
    await waitFor(() => expect(document.querySelector("[data-card-status]")?.getAttribute("data-card-status")).not.toBe("adopted"));
    expect(oldPath(sent)).toEqual([]);
  });

  it("确认框上按取消：不调后端", async () => {
    const items = [adoptedBeat()];
    backend(items, { "stone-1": stone });
    const { remote, calls } = hands(items);
    vi.spyOn(window, "confirm").mockReturnValue(false);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(calls.undo).toEqual([]);
  });

  it("后端说采纳之后那一处被改过了：卡上「已经修改，无法撤回」，仍是已采纳", async () => {
    const items = [adoptedBeat()];
    backend(items, { "stone-1": stone });
    const { remote, calls } = hands(items, {
      undo: () => ({
        sent: true,
        response: { outcome: "refused", code: "modified", why: "采纳之后那一处被改过了", item: null, revision: 1, historyVersionId: null },
      }),
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    expect(await screen.findByText("已经修改，无法撤回")).toBeTruthy();
    expect(items[0].status).toBe("adopted");
  });
});

/*
  be 7362b16 起改待处理条目的写一律拿按书的采纳锁、只认待处理：对已经有结论的条目 `PATCH …/status` 回 409 `not_pending`（「已经有结论了（已采纳）」），
  不再后写的赢。作者点「放弃」正好落在 AI 采纳之后就撞上这一下：卡上照那一句说、清单重读，不当成清单读不出来。
*/
describe("按下去那一刻它已经有了结论（409 not_pending）", () => {
  it("点「放弃」时 AI 已经采纳了：卡上说「已经有结论了（已采纳），这一次「放弃」没有记上」，重读之后卡是已采纳；不挂「清单没读出来」", async () => {
    const items = [item({ id: "i1", kind: "beat.remove", target: { beatId: "b1" }, payload: { beatId: "b1" }, base: { chapterId: "c1", title: "等信" } })];
    backend(items, {}, "adopted");
    const { remote, calls } = hands(items);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    expect(await screen.findByText("已经有结论了（已采纳），这一次「放弃」没有记上。")).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[data-card-status]")?.getAttribute("data-card-status")).toBe("adopted"));
    expect(screen.queryByText("清单没读出来")).toBeNull();
  });
});

/*
  AI 的 `decide_proposals`、全自动替身让后端采纳成了的那一条（会话的 `adoptedAhead`，接书之前就记进来）：接书和清单重读之间那一刻，读回来的还是待处理、
  书里已经没有它删掉的东西——不叠就判成「失败」闪一下（11-02 量过，main 上没有：那时这两路是替它按卡上「应用」，`busyItem` 挡着）。
*/
describe("后端说采纳成了、清单还没读到（adoptedAhead）", () => {
  const stone = {
    id: "stone-1",
    kind: "beatRemove",
    targetId: "b9",
    createdAt: "2026-11-02T00:00:00Z",
    payload: {
      beat: { id: "b9", chapterId: "c1", position: 1, title: "敲门", rangeStart: null, rangeEnd: null, color: "", tailFollowing: false },
      siblingsAfter: ["b1"],
    },
  };
  // 书里已经没有 b9（后端删了、书接进来了），清单那一份还没重读。
  const pendingBeat = () =>
    item({ id: "i1", kind: "beat.remove", target: { beatId: "b9" }, payload: { beatId: "b9" }, base: { chapterId: "c1", title: "敲门" } });
  const status = () => document.querySelector("[data-card-status]")?.getAttribute("data-card-status");

  function panel(remote: RemoteHands, extra: Partial<ChangeListPanelProps>) {
    return (
      <ChangeListPanel
        threadId="t1"
        onlyItemId="i1"
        work={work()}
        undoWork={UNDO_WORK}
        timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
        applyToWork={async () => true}
        settleWork={() => Promise.resolve(true)}
        remote={remote}
        saveStatus="idle"
        preview={{ itemId: null, toggle: () => undefined, clear: () => undefined }}
        activity={0}
        {...extra}
      />
    );
  }

  it("读回来还是待处理：叠上就是已采纳——不是「失败」、不说「已经修改，无法撤回」、不摆「应用」也还不摆「撤回」；重读回来带着采纳记录，照读回来的摆「撤回」", async () => {
    const items = [pendingBeat()];
    backend(items, { "stone-1": stone });
    const { remote } = hands(items);
    const view = render(panel(remote, {}));
    // 不叠：对着书判、找不到——就是那一闪。
    await waitFor(() => expect(status()).toBe("failed"));

    view.rerender(panel(remote, { adoptedAhead: new Set(["i1"]) }));
    expect(status()).toBe("adopted");
    expect(screen.getByText("已采纳")).toBeTruthy();
    expect(screen.queryByText("失败")).toBeNull();
    expect(screen.queryByText("已经修改，无法撤回")).toBeNull();
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();

    // 清单重读回来：后端那一份是已采纳、带着采纳记录和墓碑。
    items[0] = { ...items[0], status: "adopted", application: { kind: "beatRemove", targetId: "b9", tombstoneId: "stone-1" } };
    view.rerender(panel(remote, { adoptedAhead: new Set(["i1"]), activity: 1 }));
    expect(await screen.findByRole("button", { name: "撤回" })).toBeTruthy();
    expect(status()).toBe("adopted");
  });

  it("读回来已经不是待处理：照读回来的，不叠", async () => {
    const items = [{ ...pendingBeat(), status: "superseded" as const }];
    backend(items);
    const { remote } = hands(items);
    render(panel(remote, { adoptedAhead: new Set(["i1"]) }));
    await waitFor(() => expect(status()).toBe("superseded"));
  });
});

/*
  回包丢了（单 23 报告「留下的」第 2、3 条，单子 order-fe-small-leftovers 第 1、2 条）：「应用」「撤回」发出去了、后端可能已经写成了，回包没到（连不上、换网）。
  书会话那一层照样接一次（`closeRemoteRun` / `undoRemote`，见 `session.landRemote.test.tsx`）；卡这一层重读清单，照后端那一份说。~~卡上照旧挂「没应用成」、清单不重读~~：
  后端其实采纳成了，作者再按一次撞「已经有结论了」。这里假的那几只手先把后端那一条改成写成了的样子、再交回「没回话」。
*/
describe("回包丢了：卡上照后端的实情说", () => {
  const LOST = "连不上本机后端";

  it("「应用」回包丢了、后端其实采纳成了：重读清单，卡上是已采纳（没有「应用」可再按，不挂「没应用成」那一句）；书照样接了", async () => {
    const items = [item({ id: "i1", kind: "beat.remove", target: { beatId: "b1" }, payload: { beatId: "b1" }, base: { chapterId: "c1", title: "等信" } })];
    const sent = backend(items);
    const { remote, calls } = hands(items, {
      answer: (itemId) => {
        const target = items.find((one) => one.id === itemId);
        if (target !== undefined) target.status = "adopted";
        return { sent: false, failure: LOST };
      },
    });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(document.querySelector("[data-card-status]")?.getAttribute("data-card-status")).toBe("adopted"));
    expect(screen.queryByRole("button", { name: "应用" })).toBeNull();
    expect(screen.queryByText(new RegExp(LOST))).toBeNull();
    expect(calls.closed).toBe(1);
    // 重读的是此刻之后的那一趟（按下去以后又读了一次条目）。
    expect(sent.filter((one) => one.url.endsWith("/items")).length).toBeGreaterThanOrEqual(2);
    expect(oldPath(sent)).toEqual([]);
  });

  it("对照：「应用」回包丢了、后端也没采纳：照旧那一句，条目待处理、「应用」还在", async () => {
    const items = [item({ id: "i1", kind: "beat.remove", target: { beatId: "b1" }, payload: { beatId: "b1" }, base: { chapterId: "c1", title: "等信" } })];
    backend(items);
    const { remote, calls } = hands(items, { answer: () => ({ sent: false, failure: LOST }) });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText(`${LOST}，这一条没有写进作品、也没有记成已采纳。`)).toBeTruthy();
    expect(items[0].status).toBe("pending");
    expect(screen.getByRole("button", { name: "应用" })).toBeTruthy();
    expect(calls.closed).toBe(1);
  });

  const stone = {
    id: "stone-1",
    kind: "beatRemove",
    targetId: "b9",
    createdAt: "2026-11-02T00:00:00Z",
    payload: {
      beat: { id: "b9", chapterId: "c1", position: 1, title: "敲门", rangeStart: null, rangeEnd: null, color: "", tailFollowing: false },
      siblingsAfter: ["b1"],
    },
  };
  const adoptedBeat = () =>
    item({
      id: "i1",
      kind: "beat.remove",
      status: "adopted",
      target: { beatId: "b9" },
      payload: { beatId: "b9" },
      base: { chapterId: "c1", title: "敲门" },
      application: { kind: "beatRemove", targetId: "b9", tombstoneId: "stone-1" },
    });

  it("「撤回」回包丢了、后端其实撤回了：重读清单，卡上回到待处理，不挂「撤回没有写进去」", async () => {
    const items = [adoptedBeat()];
    backend(items, { "stone-1": stone });
    const { remote, calls } = hands(items, {
      undo: (itemId) => {
        const target = items.find((one) => one.id === itemId);
        if (target !== undefined) target.status = "pending";
        return { sent: false, failure: LOST };
      },
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(calls.undo).toHaveLength(1));
    await waitFor(() => expect(document.querySelector("[data-card-status]")?.getAttribute("data-card-status")).not.toBe("adopted"));
    expect(screen.queryByText(new RegExp(LOST))).toBeNull();
  });

  it("对照：「撤回」回包丢了、后端也没撤回：照旧那一句，仍是已采纳", async () => {
    const items = [adoptedBeat()];
    backend(items, { "stone-1": stone });
    const { remote, calls } = hands(items, { undo: () => ({ sent: false, failure: LOST }) });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    expect(await screen.findByText(`${LOST}，撤回没有写进去。`)).toBeTruthy();
    expect(calls.undo).toHaveLength(1);
    expect(items[0].status).toBe("adopted");
    expect(document.querySelector("[data-card-status]")?.getAttribute("data-card-status")).toBe("adopted");
  });
});

/*
  BATCHDELETE 第 3 步：一趟一起采纳两条以上的那一批，每张卡上多一颗「撤回这一批」（作者 11-22 选「整批一起回来就够」）。卡认自己在哪一批读 `GET …/undo-check` 的
  `batchId` / `batchSize`；点了先问一句，调会话的 `undoRemoteBatch`（假的那只手），撞上撤不回的停在那一条，卡上说停在第几条、为什么、比它后采纳的撤回了。
  每张卡自己的「撤回」照旧。
*/
describe("撤回这一批（BATCHDELETE 第 3 步）", () => {
  afterEach(() => {
    forgetBatchMemberships();
  });
  const adoptedThree = () =>
    ["i1", "i2", "i3"].map((id, position) =>
      item({
        id,
        position,
        status: "adopted",
        adoptedAt: "2026-11-23T10:00:00Z",
        target: { chapterId: `c${position + 1}` },
        payload: { chapterId: `c${position + 1}` },
        application: { kind: "chapterRemove", targetId: `c${position + 1}`, tombstoneId: `stone-${id}` },
      }),
    );
  const inBatch = { batchId: "B1", batchSize: 3 };
  const batchButton = () => screen.queryByRole("button", { name: "撤回这一批" });

  it("一批里的一张卡：「撤回这一批」+「这一批共 3 条」；先问一句，点头才调后端那一批；整批撤回了，卡回到待处理、那一颗没了", async () => {
    const items = adoptedThree();
    backend(items, {}, undefined, { i1: inBatch, i2: inBatch, i3: inBatch });
    const { remote, calls } = hands(items, {
      undoBatch: (batchId) => ({
        sent: true,
        response: { batchId, undone: ["i3", "i2", "i1"], skipped: [], stoppedAt: null, code: null, why: null, reasons: [], plain: null, revision: 9, historyVersionId: "h9" },
      }),
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    mount("i2", remote, calls);
    expect(await screen.findByRole("button", { name: "撤回这一批" })).toBeEnabled();
    expect(screen.getByText("这一批共 3 条")).toBeInTheDocument();

    // 先问一句；按取消什么都不发。
    fireEvent.click(batchButton()!);
    expect(confirm).toHaveBeenLastCalledWith(batchUndoConfirm(3));
    expect(calls.order.filter((one) => one.startsWith("undoBatch:"))).toEqual([]);

    fireEvent.click(batchButton()!);
    await waitFor(() => expect(calls.order.filter((one) => one.startsWith("undoBatch:"))).toEqual(["undoBatch:B1"]));
    await waitFor(() => expect(items.map((one) => one.status)).toEqual(["pending", "pending", "pending"]));
    await waitFor(() => expect(batchButton()).toBeNull());
    // 每张卡自己的「撤回」一次都没走。
    expect(calls.undo).toEqual([]);
  });

  it("撞上撤不回的那一条：停在那儿，卡上说停在第几条、为什么、比它后采纳的撤回了；不整批回滚", async () => {
    const items = adoptedThree();
    backend(items, {}, undefined, { i1: inBatch, i2: inBatch, i3: inBatch });
    const { remote, calls } = hands(items, {
      undoBatch: (batchId) => ({
        sent: true,
        response: {
          batchId,
          undone: ["i3"],
          skipped: [],
          stoppedAt: "i2",
          code: "modified",
          why: "这一处采纳之后改过",
          reasons: ["sibling order changed"],
          plain: "这一章前后的章顺序变了。",
          revision: 9,
          historyVersionId: "h9",
        },
      }),
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    // 两张卡各一个面板（协作栏一卡一个）：点的是第 1 条（没轮到、还是已采纳），停下的是第 2 条。
    mount("i1", remote, calls);
    mount("i2", remote, calls);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "撤回这一批" })).toHaveLength(2));
    fireEvent.click(screen.getAllByRole("button", { name: "撤回这一批" })[0]);
    const sentence = "撤回这一批停在第 2 条（共 3 条）：这一章前后的章顺序变了。比它后采纳的 1 条已经撤回；它和比它先采纳的 1 条这一次没有动。";
    // 两张卡上都挂着：停下的那一张（「停在那儿」）、点的那一张。
    await waitFor(() => expect(screen.getAllByText(sentence)).toHaveLength(2));
    expect(items.map((one) => one.status)).toEqual(["adopted", "adopted", "pending"]);
  });

  it("一趟一起采纳走着时卡就问过（那时这一批只有 1 条）：走完再问一次，卡上「撤回这一批」「这一批共 3 条」", async () => {
    const items = ["i1", "i2", "i3"].map((id, position) =>
      item({ id, position, target: { chapterId: `c${position + 1}` }, payload: { chapterId: `c${position + 1}` }, base: { title: "章", volumeId: "v1" } }),
    );
    // 后端那一批跟着采纳长：问的那一刻采纳了几条就是几条（真后端 `adopt_batch_member` 逐条记）。
    const adopted = () => items.filter((one) => one.status === "adopted").length;
    const sent = backend(items, {}, undefined, (itemId) => {
      const one = items.find((entry) => entry.id === itemId);
      if (one === undefined || one.status !== "adopted") return undefined;
      return { batchId: "B7", batchSize: adopted() };
    });
    // 第二条按住：等第一张卡在「这一批只有 1 条」的时候问过了再放。
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { remote, calls } = hands(items, {
      answer: async (itemId) => {
        if (itemId === "i2") await held;
        const target = items.find((one) => one.id === itemId);
        if (target !== undefined) target.adoptedAt = `2026-11-23T10:00:0${target.position}Z`;
        return {
          sent: true,
          response: { results: [{ itemId, outcome: "adopted", code: null, why: null, item: null }], stoppedAt: null, revision: 2, historyVersionId: "h1" },
        };
      },
    });
    const registered = new Map<string, LiveDeckHandle>();
    mount("i1", remote, calls, {
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get("i1")?.adoptTogether ?? null).not.toBeNull());
    let ended: unknown = null;
    act(() => registered.get("i1")?.adoptTogether?.(["i1", "i2", "i3"], (end) => (ended = end)));
    await waitFor(() => expect(sent.some((one) => one.method === "GET" && one.url.endsWith("/change-items/i1/undo-check"))).toBe(true));
    // 那时问到的是 1 条：不摆。
    expect(screen.queryByRole("button", { name: "撤回这一批" })).toBeNull();
    act(() => release());
    await waitFor(() => expect(ended).toMatchObject({ written: ["i1", "i2", "i3"], stop: null }));
    expect(await screen.findByRole("button", { name: "撤回这一批" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("这一批共 3 条")).toBeInTheDocument());
  });

  it("单点「应用」采纳的（不在哪一批，batchSize 0）：没有「撤回这一批」", async () => {
    const items = adoptedThree();
    backend(items, {}, undefined, { i1: { batchId: null, batchSize: 0 } });
    const { remote, calls } = hands(items);
    mount("i1", remote, calls);
    await waitFor(() => expect(screen.getByText("已采纳")).toBeInTheDocument());
    // 等那一次 undo-check 回来再看。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(batchButton()).toBeNull();
  });
});
