import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Shell } from "./App";
import type { SemanticSearchHit, SemanticSearchResults } from "./api/semanticSearch";
import type { SearchHit, SearchHitKind, SearchResults } from "./api/writes";
import { work } from "./fixture";
import {
  SEARCH_IDLE_HINT,
  SEARCH_STRANDED_NOTICE,
  SEARCH_TRUNCATED_NOTICE,
  SEMANTIC_DEBOUNCE_MS,
  SEMANTIC_HEADING,
  SEMANTIC_TRUNCATED_NOTICE,
  hitActionLabel,
  hitFieldLabel,
  jumpToHit,
  searchFailureMessage,
} from "./search";
import { SessionProvider } from "./session";

/**
 * 全书搜索从创作页左栏那颗按钮点到底的验收。
 *
 * 这一格里问的不是「结果画出来了没有」，而是四件在真机上会骗到作者的事——
 *
 *  1. **顺序**。`hits` 已经由后端排好（域序 + 字段序 + 故事时间序），前端再排一次
 *     就有了第二个顺序，而作者会把它当成相关度。这一格里那条 `toEqual([…])` 就是
 *     「没重排」本身；
 *  2. **`truncated`**。后端只回前 `limit` 条，剩下的连数都没数。这句话不出现，作者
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
  },
];

/** 上面那三条读出来各是什么。顺序就是 `HITS` 的顺序。 */
const HIT_LABELS = [
  "打开章「第三章 青绫纸」的正文",
  "打开设定「沈砚」在「青绫抵司」那一刻的说明",
  "打开参考资料「青绫与笺纸笔记」的正文",
];

const found = (query: string, hits: SearchHit[], truncated = false): SearchResults => ({
  query,
  truncated,
  hits,
});

/**
 * 按意思找回来的三条，**次序照后端给的**（它按分数降序排过了）。
 *
 * 两处故意：
 *
 *  - 三条的 `kind` 次序是章 → 资料 → 设定，和上面 `HITS` 的章 → 设定 → 资料**不
 *    一样**。两段要是被合起来排（不管按什么排），这两串就再也不会同时成立；
 *  - 三条的标题按 UTF-16 排是「沈砚」<「第三章 青绫纸」<「青绫与笺纸笔记」，和这里
 *    的次序**三个位置全不同**。前端偷偷按标题排一次，那条 `toEqual` 立刻红。
 */
const SEMANTIC_HITS: SemanticSearchHit[] = [
  {
    kind: "chapter",
    id: "c3",
    title: "第三章 青绫纸",
    path: "卷一 · 青绫 / 第三章 青绫纸",
    field: "text",
    timePointId: null,
    score: 0.812,
    excerpt: CHAPTER_EXCERPT,
  },
  {
    kind: "material",
    id: "m2",
    title: "青绫与笺纸笔记",
    path: "",
    field: "body",
    timePointId: null,
    score: 0.534,
    excerpt: MATERIAL_EXCERPT,
  },
  {
    kind: "concept",
    id: "k1",
    title: "沈砚",
    path: "",
    field: "snapshot",
    timePointId: "t3",
    score: 0.487,
    excerpt: CONCEPT_EXCERPT,
  },
];

/** 上面那三条读出来各是什么。顺序就是 `SEMANTIC_HITS` 的顺序。 */
const SEMANTIC_LABELS = [
  "打开章「第三章 青绫纸」的正文",
  "打开参考资料「青绫与笺纸笔记」的正文",
  "打开设定「沈砚」在「青绫抵司」那一刻的说明",
];

/**
 * 同一章的两处命中：`kind` 和 `id` 一模一样，只有 `field` 不同。
 *
 * **这不是脏数据，是后端的设计。** 它去重的键是三段的
 * `key = (hit["kind"], hit["id"], hit["field"])`（`semantic_search.py`），所以「正文
 * 里像」和「章名里像」天然就是两条，回来的 id 序列真的会重。前端这一侧的身份
 * `hitKey()` 也是四段的（`kind:id:field:timePointId`），画得出两条。
 *
 * 摆这一份出来，是为了让「同一章不要出现两遍」那一手有人拦：在这一列上加一道按 `id`
 * 的去重，列表悄悄少一半，而上面那几条断言一条都不会红——它们用的 `SEMANTIC_HITS`
 * 三条的 `id` 各不相同。
 */
