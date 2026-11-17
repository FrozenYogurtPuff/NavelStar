import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FailureDetail } from "../agent/FailureDetail";
import { ParagraphLink } from "../agent/paragraphLinks";
import {
  fetchBookMap,
  fetchIndexedName,
  fetchIndexedNames,
  fetchLedgerThreads,
  LEDGER_THREAD_STATUSES,
  ORGANIZER_NAME_KINDS,
  type BookMap,
  type IndexedNameDetail,
  type IndexedNameList,
  type IndexedNamePlace,
  type LedgerThreadList,
  type LedgerThreadStatus,
  type Loaded,
  type MapSegment,
  type OrganizerNameKind,
  type OrganizerStatus,
} from "../api/organizer";
import {
  ledgerCountsLine,
  ledgerErrorLine,
  ledgerStoppedLine,
  MAP_CUT_LABEL,
  MAP_STALE_NOTE,
  MAP_STATE_LABELS,
  mapCutNote,
  mapEmptyLine,
  mapOmittedLine,
  mapSegmentErrorLine,
  NAME_KIND_ALL,
  nameCardLabel,
  namesEmptyLine,
  nameSpanLine,
  organizerChapterLabel,
  segmentRangeLabel,
  THREAD_OPENED_LEAD,
  THREAD_RESOLVED_LEAD,
  THREAD_STATUS_LABELS,
  threadsEmptyLine,
  THREADS_NOTE,
} from "./panel";

/**
 * 翻看索引层的另三块（第 2d 步，单子 order-fe-step2d-viewer-names-threads-map）：名字、伏笔（未回收事项账）、全书地图。各章那一块在 `IndexViewer`。
 *
 * - **一律只读**，同 `IndexViewer`：这三块能按的只有筛、搜、翻页、点开一个名字、点章跳到各章那一块、点段号跳到正文。发出去的只有 GET
 *   （`indexViewerTabs.test.tsx` 数请求）。
 * - **跳转**：点「第 N 章「标题」」回到各章那一块、选中那一章（`onChapter`）；点「第 M 段」照回复里段落链接那一套跳到正文（`ParagraphLink`，外面那一层
 *   先关这个窗、再关设置框，见 `IndexViewer` 的 `links`）。
 * - **跟着进度刷新**：`signature` 是外面那一层拼的进度指纹（同各章那一块），变了就重读。
 * - **空着说为什么**：没指定索引模型、账还没开始记、地图一段没做，各说一句（`panel.ts` 那几句），不留一片空白。
 */

/** 名字一页几个、一个名字的出现处一页几处、伏笔一页几件。后端每页最多 200。 */
export const NAMES_PAGE = 50;
export const OCCURRENCES_PAGE = 50;
export const THREADS_PAGE = 50;

type Read<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "failed"; detail: string };

/**
 * 一份只读的回包：`key` 变了就重读；每一次读拿一个号，回来时不是最新的就扔掉（翻页翻得快、进度刷新撞上翻页，晚回来的那一页不许把新的盖回去）。
 * 「还在不在」那一格在挂上时置真（StrictMode 先卸再挂）。
 */
function useRead<T>(key: string, load: () => Promise<Loaded<T>>): Read<T> {
  const [read, setRead] = useState<Read<T>>({ state: "loading" });
  const reads = useRef(0);
  const alive = useRef(false);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const mine = ++reads.current;
    void (async () => {
      const result = await latest.current();
      if (!alive.current || mine !== reads.current) return;
      setRead(result.ok ? { state: "ready", value: result.value } : { state: "failed", detail: result.failure.detail });
    })();
  }, [key]);
  return read;
}

const pager =
  "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-c9c2b8)";
const chip = (on: boolean) =>
  `rounded-lg px-2 py-1 text-[12px] transition ${on ? "bg-white text-(color:--c-273331) shadow-sm" : "text-(color:--c-5c554e) hover:bg-(color:--c-efe9e0)"}`;

