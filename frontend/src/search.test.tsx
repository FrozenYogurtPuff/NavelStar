import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Shell } from "./App";
import { SEARCH_DEBOUNCE_MS } from "./SearchLayer";
import type { SearchHit, SearchHitKind, SearchResults } from "./api/writes";
import { work } from "./fixture";
import {
  SEARCH_BOX_LABEL,
  SEARCH_IDLE_HINT,
  SEARCH_STRANDED_NOTICE,
  SEARCH_TRUNCATED_NOTICE,
  searchMoreNotice,
  hitActionLabel,
  hitFieldLabel,
  hitKey,
  hitMomentTitle,
  jumpToHit,
  searchFailureMessage,
} from "./search";
import { SessionProvider } from "./session";
import { searchResultsOf } from "./test-fixtures/searchResults";

/**
 * 全书搜索从创作页左栏那颗按钮点到底的验收。
 *
 * 这一格里问的不是「结果画出来了没有」，而是四件在真机上会骗到作者的事——
 *
 *  1. **顺序**。`hits` 已经由后端排好（域序 + 字段序 + 故事时间序），前端再排一次
 *     就有了第二个顺序，而作者会把它当成相关度。这一格里那条 `toEqual([…])` 就是
 *     「没重排」本身；
 *  2. **没列全的那一类要说还有几条**（FINDWRITE 第 1 节：每一类各有名额，`groups` 的 `more`；~~整次一句 `truncated`~~）。这句话不出现，作者
 *     会把眼前这一屏当成全部，据此断定某个词全书只出现过这些次；
 *  3. **空词不是「没找到」**。刚打开搜索框、一个字还没敲就被告知找不到，是句假话。
 *     后端对空 `q` 回的是空 `hits` 且不报错，前端不拦、也不改口；
 *  4. **点一条真的把作者带过去了**。六种 kind 各有落点，落不了的那一条要说出来，
 *     而不是点了没反应。
 */

/** 后端渲染好的 `excerpt`：两头的 `…` 是它截出来的标记，前端原样画。 */
const CHAPTER_EXCERPT =
  "…雨停之后他才把那张纸摊开。青绫纸的浆色偏青灰，潮后更显，市面仿纸偏白…";
const CONCEPT_EXCERPT = "…已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界…";
const MATERIAL_EXCERPT = "青绫纸多用于内库档册与密笺。浆色偏青灰，潮后更显。…";

/**
 * 一次搜索的三条命中，**照后端会给的次序**：章 → 设定 → 资料。
 *
 * 三条的 `count` 是 1 / 5 / 2 ——**故意不是降序**。前端要是自作主张按「出现次数多的
 * 在前」重排一次，这三条就会变成设定 → 资料 → 章，和后端给的次序两样。顺序那条守卫
 * 咬的就是这个差。
 */
const HITS: SearchHit[] = [
  {
    kind: "chapter",
    id: "c3",
    title: "第三章 青绫纸",
    path: "卷一 · 青绫 / 第三章 青绫纸",
    field: "text",
    timePointId: null,
    count: 1,
    excerpt: CHAPTER_EXCERPT,
    match: "青绫",
  },
  {
    kind: "concept",
    id: "k1",
    title: "沈砚",
    path: "",
    field: "snapshot",
    // t3 = 「青绫抵司」。命中落在那一刻的快照上，那半句在标签里是承重的：同一张卡
    // 的多份快照会连着出现，不说是哪一刻就分不开。
    timePointId: "t3",
    count: 5,
    excerpt: CONCEPT_EXCERPT,
    match: "青绫",
  },
  {
    kind: "material",
    id: "m2",
    title: "青绫与笺纸笔记",
    path: "",
    field: "body",
    timePointId: null,
    count: 2,
    excerpt: MATERIAL_EXCERPT,
    match: "青绫",
  },
];

/** 上面那三条读出来各是什么。顺序就是 `HITS` 的顺序。 */
const HIT_LABELS = [
  "打开章「第三章 青绫纸」的正文",
  "打开设定「沈砚」在「青绫抵司」那一刻的说明",
  "打开参考资料「青绫与笺纸笔记」的正文",
];

/** 样书里没有笔记、写作守则：单子 SEARCHALL 那几条各补一张（落点要问「这一张在不在」）。 */
const WITH_NOTES: typeof work = {
  ...work,
  notes: [
    {
      id: "note-1",
      body: "青绫纸的来路\n北衙库房、三年前、一批。",
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
      folderId: null,
    },
  ],
  writingRules: [
    {
      id: "rule-1",
      text: "不写青绫以外的纸名",
      enabled: true,
      createdAt: "2026-12-08T00:00:00Z",
      updatedAt: "2026-12-08T00:00:00Z",
      sourceChangeItemId: null,
      scope: [],
    },
  ],
};

const found = (query: string, hits: SearchHit[], more: Partial<Record<SearchHit["kind"], number>> = {}): SearchResults =>
  searchResultsOf(query, hits, more);

// ~~按意思找那一段的夹具（`SEMANTIC_HITS` / `SAME_ID_HITS` / 后端那几句原话 / `semanticFound`）~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 桩掉 `GET /search`，并把**发出去的那几个 URL 原样记下来**——「空词也照发」这一条
 * 只有在这里问得到：前端要是自己把空 `q` 拦下来，`calls` 里就没有那一次。
 *
 * 别的请求（挂载时那几次读）一律抛出去：`attempt()` 会把它认成「连不上本机服务」，
 * 界面照样渲染得出来。同 `manuscriptExport.test.tsx` 那处的写法。抛之前记进 `stray`：
 * ~~按意思找那一条（`/api/search/semantic`）~~第 2f 步删了，它要是还在发，「只发按词找那一条」那一条问得到。
 */
function stubSearch(reply: (query: string) => Response | Promise<Response> = (q) => json(200, found(q, HITS))) {
  const calls: string[] = [];
  const stray: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const asked = new URL(url, "http://localhost").searchParams.get("q") ?? "";
      if (method === "GET" && url.startsWith("/api/search?")) {
        calls.push(url);
        return reply(asked);
      }
      stray.push(`${method} ${url}`);
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { calls, stray };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 创作页左栏那颗「搜索全书」按下去。 */
function openSearch() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <Shell />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /搜索全书/ }));
}

function typeQuery(query: string) {
  fireEvent.change(screen.getByRole("textbox", { name: SEARCH_BOX_LABEL }), {
    target: { value: query },
  });
}

const hitLabels = (list: HTMLElement) =>
  within(list)
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));

