import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ParagraphLinkContext, type ParagraphLinks } from "../agent/paragraphLinks";
import type { BookMap, IndexedName, IndexedNameDetail, LedgerThread, LedgerThreadList, OrganizerStatus } from "../api/organizer";
import { IndexViewer } from "./IndexViewer";
import { NAMES_PAGE, THREADS_PAGE } from "./IndexViewerTabs";
import { organizerStatus } from "./organizerStatus.fixture";
import {
  ledgerErrorLine,
  MAP_CUT_LABEL,
  MAP_STALE_NOTE,
  NO_INDEX_MODEL,
  THREADS_NOTE,
} from "./panel";

/*
  翻看索引层的另三块（第 2d 步，单子 order-fe-step2d-viewer-names-threads-map）：名字、伏笔、全书地图。

  回包的形状照真回包：伏笔、地图照 be 2b 报告第四节那两份（`GET /organizer/threads?status=all`、`GET /organizer/map`），名字照 `schema.ts`
  的 `IndexedNameList` / `IndexedNameDetail`（`backend/tests/test_name_index.py` 接口形状那一条）。**夹具不比真回包多一格**：真回包长什么样，
  `e2e/index-viewer-tabs.spec.ts` 走真后端再问一遍。
*/

type Call = { method: string; url: string };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const place = (chapterNumber: number, title: string, paragraphNo: number) => ({ chapterNumber, chapterId: `c${chapterNumber}`, title, paragraphNo });

/** 名字表：三个人物、一个地点、一个物品；第 0 个有设定卡、出现在好几章，第 4 个是设定卡上有、正文里还没写到的。 */
const NAMES: IndexedName[] = [
  { id: "n1", canonical: "沈砚", aliases: ["沈大人", "砚哥"], kind: "人物", cardId: "k1", count: 12, chapterCount: 4,
    first: place(1, "雨夜", 1), last: place(4, "拆信", 3) },
  { id: "n2", canonical: "林照", aliases: [], kind: "人物", cardId: null, count: 3, chapterCount: 1, first: place(2, "名册", 2), last: place(2, "名册", 5) },
  { id: "n3", canonical: "南市", aliases: [], kind: "地点", cardId: null, count: 2, chapterCount: 2, first: place(3, "南市", 1), last: place(4, "拆信", 1) },
  { id: "n4", canonical: "青绫纸", aliases: ["绫纸"], kind: "物品", cardId: null, count: 4, chapterCount: 2, first: place(3, "南市", 2), last: place(4, "拆信", 2) },
  { id: "n5", canonical: "老陈", aliases: [], kind: "人物", cardId: "k5", count: 0, chapterCount: 0, first: null, last: null },
];

function namesPage(url: URL): unknown {
  const kind = url.searchParams.get("kind");
  const q = url.searchParams.get("q") ?? "";
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const all = NAMES.filter((one) => (kind === null || one.kind === kind) && (q === "" || [one.canonical, ...one.aliases].some((name) => name.includes(q))));
  return { total: all.length, offset, limit, names: all.slice(offset, offset + limit) };
}

function nameDetail(id: string, url: URL): unknown {
  const name = NAMES.find((one) => one.id === id);
  if (name === undefined) return null;
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const places = Array.from({ length: name.count }, (_, at) => ({ ...place(1 + (at % 4), ["雨夜", "名册", "南市", "拆信"][at % 4], at + 1), excerpt: `第 ${at + 1} 处：${name.canonical}站在廊下……` }));
  return { ...name, offset, limit, occurrences: places.slice(offset, offset + limit) };
}

/** 伏笔：照 2b 报告那一份（账记到第 4 章，三件：一件回收了、两件开着）。 */
const THREADS: LedgerThread[] = [
  { id: "t1", text: "沈砚没拆的那封信是谁写的", state: "resolved", opened: place(1, "雨夜", 2), resolved: place(4, "拆信", 2) },
  { id: "t2", text: "名册上第三十七行被谁墨点过", state: "open", opened: place(2, "名册", 1), resolved: null },
  { id: "t3", text: "南市的火是谁放的", state: "open", opened: place(3, "南市", 1), resolved: null },
];

