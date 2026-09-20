import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork, WorkText } from "../changeList";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";

/**
 * 放弃时顺手写一句为什么（P2，作者 09-18：「拒绝也可以添加理由」）。
 *
 * 这句话不是备忘：下一轮开场时后端把这条对话里各条提议的结局连同它一起喂给 AI，所以
 * 「太直白了」会真的改变下一版的写法。于是**判据落在真发出去的那个请求体上**——这条路
 * 少了那一格不会报错：卡照旧变成「已放弃」，屏幕上一切如常，只是 AI 永远看不到那句话。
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
      flushWork={() => {}}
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

describe("提议卡 · 放弃时写一句为什么", () => {
  it("写了就带着那句话出去", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "写一句为什么" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "太直白了" },
    });
    fireEvent.click(screen.getByRole("button", { name: "放弃" }));

    // 变异点：那一格不发出去——这一条红。
    await waitFor(() =>
      expect(statusBody(sent)).toEqual({ status: "rejected", outcomeNote: "太直白了" }),
    );
  });

  it("没写就整格不带，不是带一个空串", async () => {
    /*
      后端「不带那一格时原来那句不会被清掉」，而空串是一次真的写入。断言写成整个 body
      `toEqual({status})`（多一个键就红），不写成「那一格是空的」——后者在带了空串时
      照样绿，而那正是要防的那一种。
    */
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));

    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("框开着但只打了空白，也算没写", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "写一句为什么" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), { target: { value: "  \n " } });
    fireEvent.click(screen.getByRole("button", { name: "放弃" }));

    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("「放弃」照旧一下点完：不点开那个框也走得通", async () => {
    // 派工的原话是「可选，不写照旧直接放弃」。理由那一格不许挡在这条路上——反过来做
    // （点「放弃」先弹框）会给每一次放弃都加一下点击，而绝大多数放弃是没话可说的。
    const sent = mount([item()]);
    const discard = await screen.findByRole("button", { name: "放弃" });
    expect(screen.queryByLabelText("放弃的理由")).not.toBeInTheDocument();

    fireEvent.click(discard);
    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("写过的那句话，卡上看得见", async () => {
    // 作者回头翻这条对话时得知道自己当初说了什么——不然那句话只活在 AI 的开场清单里，
    // 写的人自己反而看不到。
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "写一句为什么" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "太直白了" },
    });
    fireEvent.click(screen.getByRole("button", { name: "放弃" }));

    await waitFor(() => expect(statusBody(sent)).toBeDefined());
    expect(await screen.findByText("已放弃")).toBeInTheDocument();
    expect(await screen.findByText("你写的：太直白了")).toBeInTheDocument();
  });

  it("点「不写了」把框收起来，那句话不会跟着发出去", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "写一句为什么" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "写了一半又不想说了" },
    });
    fireEvent.click(screen.getByRole("button", { name: "不写了" }));
    expect(screen.queryByLabelText("放弃的理由")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "放弃" }));
    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("库里本来就记着一句的，读回来就看得见", async () => {
    // 这一条不经过按钮：作者上次放弃时写的那句，这次打开这条对话照样在。
    mount([item({ status: "rejected", outcomeNote: "上次写的那句" })]);
    expect(await screen.findByText("你写的：上次写的那句")).toBeInTheDocument();
  });
});
