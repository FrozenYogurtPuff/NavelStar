import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ChapterHistoryDetail,
  HistoryChangeDetail,
  HistoryComparison,
  HistoryCurrent,
  HistoryRestoreResponse,
  HistorySummary,
  HistoryVersion,
} from "../api/writes";
import { copyText } from "../copy";
import { work as fixtureWork } from "../fixture";
import { ListStripView, type StripList } from "../tabs/ListStrip";
import { ListColumn } from "../variants/LeftRail";
import { HistoryPage } from "./HistoryPanel";
import { clearItemHistoryRequest, requestBookHistory, requestItemHistory } from "./itemHistoryRequest";
import type { ItemHistory } from "./itemTakeBack";
import type { HistoryRow } from "./versions";

/**
 * 面板这一层的测试。**判断层的答案已经在 `versions.test.ts` 里钉住了**（怎么分段、签上写什么、默认名、回执那句话），这里
 * 只问组件独有的事：请求发到哪一条路由、哪些行画得出来、谁在谁上面、点下去 / 按下去之后发生了什么。
 *
 * 2026-09-30（H2a）面板重做之后，旧判据一条没删，改写成新样子：「手动的画出来、自动的默认折叠」→「不分组不折叠」；
 * 「存一份」→「手动保存」就地起名；「还原成功交给调用点」→ 另加「面板不关、多出还原前、那句话」。
 */

// 每一格右上角那颗「复制」（单子 order-fe-copy-everywhere 第 6 条）调的是全应用那一个复制函数：换成 `vi.fn`，问交进去的是什么字。
vi.mock("../copy", () => ({ copyText: vi.fn(async () => true) }));

/**
 * 面板外面的会话（`useOptionalSession`）。缺省 `null`，同这一组测试一直以来的样子（不挂 `SessionProvider`）；「只恢复当前章」发之前先冲写入链那几条
 * （EXP-BATCH4 B2）换成一份只有那几格的假会话（`sessionStub.current`），问面板在什么时候调了它们、发没发拿回那一条。
 */
const sessionStub = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../session")>()),
  useOptionalSession: () => sessionStub.current,
}));

type Call = { url: string; method: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function stubService(respond: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      return respond(call);
    }),
  );
  return calls;
}

/**
 * 面板眼里的「此刻」：2026-09-30 周三 01:20。整份文件只把 `Date` 钉住（计时器照真的走——`waitFor` 要用）：「今天 / 昨天」、
 * 默认名字、新存的那一份的时间，全都相对这一刻，跑在哪一天都是同一个答案。
 */
const NOW = new Date(2026, 8, 30, 1, 20);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  sessionStub.current = null;
  // 跳到历史页的那一笔请求是模块里的一格（`itemHistoryRequest.ts`）：一条用例留下的，别带进下一条。
  clearItemHistoryRequest();
});

// ~~`narrow()`：把窗口改到 700 宽、面板换单栏~~——历史是一页以后（作者 11-15），列表在列表栏、详情在中间，没有单栏那一种。

const at = (month: number, day: number, hour: number, minute: number): string =>
  new Date(2026, month - 1, day, hour, minute).toISOString();

/** 一份的摘要（后端 H1）。缺省是「比出来了、一样都没变」。 */
const summaryOf = (over: Partial<HistorySummary> = {}): HistorySummary => ({
  status: "ok",
  baseId: "below",
  counts: [],
  plus: 0,
  minus: 0,
  chapterIds: [],
  ...over,
});

const version = (over: Partial<HistoryRow> & { id: string }): HistoryRow & { summary: HistorySummary } => ({
  createdAt: at(9, 29, 9, 30),
  label: "",
  packageTitle: "列表行上的旧作品名",
  source: "session",
  summary: summaryOf(),
  ...over,
} as HistoryRow & { summary: HistorySummary });

/**
 * 两份都是昨天的；**自动那一份比手动的新**——不分组的列表里它排在手动的上面。手动那一份是最早的版本（摘要 `first`），自动
 * 那一份相比它改了第3章（`c3`）。
 */
const manual = version({
  id: "m1",
  source: "manual",
  label: "改结局之前",
  createdAt: at(9, 29, 9, 30),
  summary: summaryOf({ status: "first", baseId: null }),
});
const auto = version({
  id: "a1",
  source: "before-apply",
  createdAt: at(9, 29, 10, 30),
  summary: summaryOf({
    baseId: "m1",
    counts: [{ kind: "chapter", added: 0, deleted: 0, changed: 1 }],
    plus: 12,
    minus: 3,
    chapterIds: ["c3"],
  }),
});

const restored: HistoryRestoreResponse = {
  revision: 3,
  beforeRestoreId: "before-1",
  packageTitle: "巡夜司",
};
/** 还原时后端自己打的那一份。 */
const beforeRestoreRow = version({ id: "before-1", source: "before-restore", label: "还原前", createdAt: at(9, 30, 1, 20) });

/** 「当前」：缺省比最近那一份（a1）多了一张设定卡。 */
const currentOf = (over: Partial<HistoryCurrent> = {}): HistoryCurrent => ({
  latestId: "a1",
  identical: false,
  summary: summaryOf({ baseId: "a1", counts: [{ kind: "concept", added: 1, deleted: 0, changed: 0 }] }),
  ...over,
});

const comparisonOf = (from: string, to: string, over: Partial<HistoryComparison> = {}): HistoryComparison => ({
  from,
  to,
  changes: [],
  counts: [],
  plus: 0,
  minus: 0,
  chapterIds: [],
  ...over,
});

/** 服务那一头各条读路由回什么。缺省：当前多一张卡、两份之间一样都没变、那一份里这一章在场。 */
type Answers = {
  /** 单项那一半：`GET /history/item?kind=&id=`（缺省见 `itemOf`：第 3 章，「应用变更前」改过、最早那一份「改结局之前」）。 */
  item?: (kind: string, id: string) => ItemHistory;
  current?: () => HistoryCurrent;
  compare?: (from: string, to: string) => HistoryComparison;
  entry?: (from: string, to: string, kind: string, id: string) => HistoryChangeDetail;
  chapter?: (chapterId: string, versionId: string) => ChapterHistoryDetail;
};

/** 请求里的查询参数。 */
const query = (url: string) => new URL(url, "http://test").searchParams;

/**
 * 单项那一半缺省的回包：问的那一样（缺省是第 3 章）在「应用变更前」（a1）里改过正文，最早那一份「改结局之前」（m1）里就有它。新的在前，同后端。
 */
function itemOf(kind: string, id: string): ItemHistory {
  return {
    kind: kind as ItemHistory["kind"],
    id,
    name: "青绫纸",
    current: { change: "unchanged", fields: [], plus: null, minus: null, presence: "present", name: "青绫纸" },
    versions: [
      { versionId: "a1", createdAt: at(9, 29, 10, 30), label: "", source: "before-apply", readable: true, presence: "present", name: "青绫纸", change: "changed", fields: ["text"], plus: 12, minus: 3 },
      { versionId: "m1", createdAt: at(9, 29, 9, 30), label: "改结局之前", source: "manual", readable: true, presence: "present", name: "青绫纸", change: null, fields: [], plus: null, minus: null },
    ],
  };
}

/**
 * 默认服务：列表两条，预检说好，还原成功。**列表是活的**：存一份、改名、删掉、还原之后再读，读到的是跟着变了的列表——面板
 * 要的「新的那一行出现在「当前」下面」「多出一份「还原前」」「删完选中挪到下面那一份」都靠这个。每一条都可以按请求覆盖。
 */
function service(
  over: (call: Call) => Response | null = () => null,
  list: HistoryRow[] = [manual, auto],
  answers: Answers = {},
) {
  const rows = list.map((row) => ({ ...row, summary: row.summary ?? summaryOf() }));
  return stubService((call) => {
    const custom = over(call);
    if (custom !== null) return custom;
    const path = new URL(call.url, "http://test").pathname;
    if (call.method === "GET" && path.endsWith("/history")) return json(200, rows);
    if (call.method === "GET" && path.endsWith("/history/current")) {
      return json(200, answers.current?.() ?? currentOf());
    }
    if (call.method === "GET" && path.endsWith("/history/item")) {
      const params = query(call.url);
      return json(200, (answers.item ?? itemOf)(params.get("kind") ?? "", params.get("id") ?? ""));
    }
    // `/compare/entry` 要排在 `/compare` 前面：前者以后者打头。
    if (call.method === "GET" && path.endsWith("/history/compare/entry")) {
      const params = query(call.url);
      const [from, to, kind, id] = ["from", "to", "kind", "id"].map((key) => params.get(key) ?? "");
      if (answers.entry === undefined) throw new Error(`没有预料到的请求 ${call.method} ${call.url}`);
      return json(200, answers.entry(from, to, kind, id));
    }
    if (call.method === "GET" && path.endsWith("/history/compare")) {
      const params = query(call.url);
      const from = params.get("from") ?? "";
      const to = params.get("to") ?? "";
      return json(200, answers.compare?.(from, to) ?? comparisonOf(from, to));
    }
    const chapterVersion = /\/chapters\/([^/]+)\/history\/([^/]+)$/.exec(path);
    if (call.method === "GET" && chapterVersion !== null) {
      const [chapterId, versionId] = [decodeURIComponent(chapterVersion[1]), decodeURIComponent(chapterVersion[2])];
      return json(
        200,
        answers.chapter?.(chapterId, versionId) ?? {
          versionId,
          createdAt: at(9, 29, 9, 30),
          label: "",
          source: "session",
          presence: "present",
          title: "青绫纸",
          length: 6,
          readable: true,
          text: "那时的正文。",
        },
      );
    }
    if (call.method === "PUT" && /\/chapters\/[^/]+\/text$/.test(path)) return json(200, { revision: 7 });
    // 「只恢复当前章」（EXP-BATCH4 B2，同后端 `take_back.take_back_chapter`）：一趟做完，列表多出它先存的那一份「还原前」，回包带它的 id。
    if (call.method === "POST" && /\/history\/[^/]+\/chapters\/[^/]+\/take-back$/.test(path)) {
      const created: HistoryVersion = {
        id: `new-${rows.length}`,
        source: "before-restore",
        label: "还原前",
        packageTitle: "列表行上的旧作品名",
        createdAt: new Date().toISOString(),
      };
      rows.unshift({ ...created, summary: summaryOf({ baseId: rows[0]?.id ?? null }) });
      return json(200, { revision: 7, beforeRestoreId: created.id, unplacedBeatIds: [] });
    }
    if (call.url.includes("/restore-impact")) {
      return json(200, {
        packageTitle: "快照里的真作品名",
        createdAt: at(9, 29, 9, 30),
        integrityOk: true,
      });
    }
    if (call.method === "POST" && call.url.includes("/restore")) {
      rows.unshift({ ...beforeRestoreRow });
      return json(200, restored);
    }
    if (call.method === "POST" && path.endsWith("/history")) {
      // 同后端（`app.py` 的 `HistoryCreate` / `post_history`）：`before-restore` 不带标签、标签是后端给的「还原前」。
      const source = call.body?.source === "before-restore" ? "before-restore" : "manual";
      const created: HistoryVersion = {
        id: `new-${rows.length}`,
        source,
        label: source === "before-restore" ? "还原前" : String(call.body?.label ?? ""),
        packageTitle: "列表行上的旧作品名",
        createdAt: new Date().toISOString(),
      };
      rows.unshift({ ...created, summary: summaryOf({ baseId: rows[0]?.id ?? null }) });
      return json(200, created);
    }
    const one = /\/history\/([^/]+)$/.exec(path);
    if (one !== null && call.method === "PATCH") {
      const id = decodeURIComponent(one[1]);
      const at_ = rows.findIndex((row) => row.id === id);
      rows[at_] = { ...rows[at_], label: String(call.body?.label ?? "") };
      const { summary: _dropped, ...plain } = rows[at_];
      return json(200, plain);
    }
    if (one !== null && call.method === "DELETE") {
      const id = decodeURIComponent(one[1]);
      rows.splice(
        rows.findIndex((row) => row.id === id),
        1,
      );
      return json(200, { deleted: id });
    }
    throw new Error(`没有预料到的请求 ${call.method} ${call.url}`);
  });
}

/**
 * 挂上历史页（作者 11-15：~~`HistoryPanel` 那个弹窗~~ 历史是图标栏里的一页）。没挂列表栏（`ListColumn`）时列表那一截原地画成一条 `aside`，和中间那一块
 * 并排放在 `history-page` 这一格里。`item` 给了就先记一笔「跳到单项、选中这一样」（同正文按钮条「本章历史」、各处「此…历史」走的那一条）。
 */
function open(
  props: {
    onRestored?: (restored: HistoryRestoreResponse, message: string) => void;
    chapterText?: (id: string) => string | null;
    onChapterRestored?: (message: string) => void;
    item?: { kind: ItemHistory["kind"]; id: string };
  } = {},
) {
  if (props.item !== undefined) requestItemHistory(props.item.kind, props.item.id);
  render(
    <div data-testid="history-page">
      <HistoryPage
        onRestored={props.onRestored ?? (() => {})}
        chapterText={props.chapterText ?? (() => "现在的正文，屏幕上的这一份。")}
        onChapterRestored={props.onChapterRestored ?? (() => {})}
      />
    </div>,
  );
}

/**
 * 把列表那一条请求按住、由测试放行（「读取中」那一屏要截下来）；别的请求（「当前」）照常答。不要用永不落定的 promise：
 * 那会在整个套件跑完之前一直挂着一个未决的请求。
 */
function holdList(): (response: Response) => void {
  let release: (response: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn((input: unknown) => {
      const path = new URL(String(input), "http://test").pathname;
      if (path.endsWith("/history")) return new Promise<Response>((resolve) => (release = resolve));
      if (path.endsWith("/history/current")) return Promise.resolve(json(200, currentOf()));
      return Promise.resolve(json(200, comparisonOf("a", "b")));
    }),
  );
  return (response) => release(response);
}

/** 整一页（列表栏那一截 + 中间那一块）。~~`role="dialog"` 那个弹窗~~。 */
const panel = () => screen.getByTestId("history-page");
const list = () => within(panel()).getByRole("listbox");
/** 列表里的行。只数 `listbox` 里的：详情里「只看哪一类」那个下拉框的 `<option>` 也是 option（单 31 第二步 ③）。 */
const options = () => within(list()).getAllByRole("option");
const rowIds = () => options().map((option) => option.getAttribute("data-version-id"));
const loaded = () => screen.findByRole("option", { name: /改结局之前/ });
const row = (name: RegExp) => screen.getByRole("option", { name });
/** 列表栏那一截（没挂列表栏时原地那一条 `aside`）。 */
const listPane = () => panel().querySelector<HTMLElement>("aside[aria-label='历史']");
const detail = () => panel().querySelector<HTMLElement>("[data-history-pane='detail']");
const detailPane = () => {
  const pane = detail();
  if (pane === null) throw new Error("详情那一栏不在屏幕上");
  return within(pane);
};
/** 列表栏页头那颗「手动保存」（~~顶栏那颗~~）。选中「当前」时详情里另有一颗，按 `data-save-origin` 认。 */
const headerSave = () => {
  const button = panel().querySelector<HTMLButtonElement>("[data-save-origin='header']");
  if (button === null) throw new Error("列表栏页头没有「手动保存」");
  return button;
};
const filter = (name: string) =>
  within(within(panel()).getByRole("group", { name: "筛选" })).getByRole("button", { name });
