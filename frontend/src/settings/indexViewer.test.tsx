import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ParagraphLink, ParagraphLinkContext, type ParagraphLinks } from "../agent/paragraphLinks";
import type { OrganizerChapter, OrganizerStatus } from "../api/organizer";
import { IndexViewer, PAGE_SIZE, type BookChapter } from "./IndexViewer";
import { organizerStatus } from "./organizerStatus.fixture";
import { STALE_CHAPTER_NOTE, organizerTimeLabel } from "./panel";
import { renderSettingsPage } from "./settingsPageKit";

/*
  索引层的只读翻看（作者 10-26：「整理出来的内容用户能翻看，但是目前仅只读即可」）。回包照 be 1a 报告第二节那份真回包的形状
  （`api/organizer.test.ts` 抄的就是它），这里另加一章「失败」。

  **段落链接是回复里那一颗**：`ParagraphLink`（`agent/paragraphLinks.tsx`）包一层 `vi.fn`（模块探针，memory「同一个函数要用模块探针守」），
  问的是翻看那一窗画关键事件、埋下 / 回收时调没调它、交给它的是哪一章哪几段——逐字抄一份按钮出来，屏幕上一模一样，只比输出拦不住。
*/
vi.mock("../agent/paragraphLinks", async (importOriginal) => {
  const real = await importOriginal<typeof import("../agent/paragraphLinks")>();
  return { ...real, ParagraphLink: vi.fn(real.ParagraphLink) };
});

type Call = { method: string; url: string };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const AT = "2026-10-25T17:28:55+00:00";

function chapter(index: number, over: Partial<OrganizerChapter>): OrganizerChapter {
  return {
    index,
    chapterId: `c${index}`,
    title: `第${index}章的名字`,
    state: "done",
    working: false,
    paragraphCount: 3,
    summary: `第 ${index} 章的摘要。`,
    keyEvents: [{ fromParagraph: 1, toParagraph: 2, text: `第 ${index} 章的事` }],
    names: [],
    opened: [],
    resolved: [],
    model: "p1:tidy-mini",
    builtAt: AT,
    error: null,
    ...over,
  };
}

const ERROR = {
  code: "provider_auth",
  message: "服务商拒绝了索引请求：密钥可能不对、过期，或这个模型没开通。",
  detail: "error=ModelHTTPError status=401 at=backend/organizer.py:456 _ask detail=invalid api key …",
  at: AT,
};

/** 五种状态各一章（照真回包：过期的照旧给上一版内容；待索引 / 失败 / 空章没有内容）。 */
const FIVE: OrganizerChapter[] = [
  chapter(1, {
    chapterId: "01JCH1",
    title: "入司",
    summary: "沈砚在无月之夜进入巡夜司，门房给他一盏灯并叮嘱灯灭就回来；他发现灯罩上有一道裂纹。",
    keyEvents: [
      { fromParagraph: 1, toParagraph: 2, text: "沈砚入巡夜司，门房递灯并叮嘱" },
      { fromParagraph: 3, toParagraph: 3, text: "沈砚发现灯罩有裂纹" },
    ],
    names: [
      { name: "沈砚", kind: "人物" },
      { name: "巡夜司", kind: "其他" },
      { name: "灯", kind: "物品" },
      { name: "门房", kind: "人物" },
    ],
    opened: [{ text: "灯罩上的裂纹", paragraph: 3 }],
    resolved: [],
  }),
  chapter(2, {
    chapterId: "01JCH2",
    title: "名册",
    state: "stale",
    summary: "名册第三十七行被墨点过，沈砚追问无人回答；天亮时被遮住的名字自己显出来，是林照。",
    keyEvents: [{ fromParagraph: 1, toParagraph: 2, text: "沈砚发现名册第三十七行被墨点过，追问无人答" }],
    names: [{ name: "林照", kind: "人物" }],
    opened: [{ text: "谁点了第三十七行", paragraph: 2 }],
    resolved: [{ text: "被遮住的名字是林照", paragraph: 3 }],
  }),
  chapter(3, {
    chapterId: "01JCH3",
    title: "青绫纸",
    state: "pending",
    paragraphCount: null,
    summary: null,
    keyEvents: [],
    model: null,
    builtAt: null,
    error: { ...ERROR, attempts: 1 },
  }),
  chapter(4, {
    chapterId: "01JCH4",
    title: "旧档",
    state: "failed",
    paragraphCount: null,
    summary: null,
    keyEvents: [],
    model: null,
    builtAt: null,
    error: { ...ERROR, code: "bad_output", message: "索引模型交回的格式不对。", detail: "error=UnexpectedModelBehavior", attempts: 3 },
  }),
  chapter(5, { chapterId: "01JCH5", title: "南市", state: "empty", paragraphCount: null, summary: null, keyEvents: [], model: null, builtAt: null }),
];