describe("全书搜索 · 从左栏点开搜到底", () => {
  it("打的是 GET /api/search?q=…，画出来的顺序照抄后端给的次序", async () => {
    const { calls } = stubSearch();

    openSearch();
    typeQuery("青绫");

    const list = await screen.findByRole("list", { name: "搜索结果" });
    expect(calls).toContain("/api/search?q=%E9%9D%92%E7%BB%AB");
    // 后端给的次序是章 → 设定 → 资料。前端一个 `sort` 都不许有——包括看起来最像
    // 好意的那个「出现次数多的排前面」。
    expect(HITS.map((hit) => hit.count)).toEqual([1, 5, 2]);
    expect(hitLabels(list)).toEqual(HIT_LABELS);
  });

  it("只发按词找那一条：敲了词、停下来等一会儿，也没有第二条请求，屏幕上没有「按意思」那一段（第 2f 步）", async () => {
    const { calls, stray } = stubSearch();
    openSearch();
    typeQuery("青绫");
    expect(await screen.findByRole("list", { name: "搜索结果" })).toBeInTheDocument();
    // 原来按意思找那一条防抖 250 毫秒（`SEMANTIC_DEBOUNCE_MS`）才发；等过它再数。
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(calls).toContain(`/api/search?q=${encodeURIComponent("青绫")}`);
    expect(stray.filter((call) => call.includes("/search"))).toEqual([]);
    expect(screen.getAllByRole("list").map((list) => list.getAttribute("aria-label"))).not.toContain("意思相近的结果");
    expect(document.body.textContent).not.toContain("按意思");
  });

  it("按类分组：每一类一个类名，类的先后照后端给的；没列全的那一类末尾说还有几条——不许静默截断（FINDWRITE 第 1 节）", async () => {
    // 后端把设定排在章前面（名字对得上的那几类在前）：前端照抄，不按自己那张类表重排。
    const reordered = [HITS[1], HITS[0], HITS[2]];
    stubSearch((q) => json(200, found(q, reordered, { chapter: 33 })));

    openSearch();
    typeQuery("青绫");

    const list = await screen.findByRole("list", { name: "搜索结果" });
    const groups = [...list.querySelectorAll<HTMLElement>("[data-search-group]")];
    expect(groups.map((group) => group.querySelector("h3")?.textContent)).toEqual(["设定", "章", "参考资料"]);
    expect(groups.map((group) => hitLabels(group))).toEqual([[HIT_LABELS[1]], [HIT_LABELS[0]], [HIT_LABELS[2]]]);
    // 「还有 33 条未列出」在章那一类末尾，别的类没有。
    expect(groups.map((group) => group.querySelector("[data-search-more]")?.textContent ?? null)).toEqual([null, searchMoreNotice(33), null]);
    expect(searchMoreNotice(33)).toBe("还有 33 条未列出");
    expect(groups[1].lastElementChild?.textContent).toBe(searchMoreNotice(33));
  });

  it("每一类都列全的时候不说那句话，否则作者每搜一次都以为漏了", async () => {
    stubSearch((q) => json(200, found(q, HITS)));

    openSearch();
    typeQuery("青绫");

    const list = await screen.findByRole("list", { name: "搜索结果" });
    expect(list.querySelectorAll("[data-search-more]")).toHaveLength(0);
    expect(screen.queryByText(/未列出/)).not.toBeInTheDocument();
    expect(screen.queryByText(SEARCH_TRUNCATED_NOTICE)).not.toBeInTheDocument();
  });

  it("groups 和 hits 对不上的回包当读不懂的回包，不画到别一类的标题底下", async () => {
    stubSearch((q) => json(200, { ...found(q, HITS), groups: [{ kind: "chapter", count: 2, more: 0 }, { kind: "material", count: 1, more: 0 }] }));

    openSearch();
    typeQuery("青绫");

    expect(await screen.findByText(/搜索失败/)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "搜索结果" })).not.toBeInTheDocument();
  });

  it("空词照样发给后端，屏幕上是初始态，不是「没找到」", async () => {
    const { calls } = stubSearch((q) => json(200, found(q, [])));

    openSearch();

    expect(await screen.findByText(SEARCH_IDLE_HINT)).toBeInTheDocument();
    // 前端不拦：那一次请求真的发出去了。后端对空 `q` 回空 `hits` 且不报错，拦下来
    // 就是前端自己多长了一条规矩，而它和后端那条随时会分家。
    await waitFor(() => expect(calls).toContain("/api/search?q="));
    expect(screen.queryByText(/没有找到/)).not.toBeInTheDocument();
  });

  it("有词、真没有，才说「没有找到「…」」", async () => {
    stubSearch((q) => json(200, found(q, [])));

    openSearch();
    typeQuery("北衙");

    expect(await screen.findByText("没有找到「北衙」。")).toBeInTheDocument();
  });

  it("excerpt 原样画，那两个 … 是后端的截断标记，前端不再截一次", async () => {
    stubSearch();

    openSearch();
    typeQuery("青绫");

    // 整句在，两头的 `…` 也在。前端自己再截一次（或者 `line-clamp` 一下），作者看见
    // 的省略号就有两个来源，而短的那个会把后端本来给足了的上下文吃掉。
    expect(await screen.findByText(CHAPTER_EXCERPT)).toBeInTheDocument();
    expect(CHAPTER_EXCERPT.length).toBeGreaterThan(20);
  });

  it("后端不答的时候说的是「连不上」，不是「没找到」", async () => {
    stubSearch(() => {
      throw new Error("Failed to fetch");
    });

    openSearch();
    typeQuery("青绫");

    // 一个搜不成的搜索显示成「没找到」，作者会以为全书里真的没有这个词。
    expect(
      await screen.findByText("搜索失败：无法连接本机服务。"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/没有找到/)).not.toBeInTheDocument();
  });
});

/**
 * 「搜索全书」上印的 ⌘K、搜索框角上印的 Esc 真的接上（作者 09-29 同意修）。平台按 `navigator.platform` 桩：jsdom 自己给的是
 * 空串，桩什么就是什么。
 */
