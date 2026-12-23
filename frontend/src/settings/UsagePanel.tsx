import { useEffect, useMemo, useRef, useState } from "react";
import { failureReason } from "../failureReason";
import {
  amountOf,
  amountTotals,
  cellText,
  combineRows,
  fetchUsageBook,
  fetchUsageBooks,
  fetchUsagePrices,
  formatAmount,
  modelLabel,
  monthLabel,
  priceNumber,
  saveUsagePrice,
  shiftMonth,
  unrecordedNote,
  USAGE_AMOUNT_COLUMN,
  USAGE_COLUMNS,
  USAGE_CURRENCY_LABEL,
  USAGE_EMPTY_MONTH,
  USAGE_INPUT_HINT,
  USAGE_LOADING,
  USAGE_NEXT_MONTH,
  USAGE_NO_BOOKS,
  USAGE_PREVIOUS_MONTH,
  USAGE_PRICE_FIELDS,
  USAGE_PRICES_TITLE,
  USAGE_PRICES_UNIT,
  USAGE_TOTAL_TITLE,
  USAGE_UNREADABLE,
  type TokenKey,
  type UsageBook,
  type UsageModelRow,
  type UsagePrice,
  type UsagePriceEntry,
} from "./usage";

/**
 * 设置里「用量」那一页（EXPORTUSE 第 2 节）：选月份（缺省这个月），书架上每一本、每个模型的输入 / 输出 / 缓存读 / 缓存写 / 轮数，上面一张合计；
 * 每个模型能填单价和货币，填了才有金额那一列。
 *
 * **先画框、数后到**：书单回来就把每一本的框画出来（名字先用文件夹名），每一本的数各自去取，哪一本先回先填哪一本；一本读不出来只那一本说。
 * 换月份时旧的那几次回来了也不用（认请求号）。判断都在 `usage.ts`。
 */
type BookState = { name: string; title: string; state: "loading" } | { name: string; title: string; state: "ready"; book: UsageBook } | {
  name: string;
  title: string;
  state: "failed";
  reason: string;
};

const TOKEN_COLUMNS: readonly TokenKey[] = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens"];
/** 同时去取几本（书多时别一下子开几十个请求）。 */
const PARALLEL = 4;