const nameBox = () => within(panel()).queryByRole("textbox", { name: "版本名称" });
const headings = () =>
  [...panel().querySelectorAll("[data-day-heading]")].map(
    (heading) => heading.firstElementChild?.textContent ?? "",
  );
/** 每一个日期段里是哪几份，按屏幕上的顺序。 */
const sectionRows = () =>
  [...panel().querySelectorAll("[data-day]")].map((section) =>
    [...section.querySelectorAll("[role='option']")].map((option) =>
      option.getAttribute("data-version-id"),
    ),
  );

describe("列表", () => {
  it("不按来源分组、不折叠：一份自动的比手动的新，它就排在手动的上面，同在一个日期段里", async () => {
    service();
    open();
    await loaded();

    // 两份都直接画出来了，一下都不用点；而且在同一段里——「谁在谁上面」这句话才有意义。
    expect(headings()).toEqual(["昨天"]);
    expect(sectionRows()).toEqual([["a1", "m1"]]);
    // 分组的样子（手动的在上）是 ["current", "m1", "a1"]；自动那一组折着是 ["current", "m1"]。
    expect(rowIds()).toEqual(["current", "a1", "m1"]);
    // 没有折叠条，也没有按来源起的组名。
    // 折叠那一组的按钮老叫法「自动存下的」、单 copy-pass B 段起的叫法「自动保存的版本」都不许出现（否定式要守住新话，不然扫旧词扫空）。
    expect(within(panel()).queryByRole("button", { name: /自动存下的|自动保存的版本/ })).not.toBeInTheDocument();
    expect(panel().textContent ?? "").not.toContain("你自己存的");
  });

  it("按日期分段：今天 / 昨天 / 更早各落在对的段，段抬头写着那一天", async () => {
    service(() => null, [
      version({ id: "earlier", source: "before-restore", createdAt: at(9, 27, 21, 14) }),
      version({ id: "today", source: "manual", label: "凌晨那一版", createdAt: at(9, 30, 0, 40) }),
      // 23:50 离「此刻」不到两个小时，但它在昨天。
      version({ id: "yesterday", createdAt: at(9, 29, 23, 50) }),
    ]);
    open();
    await screen.findByRole("option", { name: /凌晨那一版/ });

    expect(headings()).toEqual(["今天", "昨天", "9月27日 周日"]);
    expect(sectionRows()).toEqual([["today"], ["yesterday"], ["earlier"]]);
    // 行里只写时分，日期在段抬头上。
    expect(row(/凌晨那一版/)).toHaveTextContent("00:40");
    expect(row(/凌晨那一版/).textContent ?? "").not.toContain("今天");
  });

  it("「当前」永远是第一行，带「未保存」；两档筛选都在", async () => {
    service();
    open();
    await loaded();

    const first = options()[0];
    expect(first).toHaveAttribute("data-version-id", "current");
    expect(first).toHaveTextContent("当前");
    expect(first).toHaveTextContent("未保存");

    fireEvent.click(filter("手动保存"));
    expect(options()[0]).toHaveAttribute("data-version-id", "current");
    expect(options()[0]).toHaveTextContent("未保存");
  });

  it("每一行名字后面有来源小签；手动的另有一枚别针", async () => {
    service();
    open();
    await loaded();

    expect(row(/改结局之前/)).toHaveTextContent("手动");
    expect(row(/改结局之前/)).toHaveTextContent("一直保留");
    expect(row(/应用变更前/)).toHaveTextContent("应用前");
    expect(row(/应用变更前/).textContent ?? "").not.toContain("一直保留");
  });

  it("更新的版本建的种类（这一版不认识的 source，退回旧版本后读到）：整张列表照样读回来，那一行叫「自动保存」、签「自动」、没有别针", async () => {
    // 单 be-history-downgrade-safe（CONTROL 11-12）：~~回包按 source 清单判，有一条不认识的整张列表读不回来~~。走真的读包那一层（`api/writes.ts`）。
    const future = version({
      id: "f1",
      source: "nightly" as HistoryRow["source"],
      label: "Nightly snapshot",
      createdAt: at(9, 29, 11, 0),
    });
    service(() => null, [manual, auto, future]);
    open();
    await loaded();

    expect(rowIds()).toContain("f1");
    expect(rowIds()).toContain("a1");
    const title = listPane()?.querySelector("[data-version-id='f1'] [data-row-title]")?.textContent ?? null;
    expect(title).toBe("自动保存");
    const line = listPane()?.querySelector("[data-version-id='f1']")?.textContent ?? "";
    expect(line).toContain("自动");
    expect(line).not.toContain("Nightly");
    expect(line).not.toContain("一直保留");
    expect(panel()).not.toHaveTextContent(/读取历史版本失败/);
  });

  it("应用 / 撤回之前那一份，名字印后端那句（带着动的是哪几条）；改之前存下的照旧印「应用变更前」", async () => {
    // 名字由后端按条目 id 查出来拼（CONTROL 2026-09-30）。`auto` 是改之前存下的那种（标签空着），`legacy` 是后端从前写死的那一句。
    const named = version({ id: "a2", source: "before-apply", label: "应用变更前 · 第3章 正文", createdAt: at(9, 29, 11, 30) });
    const batch = version({
      id: "a3",
      source: "before-apply",
      label: "应用变更前 · 设定卡「青绫纸」等 3 条",
      createdAt: at(9, 29, 11, 40),
    });
    const reverted = version({ id: "v1", source: "before-revert", label: "撤回变更前 · 第3章 正文", createdAt: at(9, 29, 12, 0) });
    const legacy = version({ id: "a0", source: "before-apply", label: "应用变更前", createdAt: at(9, 29, 9, 40) });
    service(() => null, [manual, legacy, auto, named, batch, reverted]);
    open();
    await loaded();

    const title = (id: string) =>
      listPane()?.querySelector(`[data-version-id='${id}'] [data-row-title]`)?.textContent ?? null;
    expect(title("a2")).toBe("应用变更前 · 第3章 正文");
    expect(title("a3")).toBe("应用变更前 · 设定卡「青绫纸」等 3 条");
    expect(title("v1")).toBe("撤回变更前 · 第3章 正文");
    expect(title("a1")).toBe("应用变更前");
    expect(title("a0")).toBe("应用变更前");
    // 来源小签照旧跟在名字后面。
    expect(row(/第3章 正文.*应用前/)).toBeInTheDocument();
  });

  it("筛选「手动保存」只剩手动的；按回「全部」都回来", async () => {
    service();
    open();
    await loaded();

    fireEvent.click(filter("手动保存"));
    expect(filter("手动保存")).toHaveAttribute("aria-pressed", "true");
    expect(filter("全部")).toHaveAttribute("aria-pressed", "false");
    expect(rowIds()).toEqual(["current", "m1"]);

    fireEvent.click(filter("全部"));
    expect(rowIds()).toEqual(["current", "a1", "m1"]);
  });

  it("列表里一处都不出现列表行上的 packageTitle", async () => {
    service();
    open();
    await loaded();

    expect(panel().textContent ?? "").not.toContain("列表行上的旧作品名");
  });

  it("底部一行小字说清留多久", async () => {
    service();
    open();
    await loaded();

    expect(panel().querySelector("[data-retention-note]")).toHaveTextContent(
      "自动保存的版本：7 天内全部保留，之后每天保留一个，一个月后每周保留一个。手动保存的版本一直保留。删除文件夹前的版本保留 30 天。",
    );
  });

  it("读取中是几条灰条，不是一句「正在读…」", async () => {
    const release = holdList();
    open();

    expect(panel().querySelector("[data-history-skeleton]")).not.toBeNull();
    expect(list()).toHaveAttribute("aria-busy", "true");
    // 「正在读」只留给读屏（`sr-only`），屏幕上没有这一句。
    const visible = [...panel().querySelectorAll("p, span")].filter(
      (node) => !node.classList.contains("sr-only") && (node.textContent ?? "").includes("正在读"),
    );
    expect(visible).toEqual([]);
    // 「当前」那一行不等列表：它不是读回来的。
    expect(options()[0]).toHaveAttribute("data-version-id", "current");

    release(json(200, [manual]));
    await loaded();
    expect(panel().querySelector("[data-history-skeleton]")).toBeNull();
  });

  it("history/ 读不出来时列表那里一句人话 +「再试一次」，按了重读", async () => {
    // 交接第 7 条：历史面 500 不是卡点，作者照常写字。
    let broken = true;
    const calls = service((call) =>
      broken && call.method === "GET" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "history index unreadable" })
        : null,
    );
    open();

    expect(await screen.findByText(/读取历史版本失败/)).toBeInTheDocument();
    expect(screen.getByText(/不影响继续写作和保存/)).toBeInTheDocument();
    const reads = () => calls.filter((call) => call.method === "GET" && call.url.endsWith("/history")).length;
    expect(reads()).toBe(1);

    broken = false;
    fireEvent.click(within(panel()).getByRole("button", { name: "重试" }));
    await loaded();
    expect(reads()).toBe(2);
    expect(screen.queryByText(/读取历史版本失败/)).not.toBeInTheDocument();
  });
});

