import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROPOSAL_SECTIONS, setAppearance } from "../appearance";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { decideCard } from "../agent/cardDecisions";
import { work } from "../fixture";
import { RESPONSE_SHAPE, textBackend } from "../test-fixtures/textBackend";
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
 * 右侧栏 live mode 面板上的批阅（作者 2026-09-26）：
 * 「右侧边栏 live mode 的右上区域也可以添加 ✓ ✕ ✎ 按钮，还可以添加多选，点击多选按钮后可以在条目列表左侧出现选择框，可以多选后进行
 * 审核操作」「添加多选和全选，全选点亮后再点是取消全选（全不选）」「✎ 在多选时也可以用，一次可以改多条吧，如果现在没实现改为发多条
 * 要求即可」。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩，桩同 `live-deck.test.tsx`：状态、采纳记录、理由
 * 真记下来。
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

const CHAT_FAILED = "模型那一头出错了";

/**
 * 一轮失败时库里漏出一个没人接的 rejection（`@assistant-ui/core` 的 `ThreadRuntime.append` 把运行的错误在一个没人接的 `.catch` 里
 * 又抛了一遍；来历见 `CollabThread.test.tsx` 的 `absorbRunRejection`，这里照抄那一手）。只接住**那一条**并数清楚，别的原样交还
 * 给 vitest。
 */
function absorbRunRejection() {
  const expected = `HTTP 500: ${JSON.stringify({ detail: CHAT_FAILED })}`;
  const original = process.listeners("unhandledRejection");
  const absorbed: unknown[] = [];
  const listener = (reason: unknown, promise: Promise<unknown>) => {
    if (reason instanceof Error && reason.message === expected) {
      absorbed.push(reason);
      return;
    }
    for (const forward of original) forward(reason, promise);
  };
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", listener);
  return {
    absorbed,
    restore() {
      process.off("unhandledRejection", listener);
      for (const forward of original) process.on("unhandledRejection", forward);
    },
  };
}

/**
 * 后端桩。`chatFailsAt`：第几次**真发一句话**的 `/agent/chat` 回 500（从 1 数）；不给就都成。
 */
