import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type WheelEvent } from "react";
import type { ChangeItemView } from "../api/writes";
import { STATUS_WORD, type CardStatus } from "../statusWords";
import type { VersionDrawing } from "../types";
import type { Round } from "./rounds";
import { isLaterVersion, rootOf, saidOf, type VersionVoice } from "./versionFamilies";

/**
 * 版本卡组（作者 10-28：「点击「继续抽卡」后……新版本直接显示在提议卡片的右侧，呈横向<>切换风格。如果有下一版本或上一版本，可以在边沿看到若隐若现的
 * 痕迹，增强提示性。同时不要像图片那样切换版本不醒目，做得醒目一点」「总之要把多版本重新抽卡归并成一个thread内的感觉，而不是先后对话的取代关系」；单子
 * order-fe-reroll-version-deck）。叫法一律「版本 1」「版本 2」（~~新一版 / 上一版 / 由上一版改出~~），按钮「应用本版」「继续抽卡」「舍弃本版」「舍弃全部」
 * （作者 10-28：~~应用这一版 / 重新抽卡 / 放弃这一版 / 都不要~~）。
 *
 * - 一家几版收进一张卡组，画在**版本 1 那张卡原来的位置**；后来几版在各自那一轮里只剩一行（`VersionStub`）。
 * - 抬头一颗醒目的翻页胶囊「‹ 版本 2 / 3 ›」（提示色那一档、13px 加粗、两颗按钮 28×28、到头那一侧淡掉）；有上一版 / 下一版时卡的左 / 右边沿露出一窄条
 *   （像一叠错开放的卡），点那一窄条也翻。横向滑 200ms，`prefers-reduced-motion` 时直接换；焦点在卡组上时 ← → 也翻；触控板横着划也翻。
 * - 每一页：一行「版本 N · 状态 · 这一版怎么来的」（版本 1「最初那一版」，后来的「你说：「…」」）；这一版的卡（内容、diff、按钮，照提议卡的画法，`page`
 *   交给面板画）；「AI 说」那一轮的回复（后来那几版才有，默认露三行）。
 * - 点「继续抽卡」：马上多一页「版本 N+1 · 正在抽……」并翻过去；出来了换成那一版；没抽出来写原因、「再抽一次」「放弃这一页」。
 * - 翻到哪一版是会话里那一份（`VersionDeckState.shown`，和正文里的 live、胶囊同一份），刷新回到最新那一版，不往后端写。
 */

/** 会话那一层交过来的那几样（`ChangeListPanel` 的 `versions`）：翻到哪一版、翻、报这一家有哪几版、正在抽的那几页。 */
export type VersionDeckState = {
  /** 每一家翻到哪一版（版本 1 的 id → 那一版的 id）；没翻过的不在里面，看最新那一版。 */
  readonly shown: Readonly<Record<string, string>>;
  readonly show: (rootId: string, itemId: string) => void;
  /** 这一家有哪几版（胶囊那边换版本时会话要知道换的是哪一家）。 */
  readonly noteFamily: (rootId: string, memberIds: readonly string[]) => void;
  /** 正在抽的那几页，按「在哪一版上点的继续抽卡」认（`derivedFromItemId`）。 */
  readonly drawings: Readonly<Record<string, VersionDrawing>>;
  readonly dropDrawing: (derivedFromItemId: string) => void;
  readonly redraw: (derivedFromItemId: string) => void;
};

/**
 * 这条对话那一层（`CollabThread`）交下来的：后来那几版各是哪一轮出的、那一轮说了什么（`versionVoices`）；每一条提议是第几轮提的；正在跑的那一句拟好的话
 * 是哪一号、AI 正说到哪儿；「看这一版」（翻过去、滚到卡组）。挂在对话那一格外面，卡组、继续抽卡折成的那一行都读它。
 */
export type VersionThread = {
  readonly voices: ReadonlyMap<string, VersionVoice>;
  readonly ordinalOf: (itemId: string) => number | null;
  readonly running: { readonly requestId: number; readonly answer: string } | null;
  readonly showVersion: (rootId: string, itemId: string) => void;
};

const NO_THREAD: VersionThread = { voices: new Map(), ordinalOf: () => null, running: null, showVersion: () => undefined };

export const VersionThreadContext = createContext<VersionThread>(NO_THREAD);

export const useVersionThread = (): VersionThread => useContext(VersionThreadContext);

/** 一页上的按钮要知道的：这一家还有几版待处理（≥ 2 才给「舍弃全部」）、「舍弃全部」那一下。 */
export type DeckPageInfo = { readonly pendingCount: number; readonly rejectAll: () => void };

