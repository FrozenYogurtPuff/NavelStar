import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { decideCard } from "../agent/cardDecisions";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/*
  **模块探针**：把真实现包成 `vi.fn`，问面板和胶囊各调没调它（同 `live-deck.test.tsx`）。只比结果拦不住「面板里逐字抄了一份」。
*/
vi.mock("../agent/cardDecisions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/cardDecisions")>();
  return { ...actual, decideCard: vi.fn(actual.decideCard) };
});

/**
 * live mode 里 ✓ 写成之后，主界面切到那一条的**正式页面**（作者 2026-09-26：「live mode中点击✓后，应该将当前页切换到最近审批确认的
 * 这个条目的正式页面」）：改动真正落在的那一处、不带预览 diff；live 不退出，胶囊还在，按 › 接着看下一条的预览。
 *
 * 挂的是真组合，桩同 `live-panel-deck.test.tsx`（那一份照抄过来，多一个「某一条的状态写不进去」）。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.mocked(decideCard).mockClear();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
  { id: "s2", threadId: "chapter:c3", roundId: "r2", createdAt: "2026-09-05T00:00:00Z", status: "pending" },
  { id: "s3", threadId: "chapter:c3", roundId: "r3", createdAt: "2026-09-06T00:00:00Z", status: "pending" },
];

/** 三轮三条，互不重叠：第 1、2、3 处。 */
function three(): ChangeItemView[] {
  return [
    rewrite("a", "s1", "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", "s2", "浆色也对不上", "浆色怎么也仿不出来"),
    rewrite("c", "s3", "南市方向有火光", "南边坊里有火光"),
  ];
}

type Call = { url: string; method: string; body: Record<string, unknown> | null };

/**
 * 后端桩。`historyFails`：「应用变更前」那个历史点存不上（`/history` 回 500）——采纳停在第一步，一个字不写（「没写成」）。
 */