describe("全书搜索 · ⌘K 打开、Esc 关掉", () => {
  function onPlatform(platform: string) {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  }

  function renderWrite() {
    render(
      <SessionProvider work={work} initialSurface="write">
        <Shell />
      </SessionProvider>,
    );
  }

  const searchBox = () => screen.queryByRole("textbox", { name: SEARCH_BOX_LABEL, hidden: true });
  const editor = () => screen.getByRole("textbox", { name: "章节正文" });
  /** 键落在谁身上就从谁那儿起跳（捕获阶段的 `window` 照样先听见）。回的是「浏览器的那一下有没有被拦掉」。 */
  const press = (target: Element, init: KeyboardEventInit) => !fireEvent.keyDown(target, init);

  it("Mac：按钮印 ⌘ K；在正文里打字时按 ⌘K 就开，浏览器那一下被拦掉", () => {
    stubSearch();
    onPlatform("MacIntel");
    renderWrite();
    expect(screen.getByRole("button", { name: /搜索全书/ })).toHaveTextContent("⌘ K");
    expect(searchBox()).toBeNull();
    const prevented = press(editor(), { key: "k", metaKey: true });
    expect(prevented).toBe(true);
    expect(searchBox()).not.toBeNull();
  });

  it("Mac 上 Ctrl+K 不开——那是正文里「删到行尾」的编辑键，不能抢", () => {
    stubSearch();
    onPlatform("MacIntel");
    renderWrite();
    expect(press(editor(), { key: "k", ctrlKey: true })).toBe(false);
    expect(searchBox()).toBeNull();
  });

  it("Windows：按钮印 Ctrl+K；按 Ctrl+K 就开，⊞+K 不开", () => {
    stubSearch();
    onPlatform("Win32");
    renderWrite();
    expect(screen.getByRole("button", { name: /搜索全书/ })).toHaveTextContent("Ctrl+K");
    press(editor(), { key: "k", metaKey: true });
    expect(searchBox()).toBeNull();
    expect(press(editor(), { key: "K", ctrlKey: true })).toBe(true);
    expect(searchBox()).not.toBeNull();
  });

  it("Esc 关掉搜索，而且只关它：同一下 Esc 传不到别的层", () => {
    stubSearch();
    onPlatform("MacIntel");
    renderWrite();
    const heard: string[] = [];
    const listener = (event: KeyboardEvent) => heard.push(event.key);
    document.addEventListener("keydown", listener);
    window.addEventListener("keydown", listener);
    try {
      press(editor(), { key: "k", metaKey: true });
      expect(searchBox()).not.toBeNull();
      expect(press(searchBox()!, { key: "Escape" })).toBe(true);
      expect(searchBox()).toBeNull();
      expect(heard).not.toContain("Escape");
    } finally {
      document.removeEventListener("keydown", listener);
      window.removeEventListener("keydown", listener);
    }
  });

  it("输入法拼字时的 Esc 是输入法的，不关搜索", () => {
    stubSearch();
    onPlatform("MacIntel");
    renderWrite();
    press(editor(), { key: "k", metaKey: true });
    press(searchBox()!, { key: "Escape", isComposing: true });
    expect(searchBox()).not.toBeNull();
  });

  it("不叠第二层：搜索开着再按 ⌘K 只把光标送回搜索框；别的模态框开着时不开", () => {
    stubSearch();
    onPlatform("MacIntel");
    renderWrite();
    press(editor(), { key: "k", metaKey: true });
    act(() => editor().focus());
    press(editor(), { key: "k", metaKey: true });
    expect(screen.getAllByRole("textbox", { name: SEARCH_BOX_LABEL, hidden: true })).toHaveLength(1);
    expect(document.activeElement).toBe(searchBox());
    press(searchBox()!, { key: "Escape" });

    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.append(modal);
    try {
      expect(press(editor(), { key: "k", metaKey: true })).toBe(true);
      expect(searchBox()).toBeNull();
    } finally {
      modal.remove();
    }
  });

  /*
   * 单子 SEARCHALL（EXP-BATCH46 第 3 条，作者 12-08 批）：⌘K 提到全局（`searchHotkey.ts`）。~~只在创作页（监听装在左栏那一栏）~~。
   * 上面那几条（开着别的模态框不叠层、已开着把光标送回搜索框）原样留着；下面补「哪一页都开」和另外两条规矩各一条。
   */
  it.each([
    ["plan", "故事计划"],
    ["world", "世界观"],
  ] as const)("不在创作页（%s，%s）：按 ⌘K 一样开；页面上没有「搜索全书」那颗钮也开", (surface, _name) => {
    stubSearch();
    onPlatform("MacIntel");
    render(
      <SessionProvider work={work} initialSurface={surface}>
        <Shell />
      </SessionProvider>,
    );
    expect(screen.queryByRole("textbox", { name: "章节正文" })).toBeNull();
    expect(searchBox()).toBeNull();
    expect(press(document.body, { key: "k", metaKey: true })).toBe(true);
    expect(searchBox()).not.toBeNull();
    expect(document.activeElement).toBe(searchBox());
  });

  it("输入法正拼着字（isComposing）时的 ⌘K 是输入法的，不开、也不拦", () => {
    stubSearch();
    onPlatform("MacIntel");
    renderWrite();
    expect(press(editor(), { key: "k", metaKey: true, isComposing: true })).toBe(false);
    expect(searchBox()).toBeNull();
  });

  it("节拍调整那一阵（左栏灰着）不开、也不拦；退出节拍调整就照开——创作页上只认这一处，不留第二份监听", () => {
    // 这一条不看搜索结果，不桩 `GET /search`：用 test-setup 的默认 fetch（点章、选拍那几下发的请求都由它回）。
    onPlatform("MacIntel");
    renderWrite();
    // 每次现取：点另一章是换标签，章树卸了再挂（同 `volume-entry.test.tsx` 的 `structure()`），先抓住的那一棵就脱离页面了。
    const tree = () => screen.getAllByRole("complementary")[0];
    const c3 = tree().querySelector<HTMLElement>('[data-tree-row="c3"] [data-chapter-row] > button');
    if (c3 === null) throw new Error("青绫纸那一行不在树上");
    fireEvent.click(c3);
    const beat = () => within(tree()).getByRole("button", { name: /节拍「未拆的信」字数/ });
    fireEvent.click(beat());
    // 前提：真进了节拍调整（「搜索全书」那颗钮跟着那一栏灰着、点不着）。
    expect(screen.getByRole("button", { name: /搜索全书/ }).closest(".pointer-events-none")).not.toBeNull();

    expect(press(editor(), { key: "k", metaKey: true })).toBe(false);
    expect(searchBox()).toBeNull();

    // 退出节拍调整：页面上那颗「完成节拍范围调整」（再点「字数」是进改名，不是取消选中）。
    fireEvent.click(screen.getByRole("button", { name: "完成节拍范围调整" }));
    expect(screen.getByRole("button", { name: /搜索全书/ }).closest(".pointer-events-none")).toBeNull();
    expect(press(editor(), { key: "k", metaKey: true })).toBe(true);
    expect(screen.getAllByRole("textbox", { name: SEARCH_BOX_LABEL, hidden: true })).toHaveLength(1);
  });

  it("书架上（还没开书）按 ⌘K 什么都不做：不开、不拦、不报错", async () => {
    onPlatform("MacIntel");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown, init?: RequestInit) => {
        const path = String(input).split("?")[0];
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET" && path === "/api/work") return json(409, { error: "no_package_selected", detail: "还没有选择作品" });
        if (method === "GET" && path === "/api/packages") return json(200, { packages: [], current: null });
        if (method === "GET" && path.startsWith("/api/search")) throw new Error("书架上不该搜");
        return json(200, {});
      }),
    );
    const errors = vi.spyOn(console, "error");
    render(
      <SessionProvider>
        <Shell />
      </SessionProvider>,
    );
    await screen.findByRole("button", { name: /新建作品/ });
    expect(press(document.body, { key: "k", metaKey: true })).toBe(false);
    expect(searchBox()).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("全书搜索 · 点一条去哪里", () => {
  /**
   * `jumpToHit` 要动的那几样东西，全是 `vi.fn()`。收窄成 `SearchRoads` 之后这个替身
   * 不必假造整个 `Session`，也就不需要 `as unknown as Session` 把类型检查关掉。
   */
  const roads = () => ({
    planWork: work,
    openWritingAt: vi.fn(),
    openOutlineAt: vi.fn(),
    setSurface: vi.fn(),
    setPlanPane: vi.fn(),
    setLineId: vi.fn(),
    setPlanFocus: vi.fn(),
    setNodeId: vi.fn(),
    setWorldPane: vi.fn(),
    setSettingView: vi.fn(),
    setConceptId: vi.fn(),
    setRelationId: vi.fn(),
    setMaterialId: vi.fn(),
    setWorldTimeId: vi.fn(),
    revealCard: vi.fn(),
    openNote: vi.fn(),
  });

  it("章：落到那一章的正文，落点是 id 不是标题", () => {
    const session = roads();

    expect(jumpToHit(session, hitOf({ kind: "chapter", id: "c3", title: "第三章 青绫纸" }))).toBe(
      true,
    );

    // `chapterId` 是 `hit.id`。拿 `hit.title` 去当 id，屏幕上什么都不会变。章名命中落到章首（不带 `find`）。
    expect(session.openWritingAt).toHaveBeenCalledWith({ chapterId: "c3", beatId: null });
  });

  it("正文命中：落到那一章里中的那几个字（`find` 是后端给的 `match`，名字两边去空白时是「吉冈 枫」这种原字；FINDWRITE 第 2 节）", () => {
    const session = roads();
    expect(jumpToHit(session, hitOf({ kind: "chapter", id: "c3", field: "text", match: "青 绫纸" }))).toBe(true);
    expect(session.openWritingAt).toHaveBeenCalledWith({ chapterId: "c3", beatId: null, find: "青 绫纸" });
  });

  it("章纲：落到大纲页那一章的章纲，不进正文；章名、正文照旧进正文", () => {
    const outline = roads();
    expect(jumpToHit(outline, hitOf({ kind: "chapter", id: "c3", field: "outline" }))).toBe(true);
    expect(outline.openOutlineAt).toHaveBeenCalledWith({ scope: "chapter", id: "c3" });
    expect(outline.openWritingAt).not.toHaveBeenCalled();

    for (const field of ["text", "title"]) {
      const other = roads();
      expect(jumpToHit(other, hitOf({ kind: "chapter", id: "c3", field }))).toBe(true);
      expect(other.openWritingAt).toHaveBeenCalledWith(expect.objectContaining({ chapterId: "c3", beatId: null }));
      expect(other.openOutlineAt).not.toHaveBeenCalled();
    }
  });

  it("卷：走「卷与章」那条既有的路，不另开一条", () => {
    const session = roads();

    expect(jumpToHit(session, hitOf({ kind: "volume", id: "v1" }))).toBe(true);

    expect(session.openOutlineAt).toHaveBeenCalledWith({ scope: "volume", id: "v1" });
  });

  it("计划节点：选中它，并且把它所在的线和上一层一起摆对", () => {
    const session = roads();

    expect(jumpToHit(session, hitOf({ kind: "planNode", id: "n2" }))).toBe(true);

    expect(session.setSurface).toHaveBeenCalledWith("plan");
    expect(session.setPlanPane).toHaveBeenCalledWith("tree");
    // n2 在主线 l1 上，父节点是 n1。只 `setNodeId` 不摆这两样，作者到的是一棵没展开
    // 到那一层的树。
    expect(session.setLineId).toHaveBeenCalledWith("l1");
    expect(session.setPlanFocus).toHaveBeenCalledWith("n1");
    expect(session.setNodeId).toHaveBeenCalledWith("n2");
  });

  it("设定：开那张卡，并且把时间拨到命中所在的那一刻", () => {
    const session = roads();

    expect(
      jumpToHit(session, hitOf({ kind: "concept", id: "k1", field: "snapshot", timePointId: "t3" })),
    ).toBe(true);

    expect(session.setSurface).toHaveBeenCalledWith("world");
    expect(session.setWorldPane).toHaveBeenCalledWith("setting");
    expect(session.setSettingView).toHaveBeenCalledWith("concept");
    expect(session.setConceptId).toHaveBeenCalledWith("k1");
    // 命中的那段字只在 t3 那一版里。不拨过去，作者点开卡看见的是此刻那一版，上面
    // 根本没有他刚搜到的那句话。
    expect(session.setWorldTimeId).toHaveBeenCalledWith("t3");
  });

  // ~~命中不在快照上就把时间拨回此刻~~：`setWorldTimeId(null)` 是停在「初始」那一份（`session.tsx` 的 `worldTimeOverride`：`undefined` 才是跟着此刻），
  // 不在快照上的说明就在那一份上（EXP-BATCH4 单 21 · B4 核的）。
  it("关系：同一条路，命中不在快照上就拨到「初始」那一份", () => {
    const session = roads();

    expect(
      jumpToHit(session, hitOf({ kind: "relation", id: "rel1", field: "description" })),
    ).toBe(true);

    expect(session.setSettingView).toHaveBeenCalledWith("relation");
    expect(session.setRelationId).toHaveBeenCalledWith("rel1");
    expect(session.setWorldTimeId).toHaveBeenCalledWith(null);
  });

  it("资料：开世界观页的资料那一格", () => {
    const session = roads();

    expect(jumpToHit(session, hitOf({ kind: "material", id: "m2", field: "body" }))).toBe(true);

    expect(session.setSurface).toHaveBeenCalledWith("world");
    expect(session.setWorldPane).toHaveBeenCalledWith("material");
    expect(session.setMaterialId).toHaveBeenCalledWith("m2");
  });

  /**
   * 单子 SEARCHALL 补的四类：每一类走它已经有的那一条「跳到它」——故事线、时间轴、写作守则是浮窗卡上的「在主界面打开 ↗」（`revealCard`，
   * 落在哪由 `cardTemplates.ts` 那一类的 `reveal` 说），笔记是协作气泡里 @ 笔记那个链接（`openNote`）。不另写一套导航：这里只认交给了哪一条路、
   * 交的是哪一张；那条路自己落到哪儿由它自己的测试守着（这一单的 e2e 另走一遍真的）。
   */
  it.each<[SearchHitKind, string]>([
    ["line", "l2"],
    ["timeNode", "t3"],
    ["timeNode", "sf3"],
    ["writingRule", "rule-1"],
  ])("%s（%s）：走浮窗卡的「在主界面打开」那一条（revealCard），交的是那一张；别的路一条不碰", (kind, id) => {
    const session = { ...roads(), planWork: WITH_NOTES };
    expect(jumpToHit(session, hitOf({ kind, id }))).toBe(true);
    expect(session.revealCard).toHaveBeenCalledExactlyOnceWith({ kind, id });
    for (const [road, fn] of Object.entries(session)) {
      if (road === "revealCard" || !vi.isMockFunction(fn)) continue;
      expect(fn, `session.${road} 不该被碰`).not.toHaveBeenCalled();
    }
  });

  it("笔记：走 @ 笔记那个链接的那一条（openNote），交的是那一张的 id；别的路一条不碰", () => {
    const session = { ...roads(), planWork: WITH_NOTES };
    expect(jumpToHit(session, hitOf({ kind: "note", id: "note-1", field: "body" }))).toBe(true);
    expect(session.openNote).toHaveBeenCalledExactlyOnceWith("note-1");
    for (const [road, fn] of Object.entries(session)) {
      if (road === "openNote" || !vi.isMockFunction(fn)) continue;
      expect(fn, `session.${road} 不该被碰`).not.toHaveBeenCalled();
    }
  });

  it("四类读出来是什么：类名照浮窗卡、格子名照卡上那几格", () => {
    expect(hitActionLabel(WITH_NOTES, hitOf({ kind: "line", id: "l2", title: "北衙旧案", field: "title" }))).toBe(
      "打开故事线「北衙旧案」的线名",
    );
    expect(hitActionLabel(WITH_NOTES, hitOf({ kind: "line", id: "l2", title: "北衙旧案", field: "description" }))).toBe(
      "打开故事线「北衙旧案」的作用描述",
    );
    // 时间轴自己不是「某一刻的那一份」（`timePointId` 是 null）：不写「在某一刻」。
    expect(hitActionLabel(WITH_NOTES, hitOf({ kind: "timeNode", id: "t3", title: "青绫抵司", field: "description" }))).toBe(
      "打开时间轴「青绫抵司」的说明",
    );
    expect(hitActionLabel(WITH_NOTES, hitOf({ kind: "timeNode", id: "t3", title: "青绫抵司", field: "title" }))).toBe(
      "打开时间轴「青绫抵司」的标题",
    );
    expect(hitActionLabel(WITH_NOTES, hitOf({ kind: "writingRule", id: "rule-1", title: "不写青绫以外的纸名", field: "text" }))).toBe(
      "打开写作守则「不写青绫以外的纸名」的正文",
    );
    expect(hitActionLabel(WITH_NOTES, hitOf({ kind: "note", id: "note-1", title: "青绫纸的来路", field: "body" }))).toBe(
      "打开笔记「青绫纸的来路」的正文",
    );
  });

  /**
   * 六种 kind 各一条，指向这份作品里一个都对不上的 id。
   *
   * **这一格要铺满六种，不能只挑一种问。** 后端搜的是它手上那个包，前端画的是
   * `planWork`，作者刚删掉一章、那一笔还压在写入链里的那几百毫秒，后端仍然会把它搜
   * 出来——`holds` 就是挡这一下的。可这道守卫是个 `switch`，六支各挡各的：只用
   * `planNode` 问一遍，`holds` 整个拆掉都不会有测试红，因为 `planNode` 那一支在
   * `jumpToHit` 里自己还有第二道（`nodeById` 查不到就 `return false`），承重的从来
   * 是那一道。剩下五支底下什么都没有，`holds` 一旦失灵就会拿一个已经不存在的 id 去
   * 调 `openWritingAt` 并且**回 `true`**：面板关掉、作者被送到一个不存在的章上，而
   * `SEARCH_STRANDED_NOTICE` 一个字都不会说。
   *
   * 断言是把 `session` 上每一条路都数一遍，而不是挑两条：挑哪两条，就等于赌 `holds`
   * 失灵之后走的是哪一支。
   */
  const GONE: [SearchHitKind, string][] = [
    ["chapter", "c-已经删掉了"],
    ["volume", "v-已经删掉了"],
    ["planNode", "n-已经删掉了"],
    ["concept", "k-已经删掉了"],
    ["relation", "rel-已经删掉了"],
    ["material", "m-已经删掉了"],
    ["line", "l-已经删掉了"],
    ["timeNode", "t-已经删掉了"],
    ["writingRule", "r-已经删掉了"],
    ["note", "note-已经删掉了"],
  ];

  it.each(GONE)("%s：眼前这份作品里已经没有的那一条，一样东西都不动", (kind, id) => {
    const session = roads();
    // 前提先自己核一遍：这条 id 在 fixture 里真的一个都对不上。对得上的话下面那句
    // `toBe(false)` 就成了一条问错问题的绿测试。
    expect(JSON.stringify(work)).not.toContain(id);

    expect(jumpToHit(session, hitOf({ kind, id }))).toBe(false);

    for (const [road, fn] of Object.entries(session)) {
      if (!vi.isMockFunction(fn)) continue;
      expect(fn, `session.${road} 不该被碰`).not.toHaveBeenCalled();
    }
  });
});

describe("全书搜索 · 点下去真的到了那一格", () => {
  it("点一条卷，面板收起来，人就在「卷与章」那一卷的框里", async () => {
    stubSearch((q) =>
      json(200, found(q, [hitOf({ kind: "volume", id: "v1", title: "卷一 · 青绫", field: "outline" })])),
    );

    openSearch();
    typeQuery("青绫");

    const list = await screen.findByRole("list", { name: "搜索结果" });
    fireEvent.click(within(list).getByRole("button", { name: "打开卷「卷一 · 青绫」的卷纲" }));

    // 光标就在那一卷的卷纲框里。
    /*
      到的是故事计划页「大纲」那一格（`volumes-surface`）。~~从前认那一格抬头里那句说明~~（09-20 删了），~~后来认抬头上的「大纲」标题~~
      ——那一条抬头作者 10-06 整条去掉了（「去掉这一栏」），改认那一格本身。
    */
    expect(screen.getByTestId("volumes-surface")).toBeInTheDocument();
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "卷纲 · 卷一 · 青绫" }),
    );
    // 面板收起来了——而且是卸掉，不是藏起来。
    expect(screen.queryByRole("textbox", { name: SEARCH_BOX_LABEL, hidden: true })).not.toBeInTheDocument();
  });

  it("点一条章纲，人就在「卷与章」那一章的章纲框里，不在正文", async () => {
    stubSearch((q) =>
      json(200, found(q, [hitOf({ kind: "chapter", id: "c3", title: "青绫纸", field: "outline" })])),
    );

    openSearch();
    typeQuery("青绫");

    const list = await screen.findByRole("list", { name: "搜索结果" });
    fireEvent.click(within(list).getByRole("button", { name: "打开章「青绫纸」的章纲" }));

    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "章纲 · 第3章 青绫纸" }));
    expect(screen.queryByRole("textbox", { name: "章节正文" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: SEARCH_BOX_LABEL, hidden: true })).not.toBeInTheDocument();
  });

  it("点一条跳不过去的，面板不关，而且明说这一条点了没反应", async () => {
    stubSearch((q) =>
      json(
        200,
        found(q, [
          hitOf({ kind: "planNode", id: "n-已经删掉了", title: "刚刚删掉的那一节", field: "body" }),
        ]),
      ),
    );

    openSearch();
    typeQuery("青绫");

    const list = await screen.findByRole("list", { name: "搜索结果" });
    fireEvent.click(
      within(list).getByRole("button", { name: "打开计划节点「刚刚删掉的那一节」的正文" }),
    );

    // 关掉面板再让作者对着一个没有任何变化的页面猜刚才那一下算不算数，比多说一句话
    // 糟得多。
    expect(screen.getByText(SEARCH_STRANDED_NOTICE)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: SEARCH_BOX_LABEL })).toBeInTheDocument();
  });
});

