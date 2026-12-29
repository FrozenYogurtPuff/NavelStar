import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { BeatNow, ChapterNow, UndoApply, UndoWork, WorkText } from "../changeList";
import { beatStructureNow, chapterStructureNow, type BeatStructure, type ChapterStructure } from "../manuscriptStructure";
import type { RemoteAdoptEnd, RemoteBatchUndoEnd, RemoteRun, RemoteUndoEnd } from "../session";
import { plannedBeatMerge, plannedBeatSplit, plannedChapterMerge, plannedChapterSplit } from "../structureSplit.testkit";
import type { LiveDeckHandle } from "./cardDecisions";
import type { FieldDef, Work } from "../types";
import { emptyWork } from "../fixture";
import { undoWorkOf, workTextOf } from "../variants/VariantAWrite";
import {
  batchUndoConfirm,
  ChangeListPanel,
  forgetBatchMemberships,
  type ChangeListPanelProps,
  type RemoteGateResult,
  type RemoteHands,
} from "./ChangeListPanel";

/*
 * 卡上「应用」「撤回」全部 69 类一律走后端那一趟（第 6 批收官，`order-adopt-b6`，`ChangeListPanel` 的 `adoptRemotely`、`undo`、`adoptTogether`）：
 * 先问作者（删章影响框等挪到调后端之前）→ 会话那一层落定、冻结、调后端、接书（这里是假的那几只手，记下每一次怎么调的）→ 重读清单。前端老路
 * （`applyToWork`、`PATCH …/status`、打点 `POST /history`）已删净。会话那一层的落定、冻结、接书在 `session.landRemote.test.tsx`。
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

const MANUSCRIPT_FOR_SPLIT = {
  chapters: [
    { id: "c1", volumeId: "v1", position: 0, title: "雨夜", text: "雨下了一夜。\n\n天亮了。", outline: "", timePointId: null, beats: [] },
  ],
  chapterTexts: { c1: "雨下了一夜。\n\n天亮了。" },
  nodes: [],
};

const SPLIT_BEFORE = (() => {
  const found = chapterStructureNow(MANUSCRIPT_FOR_SPLIT, ["c1"]);
  if (found === null) throw new Error("fixture broken: c1 structure");
  return found;
})();
const SPLIT_AFTER = plannedChapterSplit(SPLIT_BEFORE, 8, "c1b", "天亮");

/** 第 6 批（order-adopt-b6）已搬到后端的拆章条目。 */
const splitChapterItem = (id: string, position: number) =>
  item({
    id,
    position,
    kind: "chapter.split",
    target: { chapterId: "c1" },
    payload: { chapterId: "c1", newChapterId: "c1b", offset: 8, newTitle: "天亮", preview: { before: SPLIT_BEFORE, after: SPLIT_AFTER } },
    base: SPLIT_BEFORE,
  });

function work(): WorkText {
  return {
    chapters: { c1: "雨下了一夜。\n\n天亮了。", c2: "船到渡口。", c3: "进城。" },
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
    manuscript: MANUSCRIPT_FOR_SPLIT,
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
    gate?: RemoteGateResult | ((apply: UndoApply) => RemoteGateResult);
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
      return typeof options.gate === "function" ? options.gate(apply) : (options.gate ?? true);
    },
    gateMany: async (asked, others) => {
      calls.gateMany.push({ asked: [...asked], others });
      calls.order.push(`gateMany:${asked.map((one) => one.to).join("+")}`);
      return options.gateMany ?? true;
    },
  };
  return { remote, calls };
}

function mount(onlyItemId: string, remote: RemoteHands, _calls: Calls, extra: Partial<ChangeListPanelProps> = {}) {
  render(
    <ChangeListPanel
      threadId="t1"
      onlyItemId={onlyItemId}
      work={work()}
      undoWork={UNDO_WORK}
      timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
      remote={remote}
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
    const { remote, calls } = hands(items, { answer: () => ({ sent: false, refusal: { why: "刚才的改动还没有保存", wait: true } }) });
    mount("i1", remote, calls);

    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    expect(await screen.findByText("刚才的改动还没有保存，等它存好再应用。")).toBeTruthy();
  });
});