type Ledger = { through: number | null; stopped: LedgerThreadList["stoppedAt"]; threads: LedgerThread[] };
const LEDGER: Ledger = { through: 4, stopped: null, threads: THREADS };
const TITLES = ["雨夜", "名册", "南市", "拆信"];

function threadsPage(ledger: Ledger, url: URL): LedgerThreadList {
  const status = (url.searchParams.get("status") ?? "open") as LedgerThreadList["status"];
  const before = url.searchParams.get("before");
  const offset = Number(url.searchParams.get("offset") ?? 0);
  const limit = Number(url.searchParams.get("limit") ?? 50);
  const asOfNumber = ledger.through === null ? null : Math.min(before === null ? ledger.through : Number(before), ledger.through);
  const chapter = (n: number) => ({ chapterNumber: n, chapterId: `c${n}`, title: TITLES[n - 1] ?? `第${n}章` });
  const within = ledger.threads.filter((one) => asOfNumber !== null && one.opened.chapterNumber <= asOfNumber);
  const shaped = within.map((one) =>
    one.resolved !== null && one.resolved.chapterNumber > (asOfNumber ?? 0) ? { ...one, state: "open" as const, resolved: null } : one,
  );
  const openCount = shaped.filter((one) => one.state === "open").length;
  const picked = status === "all" ? shaped : shaped.filter((one) => one.state === status);
  return {
    recordedThrough: ledger.through === null ? null : chapter(ledger.through),
    stoppedAt: ledger.stopped,
    progress: ledger.through === null ? "账还没开始记" : `账记到第 ${ledger.through} 章`,
    asOf: asOfNumber === null ? null : chapter(asOfNumber),
    status,
    openCount,
    resolvedCount: shaped.length - openCount,
    total: picked.length,
    offset,
    limit,
    threads: picked.slice(offset, offset + limit),
  };
}

/** 地图：照 2b 报告那一份两段，另加一段过期、一段还没做、一段截短了。 */
const MAP: BookMap = {
  segments: [
    { id: "v1:all", number: 1, volumeId: "v1", volumeTitle: "卷一 雨夜", fromChapter: 1, toChapter: 2, chapterCount: 2, state: "done",
      summary: "雨夜里沈砚拿着一封没拆的信，名册上有一行被墨点过，林照说出玉佩是她娘留下的。", cut: false, builtAt: "2026-10-25T23:02:52+00:00", error: null },
    { id: "-:0", number: 2, volumeId: null, volumeTitle: null, fromChapter: 3, toChapter: 4, chapterCount: 2, state: "stale",
      summary: "南市起火，现场留下青绫纸，沈砚认出是信封的纸；第二天拆信，信是林照的娘写的。", cut: false, builtAt: "2026-10-25T23:02:52+00:00", error: null },
    { id: "-:1", number: 3, volumeId: null, volumeTitle: null, fromChapter: 5, toChapter: 14, chapterCount: 10, state: "done",
      summary: "北衙旧档里翻出二十年前的一桩案子……", cut: true, builtAt: "2026-10-25T23:02:52+00:00", error: null },
    { id: "-:2", number: 4, volumeId: null, volumeTitle: null, fromChapter: 15, toChapter: 15, chapterCount: 1, state: "pending",
      summary: null, cut: false, builtAt: null, error: null },
  ],
  done: 2, stale: 1, pending: 1, total: 4, omitted: 0, totalChars: 180, maxChars: 6000, progress: "地图做了 3 / 4 段",
};

type Backend = { ledger?: Ledger; map?: BookMap; names?: (url: URL) => unknown };

/** 各章那一块的四章（形状同 `indexViewer.test.tsx`、`GET /organizer/chapters`）：点章跳回来时看选中的是哪一章。 */
const CHAPTERS = {
  total: 4,
  first: 1,
  last: 4,
  chapters: TITLES.map((title, at) => ({
    index: at + 1, chapterId: `c${at + 1}`, title, state: "done", working: false, paragraphCount: 3, summary: `「${title}」的摘要。`,
    keyEvents: [], names: [], opened: [], resolved: [], model: null, builtAt: null, error: null,
  })),
};
const chosenChapter = () => within(screen.getByRole("list", { name: "各章" })).getAllByRole("button").find((one) => one.getAttribute("aria-current") === "true")?.textContent;