describe("全书搜索 · 那几句话怎么说", () => {
  it("认不出来的字段照抄后端那个英文名，不编、也不含糊成「其他」", () => {
    // 后端哪天多搜一个字段，作者至少看得见它叫什么，而不是看见几行长得一模一样的
    // 结果。
    expect(hitFieldLabel({ kind: "chapter", field: "text" })).toBe("正文");
    expect(hitFieldLabel({ kind: "chapter", field: "footnote" })).toBe("footnote");
  });

  it("那一刻已经被删掉时说「在某一刻」，不把 id 摆到作者眼前", () => {
    const label = hitActionLabel(
      work,
      hitOf({ kind: "concept", id: "k1", title: "沈砚", field: "snapshot", timePointId: "t-没有了" }),
    );

    expect(label).toBe("打开设定「沈砚」在某一刻的说明");
    expect(label).not.toContain("t-没有了");
  });

  it("形状读不懂的回包必须说话，不许静悄悄显示成「没找到」", () => {
    // `checked()` 造的这句 detail 自带句号，而外面那一层也要句号——两处都写就成了
    // 「……形状不对。。」。
    const said = searchFailureMessage({
      kind: "invalid_response",
      detail: "全书搜索的响应形状不对。",
    });

    expect(said).toBe("搜索失败：全书搜索的响应形状不对。");
    expect(said).not.toContain("。。");
  });

  it("没见过的错也带上状态码——那是作者唯一能拿去问的东西", () => {
    expect(searchFailureMessage({ kind: "http_500", detail: "Internal Server Error" })).toBe(
      "搜索失败：请求失败（500），请重试。",
    );
  });
});

