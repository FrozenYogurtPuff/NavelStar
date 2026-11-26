import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROPOSAL_SECTIONS, setAppearance } from "../appearance";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { decideCard } from "../agent/cardDecisions";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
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
 * live mode 里批阅完一条：**跳到下一条待处理的**（作者 2026-09-27：「胶囊上审批当前条目后会自动跳转到下一个需要审批的条目」）；
 * 一条都不剩了才停下——✓ 那一路停在最后写成那一条的**正式页面**（作者 2026-09-26：「live mode中点击✓后，应该将当前页切换到最近审批
 * 确认的这个条目的正式页面」）：改动真正落在的那一处、不带预览 diff；live 不退出，胶囊还在。
 *
 * ~~✓ 写成之后一律切到正式页面、停在原处~~：CONTROL 问了这和「自动跳」撞不撞，作者 09-27 选直接跳下一条，正式页面只在没有下一条时。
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
    versionRootId: id,
    versionNumber: 1,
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

/** 正文两类（采纳搬到后端第 4 批，单子 order-adopt-b4）：`POST …/adopt` 归替身答（`textBackend`），别的类照这一份桩自己那一段。 */
const TEXT_KINDS: ReadonlySet<string> = new Set(["text.replace", "text.insert"]);

/**
 * 后端桩。`historyFails`：「应用变更前」那个历史点存不上——采纳停在第一步，一个字不写（「没写成」）。正文两类采纳搬到后端以后（第 4 批）那个点是后端
 * 那一趟自己打的：替身照后端那一种回（`refuse` 给 `no_point`，一字不写、条目照旧待处理）；~~只靠 `/history` 回 500~~（那一趟页面不再自己发），那一支照旧留着。
 */