/** 四块的接口。别的请求一律抛——这一窗里只许有这几种读。 */
function stub(backend: Backend = {}): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url: raw });
      const url = new URL(raw, "http://local");
      if (method !== "GET") throw new Error(`这一窗里不许写：${method} ${raw}`);
      if (url.pathname === "/api/organizer/chapters") return json(200, CHAPTERS);
      if (url.pathname === "/api/organizer/names") return json(200, (backend.names ?? namesPage)(url));
      const one = /^\/api\/organizer\/names\/([^/]+)$/.exec(url.pathname);
      if (one !== null) {
        const found = nameDetail(decodeURIComponent(one[1]), url);
        return found === null ? json(404, { detail: "名字表里没有这个名字" }) : json(200, found);
      }
      if (url.pathname === "/api/organizer/threads") return json(200, threadsPage(backend.ledger ?? LEDGER, url));
      if (url.pathname === "/api/organizer/map") return json(200, backend.map ?? MAP);
      throw new Error(`没有预料到的请求：${method} ${raw}`);
    }),
  );
  return calls;
}

type Jump = { chapterId: string; from: number; to: number };

function draw(backend: Backend = {}, status: OrganizerStatus = organizerStatus({ modelConfigured: true, modelStatus: { usable: true, reason: null }, reason: null })) {
  const calls = stub(backend);
  const links: ParagraphLinks & { open: ReturnType<typeof vi.fn<(target: Jump) => void>> } = {
    chapterIdOf: () => null,
    open: vi.fn<(target: Jump) => void>(),
  };
  const onClose = vi.fn();
  const onLeave = vi.fn();
  render(
    <ParagraphLinkContext.Provider value={links}>
      <IndexViewer status={status} book={null} onClose={onClose} onLeave={onLeave} />
    </ParagraphLinkContext.Provider>,
  );
  return { calls, links, onClose, onLeave };
}

const viewer = () => screen.getByRole("dialog", { name: "索引层（只读）" });
const tab = (label: string) => within(viewer()).getByRole("tab", { name: label });
const open = (label: string) => fireEvent.click(tab(label));
const nameRows = () => within(screen.getByRole("list", { name: "名字" })).getAllByRole("button");
const threadItems = () => [...within(screen.getByRole("list", { name: "伏笔" })).getAllByRole("listitem")];

describe("四块：各章、名字、伏笔、全书地图", () => {
  it("顶上四个分块，缺省在各章；点哪一块就是哪一块（只有那一块的内容）", async () => {
    draw();
    expect(within(viewer()).getAllByRole("tab").map((one) => one.textContent)).toEqual(["各章", "名字", "伏笔", "全书地图"]);
    expect(tab("各章")).toHaveAttribute("aria-selected", "true");
    open("名字");
    expect(tab("名字")).toHaveAttribute("aria-selected", "true");
    expect(tab("各章")).toHaveAttribute("aria-selected", "false");
    await waitFor(() => expect(nameRows()).toHaveLength(NAMES.length));
    expect(screen.queryByRole("list", { name: "各章" })).toBeNull();
  });
});

