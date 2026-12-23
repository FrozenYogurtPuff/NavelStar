import { request, type Fetched } from "../api/writes";
import type { components } from "../api/schema";

/**
 * 设置里「用量」那一页（EXPORTUSE 第 2 节）背后的判断：取数、合计、金额、每一格怎么写。一条 React 都不含（同 `manuscriptExport.ts` 的分法）。
 * 口径（算哪几步、不知道不当 0、本地日历、只读）在后端 `backend/usage_summary.py` 头上。
 *
 * 金额**只在这里现算**：单价存在设置里，用量记录一笔不动；改了单价，金额照新的重算。
 * 服务商报的「输入」里已经含缓存读、缓存写的那部分（pydantic-ai 的口径：OpenAI 的 `prompt_tokens`、Anthropic 三样加总），所以缓存填了单价的那一样
 * 先从输入里扣掉、按缓存的单价算；缓存没填单价的那一样照输入的单价算（不扣）。
 */

export type UsageBooks = components["schemas"]["UsageBooks"];
export type UsageBook = components["schemas"]["UsageBook"];
export type UsageModelRow = components["schemas"]["UsageModelRow"];
export type UsageCell = components["schemas"]["UsageCell"];
export type UsagePriceEntry = components["schemas"]["UsagePriceEntry"];
export type UsagePrice = Omit<UsagePriceEntry, "model">;

export const USAGE_COLUMNS = ["模型", "输入", "输出", "缓存读", "缓存写", "轮数"] as const;
export const USAGE_AMOUNT_COLUMN = "金额";
/** 「输入」那一列抬头悬停的那一句：服务商报的总数，含缓存读、缓存写的那部分（CONTROL 12-23）。 */
export const USAGE_INPUT_HINT = "含缓存";
export const USAGE_TOTAL_TITLE = "合计";
export const USAGE_PRICES_TITLE = "单价";
export const USAGE_PRICES_UNIT = "每百万 token";
export const USAGE_LOADING = "正在读取…";
export const USAGE_UNREADABLE = "读取失败：这本书的协作记录打不开。";
export const USAGE_EMPTY_MONTH = "这个月没有用量。";
export const USAGE_NO_BOOKS = "书架上没有书。";
export const USAGE_UNKNOWN = "无数据";
export const USAGE_UNKNOWN_MODEL = "未知模型";
export const USAGE_PREVIOUS_MONTH = "上个月";
export const USAGE_NEXT_MONTH = "下个月";
export const USAGE_PRICE_FIELDS = [
  ["input", "输入"],
  ["output", "输出"],
  ["cacheRead", "缓存读"],
  ["cacheWrite", "缓存写"],
] as const;
export const USAGE_CURRENCY_LABEL = "货币";

const TOKEN_KEYS = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"] as const;
export type TokenKey = (typeof TOKEN_KEYS)[number];

// ---------------------------------------------------------------------------
// 取数
// ---------------------------------------------------------------------------

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
function isCell(value: unknown): value is UsageCell {
  return isObject(value) && typeof value.total === "number" && typeof value.unknownRounds === "number";
}
function isRow(value: unknown): value is UsageModelRow {
  return (
    isObject(value) &&
    typeof value.model === "string" &&
    typeof value.rounds === "number" &&
    typeof value.unrecordedRounds === "number" &&
    TOKEN_KEYS.every((key) => isCell(value[key])) &&
    isObject(value.kinds)
  );
}
function isBook(value: unknown): value is UsageBook {
  return (
    isObject(value) &&
    typeof value.name === "string" &&
    typeof value.title === "string" &&
    typeof value.month === "string" &&
    typeof value.unreadable === "boolean" &&
    Array.isArray(value.rows) &&
    value.rows.every(isRow)
  );
}
function isBooks(value: unknown): value is UsageBooks {
  return (
    isObject(value) &&
    typeof value.month === "string" &&
    Array.isArray(value.books) &&
    value.books.every((one) => isObject(one) && typeof one.name === "string" && typeof one.title === "string")
  );
}
function isPrices(value: unknown): value is { prices: UsagePriceEntry[] } {
  return (
    isObject(value) &&
    Array.isArray(value.prices) &&
    value.prices.every((one) => isObject(one) && typeof one.model === "string" && typeof one.currency === "string")
  );
}

async function fetchJson<T>(path: string, method: string, guard: (value: unknown) => value is T, body?: unknown): Promise<Fetched<T>> {
  const answered = await request(path, method, body);
  if (!answered.ok) return answered;
  return guard(answered.payload)
    ? { ok: true, value: answered.payload }
    : { ok: false, failure: { kind: "invalid_response", detail: "用量的响应形状不对。" } };
}

export function fetchUsageBooks(): Promise<Fetched<UsageBooks>> {
  return fetchJson("/usage/books", "GET", isBooks);
}

export function fetchUsageBook(name: string, month: string): Promise<Fetched<UsageBook>> {
  const query = new URLSearchParams({ name, month });
  return fetchJson(`/usage/book?${query.toString()}`, "GET", isBook);
}

export async function fetchUsagePrices(): Promise<Fetched<UsagePriceEntry[]>> {
  const answered = await fetchJson("/usage/prices", "GET", isPrices);
  return answered.ok ? { ok: true, value: answered.value.prices } : answered;
}

