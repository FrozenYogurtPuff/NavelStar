import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import { defaultFolded, stepUpdate, versionRail } from "../versionRail";
import type { Tensed, Work } from "../types";
import { Caret, Glyph } from "../ui";
import { cardVersions, ORIGIN_VERSION } from "../locks";
import { LockToggle } from "./LockToggle";

const TICK_W = 84;
/** Room for the viewing tick's ring, which is drawn outside its border box. */
const RAIL_PAD = 8;

/**
 * The moment strip. Ticks along an axis, open folders drawn above it as
 * labelled range bars, and the stretch where the card is off stage greyed out.
 *
 * Fixed-width ticks rather than content-width: the bars have to line up with
 * exactly the ticks they own, and a bar whose ends drift with the length of a
 * label is worse than no bar.
 */
export function VersionRail({
  currentWork,
  card,
  viewingId,
  nowId,
  onView,
  lockCardId,
}: {
  currentWork: Work;
  card: Tensed & { fieldValues?: Record<string, Record<string, unknown>> };
  viewingId: string | null;
  nowId: string | null;
  onView: (timeId: string | null) => void;
  /**
   * 锁定（作者 10-21）：给了就在每一版上摆一颗锁（`card_version`，这张卡的 id）。哪几格算「一版」照 `cardVersions`：初始那一格是最初那一版（`origin`），
   * 别的是有描述快照或字段值的那几个时间点——轴上每个时间点都画一格，没有自己那一版的不摆锁。折起来的那一格是一组时间点，不摆。单编页给，
   * 浮窗那一份不给。
   */
  lockCardId?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    moved: boolean;
  } | null>(null);
  /** Outlives the drag, so the click the browser fires afterwards is ignored. */
  const dragged = useRef(false);
  /** 锁定：这张卡有哪几版（`cardVersions`，键是版本键：最初那一版 `origin`，别的是时间点 id）。 */
  const versions = new Set(lockCardId === undefined ? [] : cardVersions(card));

  const [folded, setFolded] = useState<Set<string>>(() =>
    defaultFolded(currentWork, viewingId),
  );

  /** Open every folder a moment sits inside, so the rail actually shows it. */
  const openAround = useCallback(
    (id: string | null) =>
      setFolded((held) => {
        const next = new Set(held);
        let at = id
          ? (currentWork.timeNodes.find((node) => node.id === id)?.parentId ??
            null)
          : null;
        let opened = false;
        while (at) {
          if (next.delete(at)) opened = true;
          at =
            currentWork.timeNodes.find((node) => node.id === at)?.parentId ??
            null;
        }
        return opened ? next : held;
      }),
    [currentWork.timeNodes],
  );

  // Following a moment from elsewhere — the outline, 回到此刻 — has to open the
  // stretch it lives in, or the author is sent to a rail that does not show it.
  useEffect(() => {
    // Mid-drag is the exception: opening a stretch here would slide the ticks
    // out from under the pointer. The drop does the opening instead.
    if (drag.current) return;
    openAround(viewingId);
  }, [viewingId, openAround]);

  const { ticks, bands } = versionRail(
    currentWork,
    card,
    viewingId,
    nowId,
    folded,
  );
  const bandRows = bands.length
    ? Math.max(...bands.map((band) => band.depth)) + 1
    : 0;

  const back = stepUpdate(currentWork, card, viewingId, -1);
  const ahead = stepUpdate(currentWork, card, viewingId, 1);

  const step = (to: string | null | undefined, label: string, glyph: string) => (
    <button
      type="button"
      aria-label={label}
      disabled={to === undefined}
      onClick={() => to !== undefined && onView(to)}
      className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg border text-[16px] transition ${
        to === undefined
          ? "cursor-default border-(color:--c-eee5da) text-(color:--c-d3cabf)"
          : "border-(color:--c-ded4c9) bg-white text-(color:--c-8b7f72) hover:border-(color:--c-c69745) hover:text-(color:--c-5a5149)"
      }`}
    >
      {glyph}
    </button>
  );

  /**
   * The tick a pointer is over. Ticks are a fixed width, so this is division —
   * and reading the track's box each time is what makes it work while the axis
   * is scrolled sideways.
   */
  const tickAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || ticks.length === 0) return null;
    const index = Math.floor((clientX - box.left) / TICK_W);
    return ticks[Math.min(Math.max(index, 0), ticks.length - 1)];
  };

  /**
   * Dragging the cursor. The cursor alone is the handle — press anywhere else
   * and the axis still scrolls, which on a touch screen is the only way to
   * reach the moments off the edge. Dropping snaps to whichever tick the
   * pointer was let go over, because a tick is the only thing there is to be
   * between.
   */
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    // Every press on the axis lands here, which is the place to forget the
    // last drag: otherwise a drag whose click the browser never delivers
    // leaves the guard armed and eats the next real click.
    dragged.current = false;
    if (event.button > 0 || drag.current) return;
    const under = tickAt(event.clientX);
    if (!under?.viewing) return;
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      moved: false,
    };
  };

  const moveDrag = (event: PointerEvent<HTMLDivElement>) => {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    if (!held.moved) {
      // A few pixels of slop, so a click that trembles stays a click.
      if (Math.abs(event.clientX - held.startX) < 3) return;
      held.moved = true;
      dragged.current = true;
      // Captured only once it is really a drag: taking the pointer on press
      // would swallow the click that opens a folded stretch.
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
    const under = tickAt(event.clientX);
    if (under && under.id !== viewingId) onView(under.id);
  };

  const endDrag = (event: PointerEvent<HTMLDivElement>) => {
    const held = drag.current;
    if (!held || held.pointerId !== event.pointerId) return;
    // Capture is released implicitly by pointerup / pointercancel; asking for
    // it back by hand is what throws once the pointer is already gone.
    drag.current = null;
    if (!held.moved) return;

    const under = tickAt(event.clientX);
    if (!under) return;
    if (under.id !== viewingId) onView(under.id);
    // A folded tick stands for a whole stretch, so being dropped on means
    // being dropped *into* it: it opens, and the cursor lands on the first
    // moment inside rather than on a folder pretending to be a moment.
    openAround(under.id);
  };

  const toggle = (id: string) =>
    setFolded((held) => {
      const next = new Set(held);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="rounded-xl border border-(color:--c-e4ddd5) bg-(color:--c-faf7f1) px-3 pb-2 pt-2.5">
      <div className="mb-1.5 flex items-center justify-end text-[12px] text-(color:--c-a0958a)">
        {/* Back to whatever moment the manuscript is at — the point of the
            world page following the caret rather than keeping its own clock. */}
        <button
          type="button"
          aria-label="回到此刻"
          disabled={viewingId === nowId}
          onClick={() => onView(nowId)}
          className={`rounded-md px-2 py-0.5 text-[14px] transition ${
            viewingId === nowId
              ? "cursor-default text-(color:--c-c2b6a9)"
              : "text-(color:--c-9a5a00) hover:bg-white"
          }`}
        >
          {/* ~~`⟳` 字符~~：画的（`refresh`，UIPOLISH 2）。 */}
          <span className="inline-flex items-center gap-1">
            <Glyph name="refresh" className="text-[14px]" />
            回到此刻
          </span>
        </button>
      </div>
      <div className="flex items-center gap-2">
        {step(back, "上一个更新版本", "<<")}
        {/* One scroller for bars and ticks together, so they stay aligned. */}
        {/* Padded on both sides, not just below: the cursor's ring and shadow
            are drawn outside its border box, and a scroller clips whatever
            leaves its padding box — which took the top off the ring. */}
        {/* 轴自己横着滚（`data-scrolls-x`）：世界观那一块被挤窄时（`paneFit.ts`）只是露出的时间点少几个，页面不横滚。 */}
        <div data-scrolls-x="" className="min-w-0 flex-1 overflow-x-auto pb-2 pt-2">
          <div
            style={{
              width: ticks.length * TICK_W + RAIL_PAD * 2,
              paddingLeft: RAIL_PAD,
              paddingRight: RAIL_PAD,
            }}
          >
          {Array.from({ length: bandRows }, (_, row) => (
            <div key={row} className="relative mb-1 h-5">
              {bands
                .filter((band) => band.depth === row)
                .map((band) => (
                  <button
                    key={band.id}
                    type="button"
                    aria-label={`折叠 ${band.title}`}
                    onClick={() => toggle(band.id)}
                    style={{
                      left: band.from * TICK_W + 3,
                      width: (band.to - band.from + 1) * TICK_W - 6,
                    }}
                    className="absolute flex h-5 items-center gap-1 truncate rounded border border-(color:--c-e0d6c9) bg-white/70 px-2 text-[12px] text-(color:--c-8b8177) transition hover:border-(color:--c-c69745)"
                  >
                    <Caret open className="text-[13px] text-(color:--c-8d8277)" />
                    <span className="truncate">{band.title}</span>
                  </button>
                ))}
            </div>
          ))}

          {/*
            锁定（作者 10-21）：每一版的锁叠在那一格右上角，但不放进「版本轴」那一组里（`role="group"` 里只有刻度——拖、量、数刻度都认它们），
            另起一层叠在上面（`group/rail`：指到这条轴，没锁的那几颗才淡淡显出来）。指针按在锁上不起拖：锁不在轴那一层里，`pointerdown` 到不了它。
          */}
          <div className="group/rail relative">
          <div
            role="group"
            aria-label="版本轴"
            ref={track}
            onPointerDown={startDrag}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="relative flex"
          >
            {ticks.map((tick, index) => {
              const label = tick.folded
                ? `展开 ${tick.title}`
                : `查看 ${tick.title}${tick.updated ? " · 更新" : ""}`;
              return (
                <button
                  key={`${tick.id ?? "initial"}-${index}`}
                  type="button"
                  aria-label={label}
                  /*
                    正在看的是哪一个，**只剩这里说得出来**。轨上方那句「正在看
                    X」撤掉之后，选中态就只剩下高亮环与加粗——两样都是纯视觉的，
                    读屏用户听不到，测试也问不到。`aria-current` 把它变回一件可以
                    被问到的事，而不是只有看得见的人才知道的事。
                  */
                  aria-current={tick.viewing ? "true" : undefined}
                  onClick={() => {
                    if (dragged.current) {
                      dragged.current = false;
                      return;
                    }
                    if (tick.folded) toggle(tick.folded.id);
                    else onView(tick.id);
                  }}
                  style={{
                    width: TICK_W,
                    // Only the handle takes the touch gesture; everywhere else
                    // it stays with the scroller.
                    touchAction: tick.viewing ? "none" : undefined,
                  }}
                  className={`flex shrink-0 flex-col items-center gap-1 rounded-lg px-1 py-1.5 transition ${
                    tick.viewing
                      ? "cursor-grab bg-white shadow-sm ring-1 ring-(color:--c-c69745) active:cursor-grabbing"
                      : "hover:bg-white/70"
                  } ${tick.onStage ? "" : "opacity-45"}`}
                >
                  {tick.folded ? (
                    /* A dashed dot and a small count did not read as «this
                       opens». A closed caret does. */
                    <Caret
                      open={false}
                      className={`text-[13px] ${tick.updated ? "text-(color:--c-b87819)" : "text-(color:--c-8d8277)"}`}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className={`h-2.5 w-2.5 rounded-full border ${
                        tick.updated
                          ? "border-(color:--c-8b5716) bg-(color:--c-b87819)"
                          : "border-(color:--c-c2b6a9) bg-transparent"
                      }`}
                    />
                  )}
                  <span
                    className={`w-full truncate text-center text-[12px] ${
                      tick.viewing
                        ? "font-medium text-(color:--c-4a4139)"
                        : "text-(color:--c-8b8177)"
                    }`}
                  >
                    {tick.title}
                  </span>
                  <span className="h-3 text-[10px] leading-3">
                    {tick.now ? (
                      <span className="text-(color:--c-9a5a00)">此刻</span>
                    ) : tick.folded ? (
                      <span className="text-(color:--c-8d8277)">
                        {tick.folded.points}
                      </span>
                    ) : null}
                  </span>
                </button>
              );
            })}
          </div>
          {lockCardId !== undefined && (
            <div className="pointer-events-none absolute inset-0">
              {ticks.map((tick, index) => {
                const versionKey = tick.id === null ? ORIGIN_VERSION : tick.id;
                // 折起来的那一格是一组时间点、不是一版；轴上没有自己那一版的时间点也不摆。
                if (tick.folded || !versions.has(versionKey)) return null;
                return (
                  <span key={`lock-${versionKey}`} className="absolute top-0.5" style={{ left: (index + 1) * TICK_W - 22 }}>
                    <LockToggle
                      target={{ kind: "card_version", id: lockCardId, versionKey }}
                      reveal="group-hover/rail:opacity-60"
                      className="pointer-events-auto"
                    />
                  </span>
                );
              })}
            </div>
          )}
          </div>
          </div>
        </div>
        {step(ahead, "下一个更新版本", ">>")}
      </div>

      {/* 图例窄了整颗换行，不把「更新」拆成一字一行（世界观那一块被挤窄时，`paneFit.ts`）。 */}
      <div className="flex items-center justify-between text-[12px] text-(color:--c-8d8277)">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="inline-block h-2 w-2 rounded-full bg-(color:--c-b87819)" />
            更新
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap">
            <span className="inline-block h-2 w-2 rounded-full border border-(color:--c-c2b6a9)" />
            不变
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap opacity-45">
            <span className="inline-block h-2 w-2 rounded-full border border-(color:--c-c2b6a9)" />
            未登场 / 已退场
          </span>
        </span>
      </div>
    </div>
  );
}