function stub(items: ChangeItemView[], historyFails = false): Call[] {
  const calls: Call[] = [];
  let revision = 0;
  let chats = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) {
        // 空体那一趟是探测模型配没配：回 400 = 配了。
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        chats += 1;
        const threadId = (init?.headers as Record<string, string> | undefined)?.["x-agent-thread-id"];
        // 晚一点回完：批量「✎」要等前一轮回完才发下一轮，这一段就是它要等的那一段。
        await new Promise((resolve) => setTimeout(resolve, 30));
        return new Response(
          [
            { type: "RUN_STARTED", threadId, runId: `r-${chats}` },
            { type: "RUN_FINISHED", threadId, runId: `r-${chats}` },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/history") && historyFails) {
        return json({ error: "internal_error", detail: "后端这会儿存不上。" }, 500);
      }
      if (url.includes("/history")) {
        return json({ id: `h${calls.length}`, createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
          if (typeof patch["outcomeNote"] === "string") target.outcomeNote = patch["outcomeNote"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(SETS);
      revision += 1;
      return json({ revision });
    }),
  );
  return calls;
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const panel = () => screen.getByRole("region", { name: "live mode 进度" });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const deck = () => within(panel()).getByRole("group", { name: /^批阅/ });
const pill = (name: "多选" | "全选") => within(panel()).getByRole("button", { name });
const pick = (at: number) => within(panel()).getByRole("checkbox", { name: `选中第 ${at} 处` });
const picks = () => within(panel()).queryAllByRole("checkbox");
const batchNote = () => panel().querySelector("[data-live-batch-note]")?.textContent ?? null;
/** 面板上开着的那个框（放弃的理由 / 在此基础上修改）。 */
const dialog = () => {
  const found = panel().querySelector<HTMLElement>("[data-live-panel-dialog]");
  if (found === null) throw new Error("面板上没有开着的框");
  return within(found);
};
const statusOf = (items: ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
const patches = (calls: Call[]) =>
  calls.filter((call) => call.method === "PATCH" && call.url.includes("/change-items/"));
/** 真发了一句话的那几趟 `/agent/chat`：（引用的哪一条，最后那句话）。 */
const chats = (calls: Call[]) =>
  calls
    .filter((call) => call.url.includes("/agent/chat") && call.body !== null)
    .map((call) => {
      const body = call.body as { forwardedProps?: Record<string, unknown>; messages?: { role: string; content: unknown }[] };
      const last = [...(body.messages ?? [])].reverse().find((message) => message.role === "user");
      const content = last?.content;
      const text = typeof content === "string" ? content : JSON.stringify(content);
      return { derivedFromItemId: body.forwardedProps?.["derivedFromItemId"] ?? null, text };
    });

/** 进 live mode，停在第 1 处。 */
async function enter(n: number) {
  await waitFor(() => expect(within(panel()).getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(within(panel()).getByRole("button", { name: "进入 live mode" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  // 登记晚一拍到（`LiveDeckHost` / 卡），等面板上 ✓ 能按。
  await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
}

/** 改设定卡「沈砚」的描述——落点在世界观页那张卡（夹具 `concept:k1@t3`，同 `live-stream.test.tsx` 的 `describeCard`）。 */
function describeCard(id: string, setId: string): ChangeItemView {
  return {
    id,
    setId,
    position: 0,
    kind: "card.description",
    target: { kind: "concept", id: "k1" },
    payload: { description: "巡夜司夜官，伤已好了。" },
    rationale: "",
    base: { exists: true, kind: "concept", id: "k1", at: "t3", description: "巡夜司夜官，已受伤。" },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const editor = () => screen.getByRole("textbox", { name: "章节正文" });
/**
 * 正式页面上罩着的那一截（`data-formal-landing` 那一层，「起:止」）落在正文里是哪几个字。量矩形 jsdom 做不到，那一层照样挂着、
 * 带着范围——范围对不对这里问，画出来的样子截图里看。
 */
const landed = (session: () => Session) => {
  const range = document.querySelector("[data-formal-landing]")?.getAttribute("data-formal-landing") ?? null;
  if (range === null) return null;
  const [from, to] = range.split(":").map(Number);
  return (session().drafts["c3"] ?? "").slice(from, to);
};
/** 作者的选区没被动过：原生选区是空的、会话上也没有一份（底栏引用条不冒出来）。 */
const selectionUntouched = (session: () => Session) => {
  expect(window.getSelection()?.toString() ?? "").toBe("");
  expect(session().selection).toBeNull();
};

describe("live mode · ✓ 写成之后切到那一条的正式页面", () => {
  it("正文类：胶囊上 ✓ → 创作页那一章的正式编辑器（不画预览 diff、不锁）、改完的那一截被选中；胶囊还在、仍 2/3；按 › 接着看下一条的预览", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();

    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(session().liveFormalPlace).not.toBeNull());
    expect(statusOf(items)).toEqual(["a:pending", "b:adopted", "c:pending"]);
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c3");
    // 不带预览 diff：没有「正文预览」那一块、没有那一句横幅，是真的编辑器、字是改完之后的。
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(screen.queryByText("这一条已经采纳了")).toBeNull();
    expect(editor()).toHaveTextContent("浆色怎么也仿不出来");
    expect(session().liveTarget).toBeNull();
    expect(session().liveLayers).toEqual([]);
    expect(session().liveLocked).toBe(false);
    /*
      改动落点：改完之后**真改了的那几个字**被选中（采纳记录里的前后两版掐掉了没变的头尾：「浆色也对不上」→「浆色怎么也仿不出来」
      记的是「也对不上」→「怎么也仿不出来」）。真浏览器里还会滚进视野，jsdom 不排版量不到，截图里看。
    */
    await waitFor(() => expect(landed(session)).toBe("怎么也仿不出来"));
    // 只罩一层、滚进视野，不替作者选东西（~~选中那一截~~：那会变成作者的选区，下一句话当上下文带出去）。
    selectionUntouched(session);
    // live 不退出：胶囊还在，停在这一条上。
    expect(position()).toBe("2/3");
    // ~~胶囊上说「已应用」~~：作者 2026-09-27 改成整枚胶囊变绿、不摆那颗小签（`data-live-adopted`，见 `live-capsule-done.test.tsx`）。
    expect(capsule()).toHaveAttribute("data-live-adopted", "");

    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    expect(position()).toBe("3/3");
    expect(session().liveFormalPlace).toBeNull();
    expect(document.querySelector("[data-formal-landing]")).toBeNull();
    expect(session().liveTarget?.itemId).toBe("c");
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("按完 ✓ 马上走开（同一拍按 ›）：写成之后不把作者拽回那一条", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    expect(position()).toBe("2/3");
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:pending", "c:pending"]));
    // 写成的回报（面板重读清单、报「已采纳」）要再晚一点：等它到了再看。
    await waitFor(() => expect(panel().querySelector('[data-live-queue-status="adopted"]')).not.toBeNull());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(position()).toBe("2/3");
    expect(session().liveFormalPlace).toBeNull();
    expect(session().liveTarget?.itemId).toBe("b");
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("面板上的 ✓ 一样切过去（同一个入口）", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(session().liveFormalPlace).toMatchObject({ page: "write", chapterId: "c3" }));
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    await waitFor(() => expect(landed(session)).toBe("雨气浸透了半边"));
    selectionUntouched(session);
    expect(position()).toBe("1/3");
    // 正式页面不锁：作者接着改字，改完那一截的位置就对不上了——那一层撤掉，不罩在错的字上。
    act(() => session().setDraftText("c3", `补一句。${session().drafts["c3"] ?? ""}`));
    await waitFor(() => expect(document.querySelector("[data-formal-landing]")).toBeNull());
  });

  it("设定卡类：切到世界观页那张卡，卡上是采纳之后的描述、不画 diff", async () => {
    const items = [rewrite("a", "s1", "被潮气浸透一角", "被雨气浸透了半边"), describeCard("k", "s2")];
    stub(items);
    const session = open();
    await enter(2);
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(session().surface).toBe("world"));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    expect(session().liveTarget?.itemId).toBe("k");

    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(session().liveFormalPlace).toMatchObject({ page: "world", worldPane: "setting", conceptId: "k1" }));
    expect(statusOf(items)).toEqual(["a:pending", "k:adopted"]);
    expect(session().surface).toBe("world");
    expect(session().conceptId).toBe("k1");
    expect(session().liveTarget).toBeNull();
    expect(screen.getByDisplayValue("巡夜司夜官，伤已好了。")).toBeInTheDocument();
    expect(position()).toBe("2/2");
  });

  it("没写成（「应用变更前」那个历史点存不上，一个字没写）：不切——还是那一条的预览，胶囊上照旧能再点 ✓", async () => {
    const items = three();
    const calls = stub(items, true);
    const session = open();
    await enter(3);
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    // 等那一趟历史点真的回了 500、面板收完尾。
    await waitFor(() => expect(calls.some((call) => call.url.includes("/history") && call.method === "POST")).toBe(true));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(statusOf(items)[0]).toBe("a:pending");
    expect(session().drafts["c3"] ?? "").not.toContain("被雨气浸透了半边");
    expect(session().liveFormalPlace).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
    expect(session().liveTarget?.itemId).toBe("a");
  });

  it("多选批量 ✓：切到最后一条写成的那一条（光标跟过去）", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pick(1));
    fireEvent.click(pick(2));
    fireEvent.click(within(deck()).getByRole("button", { name: "应用选中的 2 条" }));
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:pending"]));
    await waitFor(() => expect(position()).toBe("2/3"));
    expect(session().liveFormalPlace).toMatchObject({ page: "write", chapterId: "c3" });
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    await waitFor(() => expect(landed(session)).toBe("怎么也仿不出来"));
  });
});