// ~~「按意思找 · 另起一段」「按意思找 · 那一次请求什么时候发」两格（14 条）和 `semanticHitOf`~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。

/** 造一条命中。放在文件末尾，因为上面两格都要用。 */
function hitOf(patch: Partial<SearchHit> & Pick<SearchHit, "kind" | "id">): SearchHit {
  return {
    title: "某一条",
    path: "",
    field: "title",
    timePointId: null,
    count: 1,
    excerpt: "…",
    match: "某",
    ...patch,
  };
}

/**
 * 搜得到设定里的字（EXP-BATCH4 单 21 · B4，be 5374f8a）：命中多三种——设定卡 / 关系卡的 `aliases`（别名）和 `fieldValue`（分类字段表里的一格），
 * 关系卡的 `value`（关系的值），计划节点的 `fieldValue`（所在线节点模板里的一格）；`fieldValue` 带 `fieldId` / `fieldName`。
 * ~~原样画成英文~~：叫法用屏幕上已有的；同一张卡同一刻两格字段都中是两条；卡的字段值最初那一份写「初始」。真后端那一路在 `e2e/search-fields.spec.ts`。
 */
describe("全书搜索 · 设定里的字（单 21 · B4）", () => {
  const realm = hitOf({ kind: "concept", id: "k1", title: "沈砚", field: "fieldValue", fieldId: "f-realm", fieldName: "境界", timePointId: "t3" });
  const camp = hitOf({ kind: "concept", id: "k1", title: "沈砚", field: "fieldValue", fieldId: "f-camp", fieldName: "阵营", timePointId: "t3" });

  it("叫法：别名、关系的值、字段值叫那一格字段的名字（不是英文）；字段值没带名字叫「字段」", () => {
    expect(hitFieldLabel({ kind: "concept", field: "aliases" })).toBe("别名");
    expect(hitFieldLabel({ kind: "relation", field: "aliases" })).toBe("别名");
    expect(hitFieldLabel({ kind: "relation", field: "value" })).toBe("关系的值");
    expect(hitFieldLabel(realm)).toBe("境界");
    expect(hitFieldLabel({ kind: "planNode", field: "fieldValue", fieldName: "阶段" })).toBe("阶段");
    expect(hitFieldLabel({ kind: "relation", field: "fieldValue", fieldName: "信任" })).toBe("信任");
    expect(hitFieldLabel({ kind: "concept", field: "fieldValue", fieldName: null })).toBe("字段");
    expect(hitActionLabel(work, realm)).toBe("打开设定「沈砚」在「青绫抵司」那一刻的境界");
  });

  it("同一张卡同一刻两格字段都中：两条的身份不一样（hitKey 带 fieldId），画出来两条都在、不重复", async () => {
    // soft：这一句红了也要走到下面画出来那一段（刀「hitKey 不带 fieldId」要两处都红，不许这一句挡住后面那一道）。
    expect.soft(hitKey(realm)).not.toBe(hitKey(camp));
    const duplicate = vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubSearch((q) => json(200, found(q, [realm, camp])));
    openSearch();
    typeQuery("金丹");
    const list = await screen.findByRole("list", { name: "搜索结果" });
    expect(hitLabels(list)).toEqual([
      "打开设定「沈砚」在「青绫抵司」那一刻的境界",
      "打开设定「沈砚」在「青绫抵司」那一刻的阵营",
    ]);
    // 同一个 key 的两条 React 会喊「same key」，再搜一次时可能少画一条或者画重。
    typeQuery("金丹 ");
    await waitFor(() => expect(hitLabels(screen.getByRole("list", { name: "搜索结果" }))).toHaveLength(2));
    expect(duplicate.mock.calls.flat().some((one) => String(one).includes("same key"))).toBe(false);
  });

  it("卡的字段值最初那一份（timePointId 是 null）写「初始」，点过去世界观页停在「初始」；计划节点的字段值不随时间、照旧不写", () => {
    const initial = hitOf({ kind: "concept", id: "k1", title: "沈砚", field: "fieldValue", fieldId: "f-realm", fieldName: "境界", timePointId: null });
    expect(hitMomentTitle(work, initial)).toBe("初始");
    expect(hitActionLabel(work, initial)).toBe("打开设定「沈砚」在「初始」那一份的境界");
    const relationInitial = hitOf({ kind: "relation", id: "rel1", title: "师徒", field: "fieldValue", fieldName: "信任", timePointId: null });
    expect(hitActionLabel(work, relationInitial)).toBe("打开关系「师徒」在「初始」那一份的信任");
    const node = hitOf({ kind: "planNode", id: "n2", title: "名册第三十七行", field: "fieldValue", fieldName: "阶段", timePointId: null });
    expect(hitMomentTitle(work, node)).toBeNull();
    expect(hitActionLabel(work, node)).toBe("打开计划节点「名册第三十七行」的阶段");
    // 别的格子不在某一刻时照旧不写（说明、别名）。
    expect(hitMomentTitle(work, hitOf({ kind: "concept", id: "k1", field: "aliases" }))).toBeNull();
    expect(hitMomentTitle(work, hitOf({ kind: "concept", id: "k1", field: "description" }))).toBeNull();

    const setWorldTimeId = vi.fn();
    const session = {
      planWork: work,
      openWritingAt: vi.fn(),
      openOutlineAt: vi.fn(),
      setSurface: vi.fn(),
      setPlanPane: vi.fn(),
      setLineId: vi.fn(),
      setPlanFocus: vi.fn(),
      setNodeId: vi.fn(),
      setWorldPane: vi.fn(),
      setSettingView: vi.fn(),
      setConceptId: vi.fn(),
      setRelationId: vi.fn(),
      setMaterialId: vi.fn(),
      setWorldTimeId,
      revealCard: vi.fn(),
      openNote: vi.fn(),
    };
    expect(jumpToHit(session, initial)).toBe(true);
    expect(setWorldTimeId).toHaveBeenCalledWith(null);
  });

  it("画出来那一行：字段值那一条写字段名、最初那一份带「◷ 初始」", async () => {
    const initial = hitOf({ kind: "concept", id: "k1", title: "沈砚", field: "fieldValue", fieldId: "f-realm", fieldName: "境界", timePointId: null, excerpt: "金丹" });
    stubSearch((q) => json(200, found(q, [initial])));
    openSearch();
    typeQuery("金丹");
    const row = await screen.findByRole("button", { name: "打开设定「沈砚」在「初始」那一份的境界" });
    expect(row).toHaveTextContent("境界");
    // 钟是画的（`clock`，UIPOLISH 2），字里只剩「初始」。
    expect(row).toHaveTextContent("初始");
    expect(row.querySelector('[data-icon="clock"]')).not.toBeNull();
    expect(row).not.toHaveTextContent("fieldValue");
  });
});