/*
  ~~两栏 / 单栏：宽窗口列表和详情并排；窄窗口（700 宽）单栏，点一行进详情、「←」回列表~~——作者 11-15 批的单子：历史是图标栏里的一页（不要 modal 了），
  列表在常驻的列表栏里、详情在中间，两边一直都在，没有单栏那一种（单栏是弹窗在窄窗口里的摆法）。下面这一条守「两边一直都在」；窄窗口下
  1280×800 不挤由 e2e `left-rail.spec.ts` 量。
*/
describe("列表栏 · 中间那一块", () => {
  it("列表在列表栏那一截、详情在中间，两边一直都在；打开时选中「当前」，点一行中间换成那一份（名字、完整时间、来源小签）", async () => {
    service();
    open();
    await loaded();

    expect(listPane()).not.toBeNull();
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
    expect(detailPane().getByRole("heading", { name: "当前" })).toBeInTheDocument();

    fireEvent.click(row(/改结局之前/));
    expect(row(/改结局之前/)).toHaveAttribute("aria-selected", "true");
    expect(options()[0]).toHaveAttribute("aria-selected", "false");
    expect(detailPane().getByRole("heading", { name: "改结局之前" })).toBeInTheDocument();
    expect(detailPane().getByText("2026-09-29 09:30")).toBeInTheDocument();
    expect(detailPane().getByText("手动")).toBeInTheDocument();
    expect(detailPane().getByRole("button", { name: "还原到此版本" })).toBeInTheDocument();
    // 列表还在：点一行不离开列表；没有「回到列表」那一颗（没有单栏）。
    expect(listPane()).not.toBeNull();
    expect(within(panel()).queryByRole("button", { name: "回到列表" })).not.toBeInTheDocument();
    // 不是弹窗：没有 `role="dialog"`、没有遮罩那一层。
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("手动保存", () => {
  it("点它在按钮下面就地展开名字输入框：默认名字按本机时钟填好、全选着、光标在里面（固定时钟）", async () => {
    service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    expect(headerSave()).toHaveAttribute("aria-expanded", "true");
    const input = nameBox() as HTMLInputElement;
    expect(input.value).toBe("手动保存 · 9月30日 01:20");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    // 就地：输入框挂在顶栏那颗按钮所在的那一格里，不在详情里。
    expect(headerSave().parentElement?.contains(input)).toBe(true);
    expect(detail()?.contains(input)).toBe(false);
  });

  it("默认名字里的时间取按下「手动保存」那一刻，不取面板打开那一刻（面板可能开了半小时）", async () => {
    service();
    open();
    await loaded();

    // 面板 01:20 打开，作者 01:47 才按下去。
    vi.setSystemTime(new Date(2026, 8, 30, 1, 47));
    fireEvent.click(headerSave());
    expect((nameBox() as HTMLInputElement).value).toBe("手动保存 · 9月30日 01:47");
  });

  it("回车就存：POST /history 带这个名字；新的那一行出现在「当前」下面、被选中；一句「存好了」", async () => {
    const calls = service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    // 回车 = 表单提交（jsdom 不做隐式提交；真按回车在 e2e 那一条里）。
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);

    expect(await within(panel()).findByRole("status")).toHaveTextContent("已保存。");
    const posts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/history"));
    expect(posts.map((call) => call.body)).toEqual([
      { label: "手动保存 · 9月30日 01:20", source: "manual" },
    ]);
    // 新的那一行紧挨着「当前」，选中着，详情换成了它。
    expect(rowIds().slice(0, 2)).toEqual(["current", "new-2"]);
    expect(options()[1]).toHaveTextContent("手动保存 · 9月30日 01:20");
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    expect(detailPane().getByRole("heading", { name: "手动保存 · 9月30日 01:20" })).toBeInTheDocument();
    expect(nameBox()).not.toBeInTheDocument();
    // 它在「今天」那一段：昨天那两份在下一段。
    expect(sectionRows()).toEqual([["new-2"], ["a1", "m1"]]);
  });

  it("改掉默认名：存下去的是作者打的名字（去掉首尾空白），source 是 manual", async () => {
    const calls = service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    fireEvent.change(nameBox() as HTMLInputElement, { target: { value: "  改结局之后  " } });
    fireEvent.click(within(panel()).getByRole("button", { name: "保存" }));

    await within(panel()).findByRole("status");
    const posted = calls.find((call) => call.method === "POST" && call.url.endsWith("/history"));
    expect(posted?.body).toEqual({ label: "改结局之后", source: "manual" });
  });

  it("Esc 收起、一个请求都不发，面板还开着，焦点回到那颗按钮", async () => {
    const calls = service();
    open();
    await loaded();
    /*
      **计数起点放在打开面板那几条读都落地之后**（10-05）。~~`loaded()` 一出来就数~~：「当前」那一格的「自最近一份以来改了
      什么」要等 `GET /history/current` 回来才挂上、挂上才发 `GET /history/compare?from=a1&to=current`。它和列表是两条路，满负载
      时（load 30+）列表先画出来、那一条晚到，正好落进下面「一条都不发」的窗口（压到 load 45、200 次里红 4 次；红的那几次，
      compare 整条测试只发了一次、全在起点之后——是打开时那一条晚到，不是 Esc 多发）。所以先等那一节读回来（它那句空清单的话
      出来了，请求就一定已经发过），再数。
    */
    await detailPane().findByText("与最近的版本没有差别。");
    expect(calls.filter((call) => call.url.includes("/history/compare"))).toHaveLength(1);
    const before = calls.length;

    fireEvent.click(headerSave());
    fireEvent.keyDown(nameBox() as HTMLInputElement, { key: "Escape" });

    expect(nameBox()).not.toBeInTheDocument();
    expect(headerSave()).toHaveAttribute("aria-expanded", "false");
    expect(listPane()).not.toBeNull(); // ~~面板不关~~：历史是一页，没有「关」
    expect(document.activeElement).toBe(headerSave());
    // 让一个可能发出去的请求有机会发出去，再数。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.slice(before)).toEqual([]);
  });

  it("名字清空了存不了：按钮点不下去，提交也不发请求（照 `canSave`）", async () => {
    const calls = service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    const input = nameBox() as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    expect(within(panel()).getByRole("button", { name: "保存" })).toBeDisabled();
    fireEvent.submit(input.form as HTMLFormElement);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("存失败：说出原因，起名框和名字都还在", async () => {
    service((call) =>
      call.method === "POST" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "磁盘满了" })
        : null,
    );
    open();
    await loaded();

    fireEvent.click(headerSave());
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);

    expect(await within(panel()).findByRole("status")).toHaveTextContent("保存失败");
    expect((nameBox() as HTMLInputElement).value).toBe("手动保存 · 9月30日 01:20");
    expect(rowIds()).toEqual(["current", "a1", "m1"]);
  });

  it("选中「当前」时详情只有「手动保存」；点它在它下面展开，同顶上那颗", async () => {
    const calls = service();
    open();
    await loaded();

    // 打开时选中的就是「当前」。详情里只有一颗按钮。
    expect(detailPane().getAllByRole("button").map((button) => button.textContent)).toEqual(["手动保存"]);
    fireEvent.click(detailPane().getByRole("button", { name: "手动保存" }));
    const input = nameBox() as HTMLInputElement;
    expect(detail()?.contains(input)).toBe(true);
    expect(input.value).toBe("手动保存 · 9月30日 01:20");

    fireEvent.submit(input.form as HTMLFormElement);
    expect(await within(panel()).findByRole("status")).toHaveTextContent("已保存。");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
  });
});

describe("还原", () => {
  const clickRestore = async () => {
    await loaded();
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到此版本" }));
  };

  const confirmRestore = async () => {
    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const button = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
  };

  it("确认框问的是 restore-impact，作品名用它回的、不用列表行上的", async () => {
    const calls = service();
    open();
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => {
      expect(within(confirm).getByText(/快照里的真作品名/)).toBeInTheDocument();
    });

    // 交接第 1 条：这一条路由必须被调到，而且确认框里不许出现列表行那个旧名字。
    expect(
      calls.some(
        (call) => call.method === "GET" && call.url.includes("/history/m1/restore-impact"),
      ),
    ).toBe(true);
    expect(confirm.textContent ?? "").not.toContain("列表行上的旧作品名");
  });

  it("integrityOk 为假时还原按钮点不下去", async () => {
    service((call) =>
      call.url.includes("/restore-impact")
        ? json(200, {
            packageTitle: "巡夜司",
            createdAt: at(9, 29, 9, 30),
            integrityOk: false,
          })
        : null,
    );
    open();
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => {
      expect(within(confirm).getByRole("button", { name: "还原" })).toBeDisabled();
    });
  });

  it("确认之后打 POST /history/{id}/restore；面板不关、列表刷新、「当前」下面多出「还原前」、那句话在，回执交给调用点", async () => {
    const onRestored = vi.fn();
    const calls = service();
    open({ onRestored });
    await clickRestore();
    await confirmRestore();

    await waitFor(() => expect(onRestored).toHaveBeenCalled());
    expect(
      calls.some((call) => call.method === "POST" && call.url.endsWith("/history/m1/restore")),
    ).toBe(true);

    const sentence = "已还原到「改结局之前」。还原前的内容已保存为版本「还原前 · 01:20」。";
    // 回执**交到调用点手上**：读不回来要整页重载的那条兜底路、还原在路上面板被关了的那一次，都靠它（`VariantA`）。
    expect(onRestored).toHaveBeenCalledWith(restored, sentence);
    // 面板不关，确认框收了。
    expect(listPane()).not.toBeNull(); // ~~面板不关~~：历史是一页，没有「关」
    expect(panel()).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "还原确认" })).not.toBeInTheDocument();
    // 列表重读了：「当前」下面就是那一份「还原前」，那句话点名的就是它。
    expect(rowIds().slice(0, 2)).toEqual(["current", "before-1"]);
    expect(options()[1]).toHaveTextContent("01:20");
    expect(options()[1]).toHaveTextContent("还原前");
    expect(within(panel()).getByRole("status")).toHaveTextContent(sentence);
  });

  it("按着「手动保存」那一档还原：回到「全部」，好让那句话点名的「还原前」看得见", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(filter("手动保存"));
    await clickRestore();
    await confirmRestore();

    await within(panel()).findByText(/还原前的内容已保存为版本/);
    expect(filter("全部")).toHaveAttribute("aria-pressed", "true");
    expect(rowIds()).toContain("before-1");
  });

  it("确认之后收到 404：说这一份被自动清理掉了，不交给调用点", async () => {
    // 交接第 5 条：保留策略会在存新的一份时顺手清理，列表和确认框之间有这个窗口。
    const onRestored = vi.fn();
    service((call) =>
      call.method === "POST" && call.url.includes("/restore")
        ? json(404, { error: "not_found", detail: "history version does not exist" })
        : null,
    );
    open({ onRestored });
    await clickRestore();
    await confirmRestore();

    expect(await within(panel()).findByRole("status")).toHaveTextContent("自动清理");
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("预检就 404 时不给还原按钮", async () => {
    service((call) =>
      call.url.includes("/restore-impact")
        ? json(404, { error: "not_found", detail: "history version does not exist" })
        : null,
    );
    open();
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => {
      expect(within(confirm).getByText(/自动清理/)).toBeInTheDocument();
    });
    expect(within(confirm).queryByRole("button", { name: "还原" })).not.toBeInTheDocument();
  });
});

describe("键盘", () => {
  it("↓ / ↑ 在列表里走：选中跟着走、详情跟着换、每一步都把那一行滚进可视区；走到头停住", async () => {
    const proto = Element.prototype as unknown as { scrollIntoView?: (options?: unknown) => void };
    const held = proto.scrollIntoView;
    const scrolled: (string | null)[] = [];
    proto.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute("data-version-id"));
    };
    try {
      service();
      open();
      await loaded();
      // ~~打开时焦点就在列表上：不用先点一下~~——那是弹框的规矩（开框把焦点搬进框里）。历史 11-15 起是一页（作者「和其它按钮层次一样」），换页不抢焦点
      // （焦点留在图标栏点的那一颗上，同别的页）；↓ / ↑ 只在焦点在列表上时走，先点进列表。
      expect(document.activeElement).not.toBe(list());
      list().focus();
      expect(document.activeElement).toBe(list());

      fireEvent.keyDown(list(), { key: "ArrowDown" });
      expect(options()[1]).toHaveAttribute("aria-selected", "true");
      expect(list()).toHaveAttribute("aria-activedescendant", options()[1].id);
      expect(detailPane().getByRole("heading", { name: "应用变更前" })).toBeInTheDocument();
      expect(scrolled.at(-1)).toBe("a1");

      fireEvent.keyDown(list(), { key: "ArrowDown" });
      expect(options()[2]).toHaveAttribute("aria-selected", "true");
      expect(scrolled.at(-1)).toBe("m1");

      // 到底了：不绕回顶上。
      fireEvent.keyDown(list(), { key: "ArrowDown" });
      expect(options()[2]).toHaveAttribute("aria-selected", "true");

      fireEvent.keyDown(list(), { key: "ArrowUp" });
      fireEvent.keyDown(list(), { key: "ArrowUp" });
      expect(options()[0]).toHaveAttribute("aria-selected", "true");
      expect(scrolled.at(-1)).toBe("current");
    } finally {
      proto.scrollIntoView = held;
    }
  });

  /**
   * 列表刚画出来、这一次提交的被动 effect 还没跑的那一拍就按 ↓：按下去用的必须已经是这一次渲染的处理函数。
   *
   * 处理函数挂在 `document` 上，每次提交之后把最新的换进 `onKeyDown.current`。换的那一下要是放在被动 effect（`useEffect`）
   * 里，提交和它之间隔着一拍：这一拍里按下的键用的是**上一次渲染**的处理函数——那时列表还是空的，↓ 走不动，这一下就丢了。
   * 浏览器里是列表刚回来就按住 ↓ 的那一下；测试里是 `findBy…` 刚看见行就按——上面那一条在全量跑满负载时这样红过一次
   * （09-30，`expected aria-selected="true"`，received `"false"`）。
   *
   * 同一拍的探针：`MutationObserver` 的回调是提交那段同步代码之后的微任务，排在调度器下一个宏任务（被动 effect）前面；
   * 回调里直接派原生 keydown，不经 `fireEvent`（它套着 `act`）。红过：处理函数照旧在 `useEffect` 里换，
   * `expected aria-selected="true"`，received `"false"`（`waitFor` 等满 5 秒也不动：那一下丢了，不是晚了）。
   */
  it("列表刚画出来的那一拍就按 ↓，也走得动（处理函数在提交时就换好了）", async () => {
    const release = holdList();
    open();
    const listbox = list();
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const heldEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    // 这一段让 React 走真的调度器（不在 `act` 里），被动 effect 才会排到后面的宏任务上——那一拍才存在。
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      const pressed = new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          if (listbox.querySelector("[role='option'][data-version-id='a1']") === null) return;
          observer.disconnect();
          listbox.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
          resolve();
        });
        observer.observe(listbox, { childList: true, subtree: true });
      });
      release(json(200, [manual, auto]));
      await pressed;
      await waitFor(() => expect(options()[1]).toHaveAttribute("aria-selected", "true"));
      expect(options()[1]).toHaveAttribute("data-version-id", "a1");
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = heldEnvironment;
    }
  });

  it("在起名框里 ↑ / ↓ 不动列表的选中", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(headerSave());

    fireEvent.keyDown(nameBox() as HTMLInputElement, { key: "ArrowDown" });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
  });

  // ~~单栏时回车进详情~~：历史是一页（作者 11-15），没有单栏。

  it("回车不换什么：详情本来就在中间，列表、选中都照旧", async () => {
    service();
    open();
    await loaded();

    fireEvent.keyDown(list(), { key: "ArrowDown" });
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(listPane()).not.toBeNull();
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    expect(detailPane().getByRole("heading", { name: "应用变更前" })).toBeInTheDocument();
  });

  it("焦点不在列表里时 ↑ / ↓ 不动列表的选中（历史是一页：焦点在协作栏、页面别处时那两个键是那边的）", async () => {
    service();
    open();
    await loaded();
    fireEvent.keyDown(document.body, { key: "ArrowDown" });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("Esc 一层一层收：起名框收起；~~→ 详情回列表 → 关面板~~ 没有起名框、确认框时什么都不做（历史是一页，没有要关的）", async () => {
    service();
    open();
    await loaded();

    fireEvent.click(row(/改结局之前/));
    fireEvent.click(headerSave());
    expect(nameBox()).toBeInTheDocument();

    fireEvent.keyDown(nameBox() as HTMLInputElement, { key: "Escape" });
    expect(nameBox()).not.toBeInTheDocument();
    expect(detailPane().getByRole("heading", { name: "改结局之前" })).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(listPane()).not.toBeNull();
    expect(detailPane().getByRole("heading", { name: "改结局之前" })).toBeInTheDocument();
    expect(row(/改结局之前/)).toHaveAttribute("aria-selected", "true");
  });

  it("Tab 只在确认框开着时圈在框里（~~整个面板一圈~~：历史是一页，Tab 照页面走）", async () => {
    service();
    open();
    await loaded();

    // 没有确认框：最后一颗往后按 Tab 不被拽回第一颗（浏览器自己走，这里不接管）。
    const detailSave = detailPane().getByRole("button", { name: "手动保存" });
    detailSave.focus();
    expect(fireEvent.keyDown(detailSave, { key: "Tab" })).toBe(true);
    expect(document.activeElement).toBe(detailSave);

    // 确认框开着：圈在框里。
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到此版本" }));
    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const buttons = within(confirm).getAllByRole("button");
    const last = buttons[buttons.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(confirm.contains(document.activeElement)).toBe(true);
  });

  it("Esc：还原确认框开着时先收确认框；没有别的可收就什么都不做", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到此版本" }));
    await screen.findByRole("dialog", { name: "还原确认" });

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "还原确认" })).not.toBeInTheDocument();
    expect(listPane()).not.toBeNull();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(detailPane().getByRole("heading", { name: "改结局之前" })).toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// H2b：改了什么（后端 H1 的摘要 / 对照）
// ---------------------------------------------------------------------------

const valueOf = (over: Partial<HistoryChangeDetail["fields"][number]["before"] & object> = {}) => ({
  text: null,
  ref: null,
  flag: null,
  items: null,
  number: null,
  range: null,
  spans: null,
  ...over,
});

const changeOf = (
  over: Partial<HistoryComparison["changes"][number]> & Pick<HistoryComparison["changes"][number], "kind" | "id">,
): HistoryComparison["changes"][number] => ({
  name: "",
  number: null,
  change: "changed",
  fields: [],
  plus: null,
  minus: null,
  ...over,
});

const fieldOf = (
  over: Partial<HistoryChangeDetail["fields"][number]> & Pick<HistoryChangeDetail["fields"][number], "field">,
): HistoryChangeDetail["fields"][number] => ({
  timePointId: null,
  timePointName: null,
  changed: true,
  long: false,
  before: valueOf(),
  after: valueOf(),
  diff: null,
  plus: null,
  minus: null,
  ...over,
});

/** 列表里那一行名字下面的摘要。 */
const summaryRowOf = (id: string) =>
  panel().querySelector<HTMLElement>(`[role='option'][data-version-id='${id}'] [data-row-summary]`);

/** 这一次请求问的是不是这两份（`from` / `to` 两个参数）。 */
const asked = (calls: Call[], path: string, from: string, to: string) =>
  calls.some(
    (call) =>
      call.method === "GET" &&
      new URL(call.url, "http://test").pathname.endsWith(path) &&
      query(call.url).get("from") === from &&
      query(call.url).get("to") === to,
  );

/** 带底色的那几截（`markClass` 的 added / removed 两种）。 */
const markedIn = (root: Element) =>
  [...root.querySelectorAll("span")].filter((span) =>
    /bg-\(color:--c-(?:dff0e2|f6e0e0)\)/.test(span.className),
  );

describe("摘要那一行", () => {
  it("每一行名字下面是它相比上一份改了什么：多类改动逐字、最早那一份、前一份不在了、自己的文件不在了、没有差别（再淡一档）", async () => {
    service(() => null, [
      version({
        id: "multi",
        source: "manual",
        label: "多类改动",
        createdAt: at(9, 30, 1, 0),
        summary: summaryOf({
          counts: [
            { kind: "chapter", added: 1, deleted: 0, changed: 2 },
            { kind: "concept", added: 1, deleted: 0, changed: 1 },
            { kind: "planNode", added: 0, deleted: 1, changed: 0 },
          ],
          plus: 1240,
          minus: 86,
          chapterIds: ["c1", "c2", "c3"],
        }),
      }),
      version({ id: "same", createdAt: at(9, 30, 0, 50), summary: summaryOf() }),
      version({ id: "gone-below", createdAt: at(9, 30, 0, 40), summary: summaryOf({ status: "base-missing" }) }),
      version({ id: "missing", createdAt: at(9, 30, 0, 30), summary: summaryOf({ status: "missing" }) }),
      version({ id: "oldest", createdAt: at(9, 30, 0, 20), summary: summaryOf({ status: "first", baseId: null }) }),
    ]);
    open();
    await screen.findByRole("option", { name: /多类改动/ });

    expect(summaryRowOf("multi")?.textContent).toBe("3 章 · +1,240 / −86 字 · 设定卡 2 · 计划节点 1");
    expect(summaryRowOf("same")?.textContent).toBe("与上一版本没有差别");
    expect(summaryRowOf("gone-below")?.textContent).toBe("上一版本已不存在，无法比较");
    expect(summaryRowOf("missing")?.textContent).toBe("此版本的文件已不存在");
    expect(summaryRowOf("oldest")?.textContent).toBe("最早的版本");
    // 灰色、一行、超出省略、等宽数字；没差别那一行再淡一档。
    expect(summaryRowOf("multi")?.className).toMatch(/truncate/);
    expect(summaryRowOf("multi")?.className).toMatch(/tabular-nums/);
    // 默认主题对比度单（CONTRAST 11-25）：淡的那一档 8d8277（到 3:1 最浅的那一格），平时那一档跟着深一格到 81766d。
    expect(summaryRowOf("same")?.className).toMatch(/text-\(color:--c-8d8277\)/);
    expect(summaryRowOf("multi")?.className).toMatch(/text-\(color:--c-81766d\)/);
    expect(summaryRowOf("multi")?.className).not.toMatch(/text-\(color:--c-8d8277\)/);
  });

  it("刚存下、当场插进来的那一行：摘要还没回来就先不画（不编一句「没有差别」），重读回来才画后端算的那一句", async () => {
    service();
    // 在默认服务外面再包一层：存好之后的那一次重读先按住，好看清「还没回来」那一刻。
    const answer = globalThis.fetch;
    let saved = false;
    let release: () => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        const path = new URL(String(input), "http://test").pathname;
        if (saved && method === "GET" && path.endsWith("/history")) {
          await new Promise<void>((resolve) => (release = resolve));
        }
        if (method === "POST" && path.endsWith("/history")) saved = true;
        return answer(input, init);
      }),
    );
    open();
    await loaded();
    fireEvent.click(headerSave());
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);
    await within(panel()).findByRole("status");

    expect(options()[1]).toHaveAttribute("data-version-id", "new-2");
    expect(summaryRowOf("new-2")).toBeNull();
    release();
    await waitFor(() => expect(summaryRowOf("new-2")?.textContent).toBe("与上一版本没有差别"));
  });
});

