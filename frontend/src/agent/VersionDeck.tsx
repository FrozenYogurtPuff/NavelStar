import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type WheelEvent } from "react";
import type { ChangeItemView } from "../api/writes";
import type { VersionDrawing } from "../types";
import { Chevron, Glyph, SideArrow } from "../ui";
import { ChangeLine } from "./ChangeLine";
import type { Round } from "./rounds";
import { rootOf, type VersionVoice } from "./versionFamilies";
import { useAskBlocked } from "./roundRunning";

/**
 * 作者已经手动翻离的「正在生成」页（按 `drawing.target` 身份记，跨宿主迁移重挂保留）：
 * 新一版落库后，卡组会从旧轮次迁移挂载到最新一版所在轮；若作者在生成途中已主动翻去看其他版本，新挂起来的卡组仍能识别他离开过这页，不把他拽走。
 */
const leftDrawings = new WeakSet<VersionDrawing["target"]>();

/**
 * 版本卡组（作者 10-28：「点击「继续抽卡」后……新版本直接显示在提议卡片的右侧，呈横向<>切换风格。如果有下一版本或上一版本，可以在边沿看到若隐若现的
 * 痕迹，增强提示性。同时不要像图片那样切换版本不醒目，做得醒目一点」「总之要把多版本重新抽卡归并成一个thread内的感觉，而不是先后对话的取代关系」；单子
 * order-fe-reroll-version-deck）。叫法一律「版本 1」「版本 2」（~~新一版 / 上一版 / 由上一版改出~~），按钮「应用本版」「继续抽卡」「舍弃本版」「舍弃全部」
 * （作者 10-28：~~应用这一版 / 重新抽卡 / 放弃这一版 / 都不要~~）。
 *
 * - 一家几版收进一张卡组，画在**最新一版（`host = family[family.length - 1]`）所在那一轮**（作者 2026-11-29 改定，~~版本 1 那张卡原来的位置~~）；前面旧轮次里的更早版本只剩一行跳转条（`VersionStub`），纯抽卡的中间旧轮折成 `RerollLine`。
 * - 抬头一颗醒目的翻页胶囊「‹ 版本 2 / 3 ›」，占满卡组的宽（作者 10-28 返修：「版本 a / b 的胶囊可以做成全宽」）：提示色那一档、13px 加粗，左右两颗
 *   28×28 贴两端、到头那一侧淡掉，箭头是画的（`SideArrow`），和字上下对齐；字始终居中（返修 fix2：「胶囊上的版本文字改成始终居中吧」；~~胶囊宽过 420px
 *   时靠左、紧跟着 ‹（容器查询）~~）。横向滑 200ms，`prefers-reduced-motion` 时直接换；焦点在卡组上时 ← → 也翻；触控板横着划也翻。~~有上一版 / 下一版时卡的左 / 右边沿露出
 *   一窄条，点那一窄条也翻~~（作者 10-28 返修：「版本上下的卡片阴影感不对，有割裂感……现在有胶囊切换版本也行了」，拿掉）。
 * - 每一页：停在本轮宿主版（`host`）时外层已有本轮作者气泡与 AI 回复，卡组内不重复画；翻到其他更早版本（含版本 1）时顶上靠右一个作者气泡（写那一轮作者说的话，
 *   返修：「用户修改的建议，显示在版本开头的一行，使用类似用户回复的那种文本样式」）、中间这一版的卡（内容、diff、按钮，照提议卡的画法，`page` 交给面板画）、
 *   底下「AI 说」（那一轮的回复，默认露三行）。~~一行「版本 N · 状态 · 这一版怎么来的」（版本 1「最初那一版」，后来的「你说：「…」」）~~：状态卡上有，作者的话进了气泡。
 * - 点「继续抽卡」：马上多一页「版本 N+1 · 正在生成……」并翻过去——只到这一轮的第一个字为止（返修：「这个应该显示时长很短，因为也是流式实施加载输出文本
 *   的」）：一有输出 AI 的话就流进「AI 说」、转圈缩成标题旁一个小点，提的改动出来了换成那一版，这一轮跑完小点消失；没抽出来写原因、「再抽一次」「放弃这一页」。
 * - 翻到哪一版是会话里那一份（`VersionDeckState.shown`，和正文里的 live、胶囊同一份），刷新回到最新那一版，不往后端写。
 */