/**
 * 停一下再发、输入法拼着不发、旧结果点不进去（EXP-BATCH45 第 3 条前端那一半）。后端每搜一次（空词除外）都把整本书读一遍，一个字发一次
 * 就是连敲几个字读几遍；新词的结果回来之前，列表里那一份是上一个词的，点下去会被送到和框里这个词无关的地方。
 */
describe("全书搜索 · 停一下再发、输入法、旧结果（EXP-BATCH45 第 3 条）", () => {
  const box = () => screen.getByRole("textbox", { name: SEARCH_BOX_LABEL });
  /** 发出去的非空词，按先后。 */
  const asked = (calls: string[]) =>
    calls.map((url) => new URL(url, "http://localhost").searchParams.get("q") ?? "").filter((q) => q !== "");
  /** 等过好几个停顿：该发的都发了。 */
  const settle = () => new Promise((resolve) => setTimeout(resolve, SEARCH_DEBOUNCE_MS * 3));

  it("连着敲三下只发最后那一个词；停下来以前一条都不发；删了又敲回问过的那个词，不再发", async () => {
    const { calls } = stubSearch();
    openSearch();
    // 打开面板那一次空词照发、不等。
    await waitFor(() => expect(calls).toContain("/api/search?q="));

    typeQuery("青");
    typeQuery("青绫");
    typeQuery("青绫纸");
    expect(asked(calls)).toEqual([]);
    await screen.findByRole("list", { name: "搜索结果" });
    await settle();
    expect(asked(calls)).toEqual(["青绫纸"]);

    typeQuery("青绫");
    typeQuery("青绫纸");
    await settle();
    expect(asked(calls)).toEqual(["青绫纸"]);
  });

  it("输入法拼着的时候不发（框里是拼音字母），上屏以后发一次，发的是上屏的字", async () => {
    const { calls } = stubSearch();
    openSearch();
    await waitFor(() => expect(calls).toContain("/api/search?q="));

    fireEvent.compositionStart(box());
    for (const letters of ["q", "qing", "qingl", "qinglin"]) fireEvent.change(box(), { target: { value: letters } });
    await settle();
    expect(asked(calls)).toEqual([]);

    // 上屏：最后那一下 input 带着上屏的字，接着 compositionend。
    fireEvent.change(box(), { target: { value: "青绫" } });
    fireEvent.compositionEnd(box());
    await screen.findByRole("list", { name: "搜索结果" });
    await settle();
    expect(asked(calls)).toEqual(["青绫"]);
  });

  it("词变了、新结果还没回来：旧的那一份变淡、点不进去（面板不关、不说「点不过去」）；新的回来就点得进去", async () => {
    let release: (() => void) | null = null;
    const { calls } = stubSearch((q) =>
      q === "沈砚"
        ? new Promise<Response>((resolve) => {
            release = () => resolve(json(200, found(q, HITS)));
          })
        : json(200, found(q, HITS)),
    );
    openSearch();
    typeQuery("青绫");
    const fresh = await screen.findByRole("list", { name: "搜索结果" });
    await waitFor(() => expect(fresh).not.toHaveAttribute("data-search-stale"));
    expect(fresh).not.toHaveAttribute("inert");

    typeQuery("沈砚");
    const old = screen.getByRole("list", { name: "搜索结果" });
    // 停着等发那一段：已经是旧的。
    expect(old).toHaveAttribute("data-search-stale");
    expect(old).toHaveAttribute("inert");
    expect(old).toHaveAttribute("aria-busy", "true");
    fireEvent.click(within(old).getByRole("button", { name: HIT_LABELS[0] }));
    expect(box()).toBeInTheDocument();
    expect(screen.queryByText(SEARCH_STRANDED_NOTICE)).not.toBeInTheDocument();

    // 请求在路上那一段：还是旧的、还是点不进去。
    await waitFor(() => expect(asked(calls)).toEqual(["青绫", "沈砚"]));
    fireEvent.click(within(screen.getByRole("list", { name: "搜索结果" })).getByRole("button", { name: HIT_LABELS[0] }));
    expect(box()).toBeInTheDocument();
    expect(screen.queryByText(SEARCH_STRANDED_NOTICE)).not.toBeInTheDocument();

    // 新的回来：不再变淡，点下去就过去了（面板收起）。
    act(() => release!());
    const back = screen.getByRole("list", { name: "搜索结果" });
    await waitFor(() => expect(back).not.toHaveAttribute("data-search-stale"));
    expect(back).not.toHaveAttribute("inert");
    fireEvent.click(within(back).getByRole("button", { name: HIT_LABELS[0] }));
    expect(screen.queryByRole("textbox", { name: SEARCH_BOX_LABEL, hidden: true })).not.toBeInTheDocument();
  });

  it("输入法拼着的时候，列表里那一份也算旧的：变淡、点不进去", async () => {
    stubSearch();
    openSearch();
    typeQuery("青绫");
    const list = await screen.findByRole("list", { name: "搜索结果" });
    await waitFor(() => expect(list).not.toHaveAttribute("data-search-stale"));

    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: "青绫s" } });
    expect(screen.getByRole("list", { name: "搜索结果" })).toHaveAttribute("data-search-stale");
    fireEvent.click(within(screen.getByRole("list", { name: "搜索结果" })).getByRole("button", { name: HIT_LABELS[0] }));
    expect(box()).toBeInTheDocument();
  });
});