describe("「当前」那一行", () => {
  it("identical 为真：写「与「<最近那一份的名字>」相同」，详情里的「手动保存」灰掉（顶上那颗照常）", async () => {
    service(() => null, [manual, auto], {
      current: () => currentOf({ identical: true, summary: summaryOf({ baseId: "a1" }) }),
    });
    open();
    await loaded();

    await waitFor(() => expect(summaryRowOf("current")?.textContent).toBe("与「应用变更前」相同"));
    const detailSave = panel().querySelector<HTMLButtonElement>("[data-history-pane='detail'] [data-save-origin='detail']");
    expect(detailSave).toBeDisabled();
    expect(detailPane().getByText("与最近的版本相同，无需保存。")).toBeInTheDocument();
    expect(headerSave()).toBeEnabled();
  });

  it("identical 为假：摘要照常（比最近一份多了什么），「手动保存」照常能按；详情问的是 from=<latestId>&to=current", async () => {
    const calls = service(() => null, [manual, auto], {
      compare: (from, to) =>
        comparisonOf(from, to, {
          changes: from === "a1" && to === "current" ? [changeOf({ kind: "concept", id: "k9", name: "新卡", change: "added" })] : [],
        }),
    });
    open();
    await loaded();

    await waitFor(() => expect(summaryRowOf("current")?.textContent).toBe("设定卡 1"));
    const detailSave = panel().querySelector<HTMLButtonElement>("[data-history-pane='detail'] [data-save-origin='detail']");
    expect(detailSave).toBeEnabled();
    const section = await detailPane().findByRole("region", { name: "自最近的版本以来的修改" });
    await waitFor(() => expect(within(section).getByRole("button", { name: /新卡/ })).toBeInTheDocument());
    expect(asked(calls, "/history/compare", "a1", "current")).toBe(true);
  });

  it("最近那一份读不了（base-missing）：照常说、照常可存，不灰", async () => {
    service(() => null, [manual, auto], {
      current: () => currentOf({ summary: summaryOf({ status: "base-missing", baseId: "a1" }) }),
    });
    open();
    await loaded();
    await waitFor(() =>
      expect(summaryRowOf("current")?.textContent).toBe("上一版本已不存在，无法比较"),
    );
    expect(
      panel().querySelector<HTMLButtonElement>("[data-history-pane='detail'] [data-save-origin='detail']"),
    ).toBeEnabled();
  });
});

describe("详情：此版本相比上一版本的修改", () => {
  const changes = [
    changeOf({ kind: "chapter", id: "c3", name: "青绫纸", number: 3, fields: ["text"], plus: 12, minus: 3 }),
    changeOf({ kind: "concept", id: "k1", name: "巡夜司", fields: ["title", "description"] }),
    changeOf({ kind: "note", id: "o1", name: "", change: "deleted" }),
  ];

  it("选中一份：问 from=<摘要里的 baseId>&to=<这一份>，按类分块、块内一条一行全部摊开", async () => {
    const calls = service(() => null, [manual, auto], {
      compare: (from, to) => comparisonOf(from, to, { changes: from === "m1" && to === "a1" ? changes : [] }),
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));

    const section = await detailPane().findByRole("region", { name: "此版本相比上一版本的修改" });
    await waitFor(() => expect(section.querySelectorAll("[data-change-block]")).toHaveLength(3));
    expect(asked(calls, "/history/compare", "m1", "a1")).toBe(true);
    expect([...section.querySelectorAll("[data-change-block]")].map((block) => block.getAttribute("data-change-block"))).toEqual([
      "chapter",
      "concept",
      "note",
    ]);
    // 一条一行：那一行本身（点了摊开）。~~块里的按钮就是那几行~~——作者 11-15 起每一行后面还跟一颗「此项历史 ›」（去单项看这一样），分开数。
    const lines = [...section.querySelectorAll<HTMLElement>("[data-change-row]")].map((button) =>
      (button.textContent ?? "").replace(/\s+/g, " ").trim(),
    );
    expect(lines).toEqual(["第3章 青绫纸· +12 / −3 字", "修改巡夜司· 名字、描述", "删除新笔记"]);
    expect(within(section).getAllByRole("button", { name: "此项历史 ›" })).toHaveLength(3);
  });

  it("一样都没变：「与上一版本没有差别。」", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    expect(await detailPane().findByText("与上一版本没有差别。")).toBeInTheDocument();
  });

  it("摘要不是 ok：照列表那一行的话说，不去要清单、不报错", async () => {
    const calls = service();
    open();
    await loaded();
    fireEvent.click(row(/改结局之前/));
    expect(await detailPane().findByText("这是最早的版本，没有更早的版本可比较。")).toBeInTheDocument();
    expect(calls.some((call) => call.url.includes("/history/compare") && query(call.url).get("to") === "m1")).toBe(false);
  });

  /**
   * 单子的判据：**夹具要能分辨**。两边都过 4000 字、只多了一个字——后端的 `diff` 只标那一个字；前端自己拿 `diffChars` 算一遍
   * 的话，过 4000² 就整段标删整段标加，屏幕上就是两大截底色。这里断言屏幕上带底色的只有那一个字。
   */
  it("展开一章：画的是回包里的 diff——两边都过 4000 字、只多了一个字，屏幕上只有那一个字带底色", async () => {
    const head = "甲".repeat(4200);
    const tail = "乙".repeat(4200);
    const calls = service(() => null, [manual, auto], {
      compare: (from, to) => comparisonOf(from, to, { changes: from === "m1" ? [changes[0]] : [] }),
      entry: (from, to, kind, id) => ({
        from,
        to,
        kind: kind as HistoryChangeDetail["kind"],
        id,
        name: "青绫纸",
        number: 3,
        change: "changed",
        fields: [
          fieldOf({
            field: "text",
            long: true,
            before: valueOf({ text: `${head}${tail}` }),
            after: valueOf({ text: `${head}字${tail}` }),
            diff: [
              { text: head, kind: "same" },
              { text: "字", kind: "added" },
              { text: tail, kind: "same" },
            ],
            plus: 1,
            minus: 0,
          }),
        ],
      }),
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    fireEvent.click(await detailPane().findByRole("button", { name: /第3章 青绫纸/ }));

    const diff = await waitFor(() => {
      const node = panel().querySelector("[data-entry-diff]");
      if (node === null) throw new Error("对照还没画出来");
      return node;
    });
    expect(markedIn(diff).map((span) => span.textContent)).toEqual(["字"]);
    // 取的是那一条的前后：kind / id / 方向都对。
    expect(
      calls.some(
        (call) =>
          call.url.includes("/history/compare/entry") &&
          query(call.url).get("from") === "m1" &&
          query(call.url).get("to") === "a1" &&
          query(call.url).get("kind") === "chapter" &&
          query(call.url).get("id") === "c3",
      ),
    ).toBe(true);
    // 没变的长段折起来了：屏幕上说清中间有多少字没变，改的那一处两边各留一截。
    expect(diff.textContent).toContain("此处 4,080 字未修改");
    // 「展开全文」摊开之后，带底色的照样只有那一个字。
    fireEvent.click(detailPane().getByRole("button", { name: "展开全文" }));
    const whole = panel().querySelector("[data-entry-diff]") as Element;
    expect(whole.textContent).toBe(`${head}字${tail}`);
    expect(markedIn(whole).map((span) => span.textContent)).toEqual(["字"]);
  });

  /**
   * 作者 10-05：「diff情况下也应该正常显示换行，不要所有的内容都塌缩在一行里」。逐字对照那一段带 pre-wrap、照样分段；加一处、删一处
   * 换行各有一枚「↵」（`markNewlines`）；短格子「改前 → 改后」那一行也带 pre-wrap。
   */
  it("对照里的换行：照样分段，加一处、删一处换行各有记号；短格子那一行也带 pre-wrap", async () => {
    service(() => null, [manual, auto], {
      compare: (from, to) => comparisonOf(from, to, { changes: from === "m1" ? [changes[0]] : [] }),
      entry: (from, to, kind, id) => ({
        from,
        to,
        kind: kind as HistoryChangeDetail["kind"],
        id,
        name: "青绫纸",
        number: 3,
        change: "changed",
        fields: [
          fieldOf({
            field: "text",
            long: true,
            before: valueOf({ text: "甲段。乙段。\n丙段。" }),
            after: valueOf({ text: "甲段。\n乙段。丙段。" }),
            diff: [
              { text: "甲段。", kind: "same" },
              { text: "\n", kind: "added" },
              { text: "乙段。", kind: "same" },
              { text: "\n", kind: "removed" },
              { text: "丙段。", kind: "same" },
            ],
            plus: 1,
            minus: 1,
          }),
          fieldOf({ field: "title", before: valueOf({ text: "青绫\n纸" }), after: valueOf({ text: "青绫纸" }) }),
        ],
      }),
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    fireEvent.click(await detailPane().findByRole("button", { name: /第3章 青绫纸/ }));
    const diff = await waitFor(() => {
      const node = panel().querySelector("[data-entry-diff]");
      if (node === null) throw new Error("对照还没画出来");
      return node;
    });
    expect(diff).toHaveClass("whitespace-pre-wrap");
    expect(diff.querySelectorAll('[data-newline="added"]')).toHaveLength(1);
    expect(diff.querySelectorAll('[data-newline="removed"]')).toHaveLength(1);
    const plain = [...panel().querySelectorAll("[data-field-view] p")].find((node) => !node.hasAttribute("data-entry-diff"));
    expect(plain, "短格子那一行不在").toBeDefined();
    expect(plain).toHaveClass("whitespace-pre-wrap");
    expect(plain?.textContent).toContain("\n");
  });

  it("短格子写「改前 → 改后」：位置写成名字、顺序写成「第 N 个」", async () => {
    service(() => null, [manual, auto], {
      compare: (from, to) =>
        comparisonOf(from, to, {
          changes: from === "m1" ? [changeOf({ kind: "chapter", id: "c4", name: "夜渡", number: 1, fields: ["location", "order"], plus: 0, minus: 0 })] : [],
        }),
      entry: (from, to, kind, id) => ({
        from,
        to,
        kind: kind as HistoryChangeDetail["kind"],
        id,
        name: "夜渡",
        number: 1,
        change: "changed",
        fields: [
          fieldOf({ field: "location", before: valueOf({ ref: "v1", text: "卷一" }), after: valueOf({ ref: "v2", text: "卷二" }) }),
          fieldOf({ field: "order", before: valueOf({ number: 3 }), after: valueOf({ number: 1 }) }),
        ],
      }),
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    fireEvent.click(await detailPane().findByRole("button", { name: /第1章 夜渡/ }));
    await waitFor(() => expect(panel().querySelectorAll("[data-field-view]")).toHaveLength(2));
    const views = [...panel().querySelectorAll("[data-field-view]")].map((node) =>
      (node.textContent ?? "").replace(/\s+/g, ""),
    );
    expect(views).toEqual(["位置卷一→卷二", "顺序第3个→第1个"]);
  });
});

describe("和当前比", () => {
  const restoreChanges = [
    changeOf({ kind: "chapter", id: "c3", name: "青绫纸", number: 3, fields: ["text"], plus: 3, minus: 12 }),
    changeOf({ kind: "concept", id: "k9", name: "旧卡", change: "added" }),
    changeOf({ kind: "note", id: "o1", name: "现在才有的笔记", change: "deleted" }),
  ];

  /**
   * `from=current → to=这一份`：清单里 `added` 是这一份有、现在没有的——还原之后它会回来。方向反了（问成
   * `from=这一份&to=current`）这一条红：请求那一句、用词那一句都红。
   */
  it("打开之后问 from=current&to=<这一份>，那一节读成「还原到此版本后的变化」，用词是还原的说法", async () => {
    const calls = service(() => null, [manual, auto], {
      compare: (from, to) => comparisonOf(from, to, { changes: from === "current" && to === "a1" ? restoreChanges : [] }),
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    const toggle = detailPane().getByRole("button", { name: "和当前比" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    const section = await detailPane().findByRole("region", { name: "还原到此版本后的变化" });
    await waitFor(() => expect(section.querySelectorAll("[data-change-block]")).toHaveLength(3));
    expect(asked(calls, "/history/compare", "current", "a1")).toBe(true);
    // 只数那几行（每行后面那颗「此项历史 ›」另算，同上一条）。
    const lines = [...section.querySelectorAll<HTMLElement>("[data-change-row]")].map((button) =>
      (button.textContent ?? "").replace(/\s+/g, " ").trim(),
    );
    expect(lines).toEqual([
      "还原后修改第3章 青绫纸· +3 / −12 字",
      "还原后新增旧卡",
      "还原后删除现在才有的笔记",
    ]);
    // 「和当前比」不用「这一份相比上一份」那一套动词（单 copy-pass B 段起那一套是「新增 / 修改 / 删除」，还原这一套带「还原后」打头）。
    expect(lines.filter((line) => /^(新增|修改|删除)/.test(line))).toEqual([]);
  });

  it("和现在一模一样：说还原到此版本什么都不会变", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    fireEvent.click(detailPane().getByRole("button", { name: "和当前比" }));
    expect(await detailPane().findByText("与当前内容相同，还原到此版本不会有任何变化。")).toBeInTheDocument();
  });
});

describe("改名 / 删除（只有手动的）", () => {
  const three = [
    version({ id: "n3", source: "manual", label: "第三份", createdAt: at(9, 29, 12, 0) }),
    version({ id: "n2", source: "manual", label: "第二份", createdAt: at(9, 29, 11, 0) }),
    version({ id: "n1", source: "manual", label: "第一份", createdAt: at(9, 29, 10, 0) }),
  ];

  it("手动的：点名字就地改名，回车 → PATCH 带新名字（去掉首尾空白），列表跟着变", async () => {
    const calls = service(() => null, three);
    open();
    await screen.findByRole("option", { name: /第二份/ });
    fireEvent.click(row(/第二份/));
    fireEvent.click(detailPane().getByRole("button", { name: "重命名：第二份" }));
    const input = detailPane().getByRole("textbox", { name: "版本的新名称" }) as HTMLInputElement;
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "  定稿前  " } });
    fireEvent.submit(input.form as HTMLFormElement);

    await waitFor(() => expect(row(/定稿前/)).toBeInTheDocument());
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.url).toMatch(/\/history\/n2$/);
    expect(patch?.body).toEqual({ label: "定稿前" });
    expect(detailPane().queryByRole("textbox", { name: "版本的新名称" })).not.toBeInTheDocument();
  });

  it("改名框 Esc 取消、一个请求都不发（面板不关）；清空了回车也不存", async () => {
    const calls = service(() => null, three);
    open();
    await screen.findByRole("option", { name: /第二份/ });
    fireEvent.click(row(/第二份/));
    fireEvent.click(detailPane().getByRole("button", { name: "重命名：第二份" }));
    const input = detailPane().getByRole("textbox", { name: "版本的新名称" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "不要了" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(detailPane().queryByRole("textbox", { name: "版本的新名称" })).not.toBeInTheDocument();
    expect(listPane()).not.toBeNull(); // ~~面板不关~~：历史是一页，没有「关」

    fireEvent.click(detailPane().getByRole("button", { name: "重命名：第二份" }));
    const again = detailPane().getByRole("textbox", { name: "版本的新名称" }) as HTMLInputElement;
    fireEvent.change(again, { target: { value: "   " } });
    fireEvent.submit(again.form as HTMLFormElement);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.some((call) => call.method === "PATCH")).toBe(false);
    expect(row(/第二份/)).toBeInTheDocument();
  });

  it("自动的：名字不能点、底部没有「删除此版本」", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    expect(detailPane().queryByRole("button", { name: /^重命名：/ })).not.toBeInTheDocument();
    expect(detailPane().queryByRole("button", { name: "删除此版本" })).not.toBeInTheDocument();
    // 手动的那一份两样都有——上面那两句「没有」确实是分得出来的。
    fireEvent.click(row(/改结局之前/));
    expect(detailPane().getByRole("button", { name: "重命名：改结局之前" })).toBeInTheDocument();
    expect(detailPane().getByRole("button", { name: "删除此版本" })).toBeInTheDocument();
  });

  it("删除此版本：页面上的确认框、焦点默认在「取消」→ DELETE → 列表刷新、选中挪到它下面那一份", async () => {
    const calls = service(() => null, three);
    open();
    await screen.findByRole("option", { name: /第二份/ });
    fireEvent.click(row(/第二份/));
    fireEvent.click(detailPane().getByRole("button", { name: "删除此版本" }));

    const confirm = await screen.findByRole("dialog", { name: "删除确认" });
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "取消" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));

    await waitFor(() => expect(within(panel()).queryByRole("option", { name: /第二份/ })).not.toBeInTheDocument());
    expect(calls.filter((call) => call.method === "DELETE").map((call) => call.url)).toEqual([
      expect.stringMatching(/\/history\/n2$/),
    ]);
    expect(row(/第一份/)).toHaveAttribute("aria-selected", "true");
    expect(within(panel()).getByRole("status")).toHaveTextContent("已删除版本「第二份」");
  });

  it("删最底下那一份：选中挪到它上面那一份；确认框点「取消」一个请求都不发", async () => {
    const calls = service(() => null, three);
    open();
    await screen.findByRole("option", { name: /第一份/ });
    fireEvent.click(row(/第一份/));
    fireEvent.click(detailPane().getByRole("button", { name: "删除此版本" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "删除确认" })).getByRole("button", { name: "取消" }));
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    fireEvent.click(detailPane().getByRole("button", { name: "删除此版本" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "删除确认" })).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(row(/第二份/)).toHaveAttribute("aria-selected", "true"));
  });
});