/** 卡组里的一页：一版，或者正在抽的那一页。 */
type Page = { readonly of: "version"; readonly item: ChangeItemView } | { readonly of: "drawing"; readonly from: string; readonly drawing: VersionDrawing };

/** 抽完了、读回来之后等多久还没有新的一版就说「没抽出来」。 */
const DONE_GRACE_MS = 3000;

const pageId = (page: Page): string => (page.of === "version" ? page.item.id : `drawing:${page.from}`);

/** 翻页胶囊：提示色那一档（`#fbf0d9` 底配 `#8b5716` 字，同交接单「待批准」那一颗），13px 加粗，左右两颗 28×28。 */
const PAGER = "inline-flex items-center rounded-full bg-[#fbf0d9] text-[#8b5716] shadow-[inset_0_0_0_1px_#efdcbc]";
const PAGER_BUTTON =
  "inline-grid h-7 w-7 place-items-center rounded-full text-[15px] leading-none transition hover:bg-[#f3e2bf] disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent";
/** 边沿那一窄条：后面那一张卡露出来的边，淡一点、带一点阴影。 */
const EDGE =
  "absolute top-3 bottom-3 w-2 border border-[#d8c9b0] bg-[#ece2d1] shadow-[0_1px_4px_rgba(80,60,30,0.18)] transition hover:bg-[#e3d5bf]";