const SAME_ID_HITS: SemanticSearchHit[] = [
  {
    kind: "chapter",
    id: "c3",
    title: "第三章 青绫纸",
    path: "卷一 · 青绫 / 第三章 青绫纸",
    field: "text",
    timePointId: null,
    score: 0.771,
    excerpt: CHAPTER_EXCERPT,
  },
  {
    kind: "chapter",
    id: "c3",
    title: "第三章 青绫纸",
    path: "卷一 · 青绫 / 第三章 青绫纸",
    field: "title",
    timePointId: null,
    score: 0.642,
    excerpt: "第三章 青绫纸",
  },
];

/** 上面那两条读出来各是什么——分开它们的正是 `field` 那一格。 */
const SAME_ID_LABELS = ["打开章「第三章 青绫纸」的正文", "打开章「第三章 青绫纸」的章名"];

/** 后端那几句原话，**一个字都不许在前端改写**，所以这里也照抄 `semantic_search.py`。 */
const NO_EMBEDDING_MODEL = "未配置 Embedding 模型";
const NOT_CALIBRATED =
  "这个 Embedding 模型我没校准过，下面是最接近的几段，可能都不相关";
const NOTHING_ALIKE = "没有和这句话意思相近的内容";
const INDEX_IS_STALE = "索引建于这次改动之前，最近的改动没算进来";

/**
 * 一份语义回包。缺省是**一切正常、什么都没找到**——桩子的缺省得是「没什么要说的」。
 *
 * 缺省的 `available` 是真：`stubSearch` 那一侧另有一份「没配过模型」的缺省，两者分
 * 工不同，那一份是给**别的**测试用的背景，这一份是给这一格自己用的底。
 */
const semanticFound = (
  query: string,
  over: Partial<SemanticSearchResults> = {},
): SemanticSearchResults => ({
  query,
  available: true,
  calibrated: true,
  stale: false,
  reason: null,
  truncated: false,
  hits: [],
  ...over,
});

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
 * 界面照样渲染得出来。同 `manuscriptExport.test.tsx` 那处的写法。
 */