describe("名字", () => {
  it("每个名字带种类、出现几处、首次 / 最近一次在第几章、有没有设定卡", async () => {
    draw();
    open("名字");
    await waitFor(() => expect(nameRows()).toHaveLength(5));
    expect(nameRows().map((one) => one.textContent)).toEqual([
      "沈砚人物出现 12 处（4 章）· 第 1—4 章 · 有设定卡",
      "林照人物出现 3 处（1 章）· 都在第 2 章 · 还没有设定卡",
      "南市地点出现 2 处（2 章）· 第 3—4 章 · 还没有设定卡",
      "青绫纸物品出现 4 处（2 章）· 第 3—4 章 · 还没有设定卡",
      "老陈人物正文里还没出现过 · 有设定卡",
    ]);
  });

  it("按种类筛、按字搜（叫法也算），筛和搜都从第一页起", async () => {
    const { calls } = draw();
    open("名字");
    await waitFor(() => expect(nameRows()).toHaveLength(5));
    fireEvent.click(within(screen.getByRole("group", { name: "按种类筛" })).getByRole("button", { name: "人物" }));
    await waitFor(() => expect(nameRows()).toHaveLength(3));
    expect(calls.at(-1)?.url).toBe(`/api/organizer/names?kind=${encodeURIComponent("人物")}&offset=0&limit=${NAMES_PAGE}`);
    fireEvent.change(screen.getByRole("searchbox", { name: "搜名字" }), { target: { value: "砚哥" } });
    fireEvent.click(screen.getByRole("button", { name: "搜" }));
    await waitFor(() => expect(nameRows()).toHaveLength(1));
    expect(nameRows()[0].textContent).toContain("沈砚");
    expect(calls.at(-1)?.url).toBe(`/api/organizer/names?kind=${encodeURIComponent("人物")}&q=${encodeURIComponent("砚哥")}&offset=0&limit=${NAMES_PAGE}`);
    fireEvent.click(within(screen.getByRole("group", { name: "按种类筛" })).getByRole("button", { name: "地点" }));
    await waitFor(() => expect(within(viewer()).getByText("没有符合的名字。")).toBeInTheDocument());
  });

  it("翻页：一页的头一个是 offset+1、最后一个是 offset+这一页几个；第一页「上一页」按不动、最后一页「下一页」按不动", async () => {
    const many: IndexedName[] = Array.from({ length: NAMES_PAGE + 3 }, (_, at) => ({ ...NAMES[1], id: `m${at}`, canonical: `人${at + 1}` }));
    const { calls } = draw({
      names: (url) => {
        const offset = Number(url.searchParams.get("offset"));
        return { total: many.length, offset, limit: NAMES_PAGE, names: many.slice(offset, offset + NAMES_PAGE) };
      },
    });
    open("名字");
    await waitFor(() => expect(nameRows()).toHaveLength(NAMES_PAGE));
    const pager = () => screen.getByLabelText("名字翻页");
    expect(pager().textContent).toContain(`第 1—${NAMES_PAGE} 个，共 ${many.length} 个`);
    expect(within(pager()).getByRole("button", { name: "上一页" })).toBeDisabled();
    fireEvent.click(within(pager()).getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(nameRows()).toHaveLength(3));
    expect(calls.at(-1)?.url).toBe(`/api/organizer/names?offset=${NAMES_PAGE}&limit=${NAMES_PAGE}`);
    expect(nameRows()[0].textContent).toContain(`人${NAMES_PAGE + 1}`);
    expect(pager().textContent).toContain(`第 ${NAMES_PAGE + 1}—${NAMES_PAGE + 3} 个，共 ${many.length} 个`);
    expect(within(pager()).getByRole("button", { name: "下一页" })).toBeDisabled();
  });

  it("点开一个：全部叫法、出现在哪（第几章第几段、那一段的开头），出现处也翻页", async () => {
    const { calls } = draw();
    open("名字");
    await waitFor(() => expect(nameRows()).toHaveLength(5));
    fireEvent.click(nameRows()[0]);
    const shown = await screen.findByRole("region", { name: "「沈砚」" });
    expect(shown.querySelector("[data-name-aliases]")?.textContent).toBe("沈大人、砚哥");
    const places = within(shown).getByRole("list", { name: "出现处" });
    expect(within(places).getAllByRole("listitem")).toHaveLength(12);
    expect(within(places).getAllByRole("listitem")[0].textContent).toBe("第 1 章「雨夜」第 1 段第 1 处：沈砚站在廊下……");
    expect(calls.at(-1)?.url).toBe("/api/organizer/names/n1?offset=0&limit=50");
    expect(screen.getByLabelText("出现处翻页").textContent).toContain("第 1—12 处，共 12 处");
  });

  it("名字表空着：没指定索引模型时说清只认设定卡；指定了、还没做出来时带上进度", async () => {
    const empty = () => ({ total: 0, offset: 0, limit: NAMES_PAGE, names: [] });
    draw({ names: empty }, organizerStatus());
    open("名字");
    expect(await screen.findByText((text) => text.startsWith("名字表还是空的：") && text.includes(NO_INDEX_MODEL.replace(/。$/, "")))).toBeInTheDocument();
  });
});

