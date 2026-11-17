import { useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { FailureDetail } from "../agent/FailureDetail";
import { ParagraphLink, ParagraphLinkContext, type ParagraphLinks } from "../agent/paragraphLinks";
import {
  fetchOrganizerChapters,
  ORGANIZER_NAME_KINDS,
  type OrganizerChapter,
  type OrganizerChapters,
  type OrganizerStatus,
} from "../api/organizer";
import { LAYER } from "../layers";
import { Glyph } from "../ui";
import { focusables, trapTarget } from "./focusTrap";
import { MapTab, NamesTab, ThreadsTab } from "./IndexViewerTabs";
import {
  INDEX_LAYER_TITLE,
  INDEX_VIEWER_TABS,
  type IndexViewerTab,
  ORGANIZER_STATE_LABELS,
  organizerChapterLabel,
  organizerTimeLabel,
  paragraphRangeLabel,
  STALE_CHAPTER_NOTE,
} from "./panel";

/**
 * 索引层的只读翻看（作者 10-26：「整理出来的内容用户能翻看，但是目前仅只读即可」；「整理层改名叫索引层」）。
 *
 * 入口是设置「模型」那一页「索引层」那一节的「翻看索引层」（`IndexSection`）：开一个大窗，不占创作页的地方。几件这里要做对的事：
 *
 * - **四块**（第 2d 步）：各章（这一个文件）、名字、伏笔、全书地图（`IndexViewerTabs.tsx`）。顶上一排分块，缺省在各章；另三块里点「第 N 章」
 *   回到各章那一块、选中那一章（`openChapter`）。
 * - **一律只读。** 窗里能按的只有：分块、关窗、搜章名、跳到第几章、翻页、点一章、点段号跳到正文；另三块是筛、搜、翻页、点开一个名字、点章。没有编辑、
 *   没有删除、没有重新索引这一章——索引层是后台按正文自己维护的（只给 AI 用），作者要改的是正文；`IndexViewer.test.tsx` 按「窗里一共有哪些控件」
 *   整张比，多一个口子就红；`indexViewerTabs.test.tsx` 四块点一遍数请求，只许 GET。
 * - **几百章的书要能用**：按页要（一页 `PAGE_SIZE` 章，后端一次最多给 100），不一次拉全书；搜章名、跳到第几章都落到那一章所在的那一页。
 *   章名从打开着的书里搜（`book`，同章树的章号：全书第几章，和后端的书序是同一套——`ParagraphLinkHost` 也靠这一条），不为了搜把全书的索引拉一遍。
 * - **关键事件、埋下 / 回收的段号点一下跳到正文**，画的是回复里段落链接那一颗（`ParagraphLink`，`agent/paragraphLinks.tsx`），**不另写一份**。
 *   点了先关这个窗、再关设置框（`onLeave`），然后交给外面那一层跳（`session.jumpToParagraphs`）：不关的话，跳是跳了，正文压在两层框底下看不见。
 * - **过期的那几章写清「这是改之前的样子」**，段号是改之前那一版的，点过去会对不上，所以那几章的段号不画成链接（`STALE_CHAPTER_NOTE`）。
 * - **跟着进度刷新**：设置那一节每 5 秒问一次进度（`ORGANIZER_POLL_MS`），交进来的 `status` 变了（某一章做完了、改过的那一章变过期了），就把
 *   这一页重读一遍。这个窗自己不起定时器：关了设置，它也跟着没了。
 * - **键盘**：Esc 只关这个窗（不连设置框一起关），Tab 只在这个窗里转。两样都装在 `window` 的捕获阶段、不往下传：设置框自己那一套挂在
 *   `document` 上（`SettingsModal`），传下去的话，Esc 会把设置框一起关掉、Tab 会被它拉回设置框里。
 */

/** 一页几章。后端一次最多给 `ORGANIZER_CHAPTER_PAGE_LIMIT`（100）章；50 章一页，一屏列表翻两三下就到底，回包也不大（每章带着摘要和几条事件）。 */
export const PAGE_SIZE = 50;

/** 搜章名最多列几条：再多就该多打几个字了。 */
const SEARCH_LIMIT = 20;

/** 打开着的书里的一章：全书第几章、标题（同章树）。 */
export type BookChapter = { id: string; number: number; title: string };

type Page =
  | { state: "loading" }
  | { state: "ready"; page: OrganizerChapters }
  | { state: "failed"; detail: string };

/** 选中的是哪一章：全书第几章；从搜章名点过来的还带着 id，先按 id 认（同一个号对不上 id 时以 id 为准）。 */
type Selection = { index: number; chapterId: string | null } | null;

/** 第 `n` 章在哪一页：那一页从第几章起。 */
function pageStart(n: number): number {
  return Math.floor((Math.max(1, n) - 1) / PAGE_SIZE) * PAGE_SIZE + 1;
}

/** 进度里会变的那几样拼成一串：变了，这一页就重读一遍。各章、名字（名字表跟着各章的索引变）看这一串。 */
function statusSignature(status: OrganizerStatus | null): string {
  if (status === null) return "";
  return [status.chapters, status.done, status.stale, status.pending, status.failed, status.empty, status.current?.chapterId ?? "", status.lastError?.at ?? ""].join("|");
}

/** 伏笔那一块看账那一格（记到哪、停在哪、开着 / 回收几件、上一回出的错）；地图那一块看地图那一格。各看各的：地图做好一段，各章那一页不用重读。 */
function threadsSignature(status: OrganizerStatus | null): string {
  if (status === null) return "";
  const { through, stoppedAt, open, resolved, lastError } = status.threads;
  return [through?.chapterId ?? "", stoppedAt?.chapterId ?? "", stoppedAt?.reason ?? "", open, resolved, lastError?.at ?? lastError?.code ?? ""].join("|");
}

function mapSignature(status: OrganizerStatus | null): string {
  if (status === null) return "";
  const { done, stale, pending, total } = status.map;
  return [done, stale, pending, total].join("|");
}

export function IndexViewer({
  status,
  book,
  onClose,
  onLeave,
}: {
  /** 设置那一节最近一次问到的进度；变了就重读这一页。 */
  status: OrganizerStatus | null;
  /** 打开着的书的章（搜章名用）；没有就不给搜。 */
  book: readonly BookChapter[] | null;
  onClose: () => void;
  /** 点段号跳到正文之前，把设置框也关掉。 */
  onLeave?: () => void;
}) {
  const [tab, setTab] = useState<IndexViewerTab>("chapters");
  const [start, setStart] = useState(1);
  const [page, setPage] = useState<Page>({ state: "loading" });
  const [selection, setSelection] = useState<Selection>(null);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState("");
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const signature = statusSignature(status);

  /*
    这一页的那几章。每一次读拿一个号，回来时不是最新的就扔掉：翻页翻得快、或者进度刷新撞上翻页，晚回来的那一页不许把新的盖回去。
    「还在不在」那一格在挂上时置真（memory：StrictMode 下先卸再挂）。
  */
  const reads = useRef(0);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    const mine = ++reads.current;
    void (async () => {
      const result = await fetchOrganizerChapters(start, start + PAGE_SIZE - 1);
      if (!alive.current || mine !== reads.current) return;
      setPage(result.ok ? { state: "ready", page: result.page } : { state: "failed", detail: result.failure.detail });
    })();
  }, [start, signature]);

  // 打开时焦点落进来（搜章名那一格；没有就关窗那颗），关了原样还给开窗的那颗按钮。同 `SettingsModal`。
  useEffect(() => {
    const opener = document.activeElement;
    const dialog = dialogRef.current;
    if (dialog !== null) (searchRef.current ?? focusables(dialog)[0] ?? dialog).focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        // 输入法选字时的 Esc 是给输入法的（同 `ime.ts`）。
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      // 不往下传：设置框那一套 Tab 会把焦点拉回它自己里面。普通的一步照旧交给浏览器，只有要绕回去时才接管。
      event.stopPropagation();
      const dialog = dialogRef.current;
      if (dialog === null) return;
      const target = trapTarget(focusables(dialog), document.activeElement, event.shiftKey);
      if (target === null) return;
      event.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  /*
    点段号：先关这个窗、再关设置框，然后照外面那一层跳。外面那一层没挂（单测里没挂、或者别处借用）就不包：段号原样是字。
  */
  const outer = useContext(ParagraphLinkContext);
  const links = useMemo<ParagraphLinks | null>(
    () =>
      outer === null
        ? null
        : {
            chapterIdOf: outer.chapterIdOf,
            open: (target) => {
              onClose();
              onLeave?.();
              outer.open(target);
            },
          },
    [outer, onClose, onLeave],
  );

  const ready = page.state === "ready" ? page.page : null;
  const shown: OrganizerChapter | null = useMemo(() => {
    if (ready === null || ready.chapters.length === 0) return null;
    if (selection !== null) {
      const byId = selection.chapterId === null ? undefined : ready.chapters.find((one) => one.chapterId === selection.chapterId);
      const byIndex = ready.chapters.find((one) => one.index === selection.index);
      const found = byId ?? byIndex;
      if (found !== undefined) return found;
    }
    return ready.chapters[0];
  }, [ready, selection]);

  const found = useMemo(() => {
    const typed = query.trim().toLowerCase();
    if (book === null || typed === "") return null;
    return book.filter((one) => one.title.toLowerCase().includes(typed)).slice(0, SEARCH_LIMIT);
  }, [book, query]);

  const goTo = (index: number, chapterId: string | null) => {
    setSelection({ index, chapterId });
    setStart(pageStart(index));
  };
  /** 另三块里点「第 N 章」：回到各章那一块、选中那一章。 */
  const openChapter = (index: number, chapterId: string | null) => {
    setTab("chapters");
    goTo(index, chapterId);
  };

  const submitJump = (event: FormEvent) => {
    event.preventDefault();
    const n = Number(jump);
    if (!Number.isInteger(n) || n < 1) return;
    const total = ready?.total ?? n;
    goTo(Math.min(n, Math.max(1, total)), null);
  };

  const pager = "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-c9c2b8)";

  return createPortal(
    /*
      flex 居中、宽高各封顶（不是 `grid place-items-center` + `max-w-full`：grid 那一格会被 1000 宽的内容撑开，`max-w-full` 量的是那一格，窄窗口里
      右边出框——900 宽的窗口里截图看见过）。
    */
    <div className={`fixed inset-0 ${LAYER.confirm} flex items-center justify-center bg-(color:--c-172c2a)/35 p-6`} onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={`${INDEX_LAYER_TITLE}（只读）`}
        tabIndex={-1}
        data-index-viewer=""
        className="flex h-full max-h-[720px] w-full max-w-[1000px] flex-col overflow-hidden rounded-2xl border border-(color:--c-d8cfc4) bg-(color:--c-fffdf9) shadow-2xl outline-none"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-(color:--c-e1d8ce) px-6 py-4">
          <div className="flex min-w-0 items-baseline gap-3">
            <span className="font-serif text-[17px] font-semibold text-(color:--c-273331)">{INDEX_LAYER_TITLE}</span>
            <span className="shrink-0 rounded-md bg-(color:--c-f2ede6) px-1.5 py-0.5 text-[11px] text-(color:--c-8a8078)">只读</span>
            {status !== null && <span className="truncate text-[12px] text-(color:--c-8d8277)">{status.progress}</span>}
          </div>
          <button
            type="button"
            aria-label={`关闭${INDEX_LAYER_TITLE}`}
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-(color:--c-8d8277) transition hover:bg-(color:--c-f5f1eb)"
          >
            <Glyph name="close" />
          </button>
        </div>

        <div role="tablist" aria-label="索引层的四块" className="flex shrink-0 gap-1 border-b border-(color:--c-e1d8ce) px-5 pt-2">
          {INDEX_VIEWER_TABS.map((one) => (
            <button
              key={one.id}
              type="button"
              role="tab"
              aria-selected={tab === one.id}
              data-index-tab={one.id}
              onClick={() => setTab(one.id)}
              className={`-mb-px rounded-t-lg border border-b-0 px-3 py-1.5 text-[13px] transition ${
                tab === one.id ? "border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) font-medium text-(color:--c-273331)" : "border-transparent text-(color:--c-8d8277) hover:text-(color:--c-3f3934)"
              }`}
            >
              {one.label}
            </button>
          ))}
        </div>

        <ParagraphLinkContext.Provider value={links}>
          {tab === "names" && <NamesTab status={status} signature={signature} onChapter={openChapter} />}
          {tab === "threads" && <ThreadsTab status={status} signature={threadsSignature(status)} onChapter={openChapter} />}
          {tab === "map" && <MapTab status={status} signature={mapSignature(status)} onChapter={openChapter} />}
          {tab === "chapters" && (
            <div className="flex min-h-0 flex-1">
              <div className="flex w-[300px] shrink-0 flex-col border-r border-(color:--c-e1d8ce) bg-(color:--c-f7f4ef)">
                <div className="shrink-0 space-y-2 border-b border-(color:--c-e1d8ce) p-3">
                  {book !== null && (
                    <input
                      ref={searchRef}
                      type="search"
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      placeholder="搜章名"
                      aria-label="搜章名"
                      className="w-full rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
                    />
                  )}
                  <form className="flex items-center gap-2" onSubmit={submitJump}>
                    <input
                      type="number"
                      min={1}
                      max={ready?.total}
                      value={jump}
                      onChange={(event) => setJump(event.target.value)}
                      placeholder="第几章"
                      aria-label="跳到第几章"
                      className="min-w-0 flex-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1.5 text-[13px] text-(color:--c-3f3934) outline-none placeholder:text-(color:--c-b5aca2)"
                    />
                    <button type="submit" className={pager}>
                      跳到
                    </button>
                  </form>
                </div>

                <div className="min-h-0 flex-1 overflow-y-auto p-2">
                  {found !== null ? (
                    found.length === 0 ? (
                      <p className="px-2 py-1.5 text-[12px] text-(color:--c-a1968b)">没有章名里带「{query.trim()}」的章。</p>
                    ) : (
                      <ul aria-label="搜到的章" className="space-y-0.5">
                        {found.map((one) => (
                          <li key={one.id}>
                            <button
                              type="button"
                              onClick={() => {
                                setQuery("");
                                goTo(one.number, one.id);
                              }}
                              className="w-full truncate rounded-lg px-2 py-1.5 text-left text-[13px] text-(color:--c-3f3934) transition hover:bg-(color:--c-efe9e0)"
                            >
                              {organizerChapterLabel(one.number, one.title)}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )
                  ) : (
                    <>
                      {page.state === "loading" && <p className="px-2 py-1.5 text-[12px] text-(color:--c-a1968b)">正在读索引层…</p>}
                      {page.state === "failed" && (
                        <p role="status" className="px-2 py-1.5 text-[12px] leading-5 text-(color:--c-9a5a00)">
                          读不到索引层：{page.detail}
                        </p>
                      )}
                      {ready !== null && (
                        <ul aria-label="各章" className="space-y-0.5">
                          {ready.chapters.map((one) => (
                            <li key={one.chapterId}>
                              <button
                                type="button"
                                aria-current={shown?.chapterId === one.chapterId ? "true" : undefined}
                                data-organizer-state={one.state}
                                onClick={() => setSelection({ index: one.index, chapterId: one.chapterId })}
                                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition ${
                                  shown?.chapterId === one.chapterId ? "bg-white text-(color:--c-273331) shadow-sm" : "text-(color:--c-5c554e) hover:bg-(color:--c-efe9e0)"
                                }`}
                              >
                                <span className="min-w-0 flex-1 truncate">{organizerChapterLabel(one.index, one.title)}</span>
                                {one.working && <span className="shrink-0 text-[11px] text-(color:--c-9a5a00)">正在索引</span>}
                                <StateBadge state={one.state} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </>
                  )}
                </div>

                {ready !== null && found === null && (
                  <div className="flex shrink-0 items-center justify-between gap-2 border-t border-(color:--c-e1d8ce) px-3 py-2 text-[12px] text-(color:--c-8d8277)">
                    <button type="button" className={pager} disabled={start <= 1} onClick={() => setStart(Math.max(1, start - PAGE_SIZE))}>
                      上一页
                    </button>
                    <span>{ready.last >= ready.first ? `第 ${ready.first}–${ready.last} 章，共 ${ready.total} 章` : `共 ${ready.total} 章`}</span>
                    <button type="button" className={pager} disabled={ready.last >= ready.total} onClick={() => setStart(start + PAGE_SIZE)}>
                      下一页
                    </button>
                  </div>
                )}
              </div>

              <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
                {ready !== null && ready.chapters.length === 0 && <p className="text-[13px] text-(color:--c-a1968b)">这本书还没有章。</p>}
                {shown !== null && <ChapterDigest chapter={shown} />}
              </div>
            </div>
          )}
        </ParagraphLinkContext.Provider>
      </div>
    </div>,
    document.body,
  );
}

function StateBadge({ state }: { state: OrganizerChapter["state"] }) {
  const tone =
    state === "done"
      ? "bg-(color:--c-e7efe9) text-(color:--c-3d6b55)"
      : state === "stale"
        ? "bg-(color:--c-fdf1e6) text-(color:--c-9a5a00)"
        : state === "failed"
          ? "bg-(color:--c-fbe9e7) text-(color:--c-a3412f)"
          : "bg-(color:--c-f2ede6) text-(color:--c-8a8078)";
  return <span className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] ${tone}`}>{ORGANIZER_STATE_LABELS[state]}</span>;
}

/**
 * 一章的索引：摘要、关键事件（带「第 a—b 段」）、出场名字（人物 / 地点 / 物品 / 其他）、埋下 / 回收的事。**只有字和段号链接，没有一个能改的口子。**
 */
function ChapterDigest({ chapter }: { chapter: OrganizerChapter }) {
  const heading = organizerChapterLabel(chapter.index, chapter.title);
  // 过期的那几章：段号是改之前那一版的，不画成链接（见文件头）。
  const linkable = chapter.state === "done";
  const range = (from: number, to: number) => {
    const label = paragraphRangeLabel(from, to);
    return linkable ? (
      <ParagraphLink chapterId={chapter.chapterId} from={from} to={to} label={label} />
    ) : (
      <span className="text-(color:--c-8d8277)">{label}</span>
    );
  };
  const hasDigest = chapter.summary !== null;

  return (
    <section aria-label={`${heading}的索引`} data-organizer-chapter={chapter.chapterId} className="space-y-4 text-[13px] leading-6 text-(color:--c-3f3934)">
      <div className="flex items-center gap-2">
        <h3 className="font-serif text-[16px] font-semibold text-(color:--c-273331)">{heading}</h3>
        <StateBadge state={chapter.state} />
        {chapter.working && <span className="text-[11px] text-(color:--c-9a5a00)">正在索引</span>}
      </div>

      {chapter.state === "stale" && (
        <p data-organizer-stale-note="" className="rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-9a5a00)">
          {STALE_CHAPTER_NOTE}
        </p>
      )}
      {chapter.state === "empty" && <p className="text-(color:--c-8d8277)">这一章还没有正文，不用索引。</p>}
      {chapter.state === "pending" && !hasDigest && <p className="text-(color:--c-8d8277)">这一章还没索引。</p>}
      {chapter.error !== null && (
        <div className="rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[12px] leading-5 text-(color:--c-9a5a00)">
          <p>
            {chapter.state === "failed"
              ? `这一章连着出错 ${chapter.error.attempts} 次，先不试了，正文再改动会重新试：${chapter.error.message}`
              : `上一次索引这一章出错了（第 ${chapter.error.attempts} 次）：${chapter.error.message}`}
          </p>
          <FailureDetail detail={chapter.error.detail} />
        </div>
      )}

      {hasDigest && (
        <>
          <div>
            <h4 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">摘要</h4>
            <p data-organizer-summary="">{chapter.summary}</p>
          </div>

          <div>
            <h4 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">关键事件</h4>
            {chapter.keyEvents.length === 0 ? (
              <p className="text-(color:--c-a1968b)">（没有）</p>
            ) : (
              <ol aria-label="关键事件" className="space-y-1">
                {chapter.keyEvents.map((event, at) => (
                  <li key={at} className="flex gap-2">
                    <span className="shrink-0">{range(event.fromParagraph, event.toParagraph)}</span>
                    <span>{event.text}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>

          <div>
            <h4 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">出场名字</h4>
            {chapter.names.length === 0 ? (
              <p className="text-(color:--c-a1968b)">（没有）</p>
            ) : (
              <dl aria-label="出场名字" className="space-y-0.5">
                {ORGANIZER_NAME_KINDS.map((kind) => {
                  const names = chapter.names.filter((one) => one.kind === kind).map((one) => one.name);
                  if (names.length === 0) return null;
                  return (
                    <div key={kind} data-organizer-name-kind={kind} className="flex gap-2">
                      <dt className="shrink-0 text-(color:--c-8d8277)">{kind}</dt>
                      <dd>{names.join("、")}</dd>
                    </div>
                  );
                })}
              </dl>
            )}
          </div>

          <Threads title="埋下的事" items={chapter.opened} range={range} />
          <Threads title="回收的事" items={chapter.resolved} range={range} />

          {chapter.model !== null && (
            <p className="text-[11px] text-(color:--c-a09585)">
              {chapter.builtAt === null ? `索引模型：${chapter.model}` : `索引模型：${chapter.model} · ${organizerTimeLabel(chapter.builtAt)}`}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Threads({
  title,
  items,
  range,
}: {
  title: string;
  items: OrganizerChapter["opened"];
  range: (from: number, to: number) => ReactNode;
}) {
  return (
    <div>
      <h4 className="mb-1 text-[12px] font-medium text-(color:--c-8d8277)">{title}</h4>
      {items.length === 0 ? (
        <p className="text-(color:--c-a1968b)">（没有）</p>
      ) : (
        <ul aria-label={title} className="space-y-1">
          {items.map((item, at) => (
            <li key={at} className="flex gap-2">
              <span className="shrink-0">{range(item.paragraph, item.paragraph)}</span>
              <span>{item.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
