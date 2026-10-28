import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork, WorkText } from "../changeList";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";

/**
 * 提议卡上的「放弃」：**点一下就放弃，不带理由**（作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃，不再要求填写理由」）。
 *
 * ~~放弃时可以写一句为什么（P2，作者 09-18）——点「放弃」就开那个框（作者 2026-09-23）~~：那个框（`RejectNote`）撤了。**判据落在真发出去
 * 的那个请求体上**：只有状态一格（多一个 `outcomeNote`、哪怕是空串都红——后端「不带那一格时原来那句不会被清掉」，空串是一次真的写入）。
 * 已经存下的理由照旧显示（那是记录）。
 *
 * 已拒绝的也撤得回（CONTROL 2026-10-11 定，作者问「那撤销按钮是干什么的」）：卡上「撤回」，点了回到待处理、又有「应用」「放弃」。
 */

type Sent = { url: string; method: string; body: unknown };

function stub(items: ChangeItemView[]): Sent[] {
  const sent: Sent[] = [];
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "t1", roundId: "r1", createdAt: "2026-09-18T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = init?.method ?? "GET";
      const raw = init?.body;
      sent.push({
        url,
        method,
        body: raw === undefined || raw === null ? null : JSON.parse(String(raw)),
      });
      const json = (value: unknown) =>
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.includes("/change-items/")) {
        const target = items.find((one) => url.includes(one.id));
        if (target !== undefined && method === "POST" && url.endsWith("/revert")) {
          // 真后端（`revert_status`）撤回一次拒绝：回待处理，那句理由跟着清掉，作品不动。
          target.status = "pending";
          target.outcomeNote = null;
          target.revertedAt = "2026-10-11T00:00:00Z";
          return json(target);
        }
        if (target !== undefined && method === "PATCH") {
          const patch = JSON.parse(String(raw ?? "{}"));
          target.status = patch["status"];
          // 后端只在**带了**那一格时才写；不带的时候原来那句原样留着。
          if (patch["outcomeNote"] !== undefined) target.outcomeNote = patch["outcomeNote"];
        }
        return json(target);
      }
      if (url.includes("/items")) return json(items.filter((one) => url.includes(one.setId)));
      if (url.includes("/change-sets")) return json(sets);
      return json({});
    }),
  );
  return sent;
}

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: "旧那一句" },
    payload: { text: "换成这一句" },
    rationale: "",
    base: { exists: true, chapter_id: "c1", text: "开头。旧那一句。结尾。" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

const WORK: WorkText = {
  chapters: { c1: "开头。旧那一句。结尾。" },
  nodeBodies: {},
  cardTextAt: () => undefined,
  timePoint: () => undefined,
  cardExistence: () => undefined,
  planNode: () => undefined,
  relation: () => undefined,
  storyLine: () => undefined,
  concept: () => undefined,
  chapter: () => undefined,
  beat: () => undefined,
  material: () => undefined,
  writingRule: () => undefined,
  volume: () => undefined,
  manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
};

const NO_UNDO_WORK: UndoWork = {
  chapterTexts: {},
  chapters: [],
  timeNodes: [],
  lines: [],
  nodes: [],
  concepts: [],
  relations: [],
  volumes: [],
  materials: [],
  writingRules: [],
};

const NO_TIME: ChangeListPanelProps["timePoint"] = {
  now: null,
  cardOverrides: {},
  titleOf: () => null,
};

const NO_PREVIEW: ChangePreview = { itemId: null, toggle: () => {}, clear: () => {} };

function mount(items: ChangeItemView[]) {
  const sent = stub(items);
  render(
    <ChangeListPanel
      threadId="t1"
      onlyItemId={items[0].id}
      work={WORK}
      undoWork={NO_UNDO_WORK}
      timePoint={NO_TIME}
      applyToWork={async () => true}
      settleWork={() => null}
      saveStatus="idle"
      preview={NO_PREVIEW}
      activity={0}
    />,
  );
  return sent;
}

/** 那一次 `PATCH …/status` 的请求体。没发过就是 `undefined`。 */
function statusBody(sent: Sent[]): unknown {
  return sent.find((one) => one.method === "PATCH" && one.url.includes("/status"))?.body;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("提议卡 · 放弃点一下就生效（~~放弃时的理由框~~）", () => {
  it("点「放弃」就放弃：不开框，发出去的只有状态一格", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));

    // 变异点：「放弃」恢复开框——这里没有请求、却多出一个输入框。
    expect(document.querySelector("textarea")).toBeNull();
    // 整个 body `toEqual`：多带一格 `outcomeNote`（哪怕空串）都红。
    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
    expect(await screen.findByText("已拒绝")).toBeInTheDocument();
  });

  it("「写一句为什么」那颗按钮没有了", async () => {
    mount([item()]);
    await screen.findByRole("button", { name: "放弃" });
    expect(screen.queryByRole("button", { name: "写一句为什么" })).toBeNull();
  });

  /*
    ~~写了就带着那句话出去~~ / ~~框空着也放弃得了~~ / ~~只打了空白也算没写~~ / ~~⌘Enter、Ctrl+Enter 确认~~ / ~~Esc、「取消」收起~~ /
    ~~写过的那句话卡上看得见~~：都是理由框的规矩，框作者 2026-10-11 撤了。
  */

  it("库里本来就记着一句的，读回来就看得见（存下的记录照旧显示）", async () => {
    // 这一条不经过按钮：作者从前放弃时写的那句，这次打开这条对话照样在。
    mount([item({ status: "rejected", outcomeNote: "上次写的那句" })]);
    expect(await screen.findByText("放弃理由：上次写的那句")).toBeInTheDocument();
  });
});

describe("已拒绝的卡 · 撤回（CONTROL 2026-10-11）", () => {
  it("已拒绝的卡上有「撤回」；点了发 `…/revert`，卡回到待处理，又有「应用」「放弃」", async () => {
    const sent = mount([item({ status: "rejected" })]);
    fireEvent.click(await screen.findByRole("button", { name: "撤回" }));

    await waitFor(() =>
      expect(sent.some((one) => one.method === "POST" && one.url.endsWith("/change-items/i1/revert"))).toBe(true),
    );
    // 不碰作品、不打点：撤回拒绝只记账（没有一条写作品 / 打历史点的请求）。
    expect(sent.some((one) => one.url.includes("/history"))).toBe(false);
    expect(await screen.findByRole("button", { name: "应用" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(screen.queryByText("已拒绝")).toBeNull();
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });

  it("同组另一版此刻采纳着：已拒绝的那一张不给「撤回」（回去也是被顶掉的那一版）", async () => {
    const rejected = item({ status: "rejected" });
    const adopted = item({ id: "i2", position: 1, variantIndex: 2, status: "adopted" });
    mount([rejected, adopted]);
    expect(await screen.findByText("已拒绝")).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole("button", { name: "撤回" })).toBeNull();
  });
});
