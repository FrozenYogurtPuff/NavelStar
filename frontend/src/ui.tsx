import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";

const glyphs: Record<string, string> = {
  book: "▥",
  write: "✎",
  plan: "⌘",
  world: "◌",
  search: "⌕",
  settings: "⚙",
  plus: "+",
  arrow: "↗",
  back: "←",
  forward: "→",
  close: "×",
  more: "···",
  clock: "◷",
  history: "↺",
  spark: "✦",
  link: "⌁",
  check: "✓",
  filter: "≡",
  file: "▤",
  export: "⇩",
  import: "⇧",
  target: "⊙",
  note: "▱",
};

export function Glyph({
  name,
  className = "",
}: {
  name: string;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={`inline-flex leading-none ${className}`}>
      {glyphs[name] ?? "·"}
    </span>
  );
}

export function Kicker({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`text-[10px] font-semibold uppercase tracking-[0.18em] ${className}`}
    >
      {children}
    </div>
  );
}

export function Tag({
  children,
  tone = "neutral",
  className = "",
}: {
  children: ReactNode;
  tone?: "neutral" | "accent" | "green" | "pink" | "dark" | "paper";
  className?: string;
}) {
  const tones = {
    neutral: "bg-black/[0.05] text-current/60",
    accent: "bg-[#f4b942]/20 text-[#9a5a00]",
    green: "bg-emerald-700/10 text-emerald-800",
    pink: "bg-rose-700/10 text-rose-800",
    dark: "bg-white/10 text-white/70",
    paper: "bg-[#55483f]/[0.08] text-[#55483f]/70",
  };
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-1 text-[10px] font-medium ${tones[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function TinyButton({
  children,
  className = "",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] transition ${className}`}
    >
      {children}
    </button>
  );
}

export function Rule({ className = "" }: { className?: string }) {
  return <div className={`h-px bg-current opacity-10 ${className}`} />;
}

export function Meter({ value, className = "" }: { value: number; className?: string }) {
  return (
    <div className={`h-1.5 overflow-hidden rounded-full bg-current/10 ${className}`}>
      <div
        className="h-full rounded-full bg-current/60 transition-all"
        style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
      />
    </div>
  );
}

/**
 * A horizontally scrolling pane with a scrollbar that stays put.
 *
 * The platform's own bar is an overlay: it fades out when idle, so a pane
 * whose content runs past its right edge just looks cut off and the author has
 * no reason to think there is more. `::-webkit-scrollbar` cannot opt out of
 * that here — the rules apply but reserve no space and still fade — so the bar
 * is drawn instead. It appears only when there is something to reach.
 */
export function ScrollXPane({
  children,
  className = "",
  innerClassName = "",
}: {
  children: ReactNode;
  className?: string;
  innerClassName?: string;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState({ visible: 0, total: 0, offset: 0 });

  const measure = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    setMetrics({
      visible: element.clientWidth,
      total: element.scrollWidth,
      offset: element.scrollLeft,
    });
  }, []);

  useLayoutEffect(() => {
    measure();
    const element = viewport.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    Array.from(element.children).forEach((child) => observer.observe(child));
    return () => observer.disconnect();
  }, [measure]);

  const overflowing = metrics.total > metrics.visible + 1;
  const thumbRatio = overflowing ? metrics.visible / metrics.total : 1;
  const maxOffset = Math.max(1, metrics.total - metrics.visible);

  const dragTo = (clientX: number, track: HTMLElement, grabbed: number) => {
    const bounds = track.getBoundingClientRect();
    const thumbWidth = bounds.width * thumbRatio;
    const travel = Math.max(1, bounds.width - thumbWidth);
    const next = (clientX - bounds.left - grabbed) / travel;
    if (viewport.current) {
      viewport.current.scrollLeft = Math.max(0, Math.min(1, next)) * maxOffset;
    }
  };

  return (
    <div className={`flex min-h-0 min-w-0 flex-col ${className}`}>
      <div
        ref={viewport}
        onScroll={measure}
        className={`min-h-0 min-w-0 flex-1 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${innerClassName}`}
      >
        {children}
      </div>
      {overflowing && (
        <div
          role="scrollbar"
          aria-label="横向滚动"
          aria-controls="scroll-x-pane"
          aria-valuenow={Math.round((metrics.offset / maxOffset) * 100)}
          className="relative h-2.5 shrink-0 cursor-pointer bg-[#7d7062]/[0.07]"
          onPointerDown={(event) => {
            const track = event.currentTarget;
            const bounds = track.getBoundingClientRect();
            const thumbWidth = bounds.width * thumbRatio;
            const thumbLeft =
              (metrics.offset / maxOffset) * (bounds.width - thumbWidth);
            const withinThumb =
              event.clientX - bounds.left >= thumbLeft &&
              event.clientX - bounds.left <= thumbLeft + thumbWidth;
            const grabbed = withinThumb
              ? event.clientX - bounds.left - thumbLeft
              : thumbWidth / 2;
            track.setPointerCapture(event.pointerId);
            dragTo(event.clientX, track, grabbed);
            const onMove = (move: PointerEvent) =>
              dragTo(move.clientX, track, grabbed);
            const onUp = () => {
              track.removeEventListener("pointermove", onMove);
              track.removeEventListener("pointerup", onUp);
            };
            track.addEventListener("pointermove", onMove);
            track.addEventListener("pointerup", onUp);
          }}
        >
          <div
            className="absolute top-0.5 h-1.5 rounded-full bg-[#7d7062]/40 transition-colors hover:bg-[#7d7062]/60"
            style={{
              width: `${thumbRatio * 100}%`,
              left: `${(metrics.offset / maxOffset) * (100 - thumbRatio * 100)}%`,
            }}
          />
        </div>
      )}
    </div>
  );
}