function stub(items: ChangeItemView[], chatFailsAt: number | null = null): Call[] {
  const calls: Call[] = [];
  let revision = 0;
  let chats = 0;
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) {
        // 空体那一趟是探测模型配没配：回 400 = 配了。
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        chats += 1;
        if (chats === chatFailsAt) return json({ detail: CHAT_FAILED }, 500);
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
const batchNote = () => document.querySelector("[data-live-below] [data-live-batch-note]")?.textContent ?? null;
/**
 * 停下那一句（会话上那一份，抬头下面、带 ×）。多选 ✓ 停下时只说在这里：~~卡上 `data-live-batch-note` 也说一遍~~——胶囊并进卡里之后
 * 两处在同一张卡上，同一句话会说两遍（2026-10-05）。
 */
const stopNote = () => document.querySelector("[data-live-below] [data-live-check-all-note] p")?.textContent ?? null;
/** 卡上开着的那个框（「继续抽卡」；~~放弃的理由~~ / ~~在此基础上修改~~，作者 2026-10-11），在抬头下面。~~`data-live-panel-dialog`~~：胶囊那一个和卡上那一个合成了这一个。 */
// ~~在卡里找（`panel().querySelector`）~~：作者 2026-10-14 胶囊挪到页面顶上，框跟着胶囊走，贴着胶囊条底下浮着（`[data-live-below]`）。
const dialog = () => {
  const found = document.querySelector<HTMLElement>("[data-live-below] [data-live-deck-dialog]");
  if (found === null) throw new Error("胶囊条下面没有开着的框");
  return within(found);
};
const statusOf = (items: ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);
const patches = (calls: Call[]) =>
  calls.filter((call) => call.method === "PATCH" && call.url.includes("/change-items/"));
/**
 * 「应用」那几趟 `POST /change-items/adopt` 里的条目 id，按先后（前端逐条调，一趟一条）。~~采纳也看 PATCH~~：正文两类的采纳搬到了后端
 * （第 4 批，单子 order-adopt-b4），不再发 PATCH。
 */
const adopted = (calls: Call[]) =>
  calls
    .filter((call) => call.method === "POST" && call.url.includes("/change-items/adopt"))
    .flatMap((call) => (call.body?.["itemIds"] as string[] | undefined) ?? []);
/** 屏幕上那一章的正文（同会话：`drafts[id] ?? chapter.text`）。后端写的书接进来以后草稿那一层清掉，字在 `bookWork` 上（第 4 批）。 */
const shown = (session: () => Session) =>
  session().drafts["c3"] ?? session().bookWork.chapters.find((one) => one.id === "c3")?.text ?? "";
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

/**
 * 这几条问的是行本身（次序、状态、行上那几颗），不是分段：先把各段都打开。作者 11-21 起这张列表按状态分段、缺省只开待处理（单子 order-proposal-sections），
 * 处理过的那几行在收着的段里不画；分段本身（先后、数、开收、记住、跳过去自己打开）在 `proposalSections.test.tsx`。
 */
const openAllSections = () => setAppearance({ proposalSections: Object.fromEntries(PROPOSAL_SECTIONS.map((one) => [one, true])) });

describe("live 面板 · ✓ ✕ 继续抽卡（~~✎~~）平时作用于当前那一条", () => {
  /*
    ~~面板上的 ✓ 和胶囊上的 ✓ 是同一个入口（decideCard 两处都调到）~~——~~2026-10-05 胶囊并进卡的抬头，全卡只剩一组~~，10-14 起胶囊挪到页面
    顶上的胶囊条，**全页只剩一组、卡里一颗都没有**：`deck()`（在「审阅提议导航」里按「批阅」找）和 `capsule()`（「审阅提议导航」那一段）找到的是
    同一组按钮。两处各按一次的走法留着：两种找法哪一种找到的不是那一组，
    这一条就红。
  */
  it("全页只有一组 ✓ ✕ 继续抽卡（胶囊条上那一组），卡里一颗都没有：按 → 第 1 处采纳、跳到第 2 处；再按 → 第 2 处采纳（decideCard 都调到）", async () => {
    const items = three();
    stub(items);
    const session = open();
    await enter(3);
    // 一组，在胶囊条上（~~抬头那一行里~~，作者 10-14 挪到页面顶上）；「提议列表」那张卡里一颗「应用」「放弃」「继续抽卡」都没有。
    expect(screen.getAllByRole("group", { name: /^批阅/ })).toHaveLength(1);
    expect(capsule().contains(deck())).toBe(true);
    for (const name of ["应用", "放弃", "继续抽卡"]) {
      expect(within(capsule()).getAllByRole("button", { name })).toHaveLength(1);
      expect(within(panel()).queryAllByRole("button", { name })).toHaveLength(0);
    }

    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "a" }),
      expect.objectContaining({ kind: "adopt" }),
    );
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:pending", "c:pending"]));
    // 后端写过、页面接进来的那一份（第 4 批，单子 order-adopt-b4：~~前端写进 `drafts`，记状态之前就在~~——状态是后端记的，书要等接回来）。
    await waitFor(() => expect(shown(session)).toContain("被雨气浸透了半边"));

    vi.mocked(decideCard).mockClear();
    // 记下之后自己跳到下一条待处理的（作者 2026-09-27）；~~前进一处~~。
    await waitFor(() => expect(position()).toBe("2/3"));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "b" }),
      expect.objectContaining({ kind: "adopt" }),
    );
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:pending"]));
  });

  it("面板上的 ✕：点一下就放弃，不开框，PATCH 只有状态一格（同胶囊，走 decideCard）", async () => {
    // 作者 2026-10-11：「放弃取消可选理由，点击放弃后直接放弃」。~~弹理由框，理由跟着那一条的 PATCH 走~~。
    const items = three();
    const calls = stub(items);
    open();
    await enter(3);

    fireEvent.click(within(deck()).getByRole("button", { name: "放弃" }));
    expect(panel().querySelector("[data-live-deck-dialog]")).toBeNull();
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "a" }),
      { kind: "reject" },
    );
    await waitFor(() => expect(statusOf(items)).toEqual(["a:rejected", "b:pending", "c:pending"]));
    expect(patches(calls).map((call) => [call.url.split("/change-items/")[1]?.split(/[/?]/)[0], call.body])).toEqual([
      ["a", { status: "rejected" }],
    ]);
  });

  it("面板上的「继续抽卡」（~~✎~~）：弹框，发出去的那一轮引用的是当前那一条（同胶囊，走 decideCard）", async () => {
    const calls = stub(three());
    open();
    await enter(3);

    fireEvent.click(within(deck()).getByRole("button", { name: "继续抽卡" }));
    fireEvent.change(dialog().getByLabelText("继续抽卡"), { target: { value: "这段再收一点" } });
    fireEvent.click(dialog().getByRole("button", { name: "继续抽卡" }));
    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: "a" }),
      { kind: "revise", text: "这段再收一点", lead: "" },
    );
    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)[0]).toEqual({ derivedFromItemId: "a", text: expect.stringContaining("这段再收一点") });
  });
});