// ---------------------------------------------------------------------------
// 本章（原「本章历史」那具抽屉的本事，H2b 并进来了）
// ---------------------------------------------------------------------------

/**
 * **这一组是 `ChapterHistoryPanel.test.tsx` 那十二条改写过来的**（作者 2026-09-30：「删除正文区右上角的本章历史，只保留
 * 「历史版本」按钮」——抽屉和它的组件拆了，旧测试改判据、不删）。每一条注明从前是哪一条；它守的本事（只看这一章、前后
 * 对照、只恢复当前章）在新面板里各有一条。
 */
/*
  ~~本章（原「本章历史」）：全书筛选里「本章 · 章名」那一档 + 详情底部「只拿回这一章」~~——作者 11-15 批的单子（order-history-settings-pages）：「本章」那一档拿掉
  （「全部和本章有什么区别」），看一章去单项里点那一章；「只拿回这一章」并进单项 · 章那一格的「只恢复当前项」，屏幕上只剩那一颗，本事一样不少（原来那几条
  逐条搬到下面，各自在单项那一格上守）。拿掉的几条：遮罩那三条（点遮罩关、点里面不关、遮罩盖整屏——历史是一页，没有遮罩）；「本章那一档只剩改过这一章的
  那几份 / 一份都没有是两句话」（单项那一半只列有变化的那几份，守在 `itemHistoryFilter.test.tsx` 和下面第二条）；「底部那颗跟点开的那一章」两条（全书
  详情里没有那一颗了，下面「全书详情里没有……」一条守反过来那一面）；「本章那一档的行和全部里是同一句」（换成单项那一格和全书那一行是同一句）。
*/
describe("单项 · 章（原「本章」那一档 + 底部「只拿回这一章」）", () => {
  /** 单项那一半里某一份那一格。 */
  const card = (versionId: string) => {
    const node = panel().querySelector<HTMLElement>(`[data-item-card="${versionId}"]`);
    if (node === null) throw new Error(`单项里没有 ${versionId} 那一格`);
    return within(node);
  };
  const chapterItem = { kind: "chapter" as const, id: "c3" };
  /** 「应用变更前」（a1）那一格上的「只恢复当前项」（章还在书里：原来「只拿回这一章」那一条）。 */
  const restoreOnA1 = async () => {
    await waitFor(() => card("a1"));
    return card("a1").findByRole("button", { name: "只恢复当前项" });
  };

  it("全书的筛选只剩三档：全部 / 手动保存 / 删除，都不收缩、不省略；没有「本章」那一档", async () => {
    service();
    open();
    await loaded();
    const group = within(panel()).getByRole("group", { name: "筛选" });
    const tabs = within(group).getAllByRole("button");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["全部", "手动保存", "删除"]);
    for (const tab of tabs) {
      const classes = tab.className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(["shrink-0", "whitespace-nowrap"]));
      expect(classes).not.toContain("truncate");
    }
    expect(within(panel()).queryByRole("button", { name: /^本章/ })).not.toBeInTheDocument();
  });

  it("单项 · 章：只列这一章有变化的那几份（「应用变更前」改过、最早那一份「改结局之前」）；最新那一格缺省展开，问的是它和整串里紧挨着的上一份（compare/entry）", async () => {
    const calls = service(() => null, [manual, auto], {
      entry: (from, to, kind, id) => ({
        from,
        to,
        kind: kind as HistoryChangeDetail["kind"],
        id,
        name: "青绫纸",
        number: 3,
        change: "changed",
        fields: [fieldOf({ field: "text", long: true, diff: [{ text: "吹", kind: "removed" }, { text: "翻了", kind: "added" }], plus: 2, minus: 1 })],
      }),
    });
    open({ item: chapterItem });
    await waitFor(() => card("a1"));
    expect([...panel().querySelectorAll("[data-item-card]")].map((node) => node.getAttribute("data-item-card"))).toEqual(["a1", "m1"]);
    expect(within(panel()).getByText("只列这一章有变化的版本 · 共 2 个")).toBeInTheDocument();
    expect(card("m1").getByText("最早的版本")).toBeInTheDocument();
    expect(card("a1").getByRole("button", { name: /应用变更前/ })).toHaveAttribute("aria-expanded", "true");
    expect(card("m1").getByRole("button", { name: /改结局之前/ })).toHaveAttribute("aria-expanded", "false");
    const diff = await waitFor(() => {
      const node = panel().querySelector("[data-item-card='a1'] [data-entry-diff]");
      if (node === null) throw new Error("对照还没画出来");
      return node;
    });
    expect(markedIn(diff).map((span) => [span.textContent, span.className.includes("line-through")])).toEqual([
      ["吹", true],
      ["翻了", false],
    ]);
    expect(asked(calls, "/history/compare/entry", "m1", "a1")).toBe(true);
    // 最早那一份没有上一份：点开也不去要对照。
    fireEvent.click(card("m1").getByRole("button", { name: /改结局之前/ }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((call) => call.url.includes("/history/compare/entry")).every((call) => query(call.url).get("to") !== "m1")).toBe(true);
  });

  it("那一份读不出来：那一格说为什么，不给「只恢复当前项」", async () => {
    service(() => null, [manual, auto], {
      chapter: (chapterId, versionId) => ({
        versionId,
        createdAt: at(9, 29, 10, 30),
        label: "",
        source: "before-apply",
        presence: "absent",
        title: null,
        length: null,
        readable: false,
        text: null,
      }),
    });
    open({ item: chapterItem });
    await waitFor(() => card("a1"));
    const note = await waitFor(() => {
      const node = panel().querySelector("[data-item-card='a1'] [data-take-back-note]");
      if (node === null) throw new Error("那一句还没出来");
      return node;
    });
    expect(note.textContent).toBe("此版本无法读取，无法恢复当前章。作品未改动。");
    expect(card("a1").queryByRole("button", { name: "只恢复当前项" })).not.toBeInTheDocument();
  });

  it("那一份里没有这一章：按钮不出，说一句为什么；这一章现在不在书里了：按钮照出，走「只恢复当前项」那个框（放回原来的位置）", async () => {
    service(() => null, [manual, auto], {
      chapter: (chapterId, versionId) => ({
        versionId,
        createdAt: at(9, 29, 10, 30),
        label: "",
        source: "before-apply",
        presence: "absent",
        title: null,
        length: null,
        readable: true,
        text: null,
      }),
    });
    open({ item: chapterItem });
    await waitFor(() => card("a1"));
    await waitFor(() =>
      expect(panel().querySelector("[data-item-card='a1'] [data-take-back-note]")?.textContent).toBe("此版本中还没有这一章，没有可恢复的正文。"),
    );
    expect(card("a1").queryByRole("button", { name: "只恢复当前项" })).not.toBeInTheDocument();
    cleanup();
    clearItemHistoryRequest();

    service(() => null, [manual, auto], {
      chapter: () => ({ versionId: "a1", createdAt: at(9, 29, 10, 30), label: "", source: "before-apply", presence: "present", title: "青绫纸", length: 6, readable: true, text: "那时的正文。" }),
    });
    open({ item: chapterItem, chapterText: () => null });
    await waitFor(() => card("a1"));
    await waitFor(() => expect(panel().querySelector("[data-item-card='a1'] [data-put-back-chapter]")).not.toBeNull());
    expect(panel().querySelector("[data-item-card='a1'] [data-put-back-chapter]")?.textContent).toBe("只恢复当前项");
  });

  it("只恢复当前项（章）：确认（焦点默认在「取消」）之后只发一条 POST /history/a1/chapters/c3/take-back；列表多出那一份「还原前」、回执点名它；别的章一个请求都不发", async () => {
    const onChapterRestored = vi.fn();
    const calls = service();
    open({ item: chapterItem, onChapterRestored });
    fireEvent.click(await restoreOnA1());

    const confirm = await screen.findByRole("dialog", { name: "恢复当前章确认" });
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "取消" }));
    // 确认框里说清现在的多少字会被整段覆盖（屏幕上这一份，草稿优先），也说清拿回之前会先存一份。
    expect(confirm.textContent).toContain("当前章的 14 字将被整章覆盖，替换为该版本的 6 字。");
    expect(confirm.textContent).toContain("恢复前会先将当前内容保存为版本「还原前」，之后可以再还原回来。");
    fireEvent.click(within(confirm).getByRole("button", { name: "只恢复当前章" }));

    await waitFor(() => expect(onChapterRestored).toHaveBeenCalledTimes(1));
    const writes = calls.filter((call) => call.method !== "GET");
    expect(writes.map((call) => [call.method, new URL(call.url, "http://test").pathname])).toEqual([
      ["POST", "/api/history/a1/chapters/c3/take-back"],
    ]);
    expect(writes[0].body ?? null).toBeNull();

    // 回执点名列表里那一份「还原前」：换到全书看，它在「当前」下面第一行，筛选在「全部」。
    fireEvent.click(screen.getByRole("tab", { name: "全书" }));
    await waitFor(() => expect(rowIds()[1]).toBe("new-2"));
    expect(filter("全部")).toHaveAttribute("aria-pressed", "true");
    const fresh = panel().querySelector<HTMLElement>("[role='option'][data-version-id='new-2']");
    expect(fresh?.querySelector("[data-row-title]")?.textContent).toBe("还原前");
    const clock = fresh?.querySelector("[data-row-clock]")?.textContent ?? "";
    expect(clock).toMatch(/^\d{2}:\d{2}$/);
    const message = `已从「应用变更前」恢复当前章。恢复前的内容已保存为版本「还原前 · ${clock}」。`;
    expect(within(panel()).getByRole("status")).toHaveTextContent(message);
    expect(onChapterRestored).toHaveBeenCalledWith(message);
  });

  it("那一趟回 5xx（存「还原前」失败之类）：说原因、说这一章一个字都没动，不通知外面去换本地状态；只发过那一条", async () => {
    const onChapterRestored = vi.fn();
    const calls = service((call) =>
      call.method === "POST" && new URL(call.url, "http://test").pathname.endsWith("/take-back")
        ? json(500, { error: "invalid_package", detail: "history index unwritable" })
        : null,
    );
    open({ item: chapterItem, onChapterRestored });
    fireEvent.click(await restoreOnA1());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "恢复当前章确认" })).getByRole("button", { name: "只恢复当前章" }));

    const status = await within(panel()).findByRole("status");
    expect(status.textContent).toMatch(/^恢复失败：.+。当前章未改动。$/);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((call) => call.method !== "GET").map((call) => new URL(call.url, "http://test").pathname)).toEqual([
      "/api/history/a1/chapters/c3/take-back",
    ]);
    expect(onChapterRestored).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "恢复当前章确认" })).not.toBeInTheDocument();
  });

  it("那一趟回 404（那一份、那一份里的这一章、现在的这一章不在了）：说不在了、一个字都没动，列表重读，不通知外面去换本地状态", async () => {
    const onChapterRestored = vi.fn();
    const calls = service((call) =>
      call.method === "POST" && new URL(call.url, "http://test").pathname.endsWith("/take-back")
        ? json(404, { error: "not_found", detail: "this chapter is not in that history version" })
        : null,
    );
    open({ item: chapterItem, onChapterRestored });
    fireEvent.click(await restoreOnA1());
    const listReads = () => calls.filter((call) => call.method === "GET" && new URL(call.url, "http://test").pathname === "/api/history").length;
    const readsBefore = listReads();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "恢复当前章确认" })).getByRole("button", { name: "只恢复当前章" }));

    expect(await within(panel()).findByRole("status")).toHaveTextContent("恢复失败：该版本或这一章已不存在。当前章未改动。");
    await waitFor(() => expect(listReads()).toBeGreaterThan(readsBefore));
    expect(onChapterRestored).not.toHaveBeenCalled();
  });

  it("拿回以后有节拍没落位（`unplacedBeatIds`）：回执后面接一句，说有几个节拍那时还没有它圈的字", async () => {
    const onChapterRestored = vi.fn();
    service((call) =>
      call.method === "POST" && new URL(call.url, "http://test").pathname.endsWith("/take-back")
        ? json(200, { revision: 7, beforeRestoreId: "before-x", unplacedBeatIds: ["b8", "b9"] })
        : null,
    );
    open({ item: chapterItem, onChapterRestored });
    fireEvent.click(await restoreOnA1());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "恢复当前章确认" })).getByRole("button", { name: "只恢复当前章" }));

    await waitFor(() => expect(onChapterRestored).toHaveBeenCalledTimes(1));
    const message = "已从「应用变更前」恢复当前章。恢复前的内容已保存为版本，可以再还原回来。有 2 个节拍在该版本中没有对应的正文，未定位。";
    expect(within(panel()).getByRole("status")).toHaveTextContent(message);
    expect(onChapterRestored).toHaveBeenCalledWith(message);
  });

  it("那一趟回 200 却读不懂回包：不说「一个字都没动」（可能已经拿回了），照样通知外面整份重读", async () => {
    const onChapterRestored = vi.fn();
    service((call) =>
      call.method === "POST" && new URL(call.url, "http://test").pathname.endsWith("/take-back") ? json(200, { revision: 7 }) : null,
    );
    open({ item: chapterItem, onChapterRestored });
    fireEvent.click(await restoreOnA1());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "恢复当前章确认" })).getByRole("button", { name: "只恢复当前章" }));

    await waitFor(() => expect(onChapterRestored).toHaveBeenCalledTimes(1));
    const status = within(panel()).getByRole("status");
    expect(status.textContent).toMatch(/^无法确认是否已恢复（.+）；已按作品当前内容重新载入。$/);
    expect(status.textContent).not.toContain("未改动");
  });

  /** 拿回那几条要的会话格子：冲写入链那三样（同整本还原那一道 `settleBeforeLeaving`）、节拍名字从 `bookWork` 取。 */
  function fakeSession(
    over: {
      settle?: () => Promise<boolean> | null;
      retryWrite?: (() => void) | null;
      saveStatus?: string;
      beats?: { id: string; title: string }[];
    } = {},
  ) {
    const session = {
      flushAllWrites: vi.fn(),
      settleWrites: vi.fn(over.settle ?? (() => null)),
      retryWrite: over.retryWrite ?? null,
      saveStatus: over.saveStatus ?? "saved",
      bookWork: { chapters: [{ id: "c3", beats: over.beats ?? [] }] },
    };
    sessionStub.current = session;
    return session;
  }

  const takeBacksIn = (calls: Call[]) => calls.filter((call) => call.method === "POST" && call.url.includes("/take-back"));

  async function confirmTakeBack() {
    fireEvent.click(await restoreOnA1());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "恢复当前章确认" })).getByRole("button", { name: "只恢复当前章" }));
  }

  it("发之前先冲写入链：先 flushAllWrites，settleWrites 落定之前拿回那一条不发；落定了才发", async () => {
    let settle: (ok: boolean) => void = () => undefined;
    const session = fakeSession({ settle: () => new Promise<boolean>((resolve) => (settle = resolve)) });
    const calls = service();
    open({ item: chapterItem });
    await confirmTakeBack();

    await waitFor(() => expect(session.settleWrites).toHaveBeenCalledTimes(1));
    expect(session.flushAllWrites).toHaveBeenCalledTimes(1);
    expect(session.flushAllWrites.mock.invocationCallOrder[0]).toBeLessThan(session.settleWrites.mock.invocationCallOrder[0]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(takeBacksIn(calls)).toHaveLength(0);
    settle(true);
    await waitFor(() => expect(takeBacksIn(calls)).toHaveLength(1));
  });

  it("冲不掉（有一笔存失败挂着、能重试）：拦住，说「无法恢复：…」（同 B8 拦导入 / 还原那一句的判断），拿回那一条不发", async () => {
    fakeSession({ settle: async () => false, retryWrite: () => undefined, saveStatus: "error" });
    const calls = service();
    open({ item: chapterItem });
    await confirmTakeBack();

    expect(
      await within(panel()).findByText("无法恢复：有改动未保存。请先保存再恢复，否则未保存的改动会被覆盖，版本「还原前」中也不会有这些改动。"),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(takeBacksIn(calls)).toHaveLength(0);
    expect(screen.queryByRole("dialog", { name: "恢复当前章确认" })).not.toBeInTheDocument();
  });

  it("有节拍没落位、会话里叫得出它的名字：回执里点名", async () => {
    fakeSession({ beats: [{ id: "b9", title: "雨夜" }] });
    service((call) =>
      call.method === "POST" && new URL(call.url, "http://test").pathname.endsWith("/take-back")
        ? json(200, { revision: 7, beforeRestoreId: "before-x", unplacedBeatIds: ["b9"] })
        : null,
    );
    open({ item: chapterItem });
    await confirmTakeBack();
    expect(await within(panel()).findByRole("status")).toHaveTextContent("节拍「雨夜」在该版本中没有对应的正文，未定位。");
  });

  it("不确认就一个字都不动，一个请求都不发（不存、不写）", async () => {
    const onChapterRestored = vi.fn();
    const calls = service();
    open({ item: chapterItem, onChapterRestored });
    fireEvent.click(await restoreOnA1());
    fireEvent.click(within(await screen.findByRole("dialog", { name: "恢复当前章确认" })).getByRole("button", { name: "取消" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(onChapterRestored).not.toHaveBeenCalled();
  });

  it("全书详情里没有「只恢复当前章」那一颗（并进单项）；每条改动后面「此项历史 ›」不点开也在，点了切到单项、选中那一样", async () => {
    service(() => null, [manual, auto], {
      compare: (from, to) =>
        comparisonOf(from, to, {
          changes: from === "m1" ? [changeOf({ kind: "chapter", id: "c7", name: "夜渡", number: 7, fields: ["text"], plus: 1, minus: 0 })] : [],
        }),
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    await detailPane().findByRole("button", { name: /第7章 夜渡/ });
    expect(detailPane().queryByRole("button", { name: "只恢复当前章" })).not.toBeInTheDocument();
    const link = panel().querySelector<HTMLElement>("[data-item-history='chapter:c7']");
    expect(link?.textContent).toBe("此项历史 ›");
    fireEvent.click(link as HTMLElement);
    expect(screen.getByRole("tab", { name: "单项" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(panel().querySelector("[data-item-timeline='chapter:c7']")).not.toBeNull());
  });

  it("单项那一格的名字和全书那一行是同一句：翻译过的 source，不是后端存下来的 label", async () => {
    service(() => null, [version({ id: "v1", source: "session", label: "会话开始前", createdAt: at(9, 29, 9, 0) })], {
      item: (kind, id) => ({
        ...itemOf(kind, id),
        versions: [{ versionId: "v1", createdAt: at(9, 29, 9, 0), label: "会话开始前", source: "session", readable: true, presence: "present", name: "青绫纸", change: null, fields: [], plus: null, minus: null }],
      }),
    });
    open();
    const titleOf = () => panel().querySelector("[role='option'][data-version-id='v1'] [data-row-title]")?.textContent ?? "";
    await waitFor(() => expect(titleOf()).not.toBe(""));
    expect(titleOf()).toBe("当天第一次改动前");
    cleanup();
    clearItemHistoryRequest();
    open({ item: chapterItem });
    await waitFor(() => card("v1"));
    expect(card("v1").getByRole("button", { name: /当天第一次改动前/ })).toBeInTheDocument();
  });
});

/**
 * 防混第 4 条在**组件层**的那一半。
 *
 * `versions.test.ts` 那条只对 `versions.ts` 的导出求值，`HistoryPanel.tsx` 自己那些字面量一条都不在它的集合里——把
 * 「正在读历史版本…」改成「正在读版本…」，那边照样全绿。这一条把面板真正画出来的字（含 `aria-label` 和 `title`）一屏一屏
 * 扫一遍，堵上那一半。2026-09-30 面板重做之后扩到新画的每一屏：两栏 / 单栏、「当前」的详情、一份的详情、起名框、存好 /
 * 还原之后那两句、筛选「手动保存」那一档。
 */
describe("防混第 4 条 · 组件层文案", () => {
  /** 面板此刻画出来的全部人话：正文 + 每一个 aria-label + 每一个 title。 */
  const wordsOnScreen = (): string => {
    const attributes = [...document.body.querySelectorAll("[aria-label], [title]")]
      .flatMap((node) => [node.getAttribute("aria-label") ?? "", node.getAttribute("title") ?? ""])
      .join(" ");
    return `${document.body.textContent ?? ""} ${attributes}`;
  };

  /*
    ~~不出现单独的「版本」二字~~——作者 11-12 采纳文案统一叫法（单 copy-pass B 段）：存下来的一份就叫「版本」。反过来守：「一份 / 存档」那几种老叫法
    哪一屏都不再出现（同 `versions.test.ts` 第 4 条那一半）。
  */
  const oldWordIn = (text: string): boolean => /一份|存档/.test(text);

  it("面板每一屏都不再出现「一份 / 存档」那几种老叫法（作者 11-12 改：存下来的一份叫「版本」）", async () => {
    const seen: Record<string, string> = {};

    // 〇 · 还在读（几条灰条）；一 · 一份都没有；二 · 一份都没有、按着「手动保存」。
    const release = holdList();
    open();
    seen.loading = wordsOnScreen();
    release(json(200, []));
    await within(panel()).findByText("还没有保存任何版本。");
    seen.empty = wordsOnScreen();
    fireEvent.click(filter("手动保存"));
    seen.emptyManual = wordsOnScreen();
    cleanup();

    // 三 · 两栏：列表 +「当前」的详情；四 · 起名框开着；五 · 已保存。
    service();
    open();
    await loaded();
    seen.split = wordsOnScreen();
    fireEvent.click(headerSave());
    seen.naming = wordsOnScreen();
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);
    await within(panel()).findByText("已保存。");
    seen.saved = wordsOnScreen();

    // 六 · 一份的详情；七 · 确认框（可还原）；八 · 还原之后那句话。
    fireEvent.click(row(/改结局之前/));
    seen.detail = wordsOnScreen();
    fireEvent.click(detailPane().getByRole("button", { name: "还原到此版本" }));
    await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => expect(screen.getByRole("button", { name: "还原" })).toBeEnabled());
    seen.confirm = wordsOnScreen();
    fireEvent.click(screen.getByRole("button", { name: "还原" }));
    await within(panel()).findByText(/还原前的内容已保存为版本/);
    seen.restored = wordsOnScreen();
    cleanup();

    // 九 · 确认框（快照损坏）。
    service((call) =>
      call.url.includes("/restore-impact")
        ? json(200, { packageTitle: "巡夜司", createdAt: at(9, 29, 9, 30), integrityOk: false })
        : null,
    );
    open();
    await loaded();
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到此版本" }));
    await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => expect(screen.getByRole("button", { name: "还原" })).toBeDisabled());
    seen.damaged = wordsOnScreen();
    cleanup();

    // ~~十 · 单栏的列表；十一 · 单栏的详情~~（历史是一页，没有单栏）→ 十 · 单项那一半（第 3 章的时间线）；十一 · 单项那一格点开。
    service();
    open({ item: { kind: "chapter", id: "c3" } });
    await waitFor(() => expect(panel().querySelector("[data-item-card='m1']")).not.toBeNull());
    seen.itemTimeline = wordsOnScreen();
    fireEvent.click(within(panel().querySelector<HTMLElement>("[data-item-card='m1']") as HTMLElement).getByRole("button", { name: /改结局之前/ }));
    seen.itemExpanded = wordsOnScreen();
    cleanup();
    clearItemHistoryRequest();

    // 十二 · 历史面不可用。
    service((call) =>
      call.method === "GET" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "history index unreadable" })
        : null,
    );
    open();
    await screen.findByText(/读取历史版本失败/);
    seen.unavailable = wordsOnScreen();
    cleanup();

    /*
      H2b 新画的那几屏：十三 · 列表带摘要 +「当前」的详情（自最近的版本以来的修改）；十四 · 一份的详情按类分块、点开一章的逐字
      对照和一格「改前 → 改后」；十五 · 和当前比；十六 · 改名框；十七 · 删除确认；十八 · 「本章」那一档 + 拿回这一章的确认。
    */
    const richChanges = [
      changeOf({ kind: "chapter", id: "c3", name: "青绫纸", number: 3, fields: ["text", "location"], plus: 12, minus: 3 }),
      changeOf({ kind: "concept", id: "k1", name: "巡夜司", fields: ["title", "snapshots"] }),
      changeOf({ kind: "note", id: "o1", name: "", change: "added" }),
    ];
    service(() => null, [manual, auto], {
      compare: (from, to) => comparisonOf(from, to, { changes: richChanges }),
      entry: (from, to, kind, id) => ({
        from,
        to,
        kind: kind as HistoryChangeDetail["kind"],
        id,
        name: "青绫纸",
        number: 3,
        change: "changed",
        fields: [
          fieldOf({ field: "text", long: true, diff: [{ text: "海风", kind: "same" }, { text: "吹", kind: "removed" }, { text: "翻了", kind: "added" }], plus: 2, minus: 1 }),
          fieldOf({ field: "location", before: valueOf({ ref: "v1", text: "卷一" }), after: valueOf({ ref: "v2", text: "卷二" }) }),
        ],
      }),
    });
    open();
    await loaded();
    await detailPane().findByRole("region", { name: "自最近的版本以来的修改" });
    await waitFor(() => expect(detailPane().getAllByRole("button", { name: /第3章 青绫纸/ }).length).toBeGreaterThan(0));
    seen.currentChanges = wordsOnScreen();

    fireEvent.click(row(/应用变更前/));
    fireEvent.click(await detailPane().findByRole("button", { name: /第3章 青绫纸/ }));
    await waitFor(() => expect(panel().querySelectorAll("[data-field-view]")).toHaveLength(2));
    seen.expanded = wordsOnScreen();

    fireEvent.click(detailPane().getByRole("button", { name: "和当前比" }));
    await detailPane().findByRole("region", { name: "还原到此版本后的变化" });
    await waitFor(() => expect(detailPane().getAllByRole("button", { name: /还原后修改/ }).length).toBeGreaterThan(0));
    seen.compare = wordsOnScreen();

    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "重命名：改结局之前" }));
    seen.renaming = wordsOnScreen();
    fireEvent.keyDown(detailPane().getByRole("textbox", { name: "版本的新名称" }), { key: "Escape" });

    fireEvent.click(detailPane().getByRole("button", { name: "删除此版本" }));
    await screen.findByRole("dialog", { name: "删除确认" });
    seen.deleting = wordsOnScreen();
    fireEvent.click(within(screen.getByRole("dialog", { name: "删除确认" })).getByRole("button", { name: "取消" }));

    // ~~「本章」那一档 + 底部「只恢复当前章」~~ → 单项 · 章那一格的「只恢复当前项」（作者 11-15）。
    fireEvent.click(screen.getByRole("tab", { name: "单项" }));
    cleanup();
    open({ item: { kind: "chapter", id: "c3" } });
    await waitFor(() => expect(panel().querySelector("[data-item-card='a1']")).not.toBeNull());
    fireEvent.click(await within(panel().querySelector<HTMLElement>("[data-item-card='a1']") as HTMLElement).findByRole("button", { name: "只恢复当前项" }));
    await screen.findByRole("dialog", { name: "恢复当前章确认" });
    seen.takeBack = wordsOnScreen();

    // 断言是对集合求值的：先把集合钉成非空、而且每一屏确实是它该是的那一屏。
    expect(Object.keys(seen)).toHaveLength(19);
    expect(seen.currentChanges).toContain("自最近的版本以来的修改");
    expect(seen.currentChanges).toContain("设定卡 1");
    expect(seen.expanded).toContain("卷一");
    expect(seen.expanded).toContain("+2 / −1 字");
    expect(seen.compare).toContain("还原到此版本后的变化");
    expect(seen.renaming).toContain("版本的新名称");
    expect(seen.deleting).toContain("删除后无法恢复");
    expect(seen.takeBack).toContain("将被整章覆盖");
    expect(seen.takeBack).toContain("只恢复当前项");
    expect(seen.loading).toContain("正在读");
    expect(seen.empty).toContain("还没有保存任何版本");
    expect(seen.emptyManual).toContain("还没有手动保存的版本");
    expect(seen.split).toContain("未保存");
    expect(seen.split).toContain("自动保存的版本：7 天内全部保留");
    expect(seen.naming).toContain("版本名称");
    expect(seen.saved).toContain("已保存。");
    expect(seen.detail).toContain("还原到此版本");
    expect(seen.confirm).toContain("之后可以再还原回来");
    expect(seen.restored).toContain("还原前的内容已保存为版本");
    expect(seen.damaged).toContain("损坏");
    expect(seen.itemTimeline).toContain("只列这一章有变化的版本");
    expect(seen.itemExpanded).toContain("最早的版本");
    expect(seen.unavailable).toContain("不影响继续写作和保存");
    // 每一屏都确实被扫到了，而且这个扫描看得见「历史」二字——页头就是它（~~面板标题「历史版本」~~：历史是一页，页头叫「历史」）。没有这一句，下面那条
    // 过滤器在扫到空串时也会说「合规」。
    expect(Object.values(seen).every((text) => text.includes("历史"))).toBe(true);

    expect(Object.entries(seen).filter(([, text]) => oldWordIn(text))).toEqual([]);
  });
});