type Book = { total: number; at: (index: number) => OrganizerChapter };

const SMALL: Book = { total: FIVE.length, at: (index) => FIVE[index - 1] };
/** 一本 120 章的书：每章都已索引。 */
const LONG: Book = { total: 120, at: (index) => chapter(index, { title: index === 77 ? "北衙旧档" : `第${index}章的名字` }) };

/** 后端那一条：按 from / to 切一页（同 `organizer_chapters`）。别的请求一律抛——这一窗里不许有第二种请求。 */
function stubChapters(book: Book): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      const page = /\/organizer\/chapters\?from=(\d+)&to=(\d+)$/.exec(url);
      if (page !== null && method === "GET") {
        const first = Number(page[1]);
        const last = Math.min(book.total, Number(page[2]));
        const chapters = [];
        for (let index = first; index <= last; index += 1) chapters.push(book.at(index));
        return json(200, { total: book.total, first, last, chapters });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

type Jump = { chapterId: string; from: number; to: number };

function host() {
  return { chapterIdOf: (_n: number): string | null => null, open: vi.fn<(target: Jump) => void>() };
}

function draw(
  book: Book,
  { status = organizerStatus(), chapters = null, links = host() }: { status?: OrganizerStatus; chapters?: BookChapter[] | null; links?: ParagraphLinks | null } = {},
) {
  const calls = stubChapters(book);
  const onClose = vi.fn();
  const onLeave = vi.fn();
  const node = (current: OrganizerStatus): ReactNode => (
    <ParagraphLinkContext.Provider value={links}>
      <IndexViewer status={current} book={chapters} onClose={onClose} onLeave={onLeave} />
    </ParagraphLinkContext.Provider>
  );
  const view = render(node(status));
  return { calls, onClose, onLeave, links, rerender: (next: OrganizerStatus) => view.rerender(node(next)) };
}

const viewer = () => screen.getByRole("dialog", { name: "索引层（只读）" });
const rows = () => within(screen.getByRole("list", { name: "各章" })).getAllByRole("button");
const detail = () => document.querySelector<HTMLElement>("[data-organizer-chapter]") as HTMLElement;
const pick = (label: string) => fireEvent.click(within(screen.getByRole("list", { name: "各章" })).getByText(label));

describe("按章列，每种状态的一章各一条", () => {
  it("列表：每章一行，带状态（已索引 / 过期 / 待索引 / 失败 / 空章）", async () => {
    draw(SMALL);
    await waitFor(() => expect(rows()).toHaveLength(5));

    expect(rows().map((row) => row.getAttribute("data-organizer-state"))).toEqual(["done", "stale", "pending", "failed", "empty"]);
    expect(rows().map((row) => row.textContent)).toEqual([
      "第 1 章「入司」已索引",
      "第 2 章「名册」过期",
      "第 3 章「青绫纸」待索引",
      "第 4 章「旧档」失败",
      "第 5 章「南市」空章",
    ]);
  });

  it("已索引：摘要、关键事件（带「第 a—b 段」，是跳到正文的链接）、出场名字按人物 / 地点 / 物品 / 其他分组、埋下 / 回收的事", async () => {
    draw(SMALL);
    await waitFor(() => expect(detail()).not.toBeNull());
    const shown = detail();

    expect(within(shown).getByText("第 1 章「入司」")).toBeInTheDocument();
    expect(shown.querySelector("[data-organizer-summary]")?.textContent).toBe(FIVE[0].summary);
    const events = within(shown).getByRole("list", { name: "关键事件" });
    expect([...events.querySelectorAll("li")].map((one) => one.textContent)).toEqual([
      "第 1—2 段沈砚入巡夜司，门房递灯并叮嘱",
      "第 3 段沈砚发现灯罩有裂纹",
    ]);
    expect([...events.querySelectorAll<HTMLElement>("[data-paragraph-link]")].map((one) => `${one.dataset.chapterId}:${one.dataset.paragraphs}`)).toEqual([
      "01JCH1:1-2",
      "01JCH1:3-3",
    ]);
    // 名字分组：四组按人物 / 地点 / 物品 / 其他的先后，空的那组（地点）不画。
    expect([...shown.querySelectorAll<HTMLElement>("[data-organizer-name-kind]")].map((one) => one.textContent)).toEqual([
      "人物沈砚、门房",
      "物品灯",
      "其他巡夜司",
    ]);
    expect(within(within(shown).getByRole("list", { name: "埋下的事" })).getByText("灯罩上的裂纹")).toBeInTheDocument();
    expect(within(shown).getByRole("list", { name: "埋下的事" }).querySelector("[data-paragraph-link]")?.getAttribute("data-paragraphs")).toBe("3-3");
    expect(within(shown).queryByRole("list", { name: "回收的事" })).toBeNull();
    expect(within(shown).getByText(`索引模型：p1:tidy-mini · ${organizerTimeLabel(AT)}`)).toBeInTheDocument();
    expect(shown.querySelector("[data-organizer-stale-note]")).toBeNull();
  });

  it("过期：写清「这是改之前的样子」，照旧给改之前那一版的内容；段号是那一版的，不画成链接", async () => {
    draw(SMALL);
    await waitFor(() => expect(rows()).toHaveLength(5));
    pick("第 2 章「名册」");
    const shown = detail();

    expect(shown.querySelector("[data-organizer-stale-note]")?.textContent).toBe(STALE_CHAPTER_NOTE);
    expect(STALE_CHAPTER_NOTE.startsWith("这是改之前的样子")).toBe(true);
    expect(shown.querySelector("[data-organizer-summary]")?.textContent).toBe(FIVE[1].summary);
    expect(within(shown).getByText("被遮住的名字是林照")).toBeInTheDocument();
    expect(within(shown).getAllByText("第 1—2 段")).toHaveLength(1);
    expect(shown.querySelectorAll("[data-paragraph-link]")).toHaveLength(0);
  });

  it("待索引（上一次出错过一次）：还没索引；出错那一句是人话，原文收在「详情」里", async () => {
    draw(SMALL);
    await waitFor(() => expect(rows()).toHaveLength(5));
    pick("第 3 章「青绫纸」");
    const shown = detail();

    expect(within(shown).getByText("这一章还没索引。")).toBeInTheDocument();
    expect(within(shown).getByText(`上一次索引这一章出错了（第 1 次）：${ERROR.message}`)).toBeInTheDocument();
    expect(shown.querySelector("[data-failure-detail] pre")?.textContent).toBe(ERROR.detail);
    expect(shown.querySelector("[data-organizer-summary]")).toBeNull();
  });

  it("失败（同一份正文错满三次）：说清停下了、正文再改会重新试，原文进详情", async () => {
    draw(SMALL);
    await waitFor(() => expect(rows()).toHaveLength(5));
    pick("第 4 章「旧档」");
    const shown = detail();

    expect(within(shown).getByText("这一章连着出错 3 次，先不试了，正文再改动会重新试：索引模型交回的格式不对。")).toBeInTheDocument();
    expect(shown.querySelector("[data-failure-detail] pre")?.textContent).toBe("error=UnexpectedModelBehavior");
  });

  it("空章：没有正文，不用索引", async () => {
    draw(SMALL);
    await waitFor(() => expect(rows()).toHaveLength(5));
    pick("第 5 章「南市」");

    expect(within(detail()).getByText("这一章还没有正文，不用索引。")).toBeInTheDocument();
    expect(detail().querySelector("[data-organizer-summary]")).toBeNull();
  });
});

describe("关键事件的段落链接：走的是回复里那一套", () => {
  it("画的是 `ParagraphLink`（模块探针），交给它的是这一章、这几段；点了先关这一窗、再关设置框，然后照外面那一层跳", async () => {
    vi.mocked(ParagraphLink).mockClear();
    const { onClose, onLeave, links } = draw(SMALL);
    await waitFor(() => expect(detail()).not.toBeNull());

    const drawn = vi.mocked(ParagraphLink).mock.calls.map(([props]) => props);
    expect(drawn).toContainEqual({ chapterId: "01JCH1", from: 1, to: 2, label: "第 1—2 段" });
    expect(drawn).toContainEqual({ chapterId: "01JCH1", from: 3, to: 3, label: "第 3 段" });

    const order: string[] = [];
    onClose.mockImplementation(() => order.push("关这一窗"));
    onLeave.mockImplementation(() => order.push("关设置框"));
    (links as ReturnType<typeof host>).open.mockImplementation(() => order.push("跳"));
    fireEvent.click(within(within(detail()).getByRole("list", { name: "关键事件" })).getByRole("button", { name: "第 1—2 段" }));

    expect((links as ReturnType<typeof host>).open).toHaveBeenCalledWith({ chapterId: "01JCH1", from: 1, to: 2 });
    expect(order).toEqual(["关这一窗", "关设置框", "跳"]);
  });

  it("外面那一层没挂：段号是原样字，不是按钮", async () => {
    draw(SMALL, { links: null });
    await waitFor(() => expect(detail()).not.toBeNull());

    expect(detail().querySelectorAll("[data-paragraph-link]")).toHaveLength(0);
    expect(within(detail()).getByText("第 1—2 段")).toBeInTheDocument();
  });
});

describe("一律只读：没有任何写入口", () => {
  /**
   * 这一窗里一个控件是什么（按钮按可及名，输入框按类型和可及名）。整张清单比：多出一个能改的口子（编辑、删除、「重新索引这一章」、
   * 把摘要画进一个能打字的框）就红。
   */
  function controls(root: HTMLElement): string[] {
    return [...root.querySelectorAll<HTMLElement>("button, input, select, textarea, [contenteditable], a[href]")].map((one) => {
      if (one instanceof HTMLInputElement) return `input:${one.type}:${one.getAttribute("aria-label")}`;
      if (one instanceof HTMLButtonElement) {
        // 顶上那一排分块（第 2d 步：各章、名字、伏笔、全书地图）。
        if (one.getAttribute("role") === "tab") return "button:分块";
        if (one.closest("[aria-label='各章']") !== null) return "button:一章";
        if (one.hasAttribute("data-paragraph-link")) return "button:段号";
        return `button:${one.getAttribute("aria-label") ?? one.textContent}`;
      }
      return `${one.tagName.toLowerCase()}:${one.getAttribute("aria-label") ?? one.textContent}`;
    });
  }

  it("能按的只有：分块、关窗、搜章名、跳到第几章、翻页、点一章、点段号；一章一章点过去，只有读、没有写", async () => {
    const { calls } = draw(SMALL, { chapters: FIVE.map((one) => ({ id: one.chapterId, number: one.index, title: one.title })) });
    await waitFor(() => expect(rows()).toHaveLength(5));

    const allowed = new Set([
      "button:分块",
      "button:关闭索引层",
      "input:search:搜章名",
      "input:number:跳到第几章",
      "button:跳到",
      "button:上一页",
      "button:下一页",
      "button:一章",
      "button:段号",
    ]);
    for (const label of ["第 1 章「入司」", "第 2 章「名册」", "第 3 章「青绫纸」", "第 4 章「旧档」", "第 5 章「南市」"]) {
      pick(label);
      const seen = controls(viewer());
      expect(seen.filter((one) => !allowed.has(one))).toEqual([]);
      expect(viewer().querySelectorAll("textarea, select, [contenteditable]")).toHaveLength(0);
      for (const name of [/编辑/, /删除/, /保存/, /修改/, /重新索引/, /重建/, /清空/]) {
        expect(within(viewer()).queryByRole("button", { name })).toBeNull();
      }
    }
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
  });
});

describe("几百章的书要能用：分页、跳到第几章、搜章名", () => {
  it(`一页 ${PAGE_SIZE} 章，翻页按 from / to 要下一页；最后一页「下一页」按不动`, async () => {
    const { calls } = draw(LONG);
    await waitFor(() => expect(rows()).toHaveLength(PAGE_SIZE));
    expect(screen.getByText(`第 1–${PAGE_SIZE} 章，共 120 章`)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(screen.getByText("第 51–100 章，共 120 章")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(rows()).toHaveLength(20));
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();

    expect(calls.map((call) => call.url)).toEqual([
      "/api/organizer/chapters?from=1&to=50",
      "/api/organizer/chapters?from=51&to=100",
      "/api/organizer/chapters?from=101&to=150",
    ]);
  });

  it("跳到第 77 章：要那一章所在的那一页，选中的是它", async () => {
    const { calls } = draw(LONG);
    await waitFor(() => expect(rows()).toHaveLength(PAGE_SIZE));

    fireEvent.change(screen.getByLabelText("跳到第几章"), { target: { value: "77" } });
    fireEvent.click(screen.getByRole("button", { name: "跳到" }));

    await waitFor(() => expect(within(detail()).getByText("第 77 章「北衙旧档」")).toBeInTheDocument());
    expect(calls.at(-1)?.url).toBe("/api/organizer/chapters?from=51&to=100");
    expect(rows().find((row) => row.getAttribute("aria-current") === "true")?.textContent).toContain("第 77 章「北衙旧档」");
  });

  it("搜章名：从打开着的书里搜，点一条就到那一章（同章树的章号）", async () => {
    const chapters = Array.from({ length: 120 }, (_, at) => ({ id: `c${at + 1}`, number: at + 1, title: at === 76 ? "北衙旧档" : `第${at + 1}章的名字` }));
    draw(LONG, { chapters });
    await waitFor(() => expect(rows()).toHaveLength(PAGE_SIZE));

    fireEvent.change(screen.getByRole("searchbox", { name: "搜章名" }), { target: { value: "北衙" } });
    const found = screen.getByRole("list", { name: "搜到的章" });
    expect(within(found).getAllByRole("button").map((one) => one.textContent)).toEqual(["第 77 章「北衙旧档」"]);

    fireEvent.click(within(found).getByRole("button", { name: "第 77 章「北衙旧档」" }));
    await waitFor(() => expect(within(detail()).getByText("第 77 章「北衙旧档」")).toBeInTheDocument());
    expect(screen.queryByRole("list", { name: "搜到的章" })).toBeNull();
  });

  it("没有打开的书（`book` 是 `null`）：不给搜，跳到第几章照样能用", async () => {
    draw(SMALL, { chapters: null });
    await waitFor(() => expect(rows()).toHaveLength(5));

    expect(screen.queryByRole("searchbox", { name: "搜章名" })).toBeNull();
    expect(screen.getByLabelText("跳到第几章")).toBeInTheDocument();
  });
});

describe("跟着进度刷新：进度变了才重读这一页", () => {
  it("交进来的进度变了（某一章做完了）：重读当前这一页；没变就不读", async () => {
    const before = organizerStatus({ done: 1, pending: 2 });
    const { calls, rerender } = draw(SMALL, { status: before });
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(calls).toHaveLength(1);

    rerender({ ...before });
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(calls).toHaveLength(1);

    rerender(organizerStatus({ done: 2, pending: 1 }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1].url).toBe("/api/organizer/chapters?from=1&to=50");
  });
});

/*
  ~~挂在设置框上：Esc 只关这一窗，点段号连设置框一起关~~——作者 11-15 起书里的设置是一页（`SettingsPage`），那个框删了（CONTROL 11-15）。判据换成：Esc 只关翻看那一窗、
  设置页还在（再按也不会把页面关掉）；点段号关这一窗、照外面那一层跳（换到正文页是跳那一步自己做的，`session.jumpToParagraphs`），设置页停在原来那一类。
*/
describe("挂在设置页上：Esc 只关这一窗，点段号关这一窗、照外面那一层跳", () => {
  const SETTINGS = {
    models: [],
    model: null,
    modelStatus: { usable: false, reason: null },
    organizerModel: null,
    organizerReasoningEffort: null,
    organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
    writerModel: null,
    writerReasoningEffort: null,
    writerModelStatus: { usable: true, reason: null },
    reasoningEffort: null,
    configPath: null,
    profiles: [],
  };

  function stubAll(): Call[] {
    const calls: Call[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ method, url });
        if (url.endsWith("/settings/model")) return json(200, SETTINGS);
        if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
        if (url.includes("/organizer/chapters")) return json(200, { total: 5, first: 1, last: 5, chapters: FIVE });
        throw new Error(`没有预料到的请求：${method} ${url}`);
      }),
    );
    return calls;
  }

  async function openViewer() {
    stubAll();
    const links = host();
    const view = renderSettingsPage({
      category: "model",
      wrap: (page) => <ParagraphLinkContext.Provider value={links}>{page}</ParagraphLinkContext.Provider>,
    });
    fireEvent.click(await screen.findByRole("button", { name: "翻看索引层" }));
    await waitFor(() => expect(rows()).toHaveLength(5));
    return { view, links };
  }

  /** 按键打在当前焦点上，靠冒泡走——和真键盘同一条路（同 `modalFocus.test.tsx`）。 */
  const press = (key: string) => fireEvent.keyDown(document.activeElement ?? document.body, { key });

  it("Esc：只关翻看那一窗，设置页还在；再按一次也不离开设置页", async () => {
    const { view } = await openViewer();

    press("Escape");
    expect(screen.queryByRole("dialog", { name: "索引层（只读）" })).toBeNull();
    expect(view.main()).toBeInTheDocument();
    expect(view.session().page).toBe("settings");

    press("Escape");
    expect(view.session().page).toBe("settings");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("点关键事件的段号：翻看那一窗关、照外面那一层跳到那一章那几段；设置页停在「模型」", async () => {
    const { view, links } = await openViewer();

    fireEvent.click(within(within(detail()).getByRole("list", { name: "关键事件" })).getByRole("button", { name: "第 3 段" }));

    expect(screen.queryByRole("dialog", { name: "索引层（只读）" })).toBeNull();
    expect(links.open).toHaveBeenCalledWith({ chapterId: "01JCH1", from: 3, to: 3 });
    expect(view.session().settingsCategory).toBe("model");
  });
});
