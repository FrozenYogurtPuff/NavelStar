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
 * A solid triangle, drawn rather than typed. Both arrow families are SVG now,
 * so the split from `Chevron` is no longer implementation: it is shape and
 * occasion. This one is filled and asymmetric and marks a *tree* fold, where
 * the ink is what makes it legible at a glance down a column of rows; that one
 * is a stroked, symmetric mark for a bar that opens or a field that drops a
 * list. Keep them apart.
 *
 * Why they were both drawn in the first place, since it is the reason nobody
 * should type either of them back in: `⌄` (U+2304) and `⌵` (U+2335) live in
 * the technical-symbol block, never meant for an interface, and no two fonts
 * agree on how big they draw or where they sit against the baseline. **A
 * chevron has no correct character spelling at all.** The triangles did have
 * one — ▼ and ► — but a family split across a character and a path is the
 * kind of thing that drifts, so they moved too.
 *
 * Two paths rather than one path rotated, which is what `Chevron` does. The
 * two states are not the same shape: the open mark was ▼ (U+25BC, the triangle
 * family) and the closed one ► (U+25BA, the *pointer* family, drawn slimmer),
 * so a rotation could only reproduce one of them. A filled shape is also
 * fussier about where its mass sits than a stroked one — its centroid is a
 * third of the way from the base — so any optical nudge belongs to one
 * orientation and cannot be carried round by a transform.
 *
 * Geometry is in twelfths of an em (`viewBox="0 0 12 12"` against a `1em`
 * box), so at the 12px this renders at, one unit is one pixel. The ink is
 * centred in the em box, which is where the characters' ink sat too: they
 * centre on the math axis, about half an em up, and the surrounding rows
 * centre this box rather than aligning its baseline.
 *
 * The numbers are measured, not guessed, and the first guess was badly wrong —
 * it drew both marks at about half the ink and the fold markers went faint.
 * ▼ is a *full em* wide and ► five sixths of one, both 10.5/12 tall, so ▼ fills
 * the box edge to edge and ► keeps one twelfth of margin each side. Down is
 * wider than right, as the characters were; they are not one shape turned.
 *
 * Screenshot ink came out ~11% above the ideal triangle area for both marks —
 * the same fraction twice, which is the antialiased edge being counted, and
 * which is also what says the glyphs really were plain triangles. Match the
 * bounding box and the ink follows.
 */
export const CARET_DOWN = "M0 0.75h12L6 11.25Z";
export const CARET_RIGHT = "M1 0.75v10.5L11 6Z";

/**
 * Still a character, and not a fold mark: the write page uses it to say which
 * chapter the caret is in, opposite a `·` on every other row. Left alone here
 * pending a ruling — the arrow family that moved to SVG is the one that folds
 * a tree.
 */
export const CARET_OPEN = "▼";

/**
 * Sized well below the text it sits beside. A solid triangle carries far more
 * ink than a letter of the same font size, so matching sizes makes the arrow
 * shout; at 12px against 13px text it reads as the subordinate mark it is.
 * The fixed width keeps the label from jogging when ► swaps for ▼.
 *
 * The mark is `1em`, not a fixed pixel size, so the one caller that asks for
 * 13px still gets 13px.
 *
 * `data-caret` carries the state that used to ride along in the row's text:
 * a tree row is one button that both selects and unfolds, so it has no
 * `aria-expanded`, and while the arrow was ▼ / ► the text said which it was.
 * Now the text says nothing, and this is what a test reads to ask "is this row
 * open" without having to recognise the geometry.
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
      data-caret={open ? "open" : "closed"}
      className={`inline-flex w-3.5 shrink-0 justify-center text-[12px] leading-none ${className}`}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 12 12"
        fill="currentColor"
        className="h-[1em] w-[1em]"
      >
        <path d={open ? CARET_DOWN : CARET_RIGHT} />
      </svg>
    </span>
  );
}

/**
 * 折叠块头上那个 ▾ / ▸ 的字号。
 *
 * 作者 2026-09-09 对着 dev server 实测，原话是「▾ 太小」。它原来不带自己的字号，
 * 跟着那一行 12px 的字走——同字号的一个三角比一个汉字轻得多，看起来就小一圈。
 * 放大的只有这个记号：`leading-none` 让它不把行高撑开，固定宽度让 ▾ 换成 ▸ 的时候
 * 后面的字不左右跳。
 *
 * **四处共用这一个常量，不是各写各的**：`ThinkingBlock`、`ToolBlock`、每一轮卡片
 * 那颗收起键、创作页侧栏那颗「历史」。作者只看见了其中一处，但四处长得不一样比
 * 「小」更糟；共用一个常量之后，下一个人想只改一处得先把它拆开。
 *
 * 和上面的 `Caret` 是两族，别合并：那一族是树行的折叠三角，早就搬去 SVG 了，理由
 * 写在它自己头上。这一族还是字符。
 */
export const DISCLOSURE_MARK =
  "inline-flex w-3.5 shrink-0 justify-center text-[15px] leading-none";

/**
 * The other arrow family — a bar that opens, or a field that drops a list.
 * Stroked and symmetric, where `Caret` is filled and asymmetric; see the note
 * there for why the two stay apart, and why neither is typed as a character.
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