describe("每一处改动右上角一颗「复制」（作者 10-28：「历史版本的卡片点击复制时，行为也要正常」；单子 order-fe-copy-everywhere 第 6 条）", () => {
  /**
   * 复制的是那一版改完以后的样子（`to` 那一侧）：长文字格把删掉的那几截拿掉、剩下的接起来；短格子是箭头右边那个；那一侧是空的（整条删掉的）给另一侧。
   * 点它不收起那一条。
   */
  it("长文字格复制改完以后那一份、短格子复制箭头右边那个；删掉的那一条复制删掉的是什么", async () => {
    service(() => null, [manual, auto], {
      compare: (from, to) =>
        comparisonOf(from, to, {
          changes:
            from === "m1"
              ? [
                  changeOf({ kind: "chapter", id: "c3", name: "青绫纸", number: 3, fields: ["text", "title"], plus: 3, minus: 2 }),
                  changeOf({ kind: "note", id: "o1", name: "没了的笔记", change: "deleted" }),
                ]
              : [],
        }),
      entry: (from, to, kind, id) =>
        kind === "chapter"
          ? {
              from,
              to,
              kind: kind as HistoryChangeDetail["kind"],
              id,
              name: "青绫纸",
              number: 3,
              change: "changed",
              fields: [
                fieldOf({
                  field: "text",
                  long: true,
                  before: valueOf({ text: "信是旧的。\n浆色也对不上。" }),
                  after: valueOf({ text: "信是旧的。\n浆色怎么也仿不出来。" }),
                  diff: [
                    { text: "信是旧的。\n浆色", kind: "same" },
                    { text: "也对不上", kind: "removed" },
                    { text: "怎么也仿不出来", kind: "added" },
                    { text: "。", kind: "same" },
                  ],
                  plus: 7,
                  minus: 4,
                }),
                fieldOf({ field: "title", before: valueOf({ text: "青绫" }), after: valueOf({ text: "青绫纸" }) }),
              ],
            }
          : {
              from,
              to,
              kind: kind as HistoryChangeDetail["kind"],
              id,
              name: "没了的笔记",
              number: null,
              change: "deleted",
              fields: [fieldOf({ field: "body", before: valueOf({ text: "灯芯要挑两次。" }), after: null })],
            },
    });
    open();
    await loaded();
    fireEvent.click(row(/应用变更前/));
    fireEvent.click(await detailPane().findByRole("button", { name: /第3章 青绫纸/ }));
    await waitFor(() => expect(panel().querySelectorAll("[data-field-view]")).toHaveLength(2));
    const copies = () => [...panel().querySelectorAll<HTMLElement>("[data-field-view] [data-copy-button]")];
    // 名字是那一格的抬头（章的标题那一格叫「名字」，同对照里那一行）。
    expect(copies().map((button) => button.getAttribute("aria-label"))).toEqual(["复制正文", "复制名字"]);
    const copied: string[] = [];
    for (const button of copies()) {
      vi.mocked(copyText).mockClear();
      fireEvent.click(button);
      await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
      copied.push(vi.mocked(copyText).mock.calls[0][0]);
    }
    expect(copied).toEqual(["信是旧的。\n浆色怎么也仿不出来。", "青绫纸"]);
    // 点它不收起那一条。
    expect(panel().querySelectorAll("[data-field-view]")).toHaveLength(2);

    fireEvent.click(detailPane().getByRole("button", { name: /没了的笔记/ }));
    await waitFor(() => expect(panel().querySelector('[data-entry-detail="note:o1"] [data-copy-button]')).not.toBeNull());
    vi.mocked(copyText).mockClear();
    fireEvent.click(panel().querySelector('[data-entry-detail="note:o1"] [data-copy-button]') as HTMLElement);
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("灯芯要挑两次。"));
  });
});