export function UsagePanel() {
  const [month, setMonth] = useState<string | null>(null);
  const [thisMonth, setThisMonth] = useState<string | null>(null);
  const [books, setBooks] = useState<BookState[] | null>(null);
  const [listFailure, setListFailure] = useState<string | null>(null);
  const [prices, setPrices] = useState<UsagePriceEntry[]>([]);
  const ticket = useRef(0);

  useEffect(() => {
    void fetchUsagePrices().then((answer) => {
      if (answer.ok) setPrices(answer.value);
    });
  }, []);

  // 书单：只要一次（只列名字，不开任何一本）。第一次的月份用后端说的「这个月」（这台机器的本地日历）。
  const [shelf, setShelf] = useState<{ name: string; title: string }[] | null>(null);
  useEffect(() => {
    let alive = true;
    void fetchUsageBooks().then((listed) => {
      if (!alive) return;
      if (!listed.ok) {
        setListFailure(failureReason(listed.failure));
        return;
      }
      setThisMonth(listed.value.month);
      setMonth(listed.value.month);
      setShelf(listed.value.books);
    });
    return () => {
      alive = false;
    };
  }, []);

  // 每一本的数：框先画（「正在读取…」），各自去取、先回先填；换了月份，旧的那几次回来了不用（认请求号）。
  useEffect(() => {
    if (month === null || shelf === null) return;
    const mine = ++ticket.current;
    setBooks(shelf.map((one) => ({ name: one.name, title: one.title, state: "loading" })));
    let next = 0;
    const worker = async () => {
      while (next < shelf.length) {
        const one = shelf[next++];
        const answer = await fetchUsageBook(one.name, month);
        if (mine !== ticket.current) return;
        setBooks((held) =>
          (held ?? []).map((row) =>
            row.name !== one.name
              ? row
              : answer.ok
                ? { name: one.name, title: answer.value.title, state: "ready", book: answer.value }
                : { name: one.name, title: one.title, state: "failed", reason: failureReason(answer.failure) },
          ),
        );
      }
    };
    void Promise.all(Array.from({ length: Math.min(PARALLEL, shelf.length) }, worker));
  }, [month, shelf]);

  const priceMap = useMemo(() => new Map<string, UsagePrice>(prices.map(({ model, ...price }) => [model, price])), [prices]);
  const ready = (books ?? []).flatMap((one) => (one.state === "ready" && !one.book.unreadable ? [one.book.rows] : []));
  const total = combineRows(ready);
  const loading = books === null || books.some((one) => one.state === "loading");
  const priced = (rows: readonly UsageModelRow[]) => rows.some((row) => amountOf(row, priceMap.get(row.model)) !== null);
  const showAmount = priced(total);
  const priceModels = [...new Set([...total.map((row) => row.model).filter((model) => model !== ""), ...prices.map((one) => one.model)])].sort();

  return (
    <div data-usage="" className="flex flex-col gap-7">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={USAGE_PREVIOUS_MONTH}
          disabled={month === null}
          onClick={() => month !== null && setMonth(shiftMonth(month, -1))}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
        >
          ‹
        </button>
        <span data-usage-month={month ?? ""} className="min-w-[96px] text-center text-[14px] font-semibold tabular-nums text-(color:--c-38332e)">
          {month === null ? "" : monthLabel(month)}
        </span>
        <button
          type="button"
          aria-label={USAGE_NEXT_MONTH}
          disabled={month === null || thisMonth === null || month >= thisMonth}
          onClick={() => month !== null && setMonth(shiftMonth(month, 1))}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
        >
          ›
        </button>
      </div>

      {listFailure !== null && (
        <p role="status" className="text-[13px] text-(color:--c-9a5b4f)">
          {listFailure}
        </p>
      )}

      <section aria-label={USAGE_TOTAL_TITLE} data-usage-total="">
        <h2 className="mb-2 text-[13px] font-semibold text-(color:--c-4d4540)">{USAGE_TOTAL_TITLE}</h2>
        <UsageTable rows={total} prices={priceMap} showAmount={showAmount} empty={loading ? USAGE_LOADING : USAGE_EMPTY_MONTH} />
        {showAmount && (
          <p data-usage-amount-total="" className="mt-2 text-right text-[13px] tabular-nums text-(color:--c-4d4540)">
            {amountTotals(total, priceMap)
              .map(({ currency, amount }) => formatAmount(amount, currency))
              .join(" + ")}
          </p>
        )}
      </section>

      {books !== null && books.length === 0 && <p className="text-[13px] text-(color:--c-978c82)">{USAGE_NO_BOOKS}</p>}
      {(books ?? []).map((one) => (
        <section key={one.name} aria-label={one.title} data-usage-book={one.name}>
          <h2 className="mb-2 truncate text-[13px] font-semibold text-(color:--c-4d4540)">{one.title}</h2>
          {one.state === "loading" && <p className="text-[13px] text-(color:--c-978c82)">{USAGE_LOADING}</p>}
          {one.state === "failed" && <p className="text-[13px] text-(color:--c-9a5b4f)">{one.reason}</p>}
          {one.state === "ready" && one.book.unreadable && (
            <p data-usage-unreadable="" className="text-[13px] text-(color:--c-9a5b4f)">
              {USAGE_UNREADABLE}
            </p>
          )}
          {one.state === "ready" && !one.book.unreadable && (
            <UsageTable rows={one.book.rows} prices={priceMap} showAmount={showAmount} empty={USAGE_EMPTY_MONTH} />
          )}
        </section>
      ))}

      {priceModels.length > 0 && (
        <section aria-label={USAGE_PRICES_TITLE} data-usage-prices="">
          <h2 className="mb-1 text-[13px] font-semibold text-(color:--c-4d4540)">{USAGE_PRICES_TITLE}</h2>
          <p className="mb-2 text-[12px] text-(color:--c-978c82)">{USAGE_PRICES_UNIT}</p>
          <div className="flex flex-col">
            {priceModels.map((model) => (
              <PriceRow key={model} model={model} saved={priceMap.get(model)} onSaved={setPrices} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function UsageTable({
  rows,
  prices,
  showAmount,
  empty,
}: {
  rows: readonly UsageModelRow[];
  prices: ReadonlyMap<string, UsagePrice>;
  showAmount: boolean;
  empty: string;
}) {
  if (rows.length === 0) return <p className="text-[13px] text-(color:--c-978c82)">{empty}</p>;
  return (
    <table className="w-full table-fixed border-collapse text-[13px]">
      <thead>
        <tr className="border-b border-(color:--c-e1d8ce) text-[12px] text-(color:--c-8a8078)">
          {USAGE_COLUMNS.map((column, index) => (
            <th
              key={column}
              scope="col"
              title={column === "输入" ? USAGE_INPUT_HINT : undefined}
              className={`py-1.5 font-medium ${index === 0 ? "w-[28%] text-left" : "text-right"}`}
            >
              {column}
            </th>
          ))}
          {showAmount && (
            <th scope="col" className="py-1.5 text-right font-medium">
              {USAGE_AMOUNT_COLUMN}
            </th>
          )}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const note = unrecordedNote(row);
          const price = prices.get(row.model);
          const amount = amountOf(row, price);
          return (
            <tr key={row.model} data-usage-row={row.model} className="border-b border-(color:--c-eee5da) align-top last:border-b-0">
              <th scope="row" className="py-2 pr-2 text-left font-normal text-(color:--c-38332e)">
                <span className="block truncate" title={modelLabel(row.model)}>
                  {modelLabel(row.model)}
                </span>
                {note !== null && (
                  <span data-usage-unrecorded="" className="block text-[12px] text-(color:--c-978c82)">
                    {note}
                  </span>
                )}
              </th>
              {TOKEN_COLUMNS.map((key) => {
                const { value, note: cellNote } = cellText(row, key);
                return (
                  <td key={key} data-usage-cell={key} className="py-2 text-right tabular-nums text-(color:--c-4d4540)">
                    {value}
                    {cellNote !== null && <span className="block text-[12px] text-(color:--c-978c82)">{cellNote}</span>}
                  </td>
                );
              })}
              <td data-usage-cell="rounds" className="py-2 text-right tabular-nums text-(color:--c-4d4540)">
                {row.rounds}
              </td>
              {showAmount && (
                <td data-usage-cell="amount" className="py-2 text-right tabular-nums text-(color:--c-4d4540)">
                  {amount === null || price === undefined ? "" : formatAmount(amount, price.currency)}
                </td>
              )}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

type PriceTexts = Record<(typeof USAGE_PRICE_FIELDS)[number][0] | "currency", string>;

function textsOf(price: UsagePrice | undefined): PriceTexts {
  const text = (value: number | null | undefined) => (value === null || value === undefined ? "" : String(value));
  return {
    input: text(price?.input),
    output: text(price?.output),
    cacheRead: text(price?.cacheRead),
    cacheWrite: text(price?.cacheWrite),
    currency: price?.currency ?? "",
  };
}

function PriceRow({
  model,
  saved,
  onSaved,
}: {
  model: string;
  saved: UsagePrice | undefined;
  onSaved: (prices: UsagePriceEntry[]) => void;
}) {
  const [texts, setTexts] = useState<PriceTexts>(() => textsOf(saved));
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const savedKey = JSON.stringify(textsOf(saved));
  useEffect(() => {
    setTexts(JSON.parse(savedKey) as PriceTexts);
  }, [savedKey]);

  const numbers = USAGE_PRICE_FIELDS.map(([key]) => [key, priceNumber(texts[key])] as const);
  const bad = numbers.some(([, value]) => value === undefined) || texts.currency.trim().length > 8;
  const changed = JSON.stringify(texts) !== savedKey;
  const empty = numbers.every(([, value]) => value === null);

  const save = async () => {
    setSaving(true);
    const price = empty
      ? null
      : {
          input: priceNumber(texts.input) ?? null,
          output: priceNumber(texts.output) ?? null,
          cacheRead: priceNumber(texts.cacheRead) ?? null,
          cacheWrite: priceNumber(texts.cacheWrite) ?? null,
          currency: texts.currency.trim(),
        };
    const answer = await saveUsagePrice(model, price);
    setSaving(false);
    if (answer.ok) {
      setFailure(null);
      onSaved(answer.value);
    } else {
      setFailure(`保存失败：${failureReason(answer.failure)}`);
    }
  };

  return (
    <div data-usage-price={model} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-(color:--c-eee5da) py-2.5 last:border-b-0">
      {/* 模型名单占一行：四格 + 货币 + 保存放在下一行，窄的时候不把「保存」挤到第三行。 */}
      <span className="w-full min-w-0 truncate text-[13px] text-(color:--c-38332e)" title={model}>
        {model}
      </span>
      {USAGE_PRICE_FIELDS.map(([key, label]) => (
        <label key={key} className="flex items-center gap-1 text-[12px] text-(color:--c-8a8078)">
          {label}
          <input
            aria-label={`${model} ${label}单价`}
            inputMode="decimal"
            value={texts[key]}
            onChange={(event) => setTexts((held) => ({ ...held, [key]: event.target.value }))}
            className="w-14 rounded-md border border-(color:--c-d8cfc4) bg-white px-1.5 py-0.5 text-right text-[13px] tabular-nums text-(color:--c-38332e)"
          />
        </label>
      ))}
      <label className="flex items-center gap-1 text-[12px] text-(color:--c-8a8078)">
        {USAGE_CURRENCY_LABEL}
        <input
          aria-label={`${model} ${USAGE_CURRENCY_LABEL}`}
          value={texts.currency}
          onChange={(event) => setTexts((held) => ({ ...held, currency: event.target.value }))}
          className="w-12 rounded-md border border-(color:--c-d8cfc4) bg-white px-1.5 py-0.5 text-[13px] text-(color:--c-38332e)"
        />
      </label>
      <button
        type="button"
        disabled={!changed || bad || saving}
        onClick={() => void save()}
        className="ml-auto rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
      >
        保存
      </button>
      {failure !== null && <p className="w-full text-[12px] text-(color:--c-9a5b4f)">{failure}</p>}
    </div>
  );
}