export function VersionDeck({
  family,
  state,
  loads,
  renderPage,
  onRejectAll,
}: {
  /** 同一家的几版，按第几版排（`familyOf`）。 */
  family: readonly ChangeItemView[];
  state: VersionDeckState;
  /** 面板读回来几次了：抽完了、读回来了还没有新的一版，才说「没抽出来」。 */
  loads: number;
  renderPage: (item: ChangeItemView, info: DeckPageInfo) => ReactNode;
  onRejectAll: (item: ChangeItemView) => void;
}) {
  const thread = useVersionThread();
  const root = rootOf(family[0]);
  const memberIds = family.map((one) => one.id);
  const memberKey = memberIds.join(" ");
  const { noteFamily, show, dropDrawing, redraw } = state;
  useEffect(() => noteFamily(root, memberKey.split(" ")), [noteFamily, root, memberKey]);

  // 在这一家某一版上点的继续抽卡（几页可以同时在抽：批量继续抽卡）。
  const drawings = Object.entries(state.drawings).filter(([from]) => memberIds.includes(from));
  /**
   * 抽完了的那一刻面板读回来过几次、是什么时候：之后又读回来了还没有新的一版，就是没抽出来。那一轮停下的那一声和重读谁先到不一定——重读先到、之后
   * 再没读的话，等 3 秒也算（不让「正在抽」那一页一直转）。
   */
  const doneAt = useRef(new Map<number, { loads: number; time: number }>());
  const [, setTick] = useState(0);
  const fresh = (drawing: VersionDrawing) => family.find((one) => !drawing.knownIds.includes(one.id) && one.derivedFromItemId === drawing.from) ?? null;
  /*
    抽出来了：那一页收掉。作者还停在那一页上（跟着它、或者自己翻回来的）就翻到新那一版；**翻走了就不拽回来**——作者正看着版本 2，新的那一版到了把他翻到
    版本 3，是在他眼皮底下换页（负载下复现过：e2e 里翻到版本 2 之后被拽回版本 3）。所以抽出来那一刻那一页还留在页里（`pages` 不先滤掉），这里看此刻停的是不是它。
  */
  useEffect(() => {
    for (const [from, drawing] of drawings) {
      const made = fresh(drawing);
      if (made === null) continue;
      if (current.of === "drawing" && current.from === from) show(root, made.id);
      dropDrawing(from);
    }
  });
  for (const [, drawing] of drawings) {
    if (drawing.state === "done" && !doneAt.current.has(drawing.requestId)) doneAt.current.set(drawing.requestId, { loads, time: Date.now() });
  }
  const waitingOut = drawings.some(([, drawing]) => drawing.state === "done" && fresh(drawing) === null);
  useEffect(() => {
    if (!waitingOut) return;
    const timer = setTimeout(() => setTick((tick) => tick + 1), DONE_GRACE_MS);
    return () => clearTimeout(timer);
  }, [waitingOut]);
  const outOfTime = (drawing: VersionDrawing): boolean => {
    const done = doneAt.current.get(drawing.requestId);
    return drawing.state === "done" && done !== undefined && (done.loads < loads || Date.now() - done.time >= DONE_GRACE_MS);
  };
  const pages: Page[] = [
    ...family.map((item): Page => ({ of: "version", item })),
    ...drawings.map(([from, drawing]): Page => ({ of: "drawing", from, drawing })),
  ];

  const explicit = state.shown[root];
  // ~~`findLastIndex`~~：caniuse 不到 95%（作者 10-20 定的线），手写。
  let newestDrawing = -1;
  // 没抽出来的那一页照样停着（作者要看见「没抽出来：…」），作者自己翻走了才不跟。
  pages.forEach((page, index) => {
    if (page.of === "drawing") newestDrawing = index;
  });
  const chosen = pages.findIndex((page) => page.of === "version" && page.item.id === explicit);
  // 正在抽的那一页一出来就翻过去（单子第 4 条）；作者之后自己翻走了就照他翻的。翻过的版本不在了（删了那一轮）就看最新那一版。
  const [drawingSeen, setDrawingSeen] = useState<string | null>(null);
  const drawingKey = newestDrawing < 0 ? null : pageId(pages[newestDrawing]);
  const followDrawing = drawingKey !== null && drawingSeen !== drawingKey;
  /*
    翻到哪一版**只认会话里那一份**（`state.shown`）：胶囊上换了版本、「看这一版」，卡组都得跟着翻——这一层自己再记一份「作者翻到了哪一版」，那一份就会盖住
    别处换的（~~本地记着翻到的那一页~~）。只有正在抽的那几页不在会话里，作者翻到它们时这里记一下（`drawingPick`）。
  */
  const [drawingPick, setDrawingPick] = useState<string | null>(null);
  const pickedDrawing = drawingPick === null ? -1 : pages.findIndex((page) => pageId(page) === drawingPick);
  const at = followDrawing ? newestDrawing : pickedDrawing >= 0 ? pickedDrawing : chosen >= 0 ? chosen : family.length - 1;
  const current = pages[at];

  const go = (next: number) => {
    if (next < 0 || next >= pages.length || next === at) return;
    const page = pages[next];
    if (drawingKey !== null) setDrawingSeen(drawingKey);
    if (page.of === "drawing") {
      setDrawingPick(pageId(page));
      return;
    }
    setDrawingPick(null);
    show(root, page.item.id);
  };

  // 翻过去那一下：横向滑 200ms（作者要醒目）；系统要少动画时直接换。
  const pageRef = useRef<HTMLDivElement>(null);
  const lastAt = useRef(at);
  useLayoutEffect(() => {
    const from = lastAt.current;
    lastAt.current = at;
    const element = pageRef.current;
    if (from === at || element === null || typeof element.animate !== "function") return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const toward = at > from ? 1 : -1;
    element.animate(
      [
        { transform: `translateX(${toward * 48}px)`, opacity: 0.35 },
        { transform: "translateX(0)", opacity: 1 },
      ],
      { duration: 200, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" },
    );
  }, [at]);

  /** ← → 翻（焦点在卡组里、不在框里打字时）。 */
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, select, [contenteditable='true']") !== null) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(at - 1);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      go(at + 1);
    }
  };
  /** 触控板横着划：攒够一段才翻一页，翻完歇一下，免得一划翻到底。 */
  const swipe = useRef({ sum: 0, until: 0 });
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const now = Date.now();
    if (now < swipe.current.until) return;
    swipe.current.sum += event.deltaX;
    if (Math.abs(swipe.current.sum) < 60) return;
    const toward = swipe.current.sum > 0 ? 1 : -1;
    swipe.current = { sum: 0, until: now + 450 };
    go(at + toward);
  };

  const pendingCount = family.filter((one) => one.status === "pending").length;
  const info: DeckPageInfo = { pendingCount, rejectAll: () => onRejectAll(current.of === "version" ? current.item : family[0]) };
  const number = (index: number): number => (pages[index].of === "version" ? (pages[index] as { item: ChangeItemView }).item.versionNumber : family[family.length - 1].versionNumber + 1 + (index - family.length));
  const label = (index: number) => `版本 ${number(index)}`;
  const total = pages.length;

  return (
    <div
      data-version-deck={root}
      data-version-at={at + 1}
      data-version-total={total}
      className="outline-none"
      onKeyDown={onKeyDown}
      onWheel={onWheel}
    >
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
        <div role="group" aria-label="这一处的几个版本" data-version-pager="" className={PAGER}>
          <button type="button" aria-label={at > 0 ? `看${label(at - 1)}` : "已经是第一版"} title={at > 0 ? `看${label(at - 1)}` : undefined} disabled={at === 0} className={PAGER_BUTTON} onClick={() => go(at - 1)}>
            ‹
          </button>
          <span data-version-pager-label="" className="px-1 text-[13px] font-semibold leading-7 tabular-nums">
            版本 {number(at)} / {total}
          </span>
          <button type="button" aria-label={at < total - 1 ? `看${label(at + 1)}` : "已经是最后一版"} title={at < total - 1 ? `看${label(at + 1)}` : undefined} disabled={at === total - 1} className={PAGER_BUTTON} onClick={() => go(at + 1)}>
            ›
          </button>
        </div>
        <PageMeta page={current} number={number(at)} voice={current.of === "version" ? thread.voices.get(current.item.id) ?? null : null} />
      </div>
      <div className="relative px-2.5">
        {at > 0 && (
          <button type="button" tabIndex={-1} data-version-edge="prev" aria-label={`看${label(at - 1)}`} className={`${EDGE} left-0 rounded-l-lg border-r-0`} onClick={() => go(at - 1)} />
        )}
        {at < total - 1 && (
          <button type="button" tabIndex={-1} data-version-edge="next" aria-label={`看${label(at + 1)}`} className={`${EDGE} right-0 rounded-r-lg border-l-0`} onClick={() => go(at + 1)} />
        )}
        <div ref={pageRef} key={pageId(current)} data-version-page={pageId(current)}>
          {current.of === "version" ? (
            <>
              <ul className="space-y-2">{renderPage(current.item, info)}</ul>
              <Voice voice={thread.voices.get(current.item.id) ?? null} />
            </>
          ) : (
            <DrawingPage
              drawing={current.drawing}
              number={number(at)}
              answer={thread.running !== null && thread.running.requestId === current.drawing.requestId ? thread.running.answer : ""}
              timedOut={outOfTime(current.drawing)}
              onRedraw={() => redraw(current.from)}
              onDrop={() => {
                dropDrawing(current.from);
                setDrawingPick(null);
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** 「版本 N · 状态 · 这一版怎么来的」那一行（版本几在胶囊上，这里说状态和来历）。 */
function PageMeta({ page, number, voice }: { page: Page; number: number; voice: VersionVoice | null }) {
  if (page.of === "drawing") {
    return (
      <span data-version-meta="" className="text-[12px] leading-5 text-[#8a7f75]">
        {page.drawing.state === "failed" ? "没抽出来" : "正在抽……"}
        {page.drawing.said !== "" && <> · 你说：「{page.drawing.said}」</>}
      </span>
    );
  }
  const item = page.item;
  const status = STATUS_WORD[item.status as CardStatus] ?? "";
  const origin = number === 1 || !isLaterVersion(item) ? "最初那一版" : voice !== null && voice.said !== "" ? `你说：「${voice.said}」` : null;
  return (
    <span data-version-meta="" className="min-w-0 text-[12px] leading-5 text-[#8a7f75]">
      <span data-version-status={item.status} className="font-medium text-[#5c554e]">
        {status}
      </span>
      {origin !== null && <> · {origin}</>}
    </span>
  );
}

/** 「AI 说」：这一版那一轮 AI 说的话（后来那几版才有；那一轮只提了改动没说话就不画）。默认露三行，「展开」看全文。 */
function Voice({ voice }: { voice: VersionVoice | null }) {
  const [open, setOpen] = useState(false);
  if (voice === null || voice.reply === "") return null;
  return <Said text={voice.reply} open={open} onToggle={() => setOpen((was) => !was)} />;
}

function Said({ text, open, onToggle }: { text: string; open: boolean; onToggle: (() => void) | null }) {
  return (
    <div data-version-voice="" className="mt-2 rounded-lg bg-[#f7f3ec] px-2.5 py-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-[11px] font-medium leading-5 text-[#8d8277]">AI 说</span>
        {onToggle !== null && text.length > 60 && (
          <button type="button" data-version-voice-toggle="" className="text-[11px] text-[#8b5716] underline-offset-2 hover:underline" onClick={onToggle}>
            {open ? "收起" : "展开"}
          </button>
        )}
      </div>
      <p className={`whitespace-pre-wrap break-words text-[13px] leading-6 text-[#4a433c] ${open ? "" : "line-clamp-3"}`}>{text}</p>
    </div>
  );
}

/** 正在抽的那一页：进行中（AI 在说的话流进「AI 说」）；没抽出来写原因、「再抽一次」「放弃这一页」。 */
function DrawingPage({
  drawing,
  number,
  answer,
  timedOut,
  onRedraw,
  onDrop,
}: {
  drawing: VersionDrawing;
  number: number;
  answer: string;
  /** 那一轮回完了、读回来过了，还没有新的一版。 */
  timedOut: boolean;
  onRedraw: () => void;
  onDrop: () => void;
}) {
  const failed = drawing.state === "failed" || timedOut;
  const why = drawing.state === "failed" ? (drawing.why ?? "这一轮没有回完") : "这一轮没有给出新的一版";
  return (
    <div data-version-drawing={failed ? "failed" : "running"} className="rounded-xl border border-dashed border-[#d8cfc4] bg-[#fdfaf4] px-3 py-3">
      {failed ? (
        <>
          <p className="text-[13px] leading-6 text-[#9a5a00]">
            没抽出来：{why}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <button type="button" className="rounded-lg border border-[#d8cfc4] bg-white px-2.5 py-1 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]" onClick={onRedraw}>
              再抽一次
            </button>
            <button type="button" className="rounded px-1 py-1 text-[12px] text-[#a0958a] transition hover:text-[#5c554e]" onClick={onDrop}>
              放弃这一页
            </button>
          </div>
        </>
      ) : (
        <p className="flex items-center gap-2 text-[13px] leading-6 text-[#5c554e]">
          <span aria-hidden="true" className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-[#d8cfc4] border-t-[#8b5716]" />
          版本 {number} 正在抽……
        </p>
      )}
      {answer.trim() !== "" && <Said text={answer.trim()} open={false} onToggle={null} />}
    </div>
  );
}

/**
 * 后来那几版在各自那一轮里只剩这一行（单子第 5 条）：「版本 N 已经收进第 M 轮那张卡」+「看这一版」（翻到它、滚到卡组）。
 */
export function VersionStub({ item, head }: { item: ChangeItemView; head: ChangeItemView }) {
  const thread = useVersionThread();
  const ordinal = thread.ordinalOf(head.id);
  return (
    <div data-version-stub={item.id} className="flex flex-wrap items-baseline gap-x-2 rounded-lg bg-[#f7f3ec] px-2.5 py-1.5 text-[12px] leading-5 text-[#8a7f75]">
      <span>
        版本 {item.versionNumber} 已经收进{ordinal === null ? "前面" : `第 ${ordinal} 轮`}那张卡
      </span>
      <button type="button" data-version-show={item.id} className="text-[#8b5716] underline-offset-2 hover:underline" onClick={() => thread.showVersion(rootOf(item), item.id)}>
        看这一版
      </button>
    </div>
  );
}

/** 「你说」那一句在一行里最多露几个字。 */
const SAID_LIMIT = 24;

/**
 * 继续抽卡那一轮在对话里折成的那一行（单子第 5 条）：「第 3 轮 · 继续抽卡：「再收一点」→ 版本 2」+「看这一版」（翻到它、滚到卡组）。点这一行看那一轮原样
 * （作者的话、过程、用量都在）。占的还是那一轮的位置（`data-round-index`）：快速跳转那一条、数轮次的照旧认得它。
 */
export function RerollLine({
  round,
  ordinal,
  versions,
  onOpen,
  onShow,
}: {
  round: Round;
  ordinal: number;
  versions: readonly ChangeItemView[];
  onOpen: () => void;
  onShow: (item: ChangeItemView) => void;
}) {
  const said = saidOf(round.question);
  const clipped = Array.from(said).length > SAID_LIMIT ? `${Array.from(said).slice(0, SAID_LIMIT).join("")}…` : said;
  const last = versions[versions.length - 1];
  return (
    <article data-round-index={ordinal - 1} data-reroll-line={round.id} className="rounded-xl bg-[#f7f3ec] px-3 py-2 text-[12px] leading-5 text-[#6f655b]">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <button
          type="button"
          aria-expanded={false}
          data-reroll-open=""
          title={said === "" ? undefined : said}
          className="min-w-0 text-left transition hover:text-[#3f3934]"
          onClick={onOpen}
        >
          第 {ordinal} 轮 · 继续抽卡{clipped !== "" && <>：「{clipped}」</>} → {versions.map((one) => `版本 ${one.versionNumber}`).join("、")}
        </button>
        <button type="button" data-version-show={last.id} className="text-[#8b5716] underline-offset-2 hover:underline" onClick={() => onShow(last)}>
          看这一版
        </button>
      </div>
    </article>
  );
}