/** 「上一页 · 第 a—b 个，共 N 个 · 下一页」。`shown` 是这一页实际有几个。 */
function Pager({ offset, shown, total, size, unit, onPage, label }: {
  offset: number; shown: number; total: number; size: number; unit: string; onPage: (offset: number) => void; label: string;
}) {
  return (
    <div aria-label={label} className="flex shrink-0 items-center justify-between gap-2 border-t border-(color:--c-e1d8ce) px-3 py-2 text-[12px] text-(color:--c-8d8277)">
      <button type="button" className={pager} disabled={offset <= 0} onClick={() => onPage(Math.max(0, offset - size))}>
        上一页
      </button>
      <span>{shown > 0 ? `第 ${offset + 1}—${offset + shown} ${unit}，共 ${total} ${unit}` : `共 ${total} ${unit}`}</span>
      <button type="button" className={pager} disabled={offset + shown >= total} onClick={() => onPage(offset + size)}>
        下一页
      </button>
    </div>
  );
}

function Failed({ what, detail }: { what: string; detail: string }) {
  return (
    <p role="status" className="px-2 py-1.5 text-[12px] leading-5 text-(color:--c-9a5a00)">
      读不到{what}：{detail}
    </p>
  );
}

/** 一句淡色的话。`empty`：这一块空着时那一句，标上是哪一块（测试按它认）。 */
function Quiet({ children, empty }: { children: ReactNode; empty?: string }) {
  return (
    <p data-empty={empty} className="px-2 py-1.5 text-[12px] leading-5 text-(color:--c-a1968b)">
      {children}
    </p>
  );
}

/** 一处位置：「第 N 章「标题」」点了回各章那一块，「第 M 段」点了跳到正文（外面那一层没挂段落链接时是字）。 */
function Place({ place, onChapter }: { place: IndexedNamePlace; onChapter: (number: number, chapterId: string) => void }) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-1">
      <button
        type="button"
        data-jump-chapter={place.chapterId}
        onClick={() => onChapter(place.chapterNumber, place.chapterId)}
        className="rounded text-(color:--c-3d6b8a) underline decoration-(color:--c-c9d6df) underline-offset-2 hover:decoration-(color:--c-3d6b8a)"
      >
        {organizerChapterLabel(place.chapterNumber, place.title)}
      </button>
      <ParagraphLink chapterId={place.chapterId} from={place.paragraphNo} to={place.paragraphNo} label={`第 ${place.paragraphNo} 段`} />
    </span>
  );
}

// ─── 名字 ────────────────────────────────────────────────────────────────────────────────────────────────