describe("侧栏收着时那一条竖条（作者 11-21，单子 order-sidebar-strip，PLAN 第 1.8 节）", () => {
  const renderStrip = (list: StripList | null) => <ListStripView list={list} />;
  function Page({ collapsed }: { collapsed: boolean }) {
    return (
      <div data-testid="history-page">
        <ListColumn head={<div />} collapsed={collapsed} renderStrip={renderStrip}>
          <HistoryPage onRestored={() => {}} chapterText={() => "现在的正文。"} onChapterRestored={() => {}} />
        </ListColumn>
      </div>
    );
  }
  const strip = () => document.querySelector<HTMLElement>("[data-list-strip]");
  const chips = () => [...document.querySelectorAll<HTMLButtonElement>("[data-strip-item]")];
  const keys = () => chips().map((one) => one.dataset.stripItem);
  const current = () => chips().filter((one) => one.getAttribute("aria-current") === "true").map((one) => one.dataset.stripItem);
  const chip = (key: string) => chips().find((one) => one.dataset.stripItem === key)!;
  /** 条目和细线的先后：细线写「—」，条目写下面那一个字（时分）。 */
  const sequence = () =>
    [...strip()!.querySelectorAll("[data-strip-item], [data-strip-break]")].map((one) => (one.hasAttribute("data-strip-break") ? "—" : (one.lastElementChild?.textContent ?? "")));
  const iconOf = (one: HTMLElement) => {
    const dot = one.querySelector<HTMLElement>("[data-strip-dot]");
    return dot !== null ? `dot:${dot.style.backgroundColor}` : (one.querySelector("svg")?.getAttribute("data-icon") ?? "");
  };

  const today = version({ id: "t1", source: "manual", label: "凌晨那一版", createdAt: at(9, 30, 0, 40) });
  const gone = {
    type: "deletion",
    at: at(9, 29, 11, 0),
    tombstoneId: "tomb-1",
    kind: "storyLineRemove",
    title: "北衙旧案",
    carried: [],
    by: "author",
    proposal: null,
    restorable: true,
    why: null,
    restoredAt: null,
    dependsOn: [],
  };
  /** 今天一份手动的；昨天一条删除（11:00）、一份自动的（10:30）、一份手动的（09:30）。 */
  function serve() {
    service((call) => (new URL(call.url, "http://test").pathname.endsWith("/history/timeline") ? json(200, { entries: [gone], nextBefore: null }) : null), [today, manual, auto]);
  }

  it("全书：「当前」一条（琥珀点、字「当」），每一天前面一道线，版本 / 删除各一条（历史 / 删除图标，字写时分），悬停「今天 00:40 · 凌晨那一版」；当前是「当前」", async () => {
    serve();
    const view = render(<Page collapsed={false} />);
    await loaded();
    await waitFor(() => expect(panel().querySelector('[data-deletion-id="tomb-1"]')).not.toBeNull());
    view.rerender(<Page collapsed />);
    expect(strip()!.getAttribute("aria-label")).toBe("侧栏：历史");
    expect(keys()).toEqual(["book:current", "version:t1", "deletion:tomb-1", "version:a1", "version:m1"]);
    expect(sequence()).toEqual(["当", "—", "00:40", "—", "11:00", "10:30", "09:30"]);
    expect(chips().map(iconOf)).toEqual(["dot:var(--c-c59a62)", "rail-history", "trash", "rail-history", "rail-history"]);
    expect(chip("book:current").title).toBe("当前");
    expect(chip("version:t1").title).toBe("今天 00:40 · 凌晨那一版");
    expect(chip("version:m1").title).toBe("昨天 09:30 · 改结局之前");
    expect(chip("deletion:tomb-1").title).toBe("昨天 11:00 · 已删除 · 故事线「北衙旧案」");
    expect(current()).toEqual(["book:current"]);
  });

  it("「全部 / 手动保存 / 删除」照着筛，搜索框不照（框里留着字收起，竖条照样全量）", async () => {
    serve();
    const view = render(<Page collapsed={false} />);
    await loaded();
    await waitFor(() => expect(panel().querySelector('[data-deletion-id="tomb-1"]')).not.toBeNull());
    fireEvent.change(within(panel()).getByRole("searchbox"), { target: { value: "凌晨" } });
    expect(rowIds()).toEqual(["current", "t1"]);
    view.rerender(<Page collapsed />);
    expect(keys()).toEqual(["book:current", "version:t1", "deletion:tomb-1", "version:a1", "version:m1"]);
    view.rerender(<Page collapsed={false} />);
    fireEvent.change(within(panel()).getByRole("searchbox"), { target: { value: "" } });
    fireEvent.click(filter("手动保存"));
    view.rerender(<Page collapsed />);
    expect(sequence()).toEqual(["当", "—", "00:40", "—", "09:30"]);
    view.rerender(<Page collapsed={false} />);
    fireEvent.click(filter("删除"));
    view.rerender(<Page collapsed />);
    expect(sequence()).toEqual(["当", "—", "11:00"]);
  });

  it("点了同点那一行：点一份版本，它是当前、展开回去那一行选中；点删除那一条同样；点「当前」回去", async () => {
    serve();
    const view = render(<Page collapsed={false} />);
    await loaded();
    await waitFor(() => expect(panel().querySelector('[data-deletion-id="tomb-1"]')).not.toBeNull());
    view.rerender(<Page collapsed />);
    fireEvent.click(chip("version:m1"));
    expect(current()).toEqual(["version:m1"]);
    view.rerender(<Page collapsed={false} />);
    expect(row(/改结局之前/)).toHaveAttribute("aria-selected", "true");
    view.rerender(<Page collapsed />);
    fireEvent.click(chip("deletion:tomb-1"));
    expect(current()).toEqual(["deletion:tomb-1"]);
    view.rerender(<Page collapsed={false} />);
    expect(panel().querySelector('[data-deletion-id="tomb-1"]')).toHaveAttribute("aria-selected", "true");
    expect(row(/改结局之前/)).toHaveAttribute("aria-selected", "false");
    view.rerender(<Page collapsed />);
    fireEvent.click(chip("book:current"));
    expect(current()).toEqual(["book:current"]);
    view.rerender(<Page collapsed={false} />);
    expect(panel().querySelector('[data-version-id="current"]')).toHaveAttribute("aria-selected", "true");
    expect(panel().querySelector('[data-deletion-id="tomb-1"]')).toHaveAttribute("aria-selected", "false");
  });

  it("单项：六组之间各一道线（组折着照样画），章写章号、别的写名字头一个字，图标同组；章纲、节拍不进；搜索框不照；点一样同点那一行", async () => {
    serve();
    sessionStub.current = { planWork: fixtureWork };
    const view = render(<Page collapsed={false} />);
    await loaded();
    fireEvent.click(within(panel()).getByRole("tab", { name: "单项" }));
    // 展开时把收着的几组都打开，记下框里没字时那几行（章纲、节拍这时没有：还没选中哪一章）。
    for (const header of within(panel()).getAllByRole("button", { expanded: false })) fireEvent.click(header);
    const expanded = [...panel().querySelectorAll<HTMLElement>("[data-history-item]")].map((one) => one.dataset.historyItem);
    const groups = [...panel().querySelectorAll<HTMLElement>("[data-item-group]")].map((one) => one.querySelectorAll("[data-history-item]").length);
    expect(expanded.length).toBeGreaterThan(10);
    // 收回去几组、框里打几个字：竖条照样是那一份。
    fireEvent.click(within(panel()).getByRole("button", { name: /故事计划/ }));
    fireEvent.change(within(panel()).getByRole("textbox", { name: "搜索章节、设定卡、节点" }), { target: { value: "青绫" } });
    view.rerender(<Page collapsed />);
    expect(keys()).toEqual(expanded);
    expect(strip()!.querySelectorAll("[data-strip-break]")).toHaveLength(groups.filter((count) => count > 0).length - 1);
    const c3 = chip("chapter:c3");
    expect(iconOf(c3)).toBe("rail-write");
    expect(c3.lastElementChild?.textContent).toBe("3");
    expect(c3.title).toMatch(/^第3章 /);
    expect(iconOf(chip("planNode:n1"))).toBe("rail-lines");
    expect(chip("planNode:n1").lastElementChild?.textContent).toBe("沈");
    expect(iconOf(chip("timeNode:t3"))).toBe("rail-timeline");
    expect(current()).toEqual([]);

    fireEvent.click(c3);
    expect(current()).toEqual(["chapter:c3"]);
    // 选中了第 3 章：展开时它底下多了章纲、节拍，竖条里照旧没有。
    expect(keys().some((key) => key?.startsWith("chapterOutline:") || key?.startsWith("beat:"))).toBe(false);
    view.rerender(<Page collapsed={false} />);
    expect(panel().querySelector('[data-history-item="chapter:c3"]')).toHaveAttribute("aria-selected", "true");
    fireEvent.change(within(panel()).getByRole("textbox", { name: "搜索章节、设定卡、节点" }), { target: { value: "" } });
    expect(panel().querySelector('[data-history-item^="chapterOutline:"]')).not.toBeNull();
  });
});

