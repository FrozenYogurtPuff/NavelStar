import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import type { UndoWork, WorkText } from "../changeList";
import { ChangeListPanel, type ChangeListPanelProps, type ChangePreview } from "./ChangeListPanel";

/**
 * 放弃时可以写一句为什么（P2，作者 09-18：「拒绝也可以添加理由」）——**点「放弃」就开那个框**
 * （作者 2026-09-23：「「写一句为什么」合并->放弃卡片的时候有可选对话框可以输入原因，也可以什么都
 * 不输入直接放弃」）。~~放弃照旧一下点完，想写的人先点「写一句为什么」~~——09-18 那一版。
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

/** 框里那颗「放弃」（确认）。框没开就是 `null`。 */
function confirmButton(): HTMLElement | null {
  const note = document.querySelector<HTMLElement>("[data-reject-note]");
  return note === null ? null : within(note).getByRole("button", { name: "放弃" });
}

describe("提议卡 · 放弃时的理由框", () => {
  it("点「放弃」先开框，不是一下就放弃了；光标已经在框里", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));

    // 变异点：「放弃」照旧直接 `discard`——这里会先发出一条 PATCH、框也不会开。
    expect(screen.getByLabelText("放弃的理由")).toHaveFocus();
    await act(async () => undefined);
    expect(statusBody(sent)).toBeUndefined();
    // 框开着时外面那一颗不画：同一个名字屏幕上只出现一次，框里那颗就是确认。
    expect(screen.getAllByRole("button", { name: "放弃" })).toHaveLength(1);
  });

  it("「写一句为什么」那颗按钮没有了", async () => {
    mount([item()]);
    await screen.findByRole("button", { name: "放弃" });
    expect(screen.queryByRole("button", { name: "写一句为什么" })).toBeNull();
  });

  it("写了就带着那句话出去", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "太直白了" },
    });
    fireEvent.click(confirmButton()!);

    // 变异点：那一格不发出去——这一条红。
    await waitFor(() =>
      expect(statusBody(sent)).toEqual({ status: "rejected", outcomeNote: "太直白了" }),
    );
  });

  it("框空着也放弃得了：整格不带，不是带一个空串", async () => {
    /*
      后端「不带那一格时原来那句不会被清掉」，而空串是一次真的写入。断言写成整个 body
      `toEqual({status})`（多一个键就红），不写成「那一格是空的」——后者在带了空串时
      照样绿，而那正是要防的那一种。
    */
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    const confirm = confirmButton()!;
    // 变异点：空框时确认按钮不许按（`disabled`）——这一句红。
    expect(confirm).not.toBeDisabled();
    fireEvent.click(confirm);

    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("框里只打了空白，也算没写", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), { target: { value: "  \n " } });
    fireEvent.click(confirmButton()!);

    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("⌘Enter / Ctrl+Enter 就是确认放弃；普通 Enter 是换行", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    const box = screen.getByLabelText("放弃的理由");
    fireEvent.change(box, { target: { value: "太直白了" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await act(async () => undefined);
    expect(statusBody(sent)).toBeUndefined();

    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    await waitFor(() =>
      expect(statusBody(sent)).toEqual({ status: "rejected", outcomeNote: "太直白了" }),
    );
  });

  it("Ctrl+Enter 同样确认（不是苹果键盘）", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    fireEvent.keyDown(screen.getByLabelText("放弃的理由"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("Esc 是取消：框收起来，什么都不发，「放弃」回到卡上", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "写了一半又不想说了" },
    });
    fireEvent.keyDown(screen.getByLabelText("放弃的理由"), { key: "Escape" });

    expect(screen.queryByLabelText("放弃的理由")).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(statusBody(sent)).toBeUndefined();
    expect(screen.getByRole("button", { name: "放弃" })).toBeInTheDocument();
  });

  it("点「取消」同 Esc；再点「放弃」开的是一个空框，上次写的那半句不跟着发", async () => {
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "写了一半又不想说了" },
    });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("放弃的理由")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "放弃" }));
    expect(screen.getByLabelText("放弃的理由")).toHaveValue("");
    fireEvent.click(confirmButton()!);
    await waitFor(() => expect(statusBody(sent)).toEqual({ status: "rejected" }));
  });

  it("写过的那句话，卡上看得见", async () => {
    // 作者回头翻这条对话时得知道自己当初说了什么——不然那句话只活在 AI 的开场清单里，
    // 写的人自己反而看不到。
    const sent = mount([item()]);
    fireEvent.click(await screen.findByRole("button", { name: "放弃" }));
    fireEvent.change(screen.getByLabelText("放弃的理由"), {
      target: { value: "太直白了" },
    });
    fireEvent.click(confirmButton()!);

    await waitFor(() => expect(statusBody(sent)).toBeDefined());
    expect(await screen.findByText("已拒绝")).toBeInTheDocument();
    expect(await screen.findByText("放弃理由：太直白了")).toBeInTheDocument();
  });

  it("库里本来就记着一句的，读回来就看得见", async () => {
    // 这一条不经过按钮：作者上次放弃时写的那句，这次打开这条对话照样在。
    mount([item({ status: "rejected", outcomeNote: "上次写的那句" })]);
    expect(await screen.findByText("放弃理由：上次写的那句")).toBeInTheDocument();
  });
});