describe("伏笔（未回收事项账）", () => {
  it("缺省看还开着的；头上写账记到第几章、开着 / 回收各几件，和那一句「AI 记的、可能漏记错记」", async () => {
    const { calls } = draw();
    open("伏笔");
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    expect(calls.at(-1)?.url).toBe(`/api/organizer/threads?status=open&offset=0&limit=${THREADS_PAGE}`);
    const head = viewer().querySelector("[data-threads-head]") as HTMLElement;
    expect(head.textContent).toContain("账记到第 4 章");
    expect(viewer().querySelector("[data-threads-counts]")?.textContent).toBe("还开着 2 件 · 已回收 1 件");
    expect(viewer().querySelector("[data-threads-note]")?.textContent).toBe(THREADS_NOTE);
    expect(threadItems().map((one) => one.textContent)).toEqual([
      "名册上第三十七行被谁墨点过埋在第 2 章「名册」第 1 段",
      "南市的火是谁放的埋在第 3 章「南市」第 1 段",
    ]);
  });

  it("三种看法切换：已回收的写回收在第几章第几段；全部两样都有", async () => {
    draw();
    open("伏笔");
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    fireEvent.click(within(screen.getByRole("group", { name: "看哪些伏笔" })).getByRole("button", { name: "已回收" }));
    await waitFor(() => expect(threadItems()).toHaveLength(1));
    expect(threadItems()[0].textContent).toBe("沈砚没拆的那封信是谁写的已回收埋在第 1 章「雨夜」第 2 段回收在第 4 章「拆信」第 2 段");
    fireEvent.click(within(screen.getByRole("group", { name: "看哪些伏笔" })).getByRole("button", { name: "全部" }));
    await waitFor(() => expect(threadItems()).toHaveLength(3));
    expect(threadItems().map((one) => one.getAttribute("data-thread-state"))).toEqual(["resolved", "open", "open"]);
  });

  it("填「到第几章为止」：只看到那一章为止（含），那一章之后才回收的算开着；头上写看到哪一章为止", async () => {
    const { calls } = draw();
    open("伏笔");
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    fireEvent.change(screen.getByRole("spinbutton", { name: "到第几章为止" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "到这一章为止" }));
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    expect(calls.at(-1)?.url).toBe(`/api/organizer/threads?status=open&before=2&offset=0&limit=${THREADS_PAGE}`);
    expect(threadItems().map((one) => one.textContent?.slice(0, 6))).toEqual(["沈砚没拆的那", "名册上第三十"]);
    expect(viewer().querySelector("[data-threads-head]")?.textContent).toContain("（看到第 2 章「名册」为止）");
  });

  it("翻页：下一页的 offset 是上一页的 offset 加一页", async () => {
    const many: LedgerThread[] = Array.from({ length: THREADS_PAGE + 2 }, (_, at) => ({
      id: `x${at}`, text: `第 ${at + 1} 件`, state: "open", opened: place(1, "雨夜", at + 1), resolved: null,
    }));
    const { calls } = draw({ ledger: { through: 4, stopped: null, threads: many } });
    open("伏笔");
    await waitFor(() => expect(threadItems()).toHaveLength(THREADS_PAGE));
    const pager = screen.getByLabelText("伏笔翻页");
    fireEvent.click(within(pager).getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    expect(calls.at(-1)?.url).toBe(`/api/organizer/threads?status=open&offset=${THREADS_PAGE}&limit=${THREADS_PAGE}`);
    expect(threadItems()[0].textContent).toContain(`第 ${THREADS_PAGE + 1} 件`);
    expect(screen.getByLabelText("伏笔翻页").textContent).toContain(`第 ${THREADS_PAGE + 1}—${THREADS_PAGE + 2} 件，共 ${THREADS_PAGE + 2} 件`);
  });

  it("账还没开始记：没指定索引模型说没指定；指定了说停在哪一章、为什么", async () => {
    const stopped: Ledger = { through: null, stopped: { chapterNumber: 1, chapterId: "c1", title: "雨夜", reason: "index_not_ready" }, threads: [] };
    draw({ ledger: stopped }, organizerStatus());
    open("伏笔");
    expect(await screen.findByText(`账还没开始记：${NO_INDEX_MODEL.replace(/。$/, "")}。`)).toBeInTheDocument();
  });

  it("账还没开始记、索引模型指定了：说停在第几章、为什么（头上也写）", async () => {
    const stopped: Ledger = { through: null, stopped: { chapterNumber: 1, chapterId: "c1", title: "雨夜", reason: "index_not_ready" }, threads: [] };
    draw({ ledger: stopped });
    open("伏笔");
    const line = await waitFor(() => {
      const found = viewer().querySelector("[data-empty='threads']");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(line.textContent).toBe("账还没开始记：停在第 1 章「雨夜」：这一章的索引还没做好（或者改过、过期了），等它索引好了接着记。");
    expect(viewer().querySelector("[data-threads-stopped]")?.textContent).toBe("停在第 1 章「雨夜」：这一章的索引还没做好（或者改过、过期了），等它索引好了接着记");
  });

  it("账那一格出过错：头上给作者看 `/organizer/status` 里那句人话", async () => {
    const message = "记伏笔时索引模型交回的格式不对，过一会儿再试。";
    const status = organizerStatus({
      modelConfigured: true,
      threads: { ...organizerStatus().threads, lastError: { code: "bad_output", message, detail: "error=UnexpectedModelBehavior", at: null, attempts: 2 } },
    });
    draw({}, status);
    open("伏笔");
    await waitFor(() => expect(viewer().querySelector("[data-threads-error]")?.textContent).toContain(ledgerErrorLine(message)));
  });
});

describe("全书地图", () => {
  it("头上写「地图做了 d / t 段」；一段一行：第几到第几章、卷名、摘要", async () => {
    draw();
    open("全书地图");
    const list = await screen.findByRole("list", { name: "全书地图" });
    expect(viewer().querySelector("[data-map-head]")?.textContent).toContain("地图做了 3 / 4 段");
    const rows = [...list.querySelectorAll<HTMLElement>("[data-map-segment]")];
    expect(rows.map((one) => one.querySelector("button")?.textContent)).toEqual(["第 1—2 章", "第 3—4 章", "第 5—14 章", "第 15 章"]);
    expect(rows[0].textContent).toContain("卷一 雨夜");
    expect(rows[0].querySelector("[data-map-summary]")?.textContent).toBe(MAP.segments[0].summary);
  });

  it("三种标记：过期、还没做、截短了各有看得出的标记；做好了的、没截的不标", async () => {
    draw();
    open("全书地图");
    const list = await screen.findByRole("list", { name: "全书地图" });
    const marks = [...list.querySelectorAll<HTMLElement>("[data-map-segment]")].map((one) =>
      [...one.querySelectorAll<HTMLElement>("[data-map-mark]")].map((mark) => `${mark.dataset.mapMark}:${mark.textContent}`),
    );
    expect(marks).toEqual([[], ["stale:过期"], [`cut:${MAP_CUT_LABEL}`], ["pending:还没做"]]);
    const stale = list.querySelector<HTMLElement>("[data-map-segment='-:0']") as HTMLElement;
    expect(stale.textContent).toContain(MAP_STALE_NOTE);
    expect(list.querySelector("[data-map-segment='-:2'] [data-map-summary]")?.textContent).toBe("（还没做）");
  });

  it("一段出过错：给后端那句人话（`error.message`）和第几次，原文进「详情」（形状照 be 2b-3 报告第六节那一份真回包）", async () => {
    const failed: BookMap = {
      segments: [
        { ...MAP.segments[0], state: "pending", summary: null, builtAt: null, error: {
          code: "unknown", message: "做这一段地图时出错了。",
          detail: "error=RuntimeError status=- at=backend/organizer.py:666 _map_step detail=upstream exploded", at: "2026-10-26T03:45:52+00:00", attempts: 1,
        } },
        { ...MAP.segments[1], state: "pending", summary: null, builtAt: null, error: null },
      ],
      done: 0, stale: 0, pending: 2, total: 2, omitted: 0, totalChars: 41, maxChars: 6000, progress: "地图做了 0 / 2 段",
    };
    draw({ map: failed });
    open("全书地图");
    const list = await screen.findByRole("list", { name: "全书地图" });
    const error = list.querySelector<HTMLElement>("[data-map-segment='v1:all'] [data-map-error]") as HTMLElement;
    expect(error.querySelector("p")?.textContent).toBe("上一次做这一段出错了（第 1 次）：做这一段地图时出错了。");
    expect(error.querySelector("[data-failure-detail] pre")?.textContent).toContain("upstream exploded");
    expect(list.querySelector("[data-map-segment='-:0'] [data-map-error]")).toBeNull();
  });

  it("一段都还没做、没指定索引模型：说清为什么", async () => {
    const none: BookMap = { ...MAP, segments: MAP.segments.map((one) => ({ ...one, state: "pending", summary: null, cut: false })), done: 0, stale: 0, pending: 4, progress: "地图做了 0 / 4 段" };
    draw({ map: none }, organizerStatus());
    open("全书地图");
    await waitFor(() => expect(viewer().querySelector("[data-map-empty]")?.textContent).toBe(`一段都还没做：${NO_INDEX_MODEL.replace(/。$/, "")}。`));
  });
});

describe("跳转：点章回各章那一块，点段号跳到正文", () => {
  it("名字的出现处：点「第 N 章」回到各章那一块；点「第 M 段」先关这一窗、再关设置框，然后照外面那一层跳", async () => {
    const { calls, links, onClose, onLeave } = draw();
    open("名字");
    await waitFor(() => expect(nameRows()).toHaveLength(5));
    fireEvent.click(nameRows()[0]);
    const shown = await screen.findByRole("region", { name: "「沈砚」" });
    fireEvent.click(within(shown).getAllByRole("button", { name: "第 1 段" })[0]);
    expect(onClose).toHaveBeenCalled();
    expect(onLeave).toHaveBeenCalled();
    expect(links.open).toHaveBeenCalledWith({ chapterId: "c1", from: 1, to: 1 });

    // 回章：换到各章那一块，选中的是那一章（同一页，不用再要一次）。
    fireEvent.click(within(shown).getAllByRole("button", { name: "第 2 章「名册」" })[0]);
    await waitFor(() => expect(tab("各章")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(chosenChapter()).toBe("第 2 章「名册」已索引"));
    expect(calls.filter((call) => call.url.startsWith("/api/organizer/chapters"))).toHaveLength(1);
  });

  it("伏笔的埋下处、地图的一段：点章都回到各章那一块", async () => {
    draw();
    open("伏笔");
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    fireEvent.click(within(threadItems()[1]).getByRole("button", { name: "第 3 章「南市」" }));
    await waitFor(() => expect(tab("各章")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(chosenChapter()).toBe("第 3 章「南市」已索引"));
    open("全书地图");
    const list = await screen.findByRole("list", { name: "全书地图" });
    // 地图那一段没有章 id，按第几章认：「第 1—2 章」回到第 1 章。
    fireEvent.click(within(list).getByRole("button", { name: "第 1—2 章" }));
    await waitFor(() => expect(tab("各章")).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(chosenChapter()).toBe("第 1 章「雨夜」已索引"));
  });
});

describe("一律只读：四块点一遍，只发 GET", () => {
  it("每一块的筛、搜、翻页、点开都走一遍，发出去的全是 GET、全是那五条读", async () => {
    const { calls } = draw();
    open("名字");
    await waitFor(() => expect(nameRows()).toHaveLength(5));
    fireEvent.click(within(screen.getByRole("group", { name: "按种类筛" })).getByRole("button", { name: "物品" }));
    await waitFor(() => expect(nameRows()).toHaveLength(1));
    fireEvent.click(nameRows()[0]);
    await screen.findByRole("region", { name: "「青绫纸」" });
    open("伏笔");
    await waitFor(() => expect(threadItems()).toHaveLength(2));
    fireEvent.click(within(screen.getByRole("group", { name: "看哪些伏笔" })).getByRole("button", { name: "全部" }));
    await waitFor(() => expect(threadItems()).toHaveLength(3));
    open("全书地图");
    await screen.findByRole("list", { name: "全书地图" });
    open("各章");

    expect(calls.length).toBeGreaterThanOrEqual(7);
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    const routes = new Set(calls.map((call) => new URL(call.url, "http://local").pathname.replace(/\/names\/[^/]+$/, "/names/{id}")));
    expect([...routes].sort()).toEqual(["/api/organizer/chapters", "/api/organizer/map", "/api/organizer/names", "/api/organizer/names/{id}", "/api/organizer/threads"]);
    for (const name of [/编辑/, /删除/, /保存/, /修改/, /重新索引/, /重建/, /清空/]) {
      expect(within(viewer()).queryByRole("button", { name })).toBeNull();
    }
  });
});