export function NamesTab({ status, signature, onChapter }: {
  status: OrganizerStatus | null;
  signature: string;
  onChapter: (number: number, chapterId: string) => void;
}) {
  const [kind, setKind] = useState<OrganizerNameKind | null>(null);
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [offset, setOffset] = useState(0);
  const [chosen, setChosen] = useState<string | null>(null);
  const list = useRead<IndexedNameList>(`${kind ?? ""}|${q}|${offset}|${signature}`, () =>
    fetchIndexedNames({ kind, q, offset, limit: NAMES_PAGE }),
  );

  const filterBy = (next: OrganizerNameKind | null) => {
    setKind(next);
    setOffset(0);
  };
  const search = (event: FormEvent) => {
    event.preventDefault();
    setQ(typed.trim());
    setOffset(0);
  };
  const ready = list.state === "ready" ? list.value : null;

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-[320px] shrink-0 flex-col border-r border-(color:--c-e1d8ce) bg-(color:--c-f7f4ef)">
        <div className="shrink-0 space-y-2 border-b border-(color:--c-e1d8ce) p-3">
          <div role="group" aria-label="按种类筛" className="flex flex-wrap gap-1">
            {[null, ...ORGANIZER_NAME_KINDS].map((one) => (
              <button key={one ?? "all"} type="button" aria-pressed={kind === one} className={chip(kind === one)} onClick={() => filterBy(one)}>
                {one ?? NAME_KIND_ALL}
              </button>
            ))}
          </div>
          <form className="flex items-center gap-2" onSubmit={search}>
            <input
              type="search"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder="搜名字或叫法"
              aria-label="搜名字"
              className="min-w-0 flex-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
            />
            <button type="submit" className={pager}>
              搜
            </button>
          </form>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {list.state === "loading" && <Quiet>正在读名字表…</Quiet>}
          {list.state === "failed" && <Failed what="名字表" detail={list.detail} />}
          {ready !== null && ready.names.length === 0 && (
            <Quiet empty="names">{namesEmptyLine(status, kind !== null || q !== "" || ready.offset > 0)}</Quiet>
          )}
          {ready !== null && ready.names.length > 0 && (
            <ul aria-label="名字" className="space-y-0.5">
              {ready.names.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    aria-current={chosen === one.id ? "true" : undefined}
                    data-name-id={one.id}
                    onClick={() => setChosen(one.id)}
                    className={`flex w-full flex-col gap-0.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition ${
                      chosen === one.id ? "bg-white text-(color:--c-273331) shadow-sm" : "text-(color:--c-5c554e) hover:bg-(color:--c-efe9e0)"
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate font-medium">{one.canonical}</span>
                      <span className="shrink-0 rounded-md bg-(color:--c-f2ede6) px-1.5 py-0.5 text-[11px] text-(color:--c-8a8078)">{one.kind}</span>
                    </span>
                    <span className="text-[11px] text-(color:--c-8d8277)">
                      {nameSpanLine(one)} · {nameCardLabel(one.cardId)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {ready !== null && (
          <Pager label="名字翻页" offset={ready.offset} shown={ready.names.length} total={ready.total} size={NAMES_PAGE} unit="个" onPage={setOffset} />
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        {chosen === null ? (
          <div className="px-6 py-5">
            <Quiet>点左边一个名字，看它的全部叫法和出现在哪。</Quiet>
          </div>
        ) : (
          <NameDetail key={chosen} id={chosen} signature={signature} onChapter={onChapter} />
        )}
      </div>
    </div>
  );
}

function NameDetail({ id, signature, onChapter }: { id: string; signature: string; onChapter: (number: number, chapterId: string) => void }) {
  const [offset, setOffset] = useState(0);
  const detail = useRead<IndexedNameDetail>(`${id}|${offset}|${signature}`, () => fetchIndexedName(id, { offset, limit: OCCURRENCES_PAGE }));
  if (detail.state === "loading") return <div className="px-6 py-5"><Quiet>正在读这个名字…</Quiet></div>;
  if (detail.state === "failed") return <div className="px-6 py-5"><Failed what="这个名字" detail={detail.detail} /></div>;
  const name = detail.value;
  return (
    <>
      <section aria-label={`「${name.canonical}」`} data-name-detail={name.id} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5 text-[13px] leading-6 text-(color:--c-3f3934)">
        <div className="flex items-center gap-2">
          <h3 className="font-serif text-[16px] font-semibold text-(color:--c-273331)">{name.canonical}</h3>
          <span className="rounded-md bg-(color:--c-f2ede6) px-1.5 py-0.5 text-[11px] text-(color:--c-8a8078)">{name.kind}</span>
          <span className="text-[11px] text-(color:--c-8d8277)">{nameCardLabel(name.cardId)}</span>
        </div>
        <div>
          <h4 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">全部叫法</h4>
          <p data-name-aliases="">{name.aliases.length === 0 ? "（只有这一个叫法）" : name.aliases.join("、")}</p>
        </div>
        <div>
          <h4 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">出现在哪</h4>
          <p className="mb-1 text-[12px] text-(color:--c-8d8277)">{nameSpanLine(name)}</p>
          {name.occurrences.length === 0 ? (
            <p className="text-(color:--c-a1968b)">（没有）</p>
          ) : (
            <ol aria-label="出现处" className="space-y-1.5">
              {name.occurrences.map((one) => (
                <li key={`${one.chapterId}:${one.paragraphNo}`} className="space-y-0.5">
                  <Place place={one} onChapter={onChapter} />
                  <p className="text-[12px] leading-5 text-(color:--c-6f665e)">{one.excerpt}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      </section>
      <Pager label="出现处翻页" offset={name.offset} shown={name.occurrences.length} total={name.count} size={OCCURRENCES_PAGE} unit="处" onPage={setOffset} />
    </>
  );
}

// ─── 伏笔 ────────────────────────────────────────────────────────────────────────────────────────────────

export function ThreadsTab({ status, signature, onChapter }: {
  status: OrganizerStatus | null;
  signature: string;
  onChapter: (number: number, chapterId: string) => void;
}) {
  const [which, setWhich] = useState<LedgerThreadStatus>("open");
  const [typed, setTyped] = useState("");
  const [before, setBefore] = useState<number | null>(null);
  const [offset, setOffset] = useState(0);
  const list = useRead<LedgerThreadList>(`${which}|${before ?? ""}|${offset}|${signature}`, () =>
    fetchLedgerThreads({ status: which, before, offset, limit: THREADS_PAGE }),
  );

  const show = (next: LedgerThreadStatus) => {
    setWhich(next);
    setOffset(0);
  };
  const upTo = (event: FormEvent) => {
    event.preventDefault();
    const n = Number(typed);
    setBefore(typed.trim() === "" || !Number.isInteger(n) || n < 1 ? null : n);
    setOffset(0);
  };
  const ready = list.state === "ready" ? list.value : null;
  const ledgerError = status?.threads.lastError ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-(color:--c-e1d8ce) px-6 py-4 text-[12px] leading-5 text-(color:--c-8d8277)">
        {ready !== null && (
          <div data-threads-head="" className="space-y-0.5">
            <p className="text-[13px] text-(color:--c-3f3934)">
              {ready.progress}
              {before !== null && ready.asOf !== null && `（看到${organizerChapterLabel(ready.asOf.chapterNumber, ready.asOf.title)}为止）`}
            </p>
            {ready.stoppedAt !== null && <p data-threads-stopped="">{ledgerStoppedLine(ready.stoppedAt)}</p>}
            {ready.recordedThrough !== null && <p data-threads-counts="">{ledgerCountsLine(ready)}</p>}
          </div>
        )}
        {ledgerError !== null && (
          <div data-threads-error="" className="text-(color:--c-9a5a00)">
            <p>{ledgerErrorLine(ledgerError.message)}</p>
            <FailureDetail detail={ledgerError.detail} />
          </div>
        )}
        <p data-threads-note="">{THREADS_NOTE}</p>
        <div className="flex flex-wrap items-center gap-3">
          <div role="group" aria-label="看哪些伏笔" className="flex gap-1 rounded-lg bg-(color:--c-f2ede6) p-0.5">
            {LEDGER_THREAD_STATUSES.map((one) => (
              <button key={one} type="button" aria-pressed={which === one} className={chip(which === one)} onClick={() => show(one)}>
                {THREAD_STATUS_LABELS[one]}
              </button>
            ))}
          </div>
          <form className="flex items-center gap-2" onSubmit={upTo}>
            <input
              type="number"
              min={1}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder="第几章"
              aria-label="到第几章为止"
              className="w-24 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
            />
            <button type="submit" className={pager}>
              到这一章为止
            </button>
          </form>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {list.state === "loading" && <Quiet>正在读伏笔…</Quiet>}
        {list.state === "failed" && <Failed what="伏笔" detail={list.detail} />}
        {ready !== null && ready.threads.length === 0 && <Quiet empty="threads">{threadsEmptyLine(ready, status)}</Quiet>}
        {ready !== null && ready.threads.length > 0 && (
          <ol aria-label="伏笔" className="space-y-2">
            {ready.threads.map((one) => (
              <li key={one.id} data-thread-state={one.state} className="rounded-lg border border-(color:--c-ece4d9) bg-white px-3 py-2 text-[13px] leading-6 text-(color:--c-3f3934)">
                <p>
                  {one.text}
                  {one.state === "resolved" && <span className="ml-2 rounded-md bg-(color:--c-e7efe9) px-1.5 py-0.5 text-[11px] text-(color:--c-3d6b55)">已回收</span>}
                </p>
                <p data-thread-opened="" className="text-[12px] text-(color:--c-8d8277)">
                  {THREAD_OPENED_LEAD}
                  <Place place={one.opened} onChapter={onChapter} />
                </p>
                {one.resolved !== null && (
                  <p data-thread-resolved="" className="text-[12px] text-(color:--c-8d8277)">
                    {THREAD_RESOLVED_LEAD}
                    <Place place={one.resolved} onChapter={onChapter} />
                  </p>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>
      {ready !== null && (
        <Pager label="伏笔翻页" offset={ready.offset} shown={ready.threads.length} total={ready.total} size={THREADS_PAGE} unit="件" onPage={setOffset} />
      )}
    </div>
  );
}

// ─── 全书地图 ────────────────────────────────────────────────────────────────────────────────────────────

export function MapTab({ status, signature, onChapter }: {
  status: OrganizerStatus | null;
  signature: string;
  onChapter: (number: number, chapterId: string | null) => void;
}) {
  const map = useRead<BookMap>(signature, fetchBookMap);
  if (map.state === "loading") return <div className="px-6 py-5"><Quiet>正在读全书地图…</Quiet></div>;
  if (map.state === "failed") return <div className="px-6 py-5"><Failed what="全书地图" detail={map.detail} /></div>;
  const value = map.value;
  const empty = mapEmptyLine(value, status);
  const omitted = mapOmittedLine(value);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-map-head="" className="shrink-0 space-y-0.5 border-b border-(color:--c-e1d8ce) px-6 py-4 text-[12px] leading-5 text-(color:--c-8d8277)">
        <p className="text-[13px] text-(color:--c-3f3934)">{value.progress}</p>
        {(value.stale > 0 || value.pending > 0) && <p>{`过期 ${value.stale} 段 · 还没做 ${value.pending} 段`}</p>}
        {empty !== null && <p data-map-empty="">{empty}</p>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {value.segments.length > 0 && (
          <ol aria-label="全书地图" className="space-y-2">
            {value.segments.map((one) => (
              <SegmentRow key={one.id} segment={one} maxChars={value.maxChars} onChapter={onChapter} />
            ))}
          </ol>
        )}
        {omitted !== null && <Quiet empty="map-omitted">{omitted}</Quiet>}
      </div>
    </div>
  );
}

function SegmentRow({ segment, maxChars, onChapter }: {
  segment: MapSegment;
  maxChars: number;
  onChapter: (number: number, chapterId: string | null) => void;
}) {
  const mark = MAP_STATE_LABELS[segment.state];
  return (
    <li
      data-map-segment={segment.id}
      data-map-state={segment.state}
      data-map-cut={segment.cut ? "true" : "false"}
      className="rounded-lg border border-(color:--c-ece4d9) bg-white px-3 py-2 text-[13px] leading-6 text-(color:--c-3f3934)"
    >
      <p className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          data-jump-chapter-number={segment.fromChapter}
          onClick={() => onChapter(segment.fromChapter, null)}
          className="rounded font-medium text-(color:--c-3d6b8a) underline decoration-(color:--c-c9d6df) underline-offset-2 hover:decoration-(color:--c-3d6b8a)"
        >
          {segmentRangeLabel(segment)}
        </button>
        {segment.volumeTitle !== null && <span className="text-[12px] text-(color:--c-8d8277)">{segment.volumeTitle}</span>}
        {mark !== null && (
          <span
            data-map-mark={segment.state}
            title={segment.state === "stale" ? MAP_STALE_NOTE : undefined}
            className={`rounded-md px-1.5 py-0.5 text-[11px] ${segment.state === "stale" ? "bg-(color:--c-fdf1e6) text-(color:--c-9a5a00)" : "bg-(color:--c-f2ede6) text-(color:--c-8a8078)"}`}
          >
            {mark}
          </span>
        )}
        {segment.cut && (
          <span data-map-mark="cut" title={mapCutNote(maxChars)} className="rounded-md bg-(color:--c-f2ede6) px-1.5 py-0.5 text-[11px] text-(color:--c-8a8078)">
            {MAP_CUT_LABEL}
          </span>
        )}
      </p>
      <p data-map-summary="" className={segment.summary === null ? "text-(color:--c-a1968b)" : undefined}>
        {segment.summary ?? "（还没做）"}
      </p>
      {segment.state === "stale" && <p className="text-[12px] text-(color:--c-9a5a00)">{MAP_STALE_NOTE}</p>}
      {segment.error !== null && (
        <div data-map-error="" className="text-[12px] text-(color:--c-9a5a00)">
          <p>{mapSegmentErrorLine(segment.error)}</p>
          <FailureDetail detail={segment.error.detail} />
        </div>
      )}
    </li>
  );
}