describe("live 面板 · 多选、全选", () => {
  it("点「多选」每一行左边出选择框，✓ ✕ 继续抽卡没选中时按不下去；再点一次收起、选择清空", async () => {
    stub(three());
    open();
    await enter(3);
    expect(picks()).toHaveLength(0);

    fireEvent.click(pill("多选"));
    expect(pill("多选")).toHaveAttribute("aria-pressed", "true");
    expect(picks()).toHaveLength(3);
    for (const button of within(deck()).getAllByRole("button")) expect(button).toBeDisabled();
    fireEvent.click(pick(2));
    expect(within(deck()).getByRole("button", { name: "应用选中的 1 条" })).toBeEnabled();
    expect(within(deck()).getByRole("button", { name: "放弃选中的 1 条" })).toBeEnabled();
    // 多选那一颗同样换名换图标（作者 2026-10-11）：断渲染出来的那个图标，不只是名字。
    const reroll = within(deck()).getByRole("button", { name: "继续抽卡选中的 1 条" });
    expect(reroll).toBeEnabled();
    expect(reroll.querySelector("svg")?.getAttribute("data-icon")).toBe("reroll");
    expect(deck().textContent).not.toContain("✎");

    fireEvent.click(pill("多选"));
    expect(picks()).toHaveLength(0);
    fireEvent.click(pill("多选"));
    expect(picks().filter((box) => (box as HTMLInputElement).checked)).toHaveLength(0);
  });

  it("全选：亮 = 全选中；亮着再点 = 全不选；手动全勾 → 全选跟着亮，取消任一条它就熄", async () => {
    stub(three());
    open();
    await enter(3);
    fireEvent.click(pill("多选"));
    const checked = () => picks().filter((box) => (box as HTMLInputElement).checked).length;

    fireEvent.click(pill("全选"));
    expect(pill("全选")).toHaveAttribute("aria-pressed", "true");
    expect(checked()).toBe(3);
    fireEvent.click(pill("全选"));
    expect(pill("全选")).toHaveAttribute("aria-pressed", "false");
    expect(checked()).toBe(0);

    fireEvent.click(pick(1));
    fireEvent.click(pick(2));
    expect(pill("全选")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(pick(3));
    expect(pill("全选")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(pick(2));
    expect(pill("全选")).toHaveAttribute("aria-pressed", "false");
  });

  it("决策过的那一条选不了：选择框按不下去，全选也不算它", async () => {
    openAllSections();
    const items = three();
    stub(items);
    open();
    await enter(3);
    fireEvent.click(within(deck()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:pending", "c:pending"]));
    await waitFor(() => expect(panel().querySelector('[data-live-queue-status="adopted"]')).not.toBeNull());

    fireEvent.click(pill("多选"));
    expect(pick(1)).toBeDisabled();
    fireEvent.click(pill("全选"));
    expect(picks().map((box) => (box as HTMLInputElement).checked)).toEqual([false, true, true]);
    expect(pill("全选")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("live 面板 · 多选之后批阅", () => {
  it("选 3 条点 ✓：按提议次序逐条采纳，作品真变；走的是「一起采纳」那一条通路", async () => {
    const items = three();
    const calls = stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pill("全选"));
    fireEvent.click(within(deck()).getByRole("button", { name: "应用选中的 3 条" }));

    expect(vi.mocked(decideCard)).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ kind: "adoptTogether", itemIds: ["a", "b", "c"] }),
    );
    await waitFor(() => expect(statusOf(items)).toEqual(["a:adopted", "b:adopted", "c:adopted"]));
    // 按次序：逐条调后端 adopt 的次序就是 a、b、c（第 4 批，单子 order-adopt-b4：~~PATCH 的次序~~），一趟一条。
    expect(adopted(calls)).toEqual(["a", "b", "c"]);
    expect(patches(calls)).toEqual([]);
    // 屏幕上那一章是后端写过、整趟走完接进来的那一份（~~`drafts` 那一层~~：前端不再自己写正文，第 4 批）。
    await waitFor(() => expect(shown(session)).toContain("南边坊里有火光"));
    const text = shown(session);
    for (const written of ["被雨气浸透了半边", "浆色怎么也仿不出来", "南边坊里有火光"]) {
      expect(text).toContain(written);
    }
    await waitFor(() => expect(batchNote()).toBe("批量采纳：选中的 3 条都写进了作品。"));
  });

  it("中间一条写不成：停在那一条、后面那条没写、已经写成的不回滚；停下那一句在胶囊条下面（只说一遍）", async () => {
    // `x` 要改的「浸透一角」就在 `a` 要换掉的那一截里：`a` 一写，`x` 就找不到了（同 `live-panel.test.tsx` 那个夹具）。
    const items = [
      rewrite("a", "s1", "被潮气浸透一角", "被雨气浸透了半边"),
      rewrite("x", "s2", "浸透一角", "浸透了一角"),
      rewrite("c", "s3", "南市方向有火光", "南边坊里有火光"),
    ];
    const calls = stub(items);
    const session = open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pill("全选"));
    fireEvent.click(within(deck()).getByRole("button", { name: "应用选中的 3 条" }));

    await waitFor(() => expect(stopNote()).not.toBeNull());
    // 停下的理由是后端那一句（第 4 批，单子 order-adopt-b4）：~~「目标已经找不到」~~ 是前端老路的说法。
    expect(stopNote()).toBe(
      `批量采纳停在选中的第 2 / 3 条（第 2 处）：${RESPONSE_SHAPE.sentences.textReplaceGone}。后面 1 条没有写。已经写进作品的 1 条不回滚。`,
    );
    // `x` 那一趟后端判找不到、一字不写；`c` 一趟都没发（第 4 批：`x` 前端对着还没接回来的书判得成，交给后端判）。
    expect(adopted(calls)).toEqual(["a", "x"]);
    // 整页只说一遍（~~同一张卡上~~：那一句跟着胶囊挪到顶上，在胶囊条下面那一格里，卡上一遍都不说）。
    expect(batchNote()).toBeNull();
    expect(document.body.textContent?.split("批量采纳停在").length).toBe(2);
    expect(panel().textContent).not.toContain("批量采纳停在");
    expect(statusOf(items)).toEqual(["a:adopted", "x:pending", "c:pending"]);
    // 已经写成的不回滚：`a` 那一处在屏幕上（后端写过、接进来的那一份，第 4 批）；`c` 那一处没有。
    await waitFor(() => expect(shown(session)).toContain("被雨气浸透了半边"));
    expect(shown(session)).not.toContain("南边坊里有火光");
  });

  it("✕ 多选：点一下，选中的那几条逐条放弃，不开框；PATCH 里没有理由那一格", async () => {
    // 作者 2026-10-11：「点击放弃后直接放弃」。~~一个理由框，理由套到选中的每一条~~。
    const items = three();
    const calls = stub(items);
    open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pick(1));
    fireEvent.click(pick(3));
    fireEvent.click(within(deck()).getByRole("button", { name: "放弃选中的 2 条" }));
    expect(panel().querySelector("[data-live-deck-dialog]")).toBeNull();

    await waitFor(() => expect(statusOf(items)).toEqual(["a:rejected", "b:pending", "c:rejected"]));
    expect(
      patches(calls).map((call) => [call.url.split("/change-items/")[1]?.split(/[/?]/)[0], call.body]),
    ).toEqual([
      ["a", { status: "rejected" }],
      ["c", { status: "rejected" }],
    ]);
  });

  it("「继续抽卡」多选（~~✎~~）：作者写一次，按次序逐条各发一轮（引用各自那一条、正文同一句），前一轮回完才发下一轮", async () => {
    const calls = stub(three());
    open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pill("全选"));
    fireEvent.click(within(deck()).getByRole("button", { name: "继续抽卡选中的 3 条" }));
    fireEvent.change(dialog().getByLabelText("继续抽卡"), { target: { value: "再收一点" } });
    fireEvent.click(dialog().getByRole("button", { name: "继续抽卡" }));

    // 第一轮还没回完：只发了一次。
    await waitFor(() => expect(chats(calls)).toHaveLength(1));
    expect(chats(calls)).toHaveLength(1);
    // ~~「批量修改」~~：多选那一颗作者 10-11 改叫「继续抽卡」，这几句跟着叫。
    await waitFor(() => expect(batchNote()).toBe("批量继续抽卡：选中的 3 条都发出去了，各自回完了。"));
    expect(chats(calls)).toEqual([
      { derivedFromItemId: "a", text: "（批量继续抽卡 1/3）再收一点" },
      { derivedFromItemId: "b", text: "（批量继续抽卡 2/3）再收一点" },
      { derivedFromItemId: "c", text: "（批量继续抽卡 3/3）再收一点" },
    ]);
  });

  it("「继续抽卡」多选不写字：每一条都发替作者说的那一句", async () => {
    // CONTROL 2026-10-11：「不写字时每一条都发那一句」。前缀拼上去之后那句话就不空了，补那一句得在拼前缀之前（`reviseChosen`）。
    const calls = stub(three());
    open();
    await enter(3);
    fireEvent.click(pill("多选"));
    fireEvent.click(pill("全选"));
    fireEvent.click(within(deck()).getByRole("button", { name: "继续抽卡选中的 3 条" }));
    fireEvent.click(dialog().getByRole("button", { name: "继续抽卡" }));

    await waitFor(() => expect(batchNote()).toBe("批量继续抽卡：选中的 3 条都发出去了，各自回完了。"));
    expect(chats(calls)).toEqual([
      { derivedFromItemId: "a", text: "（批量继续抽卡 1/3）换一种写法，重新出一版。" },
      { derivedFromItemId: "b", text: "（批量继续抽卡 2/3）换一种写法，重新出一版。" },
      { derivedFromItemId: "c", text: "（批量继续抽卡 3/3）换一种写法，重新出一版。" },
    ]);
  });

  it("「继续抽卡」多选：第 2 轮失败 → 第 3 轮不发，面板上说清停在第几条、后面几条没发", async () => {
    const leak = absorbRunRejection();
    try {
      const calls = stub(three(), 2);
      open();
      await enter(3);
      fireEvent.click(pill("多选"));
      fireEvent.click(pill("全选"));
      fireEvent.click(within(deck()).getByRole("button", { name: "继续抽卡选中的 3 条" }));
      fireEvent.change(dialog().getByLabelText("继续抽卡"), { target: { value: "再收一点" } });
      fireEvent.click(dialog().getByRole("button", { name: "继续抽卡" }));

      await waitFor(() => expect(batchNote()).not.toBeNull());
      // 放空一会儿：第 3 轮要是会发，这段时间里就发出去了。
      await act(async () => new Promise((resolve) => setTimeout(resolve, 150)));
      expect(chats(calls).map((chat) => chat.derivedFromItemId)).toEqual(["a", "b"]);
      expect(batchNote()).toBe(
        "批量继续抽卡停在选中的第 2 / 3 条（第 2 处）：模型那一头出错了。后面 1 条没有发。已经发出的 1 条照旧。",
      );
      await waitFor(() => expect(leak.absorbed).toHaveLength(1));
    } finally {
      leak.restore();
    }
  });
});
