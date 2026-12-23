import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { categoriesFor, settingsCategoryMatches, USAGE_CATEGORY_LABEL } from "./panel";
import {
  amountOf,
  amountTotals,
  cellText,
  combineRows,
  formatAmount,
  monthLabel,
  priceNumber,
  shiftMonth,
  USAGE_LOADING,
  USAGE_UNREADABLE,
  type UsageModelRow,
  type UsagePrice,
} from "./usage";
import { UsagePanel } from "./UsagePanel";

/*
  设置 →「用量」（EXPORTUSE 第 2 节）。回包形状照生成的 `UsageBooks` / `UsageBook` / `UsagePrices`；真后端那一头（逐格手算、只读、跨月、时区）在
  pytest `test_usage_summary.py`。这里管：先画框数后到、读不出来只那一本说、不知道不当 0、金额照单价现算。
*/

const cell = (total: number, unknownRounds = 0) => ({ total, unknownRounds });
const row = (model: string, rounds: number, extra: Partial<UsageModelRow> = {}): UsageModelRow => ({
  model,
  rounds,
  unrecordedRounds: 0,
  inputTokens: cell(0),
  outputTokens: cell(0),
  cacheReadTokens: cell(0),
  cacheWriteTokens: cell(0),
  kinds: { chat: rounds },
  ...extra,
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("用量 · 换算", () => {
  it("月份：标签、前后挪（跨年）", () => {
    expect(monthLabel("2026-01")).toBe("2026年1月");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-05", 0)).toBe("2026-05");
  });

  it("几本书按模型合起来：每一格、不知道的轮数、轮数、几步各自相加", () => {
    const merged = combineRows([
      [row("a", 2, { inputTokens: cell(100, 1), cacheReadTokens: cell(10), kinds: { chat: 1, writer: 1 } }), row("", 1, { unrecordedRounds: 1 })],
      [row("a", 1, { inputTokens: cell(50), cacheReadTokens: cell(0, 1), kinds: { chat: 1 } }), row("b", 5)],
    ]);
    expect(merged.map((one) => one.model)).toEqual(["b", "a", ""]);
    const a = merged[1];
    expect(a.rounds).toBe(3);
    expect(a.inputTokens).toEqual(cell(150, 1));
    expect(a.cacheReadTokens).toEqual(cell(10, 1));
    expect(a.kinds).toEqual({ chat: 2, writer: 1 });
  });

  it("金额：缓存填了单价的那一样从输入里扣掉按缓存算；没填的照输入算；输入输出有一样没填算不出来", () => {
    const used = row("m", 3, { inputTokens: cell(1_000_000), outputTokens: cell(200_000), cacheReadTokens: cell(600_000), cacheWriteTokens: cell(100_000) });
    const full: UsagePrice = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, currency: "USD" };
    // (1,000,000 − 600,000 − 100,000) × 3 + 200,000 × 15 + 600,000 × 0.3 + 100,000 × 3.75，再除以一百万
    expect(amountOf(used, full)).toBeCloseTo((300_000 * 3 + 200_000 * 15 + 600_000 * 0.3 + 100_000 * 3.75) / 1e6, 10);
    expect(amountOf(used, { ...full, cacheRead: null, cacheWrite: null })).toBeCloseTo((1_000_000 * 3 + 200_000 * 15) / 1e6, 10);
    expect(amountOf(used, { ...full, output: null })).toBeNull();
    expect(amountOf(used, undefined)).toBeNull();
    const prices = new Map<string, UsagePrice>([["m", full], ["n", { ...full, currency: "CNY", input: 1, output: 1 }]]);
    expect(amountTotals([used, row("n", 1, { inputTokens: cell(1_000_000), outputTokens: cell(1_000_000) }), row("x", 1)], prices)).toEqual([
      { currency: "USD", amount: expect.closeTo(4.455, 10) as unknown as number },
      { currency: "CNY", amount: 2 },
    ]);
  });

  it("一格怎么写：全没回写「无数据」；除了没有记录的那几轮还有没回的，说几轮", () => {
    const partly = row("m", 4, { unrecordedRounds: 1, inputTokens: cell(1234, 1), cacheReadTokens: cell(5, 3), cacheWriteTokens: cell(0, 4) });
    expect(cellText(partly, "inputTokens")).toEqual({ value: "1,234", note: null });
    expect(cellText(partly, "cacheReadTokens")).toEqual({ value: "5", note: "2 轮无数据" });
    expect(cellText(partly, "cacheWriteTokens")).toEqual({ value: "无数据", note: null });
  });

  it("金额两位小数；不到 0.01 写「<0.01」", () => {
    expect(formatAmount(1.0956, "USD")).toBe("1.10 USD");
    expect(formatAmount(0.1968, "CNY")).toBe("0.20 CNY");
    expect(formatAmount(0.004, "USD")).toBe("<0.01 USD");
    expect(formatAmount(0, "")).toBe("0.00");
    expect(formatAmount(12345.678, "USD")).toBe("12,345.68 USD");
  });

  it("单价那一格：空是没填，认不出的存不了", () => {
    expect(priceNumber("")).toBeNull();
    expect(priceNumber(" 3.75 ")).toBe(3.75);
    expect(priceNumber("-1")).toBeUndefined();
    expect(priceNumber("abc")).toBeUndefined();
    expect(priceNumber("1e3")).toBeUndefined();
  });

  it("设置里有「用量」这一类，主页和书里都有，搜「缓存」找得到", () => {
    for (const scope of ["home", "work"] as const) expect(categoriesFor(scope).map((one) => one.id)).toContain("usage");
    const usage = categoriesFor("work").find((one) => one.id === "usage");
    expect(usage?.label).toBe(USAGE_CATEGORY_LABEL);
    expect(usage !== undefined && settingsCategoryMatches(usage, "缓存")).toBe(true);
  });
});

type Reply = { status?: number; body: unknown };

function stubUsage(routes: { books: Reply; book: (name: string, month: string) => Promise<Reply> | Reply; prices?: Reply }) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  let prices: Reply = routes.prices ?? { body: { prices: [] } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://test");
      const method = (init?.method ?? "GET").toUpperCase();
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      calls.push({ method, url: url.pathname + url.search, body });
      const reply = (one: Reply) => new Response(JSON.stringify(one.body), { status: one.status ?? 200, headers: { "Content-Type": "application/json" } });
      if (url.pathname.endsWith("/usage/books")) return reply(routes.books);
      if (url.pathname.endsWith("/usage/book")) return reply(await routes.book(url.searchParams.get("name") ?? "", url.searchParams.get("month") ?? ""));
      if (url.pathname.endsWith("/usage/prices") && method === "PUT") {
        const sent = body as { model: string; price: UsagePrice | null };
        prices = { body: { prices: sent.price === null ? [] : [{ model: sent.model, ...sent.price }] } };
        return reply(prices);
      }
      if (url.pathname.endsWith("/usage/prices")) return reply(prices);
      return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

const BOOKS = { body: { month: "2026-12", books: [{ name: "甲.navelstar", title: "甲" }, { name: "坏.navelstar", title: "坏" }] } };
const A_ROWS = [
  row("m-alpha", 3, {
    unrecordedRounds: 1,
    inputTokens: cell(2_000_000, 1),
    outputTokens: cell(100_000, 1),
    cacheReadTokens: cell(500_000, 2),
    cacheWriteTokens: cell(0, 3),
  }),
];

describe("用量 · 那一页", () => {
  it("先画框（书名、正在读取…），数后到；读不出来的那一本只它自己说", async () => {
    let release: (() => void) | null = null;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    stubUsage({
      books: BOOKS,
      book: async (name, month) => {
        expect(month).toBe("2026-12");
        if (name === "甲.navelstar") {
          await held;
          return { body: { name, title: "甲书", month, unreadable: false, rows: A_ROWS } };
        }
        return { body: { name, title: "坏书", month, unreadable: true, rows: [] } };
      },
    });
    render(<UsagePanel />);
    const frame = await screen.findByRole("region", { name: "甲" });
    expect(within(frame).getByText(USAGE_LOADING)).toBeInTheDocument();
    expect(await screen.findByText(USAGE_UNREADABLE)).toBeInTheDocument();
    expect(screen.getByText("2026年12月")).toBeInTheDocument();
    await act(async () => release?.());
    const book = await screen.findByRole("region", { name: "甲书" });
    const line = within(book).getByRole("row", { name: /m-alpha/ });
    expect(within(line).getByText("1 轮没有记录")).toBeInTheDocument();
    expect(line.querySelector('[data-usage-cell="inputTokens"]')?.textContent).toBe("2,000,000");
    expect(line.querySelector('[data-usage-cell="cacheReadTokens"]')?.textContent).toBe("500,0001 轮无数据");
    expect(line.querySelector('[data-usage-cell="cacheWriteTokens"]')?.textContent).toBe("无数据");
    expect(line.querySelector('[data-usage-cell="rounds"]')?.textContent).toBe("3");
    // 「输入」照服务商报的总数，抬头悬停说「含缓存」（CONTROL 12-23）。
    expect(within(book).getByRole("columnheader", { name: "输入" })).toHaveAttribute("title", "含缓存");
    // 没填单价：没有金额那一列。
    expect(screen.queryByRole("columnheader", { name: "金额" })).toBeNull();
    const total = screen.getByRole("region", { name: "合计" });
    expect(within(total).getByRole("row", { name: /m-alpha/ }).querySelector('[data-usage-cell="inputTokens"]')?.textContent).toBe("2,000,000");
  });

  it("填了单价才有金额，照单价现算；清掉单价金额那一列跟着没了", async () => {
    const calls = stubUsage({
      books: { body: { month: "2026-12", books: [{ name: "甲.navelstar", title: "甲" }] } },
      book: (name, month) => ({ body: { name, title: "甲书", month, unreadable: false, rows: A_ROWS } }),
    });
    render(<UsagePanel />);
    await screen.findByRole("region", { name: "甲书" });
    const priceRow = screen.getByRole("region", { name: "单价" });
    fireEvent.change(within(priceRow).getByLabelText("m-alpha 输入单价"), { target: { value: "3" } });
    fireEvent.change(within(priceRow).getByLabelText("m-alpha 输出单价"), { target: { value: "15" } });
    fireEvent.change(within(priceRow).getByLabelText("m-alpha 缓存读单价"), { target: { value: "0.3" } });
    fireEvent.change(within(priceRow).getByLabelText("m-alpha 货币"), { target: { value: "USD" } });
    fireEvent.click(within(priceRow).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getAllByRole("columnheader", { name: "金额" })).toHaveLength(2));
    expect(calls).toContainEqual({
      method: "PUT",
      url: "/api/usage/prices",
      body: { model: "m-alpha", price: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: null, currency: "USD" } },
    });
    // (2,000,000 − 500,000) × 3 + 100,000 × 15 + 500,000 × 0.3 = 6,150,000 → 6.15
    const total = screen.getByRole("region", { name: "合计" });
    expect(within(total).getByRole("row", { name: /m-alpha/ }).querySelector('[data-usage-cell="amount"]')?.textContent).toBe("6.15 USD");
    expect(total.querySelector("[data-usage-amount-total]")?.textContent).toBe("6.15 USD");

    for (const label of ["输入", "输出", "缓存读"]) fireEvent.change(within(priceRow).getByLabelText(`m-alpha ${label}单价`), { target: { value: "" } });
    fireEvent.click(within(priceRow).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("columnheader", { name: "金额" })).toBeNull());
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { model: "m-alpha", price: null } });
  });

  it("换月份重取每一本；这个月之后翻不过去", async () => {
    const calls = stubUsage({
      books: { body: { month: "2026-12", books: [{ name: "甲.navelstar", title: "甲" }] } },
      book: (name, month) => ({ body: { name, title: "甲书", month, unreadable: false, rows: month === "2026-11" ? [] : A_ROWS } }),
    });
    render(<UsagePanel />);
    await screen.findByRole("region", { name: "甲书" });
    expect(screen.getByRole("button", { name: "下个月" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "上个月" }));
    expect(await screen.findByText("2026年11月")).toBeInTheDocument();
    await waitFor(() => expect(calls.some((one) => one.url.includes("month=2026-11"))).toBe(true));
    expect(await screen.findAllByText("这个月没有用量。")).not.toHaveLength(0);
    expect(calls.filter((one) => one.url.startsWith("/api/usage/books"))).toHaveLength(1);
  });
});