function stubSearch(
  reply: (query: string) => Response = (q) => json(200, found(q, HITS)),
  /*
    语义那条路的缺省答复是「**这台机器上还没配嵌入模型**」——那是作者今天最可能碰到
    的一态（他的 key 在 DeepSeek，而 DeepSeek 那把 key 打 `/v1/embeddings` 是 404）。
    缺省成「有结果」的话，上面那一格里每一条关键词的断言都会在屏幕上多撞见一份长得
    很像的结果。
  */
  semanticReply: (query: string) => Response | Promise<Response> = (q) =>
    json(200, semanticFound(q, { available: false, calibrated: false, reason: NO_EMBEDDING_MODEL })),
) {
  const calls: string[] = [];
  const semanticCalls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const asked = new URL(url, "http://localhost").searchParams.get("q") ?? "";
      // 语义那条先认：它比关键词那条长，而 `startsWith("/api/search")` 那种写法会
      // 把它一起吞掉。
      if (method === "GET" && url.startsWith("/api/search/semantic?")) {
        semanticCalls.push(url);
        return semanticReply(asked);
      }
      if (method === "GET" && url.startsWith("/api/search?")) {
        calls.push(url);
        return reply(asked);
      }
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { calls, semanticCalls };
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
  fireEvent.change(screen.getByPlaceholderText("搜正文、计划、设定、参考资料"), {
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

  it("truncated 为真就说出来——不许静默截断", async () => {
    stubSearch((q) => json(200, found(q, HITS, true)));

    openSearch();
    typeQuery("青绫");

    expect(await screen.findByText(SEARCH_TRUNCATED_NOTICE)).toBeInTheDocument();
  });

  it("没截断的时候不说那句话，否则作者每搜一次都以为漏了", async () => {
    stubSearch((q) => json(200, found(q, HITS, false)));

    openSearch();
    typeQuery("青绫");

    await screen.findByRole("list", { name: "搜索结果" });
    expect(screen.queryByText(SEARCH_TRUNCATED_NOTICE)).not.toBeInTheDocument();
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
      await screen.findByText("没能搜：连不上本机服务（后端没起来？）。"),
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

  const searchBox = () => screen.queryByPlaceholderText("搜正文、计划、设定、参考资料");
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
    expect(screen.getAllByPlaceholderText("搜正文、计划、设定、参考资料")).toHaveLength(1);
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
  });

  it("章：落到那一章的正文，落点是 id 不是标题", () => {
    const session = roads();

    expect(jumpToHit(session, hitOf({ kind: "chapter", id: "c3", title: "第三章 青绫纸" }))).toBe(
      true,
    );

    // `chapterId` 是 `hit.id`。拿 `hit.title` 去当 id，屏幕上什么都不会变。
    expect(session.openWritingAt).toHaveBeenCalledWith({ chapterId: "c3", beatId: null });
  });

  it("章纲：落到大纲页那一章的章纲，不进正文；章名、正文照旧进正文", () => {
    const outline = roads();
    expect(jumpToHit(outline, hitOf({ kind: "chapter", id: "c3", field: "outline" }))).toBe(true);
    expect(outline.openOutlineAt).toHaveBeenCalledWith({ scope: "chapter", id: "c3" });
    expect(outline.openWritingAt).not.toHaveBeenCalled();

    for (const field of ["text", "title"]) {
      const other = roads();
      expect(jumpToHit(other, hitOf({ kind: "chapter", id: "c3", field }))).toBe(true);
      expect(other.openWritingAt).toHaveBeenCalledWith({ chapterId: "c3", beatId: null });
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

  it("关系：同一条路，命中不在快照上就把时间拨回此刻", () => {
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
      到的是故事计划页的「卷与章」那一格。~~从前认的是那一格抬头里那句说明~~——2026-09-20
      作者让删掉了那句话（「删除这个描述」），所以改认那一格抬头上的**标题**。
      顶栏上还有一颗同名的按钮（就是点它进来的），所以要排掉按钮里的那一个。
    */
    expect(
      screen.getAllByText("大纲").filter((node) => node.closest("button") === null),
    ).toHaveLength(1);
    expect(document.activeElement).toBe(
      screen.getByRole("textbox", { name: "卷纲 · 卷一 · 青绫" }),
    );
    // 面板收起来了——而且是卸掉，不是藏起来。
    expect(screen.queryByPlaceholderText("搜正文、计划、设定、参考资料")).not.toBeInTheDocument();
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
    expect(screen.queryByPlaceholderText("搜正文、计划、设定、参考资料")).not.toBeInTheDocument();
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
    expect(screen.getByPlaceholderText("搜正文、计划、设定、参考资料")).toBeInTheDocument();
  });
});

describe("全书搜索 · 那几句话怎么说", () => {
  it("认不出来的字段照抄后端那个英文名，不编、也不含糊成「其他」", () => {
    // 后端哪天多搜一个字段，作者至少看得见它叫什么，而不是看见几行长得一模一样的
    // 结果。
    expect(hitFieldLabel("chapter", "text")).toBe("正文");
    expect(hitFieldLabel("chapter", "footnote")).toBe("footnote");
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

    expect(said).toBe("没能搜：全书搜索的响应形状不对。");
    expect(said).not.toContain("。。");
  });

  it("没见过的错也带上状态码——那是作者唯一能拿去问的东西", () => {
    expect(searchFailureMessage({ kind: "http_500", detail: "Internal Server Error" })).toBe(
      "没能搜：服务返回了 500：Internal Server Error。",
    );
  });
});

describe("按意思找 · 另起一段，不和按词找那一段混在一起", () => {
  /*
    这一整格问的是同一件事：**两段是两件事，而屏幕上要看得出来。**

    上面那一段回答「这个词在哪几处出现过」，`count` 是次数；这一段回答「哪几段的意思
    和这句话最近」，`score` 是余弦距离。两个数不可比，所以它们从来不进同一个列表，也
    没有任何一个排序键能把它们排到一起——凑一个出来，作者读到的是一份他会当成相关度
    的假排名。

    另外三件事在这一格里是承重的：后端那几句中文**原样贴**（用不了有六种原因，只有
    后端分得清是哪一种）；分数**必须画出来**；索引过期的时候结果**照常画**。
  */

  it("照后端给的次序画，一个 sort 都没有，也不和上面那一列合并", async () => {
    const { semanticCalls } = stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { hits: SEMANTIC_HITS })),
    );

    openSearch();
    typeQuery("青绫");

    const semantic = await screen.findByRole("list", { name: "意思相近的结果" });
    expect(semanticCalls).toContain("/api/search/semantic?q=%E9%9D%92%E7%BB%AB");
    // 后端已经按分数降序排好了；标题序和它三个位置全不同（见 `SEMANTIC_HITS` 抬头）。
    expect(SEMANTIC_HITS.map((hit) => hit.score)).toEqual([0.812, 0.534, 0.487]);
    expect(hitLabels(semantic)).toEqual(SEMANTIC_LABELS);

    // 两段各自成列，各排各的。合成一列之后上面这个 `list` 就不存在了，而下面这一串
    // 也不会再是关键词那一侧的次序。
    expect(hitLabels(screen.getByRole("list", { name: "搜索结果" }))).toEqual(HIT_LABELS);
  });

  it("同一章的正文和章名都命中，两条都画出来——后端去重看的是三段，不是 id", async () => {
    /*
      判据：在这一列上加一道按 `id` 的去重必须红。

      后端的去重键是 `(kind, id, field)` 三段（`semantic_search.py` 里那一行），同一
      章的正文和章名各自命中，回来就是两条 `id` 相同的结果——设计如此，真机上跑一次
      就能看到重复的 id。前端这一侧的身份 `hitKey()` 同样是四段的，本来就画得出两条。

      按 `id` 去重看起来像好意（「同一章不要出现两遍」），代价却是作者读到「这一章只
      有正文沾边」，而屏幕上没有任何东西告诉他还有一条被吃掉了——他要是正想知道这个
      词是不是也落在章名里，这一手正好把答案删了。
    */
    stubSearch(undefined, (q) => json(200, semanticFound(q, { hits: SAME_ID_HITS })));

    openSearch();
    typeQuery("青绫");

    const semantic = await screen.findByRole("list", { name: "意思相近的结果" });
    // 前提先摆出来：这两条的 `kind` 和 `id` 真的一样，差的只有 `field`。
    expect(SAME_ID_HITS.map((hit) => `${hit.kind}:${hit.id}`)).toEqual([
      "chapter:c3",
      "chapter:c3",
    ]);
    expect(within(semantic).getAllByRole("listitem")).toHaveLength(2);
    expect(hitLabels(semantic)).toEqual(SAME_ID_LABELS);
  });

  it("每一条都带着分数——那是作者判断一条离谱结果的唯一凭据", async () => {
    /*
      判据：把分数那一格删掉必须红。

      真机上的理由：作者搜「老鸦」（全书没有这两个字），回来的第一条是「北衙」，
      0.534——鸦和衙在这个模型的向量空间里挨得近，而 0.48 那道地板放它过去了。分数
      藏起来之后，这一条在屏幕上和一条真正相关的结果长得一模一样，作者没有任何办法
      判断该不该点进去。
    */
    stubSearch(undefined, (q) =>
      json(
        200,
        semanticFound(q, {
          hits: [semanticHitOf({ id: "c7", title: "第七章 北衙", score: 0.534 })],
        }),
      ),
    );

    openSearch();
    typeQuery("老鸦");

    const semantic = await screen.findByRole("list", { name: "意思相近的结果" });
    expect(within(semantic).getByText("相近度 0.53")).toBeInTheDocument();
  });

  it("用不了的时候贴的是后端那一句，不是前端编的话", async () => {
    /*
      判据：换成前端自己写的一句必须红，而且要红在**那句话的内容**上。

      用不了有六种原因（没配模型 / 还没建 / 索引损坏 / 那一档没了 / 配置对不上 /
      作品变了），只有后端分得清是哪一种。前端写一句通稿，作者读到「按意思找暂时不
      可用」，接下来会去重装 ollama——而他其实只差上面那个下拉没选。
    */
    stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { available: false, calibrated: false, reason: NO_EMBEDDING_MODEL })),
    );

    openSearch();
    typeQuery("青绫");

    expect(await screen.findByText(NO_EMBEDDING_MODEL)).toBeInTheDocument();
    // 用不了就没有列表，但标题还在：那句话得看得出是在说哪一件事。
    expect(screen.getByText(SEMANTIC_HEADING)).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "意思相近的结果" })).not.toBeInTheDocument();
  });

  it("按意思找用不了，按词找那一段照常工作", async () => {
    /*
      判据：`available: false` 顺手把关键词那一段也收掉必须红。

      这是这一格里最贵的一条。作者多半从来没配过 ollama，也就是说**今天这条路的常态
      就是 `available: false`**；把整格收掉，等于因为一个他没开的功能没开，把一个他天
      天在用的功能一起关了。
    */
    stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { available: false, calibrated: false, reason: NO_EMBEDDING_MODEL })),
    );

    openSearch();
    typeQuery("青绫");

    await screen.findByText(NO_EMBEDDING_MODEL);
    const keyword = screen.getByRole("list", { name: "搜索结果" });
    expect(hitLabels(keyword)).toEqual(HIT_LABELS);
    // 点得动也照旧：那一列不是画在那儿看的。
    expect(within(keyword).getAllByRole("button")).toHaveLength(3);
  });

  it("没校准过的模型：那一句要摆在结果前面，而且比一般的提示显眼", async () => {
    /*
      判据：这一句不画出来必须红。

      `calibrated: false` 那一档**后端根本没做分数过滤**（`semantic_search.py` 里
      `floor is None` 那一支不筛），下面这几条是全库最接近的前几段，几乎一定夹着不相
      关的东西。所以它得在作者读到第一条之前就出现，而且不能和「索引有点旧」画成同
      一个灰——两句份量不一样，一样灰他会一起略过去。

      `stale` 在这里必须是假：后端那一侧 `if status["stale"]` 会把 `reason` 覆写成过期
      那一句，真过期的时候作者根本收不到这句话。这是后端的事，这一条只测收得到的时候。
    */
    stubSearch(undefined, (q) =>
      json(
        200,
        semanticFound(q, { calibrated: false, stale: false, reason: NOT_CALIBRATED, hits: SEMANTIC_HITS }),
      ),
    );

    openSearch();
    typeQuery("青绫");

    const said = await screen.findByText(NOT_CALIBRATED);
    const list = screen.getByRole("list", { name: "意思相近的结果" });
    expect(said.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 显眼：底色和一般提示不是同一种。样式作者授权自定，但「两者要分得开」不是样式。
    expect(said.className).toContain("#faf4e6");
  });

  it("索引过期：那几条照常画出来，不藏、不置灰", async () => {
    /*
      判据：`stale: true` 把结果藏起来必须红。

      作者自己裁过的（增量重建 + 过期也出结果）：一份建于十分钟前的索引对全书里绝大
      多数段落仍然是准的，藏起来等于因为一章刚改过而把整本书的检索关掉。
    */
    stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { stale: true, reason: INDEX_IS_STALE, hits: SEMANTIC_HITS })),
    );

    openSearch();
    typeQuery("青绫");

    const semantic = await screen.findByRole("list", { name: "意思相近的结果" });
    expect(hitLabels(semantic)).toEqual(SEMANTIC_LABELS);
  });

  it("索引过期：那一句也要说出来，摆在列表外面", async () => {
    /*
      判据：`stale: true` 不画那一句必须红。上一条和这一条是一对，两个方向各一条：
      藏了结果红在上一条，吞了那句话红在这一条。

      摆在滚动区外面：一句在列表里面的话，作者往下滚两条就再也看不见它了，而它说的
      是整份结果的事。
    */
    stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { stale: true, reason: INDEX_IS_STALE, hits: SEMANTIC_HITS })),
    );

    openSearch();
    typeQuery("青绫");

    const said = await screen.findByText(INDEX_IS_STALE);
    const list = screen.getByRole("list", { name: "意思相近的结果" });
    expect(within(list).queryByText(INDEX_IS_STALE)).not.toBeInTheDocument();
    expect(said.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("一条相近的都没有，说的是后端那一句，不是关键词那句「没有找到」", async () => {
    /*
      两句话分得开，作者才知道刚才哪一半在工作：按词没找到说明这几个字全书没出现
      过，按意思没找到说明**意思**上没有——同一个词上这两件事完全可能一真一假。
    */
    stubSearch(
      (q) => json(200, found(q, HITS)),
      (q) => json(200, semanticFound(q, { reason: NOTHING_ALIKE })),
    );

    openSearch();
    typeQuery("青绫");

    expect(await screen.findByText(NOTHING_ALIKE)).toBeInTheDocument();
    expect(screen.queryByText(/没有找到/)).not.toBeInTheDocument();
  });

  it("truncated 那一句是这一段自己的，不借关键词那一句", async () => {
    // 关键词那一句给的建议是「把词写得更长一些能少一些」——那对这一侧是假话：这一段
    // 被切掉尾巴是 `limit` 决定的，和词长不长没关系。
    stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { truncated: true, hits: SEMANTIC_HITS })),
    );

    openSearch();
    typeQuery("青绫");

    expect(await screen.findByText(SEMANTIC_TRUNCATED_NOTICE)).toBeInTheDocument();
    expect(screen.queryByText(SEARCH_TRUNCATED_NOTICE)).not.toBeInTheDocument();
  });
});