/**
 * 删除记录「加载更早的记录」、搜索走后端 `q`（EXP-BATCH45 第 2 条前端那一半）。~~挂上时只取一次 500 条、`nextBefore` 没人用、搜索只在这 500 条里筛~~。
 * 真后端 502 条那一条在 e2e `history-load-older.spec.ts`；这里桩回包，问翻页带的位置、失败那一句、搜回来的那一串、竖条、重读不缩回第一页。
 */
describe("删除记录：加载更早的记录、搜索走后端（EXP-BATCH45 第 2 条）", () => {
  const deletionOf = (tombstoneId: string, title: string, when: string) => ({
    type: "deletion",
    at: when,
    tombstoneId,
    kind: "noteRemove",
    title,
    carried: [],
    by: "author",
    proposal: null,
    restorable: true,
    why: null,
    restoredAt: null,
    dependsOn: [],
  });
  const newest = deletionOf("d1", "第一页那张·雨夜", at(9, 29, 11, 0));
  const second = deletionOf("d2", "第一页那张·名册", at(9, 29, 10, 50));
  const oldest = deletionOf("d3", "最早那张·鹤顶红", at(9, 20, 9, 0));
  const timelineCalls = (calls: { url: string }[]) =>
    calls.filter((call) => new URL(call.url, "http://test").pathname.endsWith("/history/timeline")).map((call) => new URL(call.url, "http://test").searchParams);
  /** 不搜：第一页两条（还有更早的），`before=cur-1` 那一页是最早那一条；搜「鹤顶红」：最早那一条。`older` 换掉第二页的回包。 */
  function serveTimeline(older: () => Response = () => json(200, { entries: [oldest], nextBefore: null })) {
    return service((call) => {
      const url = new URL(call.url, "http://test");
      if (!url.pathname.endsWith("/history/timeline")) return null;
      if (url.searchParams.get("q") === "鹤顶红") return json(200, { entries: [oldest], nextBefore: null });
      if (url.searchParams.get("before") === "cur-1") return older();
      return json(200, { entries: [newest, second], nextBefore: "cur-1" });
    });
  }
  const deletionIds = () => [...panel().querySelectorAll("[data-deletion-id]")].map((one) => one.getAttribute("data-deletion-id"));
  const loadOlder = () => within(panel()).queryByRole("button", { name: "加载更早的记录" });

  it("还有更早的：列表最下面「加载更早的记录」，点了带上一页的 nextBefore 接着取、接在后面；没有更早的了那一颗就没了", async () => {
    const calls = serveTimeline();
    open();
    await loaded();
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2"]));
    expect(loadOlder()).not.toBeNull();
    expect(timelineCalls(calls).map((params) => [params.get("show"), params.get("limit"), params.get("before")])).toEqual([["deleted", "500", null]]);

    fireEvent.click(loadOlder()!);
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2", "d3"]));
    expect(timelineCalls(calls).map((params) => params.get("before"))).toEqual([null, "cur-1"]);
    expect(loadOlder()).toBeNull();
  });

  it("「加载更早的记录」没读成：上面说一句为什么，那一颗还在，再点就是重试", async () => {
    let fail = true;
    serveTimeline(() => (fail ? json(500, { error: "boom", detail: "读不出来。" }) : json(200, { entries: [oldest], nextBefore: null })));
    open();
    await loaded();
    await waitFor(() => expect(loadOlder()).not.toBeNull());
    fireEvent.click(loadOlder()!);
    expect(await within(panel()).findByText(/^加载更早的记录失败：/)).toBeInTheDocument();
    expect(deletionIds()).toEqual(["d1", "d2"]);
    expect(loadOlder()).toBeEnabled();

    fail = false;
    fireEvent.click(loadOlder()!);
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2", "d3"]));
    expect(within(panel()).queryByText(/^加载更早的记录失败：/)).toBeNull();
  });

  it("搜索框有字：停一下带 q 去后端搜，搜得到第一页里没有的更早那一条；清空回到不搜的那几页（「加载更早的记录」还在）", async () => {
    const calls = serveTimeline();
    open();
    await loaded();
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2"]));

    fireEvent.change(within(panel()).getByRole("searchbox"), { target: { value: " 鹤顶红 " } });
    await waitFor(() => expect(deletionIds()).toEqual(["d3"]));
    expect(timelineCalls(calls).map((params) => params.get("q"))).toEqual([null, "鹤顶红"]);
    expect(loadOlder()).toBeNull();

    fireEvent.change(within(panel()).getByRole("searchbox"), { target: { value: "" } });
    expect(deletionIds()).toEqual(["d1", "d2"]);
    expect(loadOlder()).not.toBeNull();
  });

  it("搜着、后端那一串还没回来：先说「正在搜索…」，不抢先说「没有找到」；回来了真没有才说", async () => {
    serveTimeline();
    open();
    await loaded();
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2"]));
    fireEvent.change(within(panel()).getByRole("searchbox"), { target: { value: "无此名" } });
    expect(panel().querySelector("[data-history-empty]")).toHaveTextContent("正在搜索…");
    await waitFor(() => expect(panel().querySelector("[data-history-empty]")).toHaveTextContent("没有找到「无此名」。"));
  });

  it("重读（存了一份以后）：不缩回第一页，加载过的那几页照样在", async () => {
    const calls = serveTimeline();
    open();
    await loaded();
    await waitFor(() => expect(loadOlder()).not.toBeNull());
    fireEvent.click(loadOlder()!);
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2", "d3"]));

    fireEvent.click(headerSave());
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);
    expect(await within(panel()).findByRole("status")).toHaveTextContent("已保存。");
    await waitFor(() => expect(timelineCalls(calls).map((params) => params.get("before"))).toEqual([null, "cur-1", null, "cur-1"]));
    expect(deletionIds()).toEqual(["d1", "d2", "d3"]);
  });

  it("一批删除那一条「撤回这一批」（BATCHDELETE 4b，CONTROL 11-24）：整批拿回、不碰 /tombstones；拿回以后重读不缩回第一页", async () => {
    // 第一页：一条单个删除 + 一批（章树多选删的两章，`kind: batch`、带批号）；更早那一页是最早那一条。
    const batch = { ...deletionOf("b-stone", "2 章", at(9, 29, 10, 50)), kind: "batch", batchId: "batch-7" };
    let restored = false;
    const calls = service((call) => {
      const url = new URL(call.url, "http://test");
      if (call.method === "POST" && url.pathname.endsWith("/deletions/batch-7/restore")) {
        restored = true;
        return json(200, { revision: 9, batchId: "batch-7", restored: [] });
      }
      if (call.method === "POST" && url.pathname.includes("/tombstones/")) throw new Error("一批那一条不该走单个拿回");
      if (!url.pathname.endsWith("/history/timeline")) return null;
      if (url.searchParams.get("before") === "cur-1") return json(200, { entries: [oldest], nextBefore: null });
      const now = restored ? { ...batch, restorable: false, why: "这一批删除已撤回。", restoredAt: at(9, 29, 11, 5) } : batch;
      return json(200, { entries: [newest, now], nextBefore: "cur-1" });
    });
    const reloadWork = vi.fn(async () => {});
    sessionStub.current = { flushAllWrites: vi.fn(), settleWrites: vi.fn(() => null), retryWrite: null, saveStatus: "saved", reloadWork };
    open();
    await loaded();
    await waitFor(() => expect(loadOlder()).not.toBeNull());
    fireEvent.click(loadOlder()!);
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "b-stone", "d3"]));

    fireEvent.click(panel().querySelector<HTMLElement>('[data-deletion-id="b-stone"]')!);
    const detail = await waitFor(() => {
      const found = panel().querySelector<HTMLElement>('[data-deletion-detail="b-stone"]');
      if (found === null) throw new Error("详情没打开");
      return found;
    });
    expect(within(detail).getByRole("heading", { name: "2 章" })).toBeInTheDocument();
    expect(detail.querySelector("[data-deletion-batch-hint]")?.textContent).toBe("这一批删的 2 章一起回来");
    fireEvent.click(within(detail).getByRole("button", { name: "撤回这一批" }));
    expect(await within(panel()).findByText("已撤回删除 2 章。")).toBeInTheDocument();
    expect(reloadWork).toHaveBeenCalledTimes(1);
    expect(calls.filter((call) => call.method === "POST" && call.url.includes("/deletions/batch-7/restore"))).toHaveLength(1);
    // 重读：两页都从头读回来（读到不少于原来那几条），没缩回第一页；那一条变「已撤回删除」。
    await waitFor(() => expect(timelineCalls(calls).map((params) => params.get("before"))).toEqual([null, "cur-1", null, "cur-1"]));
    expect(deletionIds()).toEqual(["d1", "b-stone", "d3"]);
    await waitFor(() => expect(panel().querySelector('[data-deletion-detail="b-stone"] [data-deletion-restored]')).not.toBeNull());
  });

  it("收起以后的竖条读不搜的那一串：加载更早以后跟着多出来；框里留着字收起，竖条照样全量", async () => {
    serveTimeline();
    const renderStrip = (strip: StripList | null) => <ListStripView list={strip} />;
    const Page = ({ collapsed }: { collapsed: boolean }) => (
      <div data-testid="history-page">
        <ListColumn head={<div />} collapsed={collapsed} renderStrip={renderStrip}>
          <HistoryPage onRestored={() => {}} chapterText={() => "现在的正文。"} onChapterRestored={() => {}} />
        </ListColumn>
      </div>
    );
    const stripDeletions = () =>
      [...document.querySelectorAll<HTMLElement>("[data-strip-item]")].map((one) => one.dataset.stripItem ?? "").filter((key) => key.startsWith("deletion:"));
    const view = render(<Page collapsed={false} />);
    await loaded();
    await waitFor(() => expect(loadOlder()).not.toBeNull());
    fireEvent.click(loadOlder()!);
    await waitFor(() => expect(deletionIds()).toEqual(["d1", "d2", "d3"]));
    fireEvent.change(within(panel()).getByRole("searchbox"), { target: { value: "雨夜" } });
    view.rerender(<Page collapsed />);
    expect(stripDeletions()).toEqual(["deletion:d1", "deletion:d2", "deletion:d3"]);
  });
});