function stub(items: ChangeItemView[], historyFails = false): Call[] {
  const calls: Call[] = [];
  let chats = 0;
  /*
    正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。书由下面 `GET /api/work`
    那一段回：底子是替身那一本（正文是它写的），再叠上设定卡描述那几笔（第 3 批，这一份桩自己记的）——替身自己不回书（`serveWork: false`）。
    `revision` 和替身共用（`bump`）。
  */
  const backend = textBackend(items, work, historyFails ? { serveWork: false, refuse: () => "no_point" } : { serveWork: false });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      // 替身只采纳正文两类：一趟 `POST …/adopt` 里有别的类（设定卡描述）就交给下面那一段（页面一趟只发一条，不会混着来）。
      const adopting = method === "POST" && url.endsWith("/change-items/adopt") ? ((JSON.parse(raw ?? "{}") as { itemIds?: string[] }).itemIds ?? []) : [];
      if (adopting.every((itemId) => TEXT_KINDS.has(items.find((entry) => entry.id === itemId)?.kind ?? ""))) {
        const answered = await backend.answer(url, method, raw);
        if (answered !== null) return answered;
      }
      // 页面自己写的正文（作者打的字，`PUT /chapters/{id}/text`）也写进同一本书：接书不许把它们退回去。
      const putText = method === "PUT" ? /\/api\/chapters\/([^/]+)\/text$/.exec(new URL(url, "http://x").pathname) : null;
      if (putText !== null) {
        const chapter = backend.book.chapters.find((one) => one.id === putText[1]);
        const text = (raw === null ? null : (JSON.parse(raw) as { text?: unknown }))?.text;
        if (chapter !== undefined && typeof text === "string") chapter.text = text;
      }
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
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
      /*
        名单里的类（设定卡描述第 3 批搬到了后端，单子 order-adopt-b3）：卡上 ✓ 调 `POST /change-items/adopt`，后端写、记账；页面照 `GET /api/work` 接书。
        桩照后端那样把那一条记成已采纳，`GET /api/work` 回写过之后的那一本（那一刻那一版换成提议那一份）。正文两类（第 4 批）上面替身答了，走不到这里。
      */
      if (method === "POST" && url.endsWith("/change-items/adopt")) {
        const [itemId] = (JSON.parse(raw ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        const target = items.find((entry) => entry.id === itemId);
        if (target !== undefined) target.status = "adopted";
        return json({ results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }], stoppedAt: null, revision: backend.bump(), historyVersionId: "h1" });
      }
      if (method === "GET" && /\/change-items\/[^/]+\/undo-check$/.test(url)) {
        return json({ canUndo: true, code: null, why: null, reasons: [], plain: null, batchId: null, batchSize: 0 });
      }
      if (method === "GET" && new URL(url, "http://x").pathname === "/api/work") {
        /*
          底子是替身那一本：正文两类采纳写的（第 4 批）、页面自己 PUT 的正文（上面写进去的）都在里面——同一本书，接书不许把它们退回去。
          ~~`structuredClone(work)` 再把这一份桩记下的 PUT 正文一笔笔叠上~~：正文采纳不再走 PUT。
        */
        const book = structuredClone(backend.book);
        for (const entry of items) {
          if (entry.kind !== "card.description" || entry.status !== "adopted") continue;
          const base = entry.base as { id: string; at: string | null };
          const card = book.concepts.find((one) => one.id === base.id);
          const text = (entry.payload as { description: string }).description;
          if (card !== undefined && base.at !== null) card.snapshots = { ...card.snapshots, [base.at]: text };
          else if (card !== undefined) card.description = text;
        }
        return json({ ...book, revision: backend.revision });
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
      return json({ revision: backend.bump() });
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

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const deck = () => within(screen.getByRole("group", { name: "审阅提议导航" })).getByRole("group", { name: /^批阅/ });
const pill = (name: "多选" | "全选") => within(panel()).getByRole("button", { name });
const pick = (at: number) => within(panel()).getByRole("checkbox", { name: `选中第 ${at} 处` });
const picks = () => within(panel()).queryAllByRole("checkbox");
const batchNote = () => panel().querySelector("[data-live-batch-note]")?.textContent ?? null;
/** 卡上开着的那个框（放弃的理由 / 在此基础上修改），抬头下面那一格。~~`data-live-panel-dialog`~~：2026-10-05 胶囊那一个和卡上那一个合成一个。 */
// ~~在卡里找（`panel().querySelector`）~~：作者 2026-10-14 胶囊挪到页面顶上，框跟着胶囊走，贴着胶囊条底下浮着（`[data-live-below]`）。
const dialog = () => {
  const found = document.querySelector<HTMLElement>("[data-live-below] [data-live-deck-dialog]");
  if (found === null) throw new Error("胶囊条下面没有开着的框");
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
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  // 登记晚一拍到（`LiveDeckHost` / 卡），等面板上 ✓ 能按。
  await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
}

/** 改设定卡「沈砚」的描述——落点在世界观页那张卡（夹具 `concept:k1@t3`，同 `live-stream.test.tsx` 的 `describeCard`）。 */
function describeCard(id: string, setId: string): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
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
  return shown(session).slice(from, to);
};
/**
 * 屏幕上那一章的正文（同会话：`drafts[id] ?? chapter.text`）。~~只读 `drafts`~~：正文采纳搬到了后端（第 4 批，单子 order-adopt-b4），后端写的书接进来以后
 * 草稿那一层清掉，字在 `bookWork` 上。
 */
const shown = (session: () => Session) =>
  session().drafts["c3"] ?? session().bookWork.chapters.find((one) => one.id === "c3")?.text ?? "";
/** 作者的选区没被动过：原生选区是空的、会话上也没有一份（底栏引用条不冒出来）。 */
const selectionUntouched = (session: () => Session) => {
  expect(window.getSelection()?.toString() ?? "").toBe("");
  expect(session().selection).toBeNull();
};

/**
 * 这几条问的是行本身（次序、状态、行上那几颗），不是分段：先把各段都打开。作者 11-21 起这张列表按状态分段、缺省只开待处理（单子 order-proposal-sections），
 * 处理过的那几行在收着的段里不画；分段本身（先后、数、开收、记住、跳过去自己打开）在 `proposalSections.test.tsx`。
 */
const openAllSections = () => setAppearance({ proposalSections: Object.fromEntries(PROPOSAL_SECTIONS.map((one) => [one, true])) });

describe("live mode · 批阅完跳下一条待处理的；一条都不剩才停在正式页面", () => {
  it("正文类：胶囊上 ✓ → 跳到下一条的预览；最后一条 ✓ → 没有下一条了，停在它的正式页面（不画预览 diff、不锁、落点罩着），胶囊完成绿；按 ‹ 回到上一条的预览", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();

    // 第 1 处 ✓：跳到第 2 处的预览（~~切到第 1 处的正式页面、停在 1/3~~）。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    expect(statusOf(items)).toEqual(["a:adopted", "b:pending", "c:pending"]);
    expect(session().liveTarget?.itemId).toBe("b");
    expect(session().liveFormalPlace).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();

    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("3/3"));
    expect(session().liveTarget?.itemId).toBe("c");

    // 最后一条待处理的：没有下一条了，停在它的正式页面。
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(session().liveFormalPlace).not.toBeNull());
    expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:adopted"]);
    expect(session().surface).toBe("write");
    expect(session().chapterId).toBe("c3");
    // 不带预览 diff：没有「正文预览」那一块、没有那一句横幅，是真的编辑器、字是改完之后的。
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    expect(screen.queryByText("已写进稿子。淡色的是当时改动的地方。")).toBeNull();
    expect(editor()).toHaveTextContent("南边坊里有火光");
    expect(session().liveTarget).toBeNull();
    expect(session().liveLayers).toEqual([]);
    expect(session().liveLocked).toBe(false);
    /*
      改动落点：改完之后**真改了的那几个字**罩着（采纳记录里的前后两版掐掉了没变的头尾：「南市方向有火光」→「南边坊里有火光」
      记的是「市方向」→「边坊里」）。真浏览器里还会滚进视野，jsdom 不排版量不到，截图里看。
    */
    await waitFor(() => expect(landed(session)).toBe("边坊里"));
    // 只罩一层、滚进视野，不替作者选东西（~~选中那一截~~：那会变成作者的选区，下一句话当上下文带出去）。
    selectionUntouched(session);
    // live 不退出：胶囊还在，停在这一条上，全部处理完那一套。
    expect(position()).toBe("3/3");
    expect(capsule()).toHaveAttribute("data-live-done", "");

    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    expect(position()).toBe("2/3");
    expect(session().liveFormalPlace).toBeNull();
    expect(document.querySelector("[data-formal-landing]")).toBeNull();
    expect(session().liveTarget?.itemId).toBe("b");
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("按完 ✓ 马上走开（同一拍按 ›）：写成之后不把作者拽回那一条，也不再自动跳", async () => {
    openAllSections();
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

  it("最后一条待处理的按完 ✓ 马上退回一条已处理的：写成之后不把作者拽去那一条的正式页面", async () => {
    /*
      走开检查（`afterDecision` 的 `cursorAt`）真正独自起作用的就是这一种：光标挪去的那一条**不是待处理的**，「光标那一条还待处理就
      不动」那一道挡不住；一条都不剩了，写成之后本该切到正式页面——作者已经走开了，就不切。上一条（走到一条待处理的上）两道都挡，
      拆掉这一道看不出来。
    */
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("3/3"));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());

    // 第 3 处是最后一条待处理的：按 ✓，同一拍退回已采纳的第 2 处。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    expect(position()).toBe("2/3");
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:adopted"]));
    await waitFor(() => expect(panel().querySelectorAll('[data-live-queue-status="adopted"]')).toHaveLength(3));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(position()).toBe("2/3");
    expect(session().liveFormalPlace).toBeNull();
    expect(session().liveTarget?.itemId).toBe("b");
  });

  it("面板上的 ✓ 一样（同一个入口）：跳到下一条；最后一条停在正式页面；正式页面上作者一改字，落点那一层撤掉", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    expect(session().liveFormalPlace).toBeNull();
    await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("3/3"));
    await waitFor(() => expect(within(deck()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(session().liveFormalPlace).toMatchObject({ page: "write", chapterId: "c3" }));
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    await waitFor(() => expect(landed(session)).toBe("边坊里"));
    selectionUntouched(session);
    expect(position()).toBe("3/3");
    // 正式页面不锁：作者接着改字，改完那一截的位置就对不上了——那一层撤掉，不罩在错的字上。
    act(() => session().setDraftText("c3", `补一句。${shown(session)}`));
    await waitFor(() => expect(document.querySelector("[data-formal-landing]")).toBeNull());
  });

  it("设定卡类：最后一条待处理的是设定卡，✓ 之后停在世界观页那张卡，卡上是采纳之后的描述、不画 diff", async () => {
    const items = [rewrite("a", "s1", "被潮气浸透一角", "被雨气浸透了半边"), describeCard("k", "s2")];
    stub(items);
    const session = open();
    await enter(2);
    // 第 1 处（正文）✓：跳到第 2 处（设定卡）的预览，落到世界观页。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/2"));
    await waitFor(() => expect(session().surface).toBe("world"));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    expect(session().liveTarget?.itemId).toBe("k");

    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(session().liveFormalPlace).toMatchObject({ page: "world", worldPane: "setting", conceptId: "k1" }));
    expect(statusOf(items)).toEqual(["a:adopted", "k:adopted"]);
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
    /*
      等那一趟采纳真的回了「没写成」、面板收完尾。~~等那一趟历史点（`POST …/history`）回 500~~：正文采纳搬到了后端（第 4 批，单子 order-adopt-b4），
      「应用变更前」那个点是后端那一趟自己打的，存不上就一字不写、回 `no_point`。
    */
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" &&
            call.url.endsWith("/change-items/adopt") &&
            (call.body?.["itemIds"] as string[] | undefined)?.includes("a") === true,
        ),
      ).toBe(true),
    );
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 100)));
    expect(statusOf(items)[0]).toBe("a:pending");
    // ~~只看 `drafts`~~：后端写的书接进来以后字在 `bookWork` 上（第 4 批），两层都没有提议那一句。
    expect(shown(session)).not.toContain("被雨气浸透了半边");
    expect(session().liveFormalPlace).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
    expect(session().liveTarget?.itemId).toBe("a");
  });

  it("多选批量 ✓ 后面还有待处理的：跳到下一条待处理的，不停在正式页面", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pick(1));
    fireEvent.click(pick(2));
    fireEvent.click(within(deck()).getByRole("button", { name: "应用选中的 2 条" }));
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:pending"]));
    await waitFor(() => expect(position()).toBe("3/3"));
    expect(session().liveTarget?.itemId).toBe("c");
    expect(session().liveFormalPlace).toBeNull();
    expect(screen.getByLabelText("正文预览")).toBeInTheDocument();
  });

  it("多选批量 ✓ 一条都不剩了：停在最后一条写成的那一条的正式页面（光标跟过去）", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pill("全选"));
    fireEvent.click(within(deck()).getByRole("button", { name: "应用选中的 3 条" }));
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:adopted"]));
    await waitFor(() => expect(position()).toBe("3/3"));
    expect(session().liveFormalPlace).toMatchObject({ page: "write", chapterId: "c3" });
    expect(screen.queryByLabelText("正文预览")).toBeNull();
    await waitFor(() => expect(landed(session)).toBe("边坊里"));
  });
});