describe("一起采纳：全部 69 类（含第 6 批拆章）走同一趟后端 run（order-adopt-b6）", () => {
  it("两条删章 + 一条拆章：开跑之前一次问完删章框，随后三条同一趟逐条调后端、只接一次书，同一批号且零老路请求", async () => {
    const items = [
      item({ id: "i1", position: 0 }),
      item({ id: "i2", position: 1, kind: "chapter.remove", target: { chapterId: "c3" }, payload: { chapterId: "c3" }, base: { title: "回城", volumeId: "v1" } }),
      splitChapterItem("i3", 2),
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
    await waitFor(() => expect({ ended, order: calls.order }).toMatchObject({ ended: { written: ["i1", "i2", "i3"], stop: null } }));
    // 第 6 批（order-adopt-b6）后拆章也走后端：三条在同一个 run 里逐条采纳，整趟只 open / close 一次。
    expect(calls.order).toEqual(["gateMany:chapterRemove+chapterRemove", "open", "adopt:i1", "adopt:i2", "gate:chapterSplit", "adopt:i3", "close"]);
    expect(calls.gateMany).toEqual([{ asked: [{ to: "chapterRemove", id: "c2" }, { to: "chapterRemove", id: "c3" }], others: 1 }]);
    expect(calls.gate.map((one) => one.to)).toEqual(["chapterSplit"]);
    expect(calls.adopt.map((one) => one.batch)).toEqual([["i1", "i2", "i3"], ["i2", "i3"], ["i3"]]);
    // 一趟一起采纳带同一个批号（BATCHDELETE 第 3 步，「撤回这一批」认它）：前端起的 ULID，逐条每一次都带它。
    const batchIds = calls.adopt.map((one) => one.batchId);
    expect(batchIds).toHaveLength(3);
    expect(batchIds[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(new Set(batchIds).size).toBe(1);
    expect(oldPath(sent)).toEqual([]);
  });

  it("删章、拆章、删章：全走后端，一趟 open / close 带同一个批号（BATCHDELETE 第 3 步）", async () => {
    const items = [
      item({ id: "i1", position: 0 }),
      splitChapterItem("i2", 1),
      item({ id: "i3", position: 2, kind: "chapter.remove", target: { chapterId: "c3" }, payload: { chapterId: "c3" }, base: { title: "回城", volumeId: "v1" } }),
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
    await waitFor(() => expect({ ended, order: calls.order }).toMatchObject({ ended: { written: ["i1", "i2", "i3"], stop: null } }));
    expect(calls.order.filter((one) => one === "open" || one === "close" || one.startsWith("adopt:"))).toEqual([
      "open",
      "adopt:i1",
      "adopt:i2",
      "adopt:i3",
      "close",
    ]);
    const [first, second, third] = calls.adopt.map((one) => one.batchId);
    expect(first).not.toBeNull();
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(oldPath(sent)).toEqual([]);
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
  const splitOne = (id: string, position: number) => splitChapterItem(id, position);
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

  it("两条删章 + 一条删时间点 + 一条拆章：三条一次交给 gateMany（另外 1 条），单个那一个框一次都不弹；照旧逐条采纳、一趟接一次书", async () => {
    const items = [removeChapter("i1", "c2", 0, "渡口"), removeTime("i2", 1), removeChapter("i3", "c3", 2, "回城"), splitOne("i4", 3)];
    backend(items);
    const { remote, calls } = hands(items);
    const ended = await together(items, "i4", remote, calls);
    await waitFor(() => expect({ ended: ended(), order: calls.order }).toMatchObject({ ended: { written: ["i1", "i2", "i3", "i4"], stop: null } }));
    expect(calls.gateMany).toEqual([
      { asked: [{ to: "chapterRemove", id: "c2" }, { to: "timePointRemove", id: "t1" }, { to: "chapterRemove", id: "c3" }], others: 1 },
    ]);
    expect(calls.gate.map((one) => one.to)).toEqual(["chapterSplit"]);
    expect(calls.order).toEqual([
      "gateMany:chapterRemove+timePointRemove+chapterRemove",
      "open",
      "adopt:i1",
      "adopt:i2",
      "adopt:i3",
      "gate:chapterSplit",
      "adopt:i4",
      "close",
    ]);
  });

  it("框上按取消：一条都不采纳——不开这一趟、不调后端、单个那一个框也不弹；停在第 1 条「已取消」，几条都还是待处理", async () => {
    const items = [removeChapter("i1", "c2", 0, "渡口"), removeChapter("i2", "c3", 1, "回城"), splitOne("i3", 2)];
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
    const items = [removeChapter("i1", "c2", 0, "渡口"), splitOne("i2", 1)];
    backend(items);
    const { remote, calls } = hands(items);
    const ended = await together(items, "i2", remote, calls);
    await waitFor(() => expect(ended()).toMatchObject({ written: ["i1", "i2"], stop: null }));
    expect(calls.gateMany).toEqual([]);
    expect(calls.order).toEqual(["open", "gate:chapterRemove", "adopt:i1", "gate:chapterSplit", "adopt:i2", "close"]);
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
        remote={remote}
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

  it("随清单读回条目和批号，单张卡只读自己的删除记录，不逐轮读条目或逐条做撤回检查", async () => {
    const items = adoptedThree();
    const sent: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      sent.push(url);
      if (url.includes("includeItems=true")) {
        return Response.json([{ ...SET, items: items.map((item) => ({ ...item, ...inBatch })) }]);
      }
      return Response.json({}, { status: 404 });
    }));
    const { remote, calls } = hands(items);
    mount("i2", remote, calls);
    expect(await screen.findByRole("button", { name: "撤回这一批" })).toBeEnabled();
    expect(screen.getByText("这一批共 3 条")).toBeInTheDocument();
    expect(sent.map((url) => new URL(url, "http://localhost").pathname)).toEqual([
      "/api/change-sets", "/api/tombstones/stone-i2",
    ]);
  });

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

describe("第 2 批十五类新增：卡上「应用」「撤回」全部走后端，不经老路", () => {
  const richWork = (): WorkText => ({
    ...work(),
    chapter: (id) =>
      id in CHAPTERS
        ? ({ id, title: CHAPTERS[id], label: `第1章 ${CHAPTERS[id]}`, volumeId: "v1", beats: id === "c1" ? ["b1"] : [] } as ChapterNow)
        : undefined,
    timePoint: (id) =>
      id === "f1"
        ? { id: "f1", parentId: null, afterId: null, kind: "folder", title: "初春", description: "" }
        : id === "t1"
          ? { id: "t1", parentId: "f1", afterId: null, kind: "point", title: "立春", description: "" }
          : undefined,
    storyLine: (id) => (id === "l1" ? { id: "l1", title: "主线", color: "#64748b", afterId: null, nodeCount: 0, siblings: ["l1"], fields: [] } : undefined),
    planNode: (id) =>
      id === "n1"
        ? { id: "n1", lineId: "l1", parentId: null, title: "开篇", body: "", afterId: null, timePointId: null, textRefs: [], fieldValues: {} }
        : undefined,
    cardTextAt: (cardKind, id) => (cardKind === "concept" && (id === "k1" || id === "k2") ? "设定" : undefined),
    volume: (id) => (id === "v1" ? { id: "v1", title: "第一卷", outline: "", afterId: null, chapterCount: 1, siblings: ["v1"] } : undefined),
    material: (id) => (id === "m1" ? { id: "m1", title: "雾港地图", useWhen: "", body: "", afterId: null } : undefined),
    noteFolder: (id) => (id === "nf1" ? { id: "nf1", parentId: null, title: "灵感", notes: 0, folders: 0 } : undefined),
    cardCategories: [{ id: "cat1", kind: "concept", name: "人物", description: "", template: "", position: 0, fields: [] }],
  });

  const ADD_CASES: readonly {
    kind: string;
    target: Record<string, unknown>;
    payload: Record<string, unknown>;
    application: Record<string, unknown>;
    undoWork: Partial<UndoWork>;
    expectAdoptChapters?: string[];
    expectUndoChapters?: string[];
  }[] = [
    {
      kind: "time.point.add",
      target: { parent_id: "f1", after_id: "t1" },
      payload: { id: "t-new", title: "雨水", description: "" },
      application: { kind: "timePointAdd", timeNodeId: "t-new", parentId: "f1", afterId: "t1", title: "雨水", description: "" },
      undoWork: { timeNodes: [{ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "" }] },
    },
    {
      kind: "time.folder.add",
      target: { parentId: null, afterId: "f1" },
      payload: { folderId: "f-new", parentId: null, afterId: "f1", title: "仲春", description: "" },
      application: { kind: "timeFolderAdd", folderId: "f-new", parentId: null, afterId: "f1", title: "仲春", description: "" },
      undoWork: { timeNodes: [{ id: "f-new", parentId: null, position: 1, kind: "folder", title: "仲春", description: "" }] },
    },
    {
      kind: "plan.node.add",
      target: { line_id: "l1", parent_id: null, after_id: "n1" },
      payload: { id: "n-new", title: "拆信", body: "拆信。" },
      application: { kind: "planNodeAdd", planNodeId: "n-new", lineId: "l1", parentId: null, afterId: "n1", title: "拆信", body: "拆信。" },
      undoWork: { nodes: [{ id: "n-new", lineId: "l1", parentId: null, position: 1, title: "拆信", body: "拆信。", textRefs: [], timePointId: null, fieldValues: {} }] },
    },
    {
      kind: "plan.node.ref.add",
      target: { node_id: "n1" },
      payload: { id: "r-new", from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: null },
      application: { kind: "planNodeRefAdd", nodeId: "n1", refId: "r-new", fromChapterId: "c1", fromBeatId: null, toChapterId: "c1", toBeatId: null, timePointId: null },
      undoWork: {
        nodes: [{
          id: "n1", lineId: "l1", parentId: null, position: 0, title: "开篇", body: "", timePointId: null, fieldValues: {},
          textRefs: [{ id: "r-new", position: 0, from: { chapterId: "c1", beatId: null }, to: { chapterId: "c1", beatId: null }, timePointId: null }],
        }],
      },
    },
    {
      kind: "chapter.add",
      target: { volumeId: "v1", afterId: "c1" },
      payload: { chapterId: "c-new", volumeId: "v1", afterId: "c1", title: "夜雾", text: "起雾。", outline: "" },
      application: { kind: "chapterAdd", chapterId: "c-new", volumeId: "v1", afterId: "c1", title: "夜雾", text: "起雾。", outline: "" },
      undoWork: {
        chapterTexts: { ...UNDO_WORK.chapterTexts, "c-new": "起雾。" },
        chapters: [...UNDO_WORK.chapters, { id: "c-new", volumeId: "v1", position: 1, title: "夜雾", timePointId: null, outline: "", beats: [] }],
      },
      expectUndoChapters: ["c-new"],
    },
    {
      kind: "beat.add",
      target: { chapterId: "c1", afterId: "b1" },
      payload: { beatId: "b-new", chapterId: "c1", afterId: "b1", title: "回信", rangeStart: null, rangeEnd: null, color: "", tailFollowing: false },
      application: { kind: "beatAdd", beatId: "b-new", chapterId: "c1", afterId: "b1", title: "回信", rangeStart: null, rangeEnd: null, color: "", tailFollowing: false },
      undoWork: {
        chapters: [{
          ...UNDO_WORK.chapters[0],
          beats: [...UNDO_WORK.chapters[0].beats, { id: "b-new", position: 1, title: "回信", range: null, color: "", tailFollowing: false }],
        }],
      },
      expectAdoptChapters: ["c1"],
      expectUndoChapters: ["c1"],
    },
    {
      kind: "volume.add",
      target: { afterId: "v1" },
      payload: { volumeId: "v-new", afterId: "v1", title: "第二卷", outline: "" },
      application: { kind: "volumeAdd", volumeId: "v-new", afterId: "v1", title: "第二卷", outline: "" },
      undoWork: { volumes: [...UNDO_WORK.volumes, { id: "v-new", position: 1, title: "第二卷", outline: "" }] },
    },
    {
      kind: "story_line.add",
      target: { after_id: "l1" },
      payload: { id: "l-new", title: "暗线", color: "#2563eb" },
      application: { kind: "storyLineAdd", lineId: "l-new", afterId: "l1", title: "暗线", color: "#2563eb" },
      undoWork: { lines: [{ id: "l-new", position: 1, title: "暗线", color: "#2563eb", description: "", fields: [] }] },
    },
    {
      kind: "relation.add",
      target: { a_id: "k1", b_id: "k2" },
      payload: { id: "rel-new", type: "", value: "追查", directed: true, description: "旧案。" },
      application: { kind: "relationAdd", relationId: "rel-new", aId: "k1", bId: "k2", type: "", value: "追查", directed: true, description: "旧案。" },
      undoWork: {
        relations: [{
          id: "rel-new", aId: "k1", bId: "k2", type: "", value: "追查", directed: true,
          aliases: [], description: "旧案。", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {},
        }],
      },
    },
    {
      kind: "card.add",
      target: { kind: "concept", id: "k-new" },
      payload: { id: "k-new", title: "周掌柜", type: "人物", description: "掌柜。", exists_from: null, exists_until: null },
      application: { kind: "cardAdd", cardKind: "concept", cardId: "k-new", cardType: "人物", title: "周掌柜", description: "掌柜。", existsFrom: null, existsUntil: null, afterId: null },
      undoWork: {
        concepts: [{
          id: "k-new", title: "周掌柜", type: "人物", aliases: [], description: "掌柜。",
          snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {},
        }],
      },
    },
    {
      kind: "card_category.add",
      target: { card_kind: "concept", after_id: "cat1" },
      payload: { id: "cat-new", name: "器物", description: "", template: "", fields: [] },
      application: { kind: "cardCategoryAdd", categoryId: "cat-new", cardKind: "concept", afterId: "cat1", name: "器物" },
      undoWork: { cardCategories: [{ id: "cat-new", kind: "concept", name: "器物", description: "", template: "", position: 1, fields: [] }] },
    },
    {
      kind: "material.add",
      target: { afterId: "m1" },
      payload: { materialId: "m-new", afterId: "m1", title: "潮汐表", body: "初一。", useWhen: "渡口" },
      application: { kind: "materialAdd", materialId: "m-new", afterId: "m1", title: "潮汐表", body: "初一。", useWhen: "渡口" },
      undoWork: { materials: [{ id: "m-new", position: 1, title: "潮汐表", body: "初一。", useWhen: "渡口" }] },
    },
    {
      kind: "writing.rule.add",
      target: {},
      payload: { ruleId: "wr-new", text: "对白简短。" },
      application: { kind: "writingRuleAdd", ruleId: "wr-new", text: "对白简短。", scope: [] },
      undoWork: {
        writingRules: [{
          id: "wr-new", text: "对白简短。", enabled: true,
          createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:00Z", sourceChangeItemId: null, scope: [],
        }],
      },
    },
    {
      kind: "note.add",
      target: {},
      payload: { noteId: "nt-new", folderId: "nf1", body: "码头雨声" },
      application: { kind: "noteAdd", noteId: "nt-new", folderId: "nf1", body: "码头雨声" },
      undoWork: {
        noteFolders: [{ id: "nf1", parentId: null, title: "灵感" }],
        notes: [{ id: "nt-new", folderId: "nf1", body: "码头雨声", createdAt: "2026-11-24T00:00:00Z", updatedAt: "2026-11-24T00:00:00Z" }],
      },
    },
    {
      kind: "note.folder.add",
      target: {},
      payload: { folderId: "nf-new", parentId: "nf1", title: "碎片" },
      application: { kind: "noteFolderAdd", folderId: "nf-new", parentId: "nf1", title: "碎片" },
      undoWork: {
        noteFolders: [
          { id: "nf1", parentId: null, title: "灵感" },
          { id: "nf-new", parentId: "nf1", title: "碎片" },
        ],
        notes: [],
      },
    },
  ];

  for (const row of ADD_CASES) {
    it(`${row.kind}：点「应用」走 remote.adopt，不走 applyToWork / PATCH status`, async () => {
      const items = [item({ id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: {} })];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      mount("i1", remote, calls, { work: richWork() });
      fireEvent.click(await screen.findByRole("button", { name: "应用" }));
      await waitFor(() => expect(calls.adopt).toHaveLength(1));
      expect(calls.adopt[0].itemId).toBe("i1");
      expect(calls.adopt[0].chapters).toEqual(row.expectAdoptChapters ?? []);
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });

    it(`${row.kind}：点「撤回」走 remote.undo，不走 applyToWork / POST revert`, async () => {
      const items = [
        item({
          id: "i1",
          kind: row.kind,
          target: row.target,
          payload: row.payload,
          base: {},
          status: "adopted",
          application: row.application,
          adoptedAt: "2026-11-24T00:00:00Z",
        }),
      ];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      mount("i1", remote, calls, { work: richWork(), undoWork: { ...UNDO_WORK, ...row.undoWork } });
      fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
      await waitFor(() => expect(calls.undo).toHaveLength(1));
      expect(calls.undo[0]).toEqual({ itemId: "i1", chapters: row.expectUndoChapters ?? [] });
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });
  }

  it("依赖链一起采纳（story_line.add → plan.node.add）：前一条未接书时后一条不因旧 work 判成 missing 停下，同一趟全交后端并在收尾接书一次", async () => {
    const lineId = "01J9CHAINLINE000000000000L";
    const items = [
      item({
        id: "i-line",
        position: 0,
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: lineId, title: "新线", color: "#d9822b" },
        base: {},
      }),
      item({
        id: "i-node",
        position: 1,
        kind: "plan.node.add",
        target: { line_id: lineId, parent_id: null, after_id: null },
        payload: { id: "01J9CHAINNODE000000000000A", title: "新节点", body: "" },
        base: {},
      }),
    ];
    backend(items);
    const { remote, calls } = hands(items);
    const registered = new Map<string, LiveDeckHandle>();
    mount("i-node", remote, calls, {
      work: richWork(),
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get("i-node")?.adoptTogether ?? null).not.toBeNull());
    let ended: unknown = null;
    act(() => registered.get("i-node")?.adoptTogether?.(["i-line", "i-node"], (end) => (ended = end)));
    await waitFor(() => expect({ ended, order: calls.order }).toMatchObject({ ended: { written: ["i-line", "i-node"], stop: null } }));
    expect(calls.order).toEqual(["open", "gate:storyLineAdd", "adopt:i-line", "adopt:i-node", "close"]);
    expect(calls.applied).toEqual([]);
  });

  it("依赖链一起采纳：后端对后续条目回 target_missing 时照样停下、收尾接书并报后端理由", async () => {
    const lineId = "01J9CHAINLINE000000000000L";
    const items = [
      item({
        id: "i-line",
        position: 0,
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: lineId, title: "新线", color: "#d9822b" },
        base: {},
      }),
      item({
        id: "i-node",
        position: 1,
        kind: "plan.node.add",
        target: { line_id: lineId, parent_id: null, after_id: null },
        payload: { id: "01J9CHAINNODE000000000000A", title: "新节点", body: "" },
        base: {},
      }),
    ];
    backend(items);
    const { remote, calls } = hands(items, {
      answer: (itemId) =>
        itemId === "i-node"
          ? {
              sent: true,
              response: {
                results: [{ itemId, outcome: "refused", code: "target_missing", why: "那条故事线已经不在了。", item: null }],
                stoppedAt: 0,
                revision: 2,
                historyVersionId: null,
              },
            }
          : {
              sent: true,
              response: {
                results: [{ itemId, outcome: "adopted", code: null, why: null, item: items.find((one) => one.id === itemId) ?? null }],
                stoppedAt: null,
                revision: 2,
                historyVersionId: "h1",
              },
            },
    });
    const registered = new Map<string, LiveDeckHandle>();
    mount("i-node", remote, calls, {
      work: richWork(),
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get("i-node")?.adoptTogether ?? null).not.toBeNull());
    let ended: unknown = null;
    act(() => registered.get("i-node")?.adoptTogether?.(["i-line", "i-node"], (end) => (ended = end)));
    await waitFor(() =>
      expect(ended).toEqual({ written: ["i-line"], stop: { index: 1, why: "那条故事线已经不在了" } }),
    );
    expect(calls.order).toEqual(["open", "gate:storyLineAdd", "adopt:i-line", "adopt:i-node", "close"]);
  });
});

describe("第 3 批二十类整格改字：卡上「应用」「撤回」全部走后端，不经老路（单子 order-adopt-b3）", () => {
  /*
    一本小书（同 `adoptCases.generate.test.ts` 那一本的样子），交给面板的是 `workTextOf` / `undoWorkOf` 那两份——判定、撤回判定照真的那一份书跑，
    卡上摆的是「应用」「撤回」才点得到。
  */
  const FIELDS: FieldDef[] = [
    { id: "fld-camp", name: "阵营", type: "single", options: [{ id: "opt-a", label: "正派" }, { id: "opt-b", label: "反派" }] },
  ];
  const book = (edit: (work: Work) => void = () => {}): Work => {
    const work: Work = {
      title: "雾港旧事",
      packageName: "b3",
      revision: 1,
      volumes: [{ id: "v1", position: 0, title: "第一卷", outline: "" }],
      chapters: [
        {
          id: "c1", volumeId: "v1", position: 0, title: "雨夜", wordCount: 6, version: 1, timePointId: null, status: "draft", outline: "", text: "雨下了一夜。",
          beats: [{ id: "b1", position: 0, title: "等信", range: null, color: "", tailFollowing: false }],
        },
      ],
      timeNodes: [
        { id: "t1", parentId: null, position: 0, kind: "point", title: "立春", description: "" },
        { id: "t2", parentId: null, position: 1, kind: "point", title: "惊蛰", description: "" },
      ],
      lines: [{ id: "L1", position: 0, title: "主线", color: "#6b7280", description: "", fields: structuredClone(FIELDS) }],
      nodes: [{
        id: "n1", lineId: "L1", parentId: null, position: 0, title: "她等到了信", body: "", timePointId: null, fieldValues: {},
        textRefs: [{ id: "r1", position: 0, from: { chapterId: "c1", beatId: null }, to: { chapterId: "c1", beatId: null }, timePointId: null }],
      }],
      concepts: [
        { id: "k1", title: "沈砚", type: "人物", aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} },
        { id: "k2", title: "林照", type: "人物", aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} },
      ],
      relations: [],
      cardCategories: [{ id: "cat-p", kind: "concept", name: "人物", description: "", template: "", position: 0, fields: structuredClone(FIELDS) }],
      materials: [{ id: "m1", position: 0, title: "潮汐", useWhen: "", body: "初一大潮。" }],
      notes: [{ id: "nt1", folderId: null, body: "第一条笔记。", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" }],
      noteFolders: [{ id: "nf1", parentId: null, title: "灵感" }],
      writingRules: [{
        id: "wr1", text: "少用形容词。", enabled: true, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z",
        sourceChangeItemId: null, scope: [],
      }],
      locks: [],
      revisions: [],
      context: [],
      candidates: [],
      analysis: [],
      thread: [],
    };
    edit(work);
    return work;
  };
  const chapter = (work: Work) => work.chapters[0];

  const CHANGE_CASES: readonly {
    kind: string;
    target: Record<string, unknown>;
    payload: Record<string, unknown>;
    base: Record<string, unknown>;
    application: Record<string, unknown>;
    adopted: (work: Work) => void;
    expectChapters?: string[];
    expectUndoChapters?: string[];
  }[] = [
    {
      kind: "chapter.outline", target: { chapter_id: "c1" }, payload: { outline: "她等到了信。" }, base: { exists: true, chapter_id: "c1", outline: "" },
      application: { kind: "chapterOutline", chapterId: "c1", before: "", after: "她等到了信。" },
      adopted: (w) => { chapter(w).outline = "她等到了信。"; }, expectChapters: ["c1"], expectUndoChapters: ["c1"],
    },
    {
      kind: "volume.outline", target: { volume_id: "v1" }, payload: { outline: "雨季。" }, base: { exists: true, volume_id: "v1", outline: "" },
      application: { kind: "volumeOutline", volumeId: "v1", before: "", after: "雨季。" },
      adopted: (w) => { w.volumes[0].outline = "雨季。"; },
    },
    {
      kind: "card.description", target: { id: "k1" }, payload: { description: "沈砚。" }, base: { exists: true, kind: "concept", id: "k1", description: "", at: null },
      application: { kind: "card", cardKind: "concept", cardId: "k1", at: null, hadOwnVersion: true, before: "", after: "沈砚。" },
      adopted: (w) => { w.concepts[0].description = "沈砚。"; },
    },
    {
      kind: "plan.node.body", target: { id: "n1", type: "plan.node" }, payload: { description: "拆信。" }, base: { exists: true, id: "n1", body: "" },
      application: { kind: "node", nodeId: "n1", before: "", after: "拆信。" },
      adopted: (w) => { w.nodes[0].body = "拆信。"; },
    },
    {
      kind: "plan.node.fields", target: { id: "n1" }, payload: { title: "信来了" }, base: { exists: true, title: "她等到了信", timePointId: null, values: {} },
      application: { kind: "planNodeFields", planNodeId: "n1", before: { title: "她等到了信" }, after: { title: "信来了" } },
      adopted: (w) => { w.nodes[0].title = "信来了"; },
    },
    {
      kind: "plan.node.ref.update", target: { node_id: "n1", ref_id: "r1" },
      payload: { from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c1", to_beat_id: null, time_point_id: "t1" },
      base: { exists: true, node_id: "n1", ref_id: "r1", from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: null },
      application: {
        kind: "planNodeRefUpdate", nodeId: "n1", refId: "r1",
        before: { fromChapterId: "c1", fromBeatId: null, toChapterId: "c1", toBeatId: null, timePointId: null },
        after: { fromChapterId: "c1", fromBeatId: "b1", toChapterId: "c1", toBeatId: null, timePointId: "t1" },
      },
      adopted: (w) => { w.nodes[0].textRefs[0] = { id: "r1", position: 0, from: { chapterId: "c1", beatId: "b1" }, to: { chapterId: "c1", beatId: null }, timePointId: "t1" }; },
    },
    {
      kind: "time.point.rename", target: { id: "t1" }, payload: { title: "立春日" }, base: { exists: true, title: "立春", description: "" },
      application: { kind: "timePointEdit", timeNodeId: "t1", before: { title: "立春" }, after: { title: "立春日" } },
      adopted: (w) => { w.timeNodes[0].title = "立春日"; },
    },
    {
      kind: "card.existence", target: { id: "k2" }, payload: { exists_from: "t2" },
      base: { exists: true, kind: "concept", id: "k2", exists_from: null, exists_until: null },
      application: { kind: "cardExistence", cardKind: "concept", cardId: "k2", before: { existsFrom: null }, after: { existsFrom: "t2" } },
      adopted: (w) => { w.concepts[1].existsFrom = "t2"; },
    },
    {
      kind: "chapter.rename", target: { chapterId: "c1" }, payload: { chapterId: "c1", title: "雨夜来信" }, base: { title: "雨夜" },
      application: { kind: "chapterRename", chapterId: "c1", before: { title: "雨夜" }, after: { title: "雨夜来信" } },
      adopted: (w) => { chapter(w).title = "雨夜来信"; },
    },
    {
      kind: "material.edit", target: { materialId: "m1" }, payload: { materialId: "m1", after: { body: "初一十五大潮。" } },
      base: { materialId: "m1", before: { body: "初一大潮。" } },
      application: { kind: "materialEdit", materialId: "m1", before: { body: "初一大潮。" }, after: { body: "初一十五大潮。" } },
      adopted: (w) => { w.materials[0].body = "初一十五大潮。"; },
    },
    {
      kind: "card.fields", target: { id: "k1" }, payload: { title: "沈砚之" },
      base: { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "", aliases: [], title: "沈砚" },
      application: { kind: "cardFields", cardKind: "concept", cardId: "k1", before: { title: "沈砚" }, after: { title: "沈砚之" } },
      adopted: (w) => { w.concepts[0].title = "沈砚之"; },
    },
    {
      kind: "card.field_values", target: { id: "k1", at: null, fields: ["fld-camp"] }, payload: { at: null, values: { "fld-camp": "opt-a" } },
      base: { exists: true, kind: "concept", id: "k1", at: null, values: { "fld-camp": null }, own: { "fld-camp": false } },
      application: {
        kind: "cardFieldValues", cardKind: "concept", cardId: "k1", at: null, hadOwnValues: { "fld-camp": false },
        before: { "fld-camp": null }, after: { "fld-camp": "opt-a" },
      },
      adopted: (w) => { w.concepts[0].fieldValues = { "fld-camp": { "": "opt-a" } }; },
    },
    {
      kind: "writing.rule.edit", target: { ruleId: "wr1" }, payload: { ruleId: "wr1", before: { text: "少用形容词。" }, after: { text: "少用副词。" } },
      base: { text: "少用形容词。", enabled: true },
      application: { kind: "writingRuleEdit", ruleId: "wr1", before: { text: "少用形容词。" }, after: { text: "少用副词。" }, updatedAt: "2026-11-01T00:00:00Z" },
      adopted: (w) => { w.writingRules[0].text = "少用副词。"; },
    },
    {
      kind: "work.title", target: {}, payload: { title: "雾港新事" }, base: { exists: true, title: "雾港旧事" },
      application: { kind: "workTitle", before: "雾港旧事", after: "雾港新事" },
      adopted: (w) => { w.title = "雾港新事"; },
    },
    {
      kind: "note.edit", target: { noteId: "nt1" }, payload: { noteId: "nt1", after: { body: "改过的笔记。" } }, base: { noteId: "nt1", before: { body: "第一条笔记。" } },
      application: { kind: "noteEdit", noteId: "nt1", before: { body: "第一条笔记。" }, after: { body: "改过的笔记。" }, updatedAt: "2026-11-01T00:00:00Z" },
      adopted: (w) => { w.notes[0].body = "改过的笔记。"; },
    },
    {
      kind: "note.folder.rename", target: { folderId: "nf1" }, payload: { folderId: "nf1", after: { title: "灵感碎片" } }, base: { folderId: "nf1", before: { title: "灵感" } },
      application: { kind: "noteFolderRename", folderId: "nf1", before: { title: "灵感" }, after: { title: "灵感碎片" } },
      adopted: (w) => { w.noteFolders[0].title = "灵感碎片"; },
    },
    {
      kind: "beat.fields", target: { beatId: "b1" }, payload: { beatId: "b1", after: { title: "等一封信" } }, base: { chapterId: "c1", before: { title: "等信" } },
      application: { kind: "beatFields", beatId: "b1", before: { title: "等信" }, after: { title: "等一封信" } },
      adopted: (w) => { chapter(w).beats[0].title = "等一封信"; }, expectChapters: ["c1"], expectUndoChapters: ["c1"],
    },
    {
      kind: "story_line.rename", target: { id: "L1" }, payload: { title: "明线" }, base: { exists: true, title: "主线" },
      application: { kind: "storyLineRename", lineId: "L1", before: { title: "主线" }, after: { title: "明线" } },
      adopted: (w) => { w.lines[0].title = "明线"; },
    },
    {
      kind: "volume.rename", target: { volumeId: "v1" }, payload: { volumeId: "v1", title: "卷一 · 雾港" }, base: { exists: true, title: "第一卷" },
      application: { kind: "volumeRename", volumeId: "v1", before: { title: "第一卷" }, after: { title: "卷一 · 雾港" } },
      adopted: (w) => { w.volumes[0].title = "卷一 · 雾港"; },
    },
    {
      kind: "card_category.rename", target: { id: "cat-p" }, payload: { name: "角色" }, base: { exists: true, name: "人物", cards: 2 },
      application: { kind: "cardCategoryRename", categoryId: "cat-p", before: { name: "人物" }, after: { name: "角色" } },
      adopted: (w) => { w.cardCategories[0].name = "角色"; },
    },
  ];

  it("二十类一类不少（名单里第 3 批那几类）", () => {
    expect(CHANGE_CASES.map((one) => one.kind).sort()).toEqual([
      "beat.fields", "card.description", "card.existence", "card.field_values", "card.fields", "card_category.rename", "chapter.outline",
      "chapter.rename", "material.edit", "note.edit", "note.folder.rename", "plan.node.body", "plan.node.fields", "plan.node.ref.update",
      "story_line.rename", "time.point.rename", "volume.outline", "volume.rename", "work.title", "writing.rule.edit",
    ]);
  });

  for (const row of CHANGE_CASES) {
    it(`${row.kind}：点「应用」走 remote.adopt（冻住该冻的那一章），不走 applyToWork / PATCH status`, async () => {
      const items = [item({ id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: row.base })];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      mount("i1", remote, calls, { work: workTextOf(book(), {}), undoWork: undoWorkOf(book()) });
      fireEvent.click(await screen.findByRole("button", { name: "应用" }));
      await waitFor(() => expect(calls.adopt).toHaveLength(1));
      expect(calls.adopt[0].itemId).toBe("i1");
      expect(calls.adopt[0].chapters).toEqual(row.expectChapters ?? []);
      expect(calls.gate.map((one) => one.to)).toHaveLength(1);
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });

    it(`${row.kind}：点「撤回」走 remote.undo（冻住该冻的那一章），不走 applyToWork / POST revert`, async () => {
      const items = [
        item({
          id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: row.base,
          status: "adopted", application: row.application, adoptedAt: "2026-11-25T00:00:00Z",
        }),
      ];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const now = book(row.adopted);
      mount("i1", remote, calls, { work: workTextOf(now, {}), undoWork: undoWorkOf(now) });
      fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
      await waitFor(() => expect(calls.undo).toHaveLength(1));
      expect(calls.undo[0]).toEqual({ itemId: "i1", chapters: row.expectUndoChapters ?? [] });
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });
  }

  it("改在场区间：撤回之前先过那道门（作者点「撤回」时登场区间那个框照旧问，挪到调后端之前）；门上按取消不调后端", async () => {
    const row = CHANGE_CASES.find((one) => one.kind === "card.existence");
    if (row === undefined) throw new Error("card.existence");
    const items = [
      item({
        id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: row.base,
        status: "adopted", application: row.application, adoptedAt: "2026-11-25T00:00:00Z",
      }),
    ];
    backend(items);
    const { remote, calls } = hands(items, { gate: false });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const now = book(row.adopted);
    mount("i1", remote, calls, { work: workTextOf(now, {}), undoWork: undoWorkOf(now) });
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
    await waitFor(() => expect(calls.gate.map((one) => one.to)).toEqual(["cardExistence"]));
    expect(calls.undo).toEqual([]);
    expect(calls.applied).toEqual([]);
  });
});

describe("第 5 批二十一类（挪动 / 设置 / 删除转墓碑）：卡上「应用」「撤回」全部走后端，不经老路（单子 order-adopt-b5）", () => {
  const FIELDS: FieldDef[] = [
    { id: "fld-camp", name: "阵营", type: "single", options: [{ id: "opt-a", label: "正派" }, { id: "opt-b", label: "反派" }] },
  ];
  const book = (edit: (work: Work) => void = () => {}): Work => {
    const work: Work = {
      title: "雾港旧事",
      packageName: "b5",
      revision: 1,
      volumes: [
        { id: "v1", position: 0, title: "第一卷", outline: "" },
        { id: "v2", position: 1, title: "第二卷", outline: "" },
      ],
      chapters: [
        {
          id: "c1", volumeId: "v1", position: 0, title: "雨夜", wordCount: 10, version: 1, timePointId: null, status: "draft", outline: "", text: "雨下了一夜，天亮了。",
          beats: [
            { id: "b1", position: 0, title: "等信", range: { start: 0, end: 6 }, color: "", tailFollowing: false },
            { id: "b2", position: 1, title: "拆信", range: { start: 6, end: 10 }, color: "", tailFollowing: false },
          ],
        },
        { id: "c2", volumeId: "v1", position: 1, title: "渡口", wordCount: 5, version: 1, timePointId: null, status: "draft", outline: "", text: "船到渡口。", beats: [] },
      ],
      timeNodes: [
        { id: "tf1", parentId: null, position: 0, kind: "folder", title: "春", description: "" },
        { id: "t1", parentId: "tf1", position: 0, kind: "point", title: "立春", description: "" },
        { id: "t2", parentId: null, position: 1, kind: "point", title: "惊蛰", description: "" },
      ],
      lines: [
        { id: "L1", position: 0, title: "主线", color: "#6b7280", description: "", fields: structuredClone(FIELDS) },
        { id: "L2", position: 1, title: "暗线", color: "#4b5563", description: "", fields: [] },
      ],
      nodes: [
        { id: "n1", lineId: "L1", parentId: null, position: 0, title: "节点一", body: "", timePointId: null, fieldValues: {}, textRefs: [] },
        { id: "n2", lineId: "L1", parentId: null, position: 1, title: "节点二", body: "", timePointId: null, fieldValues: {}, textRefs: [] },
      ],
      concepts: [
        { id: "k1", title: "沈砚", type: "人物", aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {} },
      ],
      relations: [],
      cardCategories: [
        { id: "cat-p", kind: "concept", name: "人物", description: "", template: "", position: 0, fields: structuredClone(FIELDS) },
        { id: "cat-e", kind: "concept", name: "空类", description: "", template: "", position: 1, fields: [] },
      ],
      materials: [
        { id: "m1", position: 0, title: "潮汐", useWhen: "", body: "初一大潮。" },
        { id: "m2", position: 1, title: "信纸", useWhen: "", body: "青绫。" },
      ],
      notes: [
        { id: "nt1", folderId: null, body: "第一条笔记。", createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" },
      ],
      noteFolders: [
        { id: "nf1", parentId: null, title: "灵感" },
        { id: "nf2", parentId: null, title: "旧档" },
      ],
      writingRules: [
        { id: "wr1", text: "少用形容词。", enabled: true, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z", sourceChangeItemId: null, scope: [] },
      ],
      locks: [],
      revisions: [],
      context: [],
      candidates: [],
      analysis: [],
      thread: [],
    };
    edit(work);
    return work;
  };

  const B5_CASES: readonly {
    kind: string;
    target: Record<string, unknown>;
    payload: Record<string, unknown>;
    base: Record<string, unknown>;
    application: Record<string, unknown>;
    tombstone?: Record<string, unknown>;
    adopted: (work: Work) => void;
    expectChapters?: string[];
    expectUndoChapters?: string[];
  }[] = [
    {
      kind: "chapter.move", target: { chapterId: "c1" }, payload: { chapterId: "c1", volumeId: "v1", afterId: "c2" }, base: { volumeId: "v1", siblings: ["c1", "c2"] },
      application: { kind: "chapterMove", chapterId: "c1", before: { volumeId: "v1", siblings: ["c1", "c2"] }, after: { volumeId: "v1", siblings: ["c2", "c1"] } },
      adopted: (w) => { w.chapters = [w.chapters[1], w.chapters[0]].map((c, i) => ({ ...c, position: i })); },
    },
    {
      kind: "beat.move", target: { beatId: "b1" }, payload: { beatId: "b1", chapterId: "c1", afterId: "b2" }, base: { chapterId: "c1", siblings: ["b1", "b2"] },
      application: { kind: "beatMove", beatId: "b1", chapterId: "c1", before: { siblings: ["b1", "b2"] }, after: { siblings: ["b2", "b1"] } },
      adopted: (w) => { w.chapters[0].beats = [w.chapters[0].beats[1], w.chapters[0].beats[0]].map((b, i) => ({ ...b, position: i })); },
      expectChapters: ["c1"], expectUndoChapters: ["c1"],
    },
    {
      kind: "volume.move", target: { volumeId: "v2" }, payload: { volumeId: "v2", afterId: null }, base: { siblings: ["v1", "v2"] },
      application: { kind: "volumeMove", volumeId: "v2", before: { siblings: ["v1", "v2"] }, after: { siblings: ["v2", "v1"] } },
      adopted: (w) => { w.volumes = [w.volumes[1], w.volumes[0]].map((v, i) => ({ ...v, position: i })); },
    },
    {
      kind: "time.point.move", target: { id: "t2" }, payload: { parent_id: null, after_id: null }, base: { exists: true, parent_id: null, after_id: "tf1" },
      application: { kind: "timePointMove", timeNodeId: "t2", before: { parentId: null, siblings: ["tf1", "t2"] }, after: { parentId: null, siblings: ["t2", "tf1"] } },
      adopted: (w) => { w.timeNodes = w.timeNodes.map((n) => (n.id === "t2" ? { ...n, position: 0 } : n.id === "tf1" ? { ...n, position: 1 } : n)); },
    },
    {
      kind: "plan.node.move", target: { id: "n1" }, payload: { line_id: "L1", parent_id: null, after_id: "n2" }, base: { exists: true, line_id: "L1", parent_id: null, after_id: null },
      application: { kind: "planNodeMove", planNodeId: "n1", before: { lineId: "L1", parentId: null, afterId: null }, after: { lineId: "L1", parentId: null, afterId: "n2" } },
      adopted: (w) => { w.nodes = [w.nodes[1], w.nodes[0]].map((n, i) => ({ ...n, position: i })); },
    },
    {
      kind: "material.move", target: { materialId: "m1" }, payload: { materialId: "m1", afterId: "m2" }, base: { siblings: ["m1", "m2"] },
      application: { kind: "materialMove", materialId: "m1", before: { siblings: ["m1", "m2"] }, after: { siblings: ["m2", "m1"] } },
      adopted: (w) => { w.materials = [w.materials[1], w.materials[0]].map((m, i) => ({ ...m, position: i })); },
    },
    {
      kind: "note.move", target: { noteId: "nt1" }, payload: { noteId: "nt1", folderId: "nf1" }, base: { noteId: "nt1", folderId: null },
      application: { kind: "noteMove", noteId: "nt1", before: { folderId: null }, after: { folderId: "nf1" } },
      adopted: (w) => { w.notes[0].folderId = "nf1"; },
    },
    {
      kind: "note.folder.move", target: { folderId: "nf2" }, payload: { folderId: "nf2", parentId: "nf1" }, base: { folderId: "nf2", parentId: null },
      application: { kind: "noteFolderMove", folderId: "nf2", before: { parentId: null }, after: { parentId: "nf1" } },
      adopted: (w) => { w.noteFolders[1].parentId = "nf1"; },
    },
    {
      kind: "story_line.move", target: { id: "L2" }, payload: { after_id: null }, base: { siblings: ["L1", "L2"] },
      application: { kind: "storyLineMove", lineId: "L2", before: { siblings: ["L1", "L2"] }, after: { siblings: ["L2", "L1"] } },
      adopted: (w) => { w.lines = [w.lines[1], w.lines[0]].map((l, i) => ({ ...l, position: i })); },
    },
    {
      kind: "card_category.move", target: { id: "cat-e", card_kind: "concept" }, payload: { after_id: null }, base: { siblings: ["cat-p", "cat-e"] },
      application: { kind: "cardCategoryMove", categoryId: "cat-e", before: { siblings: ["cat-p", "cat-e"] }, after: { siblings: ["cat-e", "cat-p"] } },
      adopted: (w) => { w.cardCategories = [w.cardCategories[1], w.cardCategories[0]].map((c, i) => ({ ...c, position: i })); },
    },
    {
      kind: "beat.range", target: { beatId: "b1" }, payload: { beatId: "b1", rangeStart: 0, rangeEnd: 4 }, base: { chapterId: "c1", rangeStart: 0, rangeEnd: 6 },
      application: { kind: "beatRange", beatId: "b1", before: { rangeStart: 0, rangeEnd: 6 }, after: { rangeStart: 0, rangeEnd: 4 } },
      adopted: (w) => { w.chapters[0].beats[0].range = { start: 0, end: 4 }; },
      expectChapters: ["c1"], expectUndoChapters: ["c1"],
    },
    {
      kind: "story_line.settings", target: { id: "L2" }, payload: { description: "暗中查案" }, base: { exists: true, title: "暗线", description: "", fields: [] },
      application: { kind: "storyLineSettings", lineId: "L2", before: { description: "" }, after: { description: "暗中查案" }, droppedValues: {} },
      adopted: (w) => { w.lines[1].description = "暗中查案"; },
    },
    {
      kind: "card_category.settings", target: { id: "cat-p", card_kind: "concept" }, payload: { template: "外貌：" }, base: { exists: true, name: "人物", description: "", template: "", fields: structuredClone(FIELDS) },
      application: { kind: "cardCategorySettings", categoryId: "cat-p", before: { template: "" }, after: { template: "外貌：" }, droppedValues: [] },
      adopted: (w) => { w.cardCategories[0].template = "外貌："; },
    },
    {
      kind: "writing.rule.remove", target: { ruleId: "wr1" }, payload: { ruleId: "wr1" }, base: { text: "少用形容词。", enabled: true },
      application: { kind: "writingRuleRemove", targetId: "wr1", tombstoneId: "stone-wr1" },
      tombstone: { id: "stone-wr1", kind: "writingRuleRemove", targetId: "wr1", createdAt: "2026-11-27T00:00:00Z", payload: { rule: { id: "wr1", text: "少用形容词。", enabled: true, created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", source_change_item_id: null, scope: [] } } },
      adopted: (w) => { w.writingRules = []; },
    },
    {
      kind: "material.remove", target: { materialId: "m2" }, payload: { materialId: "m2" }, base: { title: "信纸" },
      application: { kind: "materialRemove", targetId: "m2", tombstoneId: "stone-m2" },
      tombstone: { id: "stone-m2", kind: "materialRemove", targetId: "m2", createdAt: "2026-11-27T00:00:00Z", payload: { material: { id: "m2", position: 1, title: "信纸", use_when: "", body: "青绫。" }, siblingsAfter: ["m1"] } },
      adopted: (w) => { w.materials = w.materials.filter((m) => m.id !== "m2"); },
    },
    {
      kind: "note.remove", target: { noteId: "nt1" }, payload: { noteId: "nt1" }, base: { noteId: "nt1", body: "第一条笔记。", folderId: null },
      application: { kind: "noteRemove", targetId: "nt1", tombstoneId: "stone-nt1" },
      tombstone: { id: "stone-nt1", kind: "noteRemove", targetId: "nt1", createdAt: "2026-11-27T00:00:00Z", payload: { note: { id: "nt1", folder_id: null, body: "第一条笔记。", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z" } } },
      adopted: (w) => { w.notes = []; },
    },
    {
      kind: "note.folder.remove", target: { folderId: "nf2" }, payload: { folderId: "nf2" }, base: { folderId: "nf2", title: "旧档", parentId: null },
      application: { kind: "noteFolderRemove", targetId: "nf2", tombstoneId: "stone-nf2" },
      tombstone: { id: "stone-nf2", kind: "noteFolderRemove", targetId: "nf2", createdAt: "2026-11-27T00:00:00Z", payload: { folder: { id: "nf2", parent_id: null, title: "旧档" } } },
      adopted: (w) => { w.noteFolders = w.noteFolders.filter((f) => f.id !== "nf2"); },
    },
    {
      kind: "story_line.remove", target: { id: "L2" }, payload: {}, base: { exists: true, title: "暗线", color: "#4b5563", position: 1 },
      application: { kind: "storyLineRemove", targetId: "L2", tombstoneId: "stone-L2" },
      tombstone: { id: "stone-L2", kind: "storyLineRemove", targetId: "L2", createdAt: "2026-11-27T00:00:00Z", payload: { line: { id: "L2", position: 1, title: "暗线", color: "#4b5563", description: "", fields: [] }, siblingsAfter: ["L1"] } },
      adopted: (w) => { w.lines = w.lines.filter((l) => l.id !== "L2"); },
    },
    {
      kind: "card_category.remove", target: { id: "cat-e", card_kind: "concept" }, payload: {}, base: { exists: true, name: "空类", description: "", template: "", fields: [], position: 1 },
      application: { kind: "cardCategoryRemove", targetId: "cat-e", tombstoneId: "stone-cat-e" },
      tombstone: { id: "stone-cat-e", kind: "cardCategoryRemove", targetId: "cat-e", createdAt: "2026-11-27T00:00:00Z", payload: { category: { id: "cat-e", kind: "concept", name: "空类", description: "", template: "", position: 1, fields: [] }, siblingsAfter: ["cat-p"] } },
      adopted: (w) => { w.cardCategories = w.cardCategories.filter((c) => c.id !== "cat-e"); },
    },
    {
      kind: "volume.remove", target: { volumeId: "v2" }, payload: { volumeId: "v2" }, base: { exists: true, title: "第二卷", outline: "", position: 1 },
      application: { kind: "volumeRemove", targetId: "v2", tombstoneId: "stone-v2" },
      tombstone: { id: "stone-v2", kind: "volumeDissolve", targetId: "v2", createdAt: "2026-11-27T00:00:00Z", payload: { volume: { id: "v2", position: 1, title: "第二卷", outline: "" }, chapters: [] } },
      adopted: (w) => { w.volumes = w.volumes.filter((v) => v.id !== "v2"); },
    },
    {
      kind: "time.folder.dissolve", target: { folderId: "tf1" }, payload: { folderId: "tf1" }, base: { exists: true, title: "春", childIds: ["t1"] },
      application: { kind: "timeFolderDissolve", targetId: "tf1", tombstoneId: "stone-tf1" },
      tombstone: { id: "stone-tf1", kind: "timeFolderDissolve", targetId: "tf1", createdAt: "2026-11-27T00:00:00Z", payload: { folder: { id: "tf1", parent_id: null, position: 0, title: "春", description: "" }, children: ["t1"] } },
      adopted: (w) => { w.timeNodes = [{ id: "t1", parentId: null, position: 0, kind: "point", title: "立春", description: "" }, { id: "t2", parentId: null, position: 1, kind: "point", title: "惊蛰", description: "" }]; },
    },
  ];

  it("二十一类一类不少（名单里第 5 批那几类）", () => {
    expect(B5_CASES.map((one) => one.kind).sort()).toEqual([
      "beat.move", "beat.range", "card_category.move", "card_category.remove", "card_category.settings",
      "chapter.move", "material.move", "material.remove", "note.folder.move", "note.folder.remove",
      "note.move", "note.remove", "plan.node.move", "story_line.move", "story_line.remove",
      "story_line.settings", "time.folder.dissolve", "time.point.move", "volume.move", "volume.remove",
      "writing.rule.remove",
    ]);
  });

  for (const row of B5_CASES) {
    it(`${row.kind}：点「应用」走 remote.adopt（冻住该冻的那一章），不走 applyToWork / PATCH status`, async () => {
      const items = [item({ id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: row.base })];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      mount("i1", remote, calls, { work: workTextOf(book(), {}), undoWork: undoWorkOf(book()) });
      fireEvent.click(await screen.findByRole("button", { name: "应用" }));
      await waitFor(() => expect(calls.adopt).toHaveLength(1));
      expect(calls.adopt[0].itemId).toBe("i1");
      expect(calls.adopt[0].chapters).toEqual(row.expectChapters ?? []);
      expect(calls.gate.map((one) => one.to)).toHaveLength(1);
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });

    it(`${row.kind}：点「撤回」走 remote.undo（冻住该冻的那一章），不走 applyToWork / POST revert`, async () => {
      const items = [
        item({
          id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: row.base,
          status: "adopted", application: row.application, adoptedAt: "2026-11-27T00:00:00Z",
        }),
      ];
      const tombstones = row.tombstone === undefined ? {} : { [String(row.tombstone.id)]: row.tombstone };
      const sent = backend(items, tombstones);
      const { remote, calls } = hands(items);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const now = book(row.adopted);
      mount("i1", remote, calls, { work: workTextOf(now, {}), undoWork: undoWorkOf(now) });
      fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
      await waitFor(() => expect(calls.undo).toHaveLength(1));
      expect(calls.undo[0]).toEqual({ itemId: "i1", chapters: row.expectUndoChapters ?? [] });
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });
  }

  it("确认门回 confirmInverted / dropValues 时并进 seen 交给后端；门上取消不调后端也不开 run（CONTROL 11-27 定 ②）", async () => {
    const timeMove = B5_CASES.find((one) => one.kind === "time.point.move")!;
    const items = [item({ id: "i1", kind: timeMove.kind, target: timeMove.target, payload: timeMove.payload, base: timeMove.base })];
    const sent = backend(items);
    const { remote, calls } = hands(items, { gate: () => ({ confirmInverted: ["k1"] }) });
    mount("i1", remote, calls, { work: workTextOf(book(), {}), undoWork: undoWorkOf(book()) });
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(calls.adopt).toHaveLength(1));
    expect(calls.adopt[0].seen).toEqual({ outcome: "ready", confirmInverted: ["k1"] });
    expect(oldPath(sent)).toEqual([]);
  });

  it("换分类设置带 dropValues：门确认后把 dropValues: true 并进 seen；取消一笔不发", async () => {
    const settings = B5_CASES.find((one) => one.kind === "card_category.settings")!;
    const cancelledItems = [item({ id: "i1", kind: settings.kind, target: settings.target, payload: settings.payload, base: settings.base })];
    const cancelledSent = backend(cancelledItems);
    const cancelled = hands(cancelledItems, { gate: false });
    const first = render(
      <ChangeListPanel
        threadId="t1"
        onlyItemId="i1"
        work={workTextOf(book(), {})}
        undoWork={undoWorkOf(book())}
        timePoint={{ now: null, cardOverrides: {}, titleOf: () => null }}
        remote={cancelled.remote}
        preview={{ itemId: null, toggle: () => undefined, clear: () => undefined }}
        activity={0}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(cancelled.calls.gate).toHaveLength(1));
    expect(cancelled.calls.opened).toBe(0);
    expect(cancelled.calls.adopt).toEqual([]);
    expect(oldPath(cancelledSent)).toEqual([]);
    first.unmount();

    const confirmedItems = [item({ id: "i2", kind: settings.kind, target: settings.target, payload: settings.payload, base: settings.base })];
    backend(confirmedItems);
    const confirmed = hands(confirmedItems, { gate: () => ({ dropValues: true }) });
    mount("i2", confirmed.remote, confirmed.calls, { work: workTextOf(book(), {}), undoWork: undoWorkOf(book()) });
    fireEvent.click(await screen.findByRole("button", { name: "应用" }));
    await waitFor(() => expect(confirmed.calls.adopt).toHaveLength(1));
    expect(confirmed.calls.adopt[0].seen).toEqual({ outcome: "ready", dropValues: true });
  });

  it("一起采纳：前面已采纳过一条，轮到要问确认的挪时间点前先接一次书再问门，两段带同一个批号", async () => {
    const moveCh = B5_CASES.find((one) => one.kind === "chapter.move")!;
    const moveTime = B5_CASES.find((one) => one.kind === "time.point.move")!;
    const items = [
      item({ id: "i1", position: 0, kind: moveCh.kind, target: moveCh.target, payload: moveCh.payload, base: moveCh.base }),
      item({ id: "i2", position: 1, kind: moveTime.kind, target: moveTime.target, payload: moveTime.payload, base: moveTime.base }),
    ];
    backend(items);
    const { remote, calls } = hands(items, { gate: (apply) => (apply.to === "timePointMove" ? { confirmInverted: ["k1"] } : true) });
    const registered = new Map<string, LiveDeckHandle>();
    mount("i2", remote, calls, {
      work: workTextOf(book(), {}),
      undoWork: undoWorkOf(book()),
      liveDeck: (handle) => {
        registered.set(handle.itemId, handle);
        return () => undefined;
      },
    });
    await waitFor(() => expect(registered.get("i2")?.adoptTogether ?? null).not.toBeNull());
    let ended: unknown = null;
    act(() => registered.get("i2")?.adoptTogether?.(["i1", "i2"], (end) => (ended = end)));
    await waitFor(() => expect(ended).toMatchObject({ written: ["i1", "i2"], stop: null }));
    expect(calls.order).toEqual(["open", "gate:chapterMove", "adopt:i1", "close", "open", "gate:timePointMove", "adopt:i2", "close"]);
    expect(calls.adopt[1].seen).toEqual({ outcome: "ready", confirmInverted: ["k1"] });
    expect(calls.adopt[0].batchId).toBe(calls.adopt[1].batchId);
    expect(calls.adopt[0].batchId).not.toBeNull();
  });
});

/*
  采纳搬到后端第 6 批（收官，单子 order-adopt-b6）：拆章 / 并章 / 拆节拍 / 并节拍 4 类全部走后端 `remote.adopt` 与 `remote.undo`，
  冻结的章列表与老路一致，且零前端老路请求（无 PATCH /status、无 POST /history、无 POST /restore-structure、无 POST /revert）。
*/
describe("第 6 批 4 类结构拆合：点「应用」「撤回」一律走后端（order-adopt-b6）", () => {
  const C1_TEXT = "第一段雨夜。\n\n第二段天亮。";
  const C2_TEXT = "第三段进城。";
  const baseWork = (): Work => ({
    ...emptyWork,
    title: "测试书",
    chapters: [
      {
        id: "c1",
        volumeId: "v1",
        position: 0,
        title: "雨夜",
        text: C1_TEXT,
        wordCount: 12,
        version: 1,
        outline: "",
        timePointId: null, status: "draft",
        beats: [
          { id: "b1", position: 0, title: "雨夜", range: { start: 0, end: 6 }, color: "", tailFollowing: false },
          { id: "b2", position: 1, title: "天亮", range: { start: 8, end: 14 }, color: "", tailFollowing: false },
        ],
      },
      {
        id: "c2",
        volumeId: "v1",
        position: 1,
        title: "进城",
        text: C2_TEXT,
        wordCount: 6,
        version: 1,
        outline: "",
        timePointId: null, status: "draft",
        beats: [{ id: "b3", position: 0, title: "城门", range: { start: 0, end: 6 }, color: "", tailFollowing: false }],
      },
    ],
    volumes: [{ id: "v1", position: 0, title: "第一卷", outline: "" }],
    timeNodes: [],
    lines: [],
    nodes: [],
    concepts: [],
    relations: [],
    materials: [],
    writingRules: [],
    cardCategories: [],
    notes: [],
    noteFolders: [],
  });
  const manuscriptOfWork = (w: Work) => ({
    chapters: w.chapters,
    chapterTexts: Object.fromEntries(w.chapters.map((c) => [c.id, c.text])),
    nodes: w.nodes,
  });

  const splitBefore = chapterStructureNow(manuscriptOfWork(baseWork()), ["c1"]) as ChapterStructure;
  const splitAfter = plannedChapterSplit(splitBefore, 8, "c1b", "天亮");
  const mergeBefore = chapterStructureNow(manuscriptOfWork(baseWork()), ["c1", "c2"]) as ChapterStructure;
  const mergeAfter = plannedChapterMerge(mergeBefore, ["c1", "c2"], "c1");
  const beatSplitBefore = beatStructureNow(manuscriptOfWork(baseWork()), "c1", ["b1"]) as BeatStructure;
  const beatSplitAfter = plannedBeatSplit(beatSplitBefore, "b1", 3, "b1b", "后半");
  const beatMergeBefore = beatStructureNow(manuscriptOfWork(baseWork()), "c1", ["b1", "b2"]) as BeatStructure;
  const beatMergeAfter = plannedBeatMerge(beatMergeBefore, ["b1", "b2"], "b1");

  type B6Row = {
    kind: string;
    target: Record<string, unknown>;
    payload: Record<string, unknown>;
    base: Record<string, unknown>;
    application: Record<string, unknown>;
    adoptedWork: () => Work;
    expectChapters: string[];
    expectUndoChapters: string[];
  };

  const B6_CASES: readonly B6Row[] = [
    {
      kind: "chapter.split",
      target: { chapterId: "c1" },
      payload: { chapterId: "c1", newChapterId: "c1b", offset: 8, newTitle: "天亮", preview: { before: splitBefore, after: splitAfter } },
      base: splitBefore as unknown as Record<string, unknown>,
      application: { kind: "chapterSplit", chapterId: "c1", newChapterId: "c1b", offset: 8, newTitle: "天亮", before: splitBefore, after: splitAfter },
      adoptedWork: () => {
        const w = baseWork();
        w.chapters = [
          ...splitAfter.chapters.map((ch) => ({
            id: ch.id,
            volumeId: ch.volumeId,
            position: ch.position,
            title: ch.title,
            text: ch.text,
            wordCount: ch.text.length,
            version: 1,
            outline: ch.outline,
            timePointId: ch.timePointId, status: "draft" as const,
            beats: splitAfter.beats
              .filter((b) => b.chapterId === ch.id)
              .map((b) => ({
                id: b.id,
                position: b.position,
                title: b.title,
                range: b.rangeStart !== null && b.rangeEnd !== null ? { start: b.rangeStart, end: b.rangeEnd } : null,
                color: b.color,
                tailFollowing: b.tailFollowing,
              })),
          })),
          { ...w.chapters[1], position: 2 },
        ];
        return w;
      },
      expectChapters: ["c1"],
      expectUndoChapters: ["c1", "c1b"],
    },
    {
      kind: "chapter.merge",
      target: { chapterIds: ["c1", "c2"] },
      payload: { chapterIds: ["c1", "c2"], keepChapterId: "c1", preview: { before: mergeBefore, after: mergeAfter } },
      base: mergeBefore as unknown as Record<string, unknown>,
      application: { kind: "chapterMerge", chapterIds: ["c1", "c2"], keepChapterId: "c1", before: mergeBefore, after: mergeAfter },
      adoptedWork: () => {
        const w = baseWork();
        w.chapters = [
          {
            ...w.chapters[0],
            text: C1_TEXT + C2_TEXT,
            beats: [
              ...w.chapters[0].beats,
              { id: "b3", position: 2, title: "城门", range: { start: C1_TEXT.length, end: C1_TEXT.length + 6 }, color: "", tailFollowing: false },
            ],
          },
        ];
        return w;
      },
      expectChapters: ["c1", "c2"],
      expectUndoChapters: ["c1"],
    },
    {
      kind: "beat.split",
      target: { beatId: "b1" },
      payload: { beatId: "b1", newBeatId: "b1b", offset: 3, newTitle: "后半", preview: { before: beatSplitBefore, after: beatSplitAfter } },
      base: beatSplitBefore as unknown as Record<string, unknown>,
      application: { kind: "beatSplit", beatId: "b1", newBeatId: "b1b", offset: 3, newTitle: "后半", before: beatSplitBefore, after: beatSplitAfter },
      adoptedWork: () => {
        const w = baseWork();
        w.chapters[0].beats = beatSplitAfter.beats.map((b) => ({
          id: b.id,
          position: b.position,
          title: b.title,
          range: b.rangeStart !== null && b.rangeEnd !== null ? { start: b.rangeStart, end: b.rangeEnd } : null,
          color: b.color,
          tailFollowing: b.tailFollowing,
        }));
        return w;
      },
      expectChapters: ["c1"],
      expectUndoChapters: ["c1"],
    },
    {
      kind: "beat.merge",
      target: { beatIds: ["b1", "b2"] },
      payload: { beatIds: ["b1", "b2"], keepBeatId: "b1", preview: { before: beatMergeBefore, after: beatMergeAfter } },
      base: beatMergeBefore as unknown as Record<string, unknown>,
      application: { kind: "beatMerge", beatIds: ["b1", "b2"], keepBeatId: "b1", before: beatMergeBefore, after: beatMergeAfter },
      adoptedWork: () => {
        const w = baseWork();
        w.chapters[0].beats = [{ id: "b1", position: 0, title: "雨夜", range: { start: 0, end: 14 }, color: "", tailFollowing: false }];
        return w;
      },
      expectChapters: ["c1"],
      expectUndoChapters: ["c1"],
    },
  ];

  for (const row of B6_CASES) {
    it(`${row.kind}：点「应用」走 remote.adopt（冻住 ${row.expectChapters.join(",")}），零老路请求`, async () => {
      const items = [item({ id: "i1", kind: row.kind, target: row.target, payload: row.payload, base: row.base })];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      const w = baseWork();
      mount("i1", remote, calls, { work: workTextOf(w, {}), undoWork: undoWorkOf(w) });
      fireEvent.click(await screen.findByRole("button", { name: "应用" }));
      await waitFor(() => expect(calls.adopt).toHaveLength(1));
      expect(calls.adopt[0].itemId).toBe("i1");
      expect(calls.adopt[0].chapters).toEqual(row.expectChapters);
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });

    it(`${row.kind}：点「撤回」走 remote.undo（冻住 ${row.expectUndoChapters.join(",")}），零老路请求`, async () => {
      const items = [
        item({
          id: "i1",
          kind: row.kind,
          target: row.target,
          payload: row.payload,
          base: row.base,
          status: "adopted",
          application: row.application,
          adoptedAt: "2026-11-27T00:00:00Z",
        }),
      ];
      const sent = backend(items);
      const { remote, calls } = hands(items);
      vi.spyOn(window, "confirm").mockReturnValue(true);
      const w = row.adoptedWork();
      mount("i1", remote, calls, { work: workTextOf(w, {}), undoWork: undoWorkOf(w) });
      fireEvent.click(await screen.findByRole("button", { name: "撤回" }));
      await waitFor(() => expect(calls.undo).toHaveLength(1));
      expect(calls.undo[0]).toEqual({ itemId: "i1", chapters: row.expectUndoChapters });
      expect(calls.applied).toEqual([]);
      expect(oldPath(sent)).toEqual([]);
    });
  }
});