/**
 * 搜索框能用键盘（单子 FINDWRITE 第 4 节）：⌘K 打开再按 Esc，光标回到打开之前那一处（正文里就是原来那个字后面）；上下键选结果、回车打开，
 * 选中的那条看得见（`data-search-active`）；输入法组字时上下键、回车是输入法的。
 */
describe("全书搜索 · 键盘", () => {
  function renderWrite() {
    render(
      <SessionProvider work={work} initialSurface="write">
        <Shell />
      </SessionProvider>,
    );
  }
  const searchBox = () => screen.getByRole("textbox", { name: SEARCH_BOX_LABEL });
  const editor = () => screen.getByRole("textbox", { name: "章节正文" });
  const active = () => document.querySelector("[data-search-active]")?.getAttribute("aria-label") ?? null;

  it("⌘K 打开、Esc 关掉：焦点回正文，光标回到原来那个字后面", () => {
    stubSearch();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    renderWrite();
    const box = editor();
    act(() => box.focus());
    const node = box.querySelector("p")?.firstChild ?? box.firstChild;
    expect(node).not.toBeNull();
    const caret = document.createRange();
    caret.setStart(node!, 3);
    caret.collapse(true);
    act(() => {
      window.getSelection()!.removeAllRanges();
      window.getSelection()!.addRange(caret);
    });
    fireEvent.keyDown(box, { key: "k", metaKey: true });
    expect(searchBox()).toHaveFocus();
    fireEvent.keyDown(searchBox(), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: SEARCH_BOX_LABEL })).not.toBeInTheDocument();
    expect(box).toHaveFocus();
    const now = window.getSelection()!.getRangeAt(0);
    expect([now.startContainer, now.startOffset, now.collapsed]).toEqual([node, 3, true]);
  });

  it("上下键选、回车打开选着的那一条；选着的那条标出来；到头不绕回去", async () => {
    stubSearch();
    renderWrite();
    fireEvent.click(screen.getByRole("button", { name: /搜索全书/ }));
    typeQuery("青绫");
    await screen.findByRole("list", { name: "搜索结果" });
    expect(active()).toBe(HIT_LABELS[0]);
    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
    expect(active()).toBe(HIT_LABELS[1]);
    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
    fireEvent.keyDown(searchBox(), { key: "ArrowDown" });
    expect(active()).toBe(HIT_LABELS[2]);
    fireEvent.keyDown(searchBox(), { key: "ArrowUp" });
    expect(active()).toBe(HIT_LABELS[1]);
    // 第二条是设定「沈砚」：回车打开它（去世界观页那张卡），搜索收起；不是「点不过去」。
    fireEvent.keyDown(searchBox(), { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: SEARCH_BOX_LABEL })).not.toBeInTheDocument();
    expect(screen.queryByText(SEARCH_STRANDED_NOTICE)).not.toBeInTheDocument();
    expect(await screen.findByRole("textbox", { name: "设定标题" })).toHaveValue("沈砚");
  });

  it("输入法组字时上下键、回车不接：选着的不动，搜索不收", async () => {
    stubSearch();
    renderWrite();
    fireEvent.click(screen.getByRole("button", { name: /搜索全书/ }));
    typeQuery("青绫");
    await screen.findByRole("list", { name: "搜索结果" });
    fireEvent.compositionStart(searchBox());
    fireEvent.keyDown(searchBox(), { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(searchBox(), { key: "Enter", isComposing: true, keyCode: 229 });
    fireEvent.compositionEnd(searchBox(), { data: "" });
    expect(active()).toBe(HIT_LABELS[0]);
    expect(searchBox()).toBeInTheDocument();
  });
});