/** 会话那一层交过来的那几样（`ChangeListPanel` 的 `versions`）：翻到哪一版、翻、报这一家有哪几版、正在生成的那几页。 */
export type VersionDeckState = {
  /** 每一家翻到哪一版（版本 1 的 id → 那一版的 id）；没翻过的不在里面，看最新那一版。 */
  readonly shown: Readonly<Record<string, string>>;
  readonly show: (rootId: string, itemId: string) => void;
  /** 这一家有哪几版（胶囊那边换版本时会话要知道换的是哪一家）。 */
  readonly noteFamily: (rootId: string, memberIds: readonly string[]) => void;
  /** 正在生成的那几页，按「在哪一版上点的继续抽卡」认（`derivedFromItemId`）。 */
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

/** 卡组里的一页：一版，或者正在生成的那一页。 */
type Page = { readonly of: "version"; readonly item: ChangeItemView } | { readonly of: "drawing"; readonly from: string; readonly drawing: VersionDrawing };

/** 抽完了、读回来之后等多久还没有新的一版就说「没抽出来」。 */
const DONE_GRACE_MS = 3000;

const pageId = (page: Page): string => (page.of === "version" ? page.item.id : `drawing:${page.from}`);

/**
 * 翻页胶囊：提示色那一档（`#fbf0d9` 底配 `#8b5716` 字，同交接单「待批准」那一颗），13px 加粗，左右两颗 28×28、占满卡组的宽。一行 `items-center`：两颗按钮、
 * 字那一格都是 28px 高，箭头在按钮正中（画的，上下对称），字的行高也是 28px——三样的中心在同一条线上。
 * ~~自己是容器（`@container`），宽过 420px 字靠左~~：作者 10-28 返修 fix2 改成始终居中。
 */
const PAGER = "flex w-full items-center rounded-full bg-(color:--c-fbf0d9) text-(color:--c-8b5716) shadow-[inset_0_0_0_1px_var(--c-efdcbc)]";
const PAGER_BUTTON =
  "inline-grid h-7 w-7 shrink-0 place-items-center rounded-full transition hover:bg-(color:--c-f3e2bf) disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent";
/** 「版本 2 / 3」：始终居中（~~宽过 420px 靠左、留 14px~~，返修 fix2）。 */
const PAGER_LABEL = "min-w-0 flex-1 truncate px-1 text-center text-[13px] font-semibold leading-7 tabular-nums";
/* ~~边沿那一窄条（`EDGE`）：后面那一张卡露出来的边~~——作者 10-28 返修嫌割裂，拿掉。 */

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
  const host = family[family.length - 1];
  const memberIds = family.map((one) => one.id);
  const memberKey = memberIds.join(" ");
  const { noteFamily, show, dropDrawing, redraw } = state;
  useEffect(() => noteFamily(root, memberKey.split(" ")), [noteFamily, root, memberKey]);

  // 在这一家某一版上点的继续抽卡（几页可以同时在抽：批量继续抽卡）。
  const drawings = Object.entries(state.drawings).filter(([from]) => memberIds.includes(from));
  /*
    正在生成那几页 AI 已经说了的话，按那一句拟好的话是哪一号记：这一轮跑完、新那一版还没读回来那一会儿 `thread.running` 已经空了——不记着，那一页就从「AI 说」
    缩回「正在生成」，像又从头来了一遍；没抽出来那一页也留着它。
  */
  const heard = useRef(new Map<number, string>());
  if (thread.running !== null && thread.running.answer.trim() !== "") heard.current.set(thread.running.requestId, thread.running.answer.trim());
  /**
   * 抽完了的那一刻面板读回来过几次、是什么时候：之后又读回来了还没有新的一版，就是没抽出来。那一轮停下的那一声和重读谁先到不一定——重读先到、之后
   * 再没读的话，等 3 秒也算（不让「正在生成」那一页一直转）。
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
  // 正在生成的那一页一出来就翻过去（单子第 4 条）；作者之后自己翻走了就照他翻的（用 `leftDrawings` 跨宿主迁移重挂保留）。翻过的版本不在了（删了那一轮）就看最新那一版。
  const [, setDrawingNav] = useState(0);
  const newestDrawingPage = newestDrawing < 0 ? null : pages[newestDrawing];
  const followDrawing =
    newestDrawingPage !== null && newestDrawingPage.of === "drawing" && !leftDrawings.has(newestDrawingPage.drawing.target);
  /*
    翻到哪一版**只认会话里那一份**（`state.shown`）：胶囊上换了版本、「看这一版」，卡组都得跟着翻——这一层自己再记一份「作者翻到了哪一版」，那一份就会盖住
    别处换的（~~本地记着翻到的那一页~~）。只有正在生成的那几页不在会话里，作者翻到它们时这里记一下（`drawingPick`）。
  */
  const [drawingPick, setDrawingPick] = useState<string | null>(null);
  const pickedDrawing = drawingPick === null ? -1 : pages.findIndex((page) => pageId(page) === drawingPick);
  const at = followDrawing ? newestDrawing : pickedDrawing >= 0 ? pickedDrawing : chosen >= 0 ? chosen : family.length - 1;
  const current = pages[at];

  const go = (next: number) => {
    if (next < 0 || next >= pages.length || next === at) return;
    const page = pages[next];
    if (newestDrawingPage !== null && newestDrawingPage.of === "drawing") {
      leftDrawings.add(newestDrawingPage.drawing.target);
      setDrawingNav((n) => n + 1);
    }
    if (page.of === "drawing") {
      leftDrawings.delete(page.drawing.target);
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
  const info: DeckPageInfo = { pendingCount, rejectAll: () => onRejectAll(current.of === "version" ? current.item : host) };
  const number = (index: number): number => (pages[index].of === "version" ? (pages[index] as { item: ChangeItemView }).item.versionNumber : family[family.length - 1].versionNumber + 1 + (index - family.length));
  const label = (index: number) => `版本 ${number(index)}`;
  const total = pages.length;

  return (
    <div
      data-version-deck={root}
      data-version-members={memberKey}
      data-version-at={at + 1}
      data-version-total={total}
      className="outline-none"
      onKeyDown={onKeyDown}
      onWheel={onWheel}
    >
      <div className="mb-1.5">
        <div role="group" aria-label="这一处的几个版本" data-version-pager="" className={PAGER}>
          <button type="button" aria-label={at > 0 ? `看${label(at - 1)}` : "已经是第一版"} title={at > 0 ? `看${label(at - 1)}` : undefined} disabled={at === 0} className={PAGER_BUTTON} onClick={() => go(at - 1)}>
            <SideArrow to="left" className="h-3.5 w-3.5" />
          </button>
          <span data-version-pager-label="" className={PAGER_LABEL}>
            版本 {number(at)} / {total}
          </span>
          <button type="button" aria-label={at < total - 1 ? `看${label(at + 1)}` : "已经是最后一版"} title={at < total - 1 ? `看${label(at + 1)}` : undefined} disabled={at === total - 1} className={PAGER_BUTTON} onClick={() => go(at + 1)}>
            <SideArrow to="right" className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <div ref={pageRef} key={pageId(current)} data-version-page={pageId(current)}>
        {current.of === "version" ? (
          <>
            {/* 卡组画在最新一版（host）所在轮：停在本轮宿主版时外层已有作者气泡与 AI 回复，不再重复画；翻到更早版本（含版本 1）才画那一轮的作者话与 AI 回复。 */}
            {current.item.id !== host.id && <AuthorSaid text={thread.voices.get(current.item.id)?.said ?? ""} />}
            <ul className="space-y-2">{renderPage(current.item, info)}</ul>
            {current.item.id !== host.id && <Voice voice={thread.voices.get(current.item.id) ?? null} />}
          </>
        ) : (
          <>
            <AuthorSaid text={current.drawing.said} />
            <DrawingPage
              drawing={current.drawing}
              number={number(at)}
              answer={heard.current.get(current.drawing.requestId) ?? ""}
              live={thread.running !== null && thread.running.requestId === current.drawing.requestId}
              timedOut={outOfTime(current.drawing)}
              onRedraw={() => {
                leftDrawings.delete(current.drawing.target);
                redraw(current.from);
              }}
              onDrop={() => {
                leftDrawings.delete(current.drawing.target);
                dropDrawing(current.from);
                setDrawingPick(null);
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}

/*
  ~~「版本 N · 状态 · 这一版怎么来的」那一行（`PageMeta`：版本 1「最初那一版」，后来的「你说：「…」」）~~——作者 10-28 返修：状态卡上已经有，作者的话进了
  页面顶上的气泡（`AuthorSaid`），拿掉。
*/

/**
 * 后来那几版页面顶上，作者在继续抽卡框里说的那一句（没写就是替作者说的那一句），靠右一个小气泡（作者 10-28 返修：「用户修改的建议，显示在版本开头的一行，
 * 使用类似用户回复的那种文本样式区别开来」）。样子照对话里作者那句话的气泡（`CollabRound` 的 `UserBubble`：同底色、同圆角），字小一号；前面不加「你说：」。
 */
function AuthorSaid({ text }: { text: string }) {
  if (text === "") return null;
  return (
    <div className="mb-1.5 flex justify-end">
      <p data-version-said="" className="min-w-0 max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-(color:--c-ebe2d4) px-2.5 py-1.5 text-[12px] leading-5 text-(color:--c-3a332d)">
        {text}
      </p>
    </div>
  );
}

/**
 * 「AI 说」：这一版那一轮 AI 说的话（后来那几版才有；那一轮跑完了也没说话就不画）。默认露三行，「展开」看全文。那一轮还在跑时标题旁一个小点
 * （「正在生成」那一圈转缩成的），跑完消失；这时候还没说话（先提了改动）也画出标题和那一点。
 */
function Voice({ voice }: { voice: VersionVoice | null }) {
  const [open, setOpen] = useState(false);
  if (voice === null || (voice.reply === "" && !voice.running)) return null;
  return <Said text={voice.reply} live={voice.running} open={open} onToggle={() => setOpen((was) => !was)} />;
}

function Said({ text, live, open, onToggle }: { text: string; live: boolean; open: boolean; onToggle: (() => void) | null }) {
  return (
    <div data-version-voice="" className="mt-2 rounded-lg bg-(color:--c-f7f3ec) px-2.5 py-1.5">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-medium leading-5 text-(color:--c-8d8277)">AI 说</span>
        {live && <span role="status" aria-label="还在生成" data-version-voice-live="" className="h-1.5 w-1.5 animate-pulse rounded-full bg-(color:--c-8b5716) motion-reduce:animate-none" />}
        {onToggle !== null && text.length > 60 && (
          <button type="button" data-version-voice-toggle="" className="inline-flex items-center gap-0.5 text-[11px] text-(color:--c-8b5716) underline-offset-2 hover:underline" onClick={onToggle}>
            <Chevron open={open} className="!h-[1em] !w-[1em]" />
            {open ? "收起" : "展开"}
          </button>
        )}
      </div>
      {text !== "" && <p className={`whitespace-pre-wrap break-words text-[13px] leading-6 text-(color:--c-4a433c) ${open ? "" : "line-clamp-3"}`}>{text}</p>}
    </div>
  );
}

/**
 * 正在生成的那一页（~~正在抽~~，作者 10-28 返修改叫）：这一轮还一个字都没有时是「版本 N · 正在生成……」带转圈；一有输出就换掉——AI 的话流进「AI 说」、
 * 转圈缩成标题旁一个小点（`live`），这一轮跑完小点消失。没抽出来写原因、「再抽一次」「放弃这一页」，AI 说过的话照样留着（它多半说了为什么没给）。
 */
function DrawingPage({
  drawing,
  number,
  answer,
  live,
  timedOut,
  onRedraw,
  onDrop,
}: {
  drawing: VersionDrawing;
  number: number;
  /** 这一轮 AI 已经说了的话（跑完了也留着，见 `heard`）。 */
  answer: string;
  /** 这一轮还在跑。 */
  live: boolean;
  /** 那一轮回完了、读回来过了，还没有新的一版。 */
  timedOut: boolean;
  onRedraw: () => void;
  onDrop: () => void;
}) {
  const redrawBlocked = useAskBlocked("再抽一次");
  const failed = drawing.state === "failed" || timedOut;
  const why = drawing.state === "failed" ? (drawing.why ?? "这一轮没有回完") : "这一轮没有给出新的一版";
  if (!failed && answer !== "") {
    return (
      <div data-version-drawing="running">
        <Said text={answer} live={live} open={false} onToggle={null} />
      </div>
    );
  }
  return (
    <div data-version-drawing={failed ? "failed" : "running"}>
      <div className="rounded-xl border border-dashed border-(color:--c-d8cfc4) bg-(color:--c-fdfaf4) px-3 py-3">
        {failed ? (
          <>
            <p className="text-[13px] leading-6 text-(color:--c-9a5a00)">
              没抽出来：{why}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {/* 图标（作者 11-05）：再来一版是重试、丢掉是垃圾箱，同卡上「继续抽卡」「放弃」那两颗。 */}
              {/*
                「再抽一次」会往对话里再发一轮：全自动模式在跑、有一轮还在回答时灰掉，悬停说为什么（EXP-BATCH3 单 13 · U1，`roundRunning.ts`）。~~一直按得下去~~：
                回答中按下去两轮并行，这一页「正在生成」还显示上一轮的话。
              */}
              <button
                type="button"
                data-version-redraw=""
                className="inline-flex items-center gap-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-2.5 py-1 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:opacity-40 disabled:hover:bg-white"
                disabled={redrawBlocked !== null}
                title={redrawBlocked ?? undefined}
                onClick={onRedraw}
              >
                <Glyph name="reroll" />
                再抽一次
              </button>
              <button type="button" className="inline-flex items-center gap-1 rounded px-1 py-1 text-[12px] text-(color:--c-a0958a) transition hover:text-(color:--c-5c554e)" onClick={onDrop}>
                <Glyph name="trash" />
                放弃这一页
              </button>
            </div>
          </>
        ) : (
          <p data-version-generating="" className="flex items-center gap-2 text-[13px] leading-6 text-(color:--c-5c554e)">
            <span aria-hidden="true" className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-(color:--c-d8cfc4) border-t-(color:--c-8b5716)" />
            版本 {number} · 正在生成……
          </p>
        )}
      </div>
      {failed && answer !== "" && <Said text={answer} live={false} open={false} onToggle={null} />}
    </div>
  );
}

/**
 * 旧轮次里的非最新一版只剩这一行（作者 2026-11-29 改定）：「版本 N 已经收进第 M 轮那张卡」+「看这一版」（翻到它、滚到最新轮里的卡组）。
 */
export function VersionStub({ item, host }: { item: ChangeItemView; host: ChangeItemView }) {
  const thread = useVersionThread();
  const ordinal = thread.ordinalOf(host.id);
  return (
    <div data-version-stub={item.id} className="flex flex-wrap items-baseline gap-x-2 rounded-lg bg-(color:--c-f7f3ec) px-2.5 py-1.5 text-[12px] leading-5 text-(color:--c-8a7f75)">
      <span>
        版本 {item.versionNumber} 已经收进{ordinal === null ? "后面" : `第 ${ordinal} 轮`}那张卡
      </span>
      <button type="button" data-version-show={item.id} className="inline-flex items-center gap-1 text-(color:--c-8b5716) underline-offset-2 hover:underline" onClick={() => thread.showVersion(rootOf(item), item.id)}>
        <Glyph name="jump" />
        看这一版
      </button>
    </div>
  );
}

/**
 * 继续抽卡那一轮在对话里折成的那一行：「第 2 轮 · 版本 2」（作者 10-28 返修：「显示内容太多了。直接显示第2轮·版本2就行」；~~「第 3 轮 · 继续抽卡：
 * 「再收一点」→ 版本 2」+「看这一版」~~）。样子同换档、换模型那一行（`ChangeLine`，共用那一份），整行点得动：翻到那一版、滚到卡组。行尾一个小「▾」看
 * 那一轮原样（作者的话、过程、用量都在）。占的还是那一轮的位置（`data-round-index`）：快速跳转那一条、数轮次的照旧认得它。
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
  const last = versions[versions.length - 1];
  const open = `看第 ${ordinal} 轮原样`;
  return (
    <article data-round-index={ordinal - 1} data-reroll-line={round.id}>
      <ChangeLine
        text={`第 ${ordinal} 轮 · ${versions.map((one) => `版本 ${one.versionNumber}`).join("、")}`}
        attrs={{ "data-version-show": last.id }}
        onClick={() => onShow(last)}
        after={
          <button
            type="button"
            aria-expanded={false}
            aria-label={open}
            title={open}
            data-reroll-open=""
            className="inline-grid h-5 w-5 shrink-0 place-items-center rounded text-[11px] leading-none text-(color:--c-a99e93) transition hover:bg-(color:--c-f1ebe2) hover:text-(color:--c-5c554e)"
            onClick={onOpen}
          >
            ▾
          </button>
        }
      />
    </article>
  );
}