/** 填 / 改 / 清掉一个模型的单价（`price === null` 清掉）。回改完以后的全部单价。 */
export async function saveUsagePrice(model: string, price: UsagePrice | null): Promise<Fetched<UsagePriceEntry[]>> {
  const answered = await fetchJson("/usage/prices", "PUT", isPrices, { model, price });
  return answered.ok ? { ok: true, value: answered.value.prices } : answered;
}

// ---------------------------------------------------------------------------
// 月份
// ---------------------------------------------------------------------------

/** `2026-12` → 「2026年12月」。 */
export function monthLabel(month: string): string {
  const [year, number] = month.split("-");
  return `${year}年${Number(number)}月`;
}

/** 前后挪一个月。 */
export function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number);
  const index = year * 12 + (number - 1) + by;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// 合计、金额、每一格怎么写
// ---------------------------------------------------------------------------

/** 几本书的行按模型合起来（「合计」那一张）。 */
export function combineRows(books: readonly (readonly UsageModelRow[])[]): UsageModelRow[] {
  const merged = new Map<string, UsageModelRow>();
  for (const rows of books) {
    for (const row of rows) {
      const held = merged.get(row.model);
      if (held === undefined) {
        merged.set(row.model, {
          ...row,
          kinds: { ...row.kinds },
          inputTokens: { ...row.inputTokens },
          outputTokens: { ...row.outputTokens },
          cacheReadTokens: { ...row.cacheReadTokens },
          cacheWriteTokens: { ...row.cacheWriteTokens },
        });
        continue;
      }
      held.rounds += row.rounds;
      held.unrecordedRounds += row.unrecordedRounds;
      for (const key of TOKEN_KEYS) {
        held[key].total += row[key].total;
        held[key].unknownRounds += row[key].unknownRounds;
      }
      for (const [kind, count] of Object.entries(row.kinds)) held.kinds[kind] = (held.kinds[kind] ?? 0) + count;
    }
  }
  return [...merged.values()].sort(
    (a, b) => Number(a.model === "") - Number(b.model === "") || b.rounds - a.rounds || a.model.localeCompare(b.model),
  );
}

/**
 * 这一行照这份单价花了多少（单价是每百万 token）。输入、输出的单价有一样没填就算不出来：`null`。
 * 「k 轮无数据」的那几轮没有数，金额里不含它们（那一行旁边写着「N 轮没有记录」）。
 */
export function amountOf(row: UsageModelRow, price: UsagePrice | undefined): number | null {
  if (price === undefined || price.input === null || price.output === null) return null;
  const read = row.cacheReadTokens.total;
  const write = row.cacheWriteTokens.total;
  const uncached = Math.max(
    0,
    row.inputTokens.total - (price.cacheRead !== null ? read : 0) - (price.cacheWrite !== null ? write : 0),
  );
  const cost =
    uncached * price.input +
    row.outputTokens.total * price.output +
    (price.cacheRead !== null ? read * price.cacheRead : 0) +
    (price.cacheWrite !== null ? write * price.cacheWrite : 0);
  return cost / 1_000_000;
}

/** 金额按货币各加各的（不同模型填的货币可能不一样）。 */
export function amountTotals(
  rows: readonly UsageModelRow[],
  prices: ReadonlyMap<string, UsagePrice>,
): { currency: string; amount: number }[] {
  const sums = new Map<string, number>();
  for (const row of rows) {
    const price = prices.get(row.model);
    const amount = amountOf(row, price);
    if (amount === null || price === undefined) continue;
    sums.set(price.currency, (sums.get(price.currency) ?? 0) + amount);
  }
  return [...sums.entries()].map(([currency, amount]) => ({ currency, amount }));
}

/** 金额一律两位小数（同常见软件）；不到 0.01 的写「<0.01」，不印成 0.00。 */
export function formatAmount(amount: number, currency: string): string {
  const text =
    amount > 0 && amount < 0.005
      ? "<0.01"
      : amount.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return currency === "" ? text : `${text} ${currency}`;
}

export function formatTokens(count: number): string {
  return count.toLocaleString("zh-CN");
}

/**
 * 一格 token 怎么写：这一格每一轮服务商都没回是「无数据」；有几轮没回（除了整轮没有记录的那几轮，那个数写在行上）就在数后面说「k 轮无数据」（CONTROL 12-23 定的字）。
 */
export function cellText(row: UsageModelRow, key: TokenKey): { value: string; note: string | null } {
  const one = row[key];
  if (one.unknownRounds >= row.rounds) return { value: USAGE_UNKNOWN, note: null };
  const extra = one.unknownRounds - row.unrecordedRounds;
  return { value: formatTokens(one.total), note: extra > 0 ? `${extra} 轮无数据` : null };
}

export function modelLabel(model: string): string {
  return model === "" ? USAGE_UNKNOWN_MODEL : model;
}

export function unrecordedNote(row: UsageModelRow): string | null {
  return row.unrecordedRounds > 0 ? `${row.unrecordedRounds} 轮没有记录` : null;
}

/** 单价那一格作者打的字 → 数（空的是没填；认不出、负的回 `undefined`，那一行存不了）。 */
export function priceNumber(text: string): number | null | undefined {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) && value <= 1_000_000 ? value : undefined;
}
