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

/**
 * The fold arrow for every tree in the app: the timeline, both pickers, and
 * both axes of the chart. It lives here because it has been resized twice
 * already — a caret that reads clearly in one tree and not in another is one
 * control pretending to be two.
 *
 * Full-size triangles rather than ▸/▾, which are the *small* variants and draw
 * at roughly half the height of the text beside them. Neither of these has an
 * emoji presentation, so no browser swaps in a colour glyph.
 */
export const CARET_OPEN = "▼";
export const CARET_CLOSED = "►";

/**
 * Sized well below the text it sits beside. A solid triangle carries far more
 * ink than a letter of the same font size, so matching sizes makes the arrow
 * shout; at 12px against 13px text it reads as the subordinate mark it is.
 * The fixed width keeps the label from jogging when ► swaps for ▼.
 */
export function Caret({
  open,
  className = "",
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <span
      className={`inline-flex w-3.5 shrink-0 justify-center text-[12px] leading-none ${className}`}
    >
      {open ? CARET_OPEN : CARET_CLOSED}
    </span>
  );
}

/**
 * The other arrow family — a bar that opens, or a field that drops a list —
 * and deliberately not the same component as `Caret`.
 *
 * `Caret` stays a character because a solid triangle is what it wants to be:
 * ▼ and ► are ordinary glyphs with settled metrics, and a tree's fold marker
 * reads best as ink. A chevron has no such character. `⌄` (U+2304) and `⌵`
 * (U+2335) sit in the technical-symbol block — never meant for an interface,
 * and no two fonts agree on how big they draw or where they sit against the
 * baseline. That is exactly the "too small, sitting too low" the author saw,
 * and picking a different character only changes which way it is wrong. So
 * this one is drawn: a stroke of a width we choose, at a size we choose.
 *
 * That difference is the whole reason there are two of these. Do not unify
 * them: a triangle redrawn as SVG loses the ink that makes a fold marker
 * legible, and a chevron spelled as a character has no correct spelling.
 *
 * Pass `open` for something that opens and closes — the mark turns over
 * rather than swapping to a second path, so both states are the same shape
 * and cannot drift apart. Leave it off for a dropdown, which points down
 * whether or not its list is showing.
 */
export function Chevron({
  open,
  className = "",
}: {
  open?: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""} ${className}`}
    >
      <path d="M4 6.5 8 10.5 12 6.5" />
    </svg>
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
      className={`text-[12px] font-semibold uppercase tracking-[0.18em] ${className}`}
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
      className={`inline-flex items-center rounded-full px-2 py-1 text-[12px] font-medium ${tones[tone]} ${className}`}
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
      className={`inline-flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[13px] transition ${className}`}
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