describe("按意思找 · 那一次请求什么时候发", () => {
  it("敲字的过程中不是敲一下发一次，只发停下来时的那个词", async () => {
    /*
      判据：把防抖去掉必须红。

      这一次不是本机内存里的一次扫描，是把作者敲的那句话送去他自己机器上的 ollama 算
      一遍向量：「青绫纸」三个字敲一下发一次就是三次模型调用，前两次的结果他一眼都不
      会看到，而那三次花的是他自己的算力。
    */
    const { semanticCalls } = stubSearch(undefined, (q) =>
      json(200, semanticFound(q, { hits: SEMANTIC_HITS })),
    );

    openSearch();
    typeQuery("青");
    typeQuery("青绫纸");

    await screen.findByRole("list", { name: "意思相近的结果" });
    // 只有一次，而且带的是后一个词。少一个字的那一次连发都没发出去。
    expect(semanticCalls).toEqual([`/api/search/semantic?q=${encodeURIComponent("青绫纸")}`]);
  });

  it("先发的那一次后回来，也不许盖掉新词的结果", async () => {
    /*
      判据：把这一段自己的 `live` 闸去掉必须红。

      **这一段要有一把自己的**，不是上面那一把顺带管着的：两段是两次请求，快慢差着
      几百毫秒到几秒，先后颠倒是常态而不是意外。没有这一闸，屏幕上会是上一个词的语义
      结果，而那几条每一条都点得动——点下去把作者送到一个和他眼前这个词无关的地方。
    */
    const gates = new Map<string, (answer: Response) => void>();
    const { semanticCalls } = stubSearch(
      undefined,
      (q) => new Promise<Response>((resolve) => gates.set(q, resolve)),
    );

    openSearch();
    typeQuery("北衙");
    await waitFor(() => expect(semanticCalls).toHaveLength(1));
    typeQuery("青绫");
    await waitFor(() => expect(semanticCalls).toHaveLength(2));

    const answer = (word: string) =>
      json(200, semanticFound(word, { hits: [semanticHitOf({ title: word })] }));

    // 新的那一次先回来。
    gates.get("青绫")!(answer("青绫"));
    const list = await screen.findByRole("list", { name: "意思相近的结果" });
    expect(hitLabels(list)).toEqual(["打开章「青绫」的正文"]);

    // 旧的那一次迟到了。它已经不说谁了。
    gates.get("北衙")!(answer("北衙"));
    await act(async () => {
      for (let tick = 0; tick < 5; tick += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    });

    expect(hitLabels(screen.getByRole("list", { name: "意思相近的结果" }))).toEqual([
      "打开章「青绫」的正文",
    ]);
  });

  it("一个字都没敲的时候，这一次连排队都没排过", async () => {
    /*
      空词照发是关键词那一侧的规矩（回包里那个 `query` 是界面分辨「还没搜」和「搜了
      没有」的唯一依据），这一侧正好相反：空词算出来的向量不指向任何东西，发出去只是
      白烧一次作者自己的算力。

      断言的不是「这一帧还没发」——那句话在防抖窗口里永远是真的，什么都不证明。这里
      装的是假定时器，而且**装在这一段挂上去之前**：那个防抖定时器是挂载时那一趟
      effect 排的，装晚一步它排在真的计时器上，推时间推不动它，这一条就成了一句永远
      为真的话（先挂后装的写法我试过，把空词那一闸拆掉它照样绿）。代价是这一格里不
      许出现 `findBy` / `waitFor`（RTL 那两个自己要用真计时器），而不用它们也到得
      了：挂载到「还没搜」那一句之间全是 promise，`act` 冲一遍就够。

      不数 `getTimerCount()`：整屏挂上去，别处（不是这一段）本来就排着两个定时器，
      那个数说不清是谁的。推过十个防抖窗口再看那一次发没发，问的是同一件事，而且只
      关这一段的事。
    */
    const { calls, semanticCalls } = stubSearch();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      openSearch();
      await act(async () => {});

      expect(screen.getByText(SEARCH_IDLE_HINT)).toBeInTheDocument();
      // 关键词那一次照发不误：这一闸只拦语义那一条。
      expect(calls).toContain("/api/search?q=");

      await act(async () => void vi.advanceTimersByTime(SEMANTIC_DEBOUNCE_MS * 10));
      expect(semanticCalls).toEqual([]);
      // 一个字都没敲，这一段整个不画——包括标题。
      expect(screen.queryByText(SEMANTIC_HEADING)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("只敲了几个空格也不发——那一闸拦的是空白，不只是空串", async () => {
    /*
      判据：把 `query.trim() === ""` 里的 `.trim()` 拆掉必须红。

      上面那一条只喂过空串，而空白串走的是同一个闸门的另一半：三个空格算出来的向量和
      空串一样不指向任何东西，可这一次是真的一次本机模型调用。屏幕上更说不过去——关键
      词那一侧看的是回包里的 `results.query.trim()`，三个空格照旧是那句「还没搜」的初
      始态：作者眼前写着还没搜，机器已经替他烧过一次算力了。

      写法照上面那一条，理由也照上面那一条：假定时器**装在挂载之前**，装晚一步那个防
      抖定时器排在真的计时器上，推时间推不动它，这一条就成了一句永远为真的话。代价同
      样是这一格里不许出现 `findBy` / `waitFor`。
    */
    const { calls, semanticCalls } = stubSearch();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      openSearch();
      typeQuery("   ");
      await act(async () => {});

      // 关键词那一次照发不误（这一闸只拦语义那一条），而屏幕上仍然是「还没搜」。
      expect(calls).toContain(`/api/search?q=${encodeURIComponent("   ")}`);
      expect(screen.getByText(SEARCH_IDLE_HINT)).toBeInTheDocument();

      await act(async () => void vi.advanceTimersByTime(SEMANTIC_DEBOUNCE_MS * 10));
      expect(semanticCalls).toEqual([]);
      // 这一段整个不画——包括标题。
      expect(screen.queryByText(SEMANTIC_HEADING)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

/** 造一条语义命中。缺省是一条章命中，改哪一格就传哪一格。 */
function semanticHitOf(patch: Partial<SemanticSearchHit> = {}): SemanticSearchHit {
  return {
    kind: "chapter",
    id: "c3",
    title: "某一条",
    path: "",
    field: "text",
    timePointId: null,
    score: 0.5,
    excerpt: "…",
    ...patch,
  };
}

/** 造一条命中。放在文件末尾，因为上面两格都要用。 */
function hitOf(patch: Partial<SearchHit> & Pick<SearchHit, "kind" | "id">): SearchHit {
  return {
    title: "某一条",
    path: "",
    field: "title",
    timePointId: null,
    count: 1,
    excerpt: "…",
    ...patch,
  };
}
