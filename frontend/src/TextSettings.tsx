import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { DEFAULT_APPEARANCE, FONTS, setAppearance, useAppearance, type Appearance } from "./appearance";
import { manuscriptLook, paragraphGapStyle, paragraphIndentStyle } from "./PlainTextManuscript";
import {
  DEFAULT_TEXT_LAYOUT,
  FIRST_LINES,
  FONT_SIZE_PRESETS,
  LINE_SPACINGS,
  MEASURE_PRESETS,
  TEXT_RANGES,
  charsPerLine,
  fitNumber,
  formatNumber,
  type FirstLine,
  type LineSpacing,
  type NumberRange,
} from "./textLayout";

/**
 * 正文排版那一整套（作者 11-19：「更全面的文本设置（正文的文本按钮中）……参考 Word 的段落设置……这一部分可以也同步在设置中提供，双方共享相同的设置值」，
 * 单子 order-1119-layout-text B 第 1–2 条）。正文工具栏「字」那一片（`TypographyPanel`）和设置 → 正文排版（`TypographySettingsPanel`）摆的都是这一个组件，
 * 读写的都是 `appearance.ts` 那**一份**——一处改了另一处当场跟着变（同一个 store；别的窗口走 storage 事件）。
 *
 * 每一格数字都能手填，带上下小箭头（键盘 ↑ / ↓ 也行），越界当场夹回范围、下面照实说一句；单位写在框后面（`NumberField`）。范围、单位为什么是这样见
 * `textLayout.ts` 头上。
 */
export function TextSettingsFields({ previewScale = 0.45, extra }: { previewScale?: number; extra?: ReactNode }) {
  const appearance = useAppearance();
  const set = (patch: Partial<Appearance>) => setAppearance(patch);
  return (
    <div data-text-settings="" className="flex flex-col gap-3">
      <Row label="字体">
        <div className="flex flex-wrap gap-1">
          {FONTS.map((one) => (
            <Choice key={one.id} label={one.label} picked={appearance.font === one.id} onPick={() => set({ font: one.id })} />
          ))}
        </div>
      </Row>
      <Row label="字号">
        <div className="flex flex-col gap-1.5">
          {/* 常用的几档一点就换（原来那六档），别的手填。 */}
          <div className="flex flex-wrap gap-1">
            {FONT_SIZE_PRESETS.map((size) => (
              <Choice key={size} label={`${size}`} picked={appearance.fontSize === size} onPick={() => set({ fontSize: size })} />
            ))}
          </div>
          <NumberField label="字号" range={TEXT_RANGES.fontSize} value={appearance.fontSize} onChange={(fontSize) => set({ fontSize })} />
        </div>
      </Row>
      <Row label="宽度">
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-1">
            {MEASURE_PRESETS.map((one) => (
              <Choice
                key={one.width}
                label={one.label}
                title={`${one.width} px`}
                picked={appearance.measureWidth === one.width}
                onPick={() => set({ measureWidth: one.width })}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            <NumberField label="宽度" range={TEXT_RANGES.measureWidth} value={appearance.measureWidth} onChange={(measureWidth) => set({ measureWidth })} />
            <span data-chars-per-line="" className="text-[12px] text-(color:--c-a1968b)">{`约 ${charsPerLine(appearance)} 字一行`}</span>
          </div>
        </div>
      </Row>
      {extra}
      <Section title="缩进">
        <Row label="文本之前">
          <NumberField label="文本之前" range={TEXT_RANGES.indentBefore} value={appearance.indentBefore} onChange={(indentBefore) => set({ indentBefore })} />
        </Row>
        <Row label="文本之后">
          <NumberField label="文本之后" range={TEXT_RANGES.indentAfter} value={appearance.indentAfter} onChange={(indentAfter) => set({ indentAfter })} />
        </Row>
        <Row label="特殊格式">
          <div className="flex flex-wrap items-center gap-2">
            <Select<FirstLine>
              label="特殊格式"
              value={appearance.firstLine}
              options={FIRST_LINES}
              onChange={(firstLine) => set({ firstLine })}
            />
            <NumberField
              label="度量值"
              range={TEXT_RANGES.firstLineChars}
              value={appearance.firstLineChars}
              disabled={appearance.firstLine === "none"}
              onChange={(firstLineChars) => set({ firstLineChars })}
            />
          </div>
        </Row>
      </Section>
      <Section title="间距">
        <Row label="段前">
          <NumberField label="段前" range={TEXT_RANGES.spaceBefore} value={appearance.spaceBefore} onChange={(spaceBefore) => set({ spaceBefore })} />
        </Row>
        <Row label="段后">
          <NumberField label="段后" range={TEXT_RANGES.spaceAfter} value={appearance.spaceAfter} onChange={(spaceAfter) => set({ spaceAfter })} />
        </Row>
        <Row label="行距">
          <div className="flex flex-wrap items-center gap-2">
            <Select<LineSpacing> label="行距" value={appearance.lineSpacing} options={LINE_SPACINGS} onChange={(lineSpacing) => set({ lineSpacing })} />
            {appearance.lineSpacing === "fixed" ? (
              <NumberField label="设置值" range={TEXT_RANGES.lineFixed} value={appearance.lineFixed} onChange={(lineFixed) => set({ lineFixed })} />
            ) : appearance.lineSpacing === "multiple" ? (
              <NumberField label="设置值" range={TEXT_RANGES.lineMultiple} value={appearance.lineMultiple} onChange={(lineMultiple) => set({ lineMultiple })} />
            ) : (
              // 单倍 / 1.5 倍 / 2 倍：设置值那一格照 Word 灰着，显示那一档的倍数。
              <NumberField
                label="设置值"
                range={TEXT_RANGES.lineMultiple}
                value={appearance.lineSpacing === "single" ? 1 : appearance.lineSpacing === "double" ? 2 : 1.5}
                disabled
                onChange={() => undefined}
              />
            )}
          </div>
        </Row>
        <label className="ml-[68px] flex items-center gap-2 text-[13px] text-(color:--c-6f6459)">
          <input
            type="checkbox"
            data-blank-line-between=""
            checked={appearance.blankLineBetween}
            onChange={(event) => set({ blankLineBetween: event.currentTarget.checked })}
            className="h-3.5 w-3.5 accent-(color:--c-b87819)"
          />
          段落间显示空行
        </label>
      </Section>
      <Section title="预览">
        <TextPreview appearance={appearance} scale={previewScale} />
      </Section>
      <div className="flex justify-end">
        <button
          type="button"
          data-text-settings-reset=""
          title="字体、字号、宽度、缩进、间距恢复成默认的样子（背景不动）"
          onClick={() => set({ font: DEFAULT_APPEARANCE.font, ...DEFAULT_TEXT_LAYOUT })}
          className="rounded-md px-2 py-1 text-[12.5px] text-(color:--c-6f6459) ring-1 ring-(color:--c-e0d8ce) transition hover:bg-(color:--c-f4efe8) hover:text-(color:--c-38332e)"
        >
          恢复默认
        </button>
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className="flex flex-col gap-2 border-t border-(color:--c-efe9e1) pt-2.5">
      <div className="text-[12px] font-medium text-(color:--c-8d8277)">{title}</div>
      {children}
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex items-start gap-3">
      <span className="mt-1.5 w-[56px] shrink-0 text-[12px] text-(color:--c-a1968b)">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** 一颗挑一个的小按钮（同原来「字」那一片）。选中靠 `aria-pressed`，不只靠底色。 */
function Choice({ label, picked, onPick, title }: { label: string; picked: boolean; onPick: () => void; title?: string }) {
  return (
    <button
      type="button"
      aria-pressed={picked}
      title={title}
      onClick={onPick}
      className={`rounded-md px-2 py-1 text-[13px] transition ${
        picked ? "bg-(color:--c-f3e6d2) font-medium text-(color:--c-5a4526) ring-1 ring-(color:--c-dcc49a)" : "text-(color:--c-6f6459) hover:bg-(color:--c-f4efe8)"
      }`}
    >
      {label}
    </button>
  );
}

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (next: T) => void;
}) {
  return (
    <select
      aria-label={label}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value as T)}
      className="h-7 rounded-md border border-(color:--c-d8cfc4) bg-white px-1.5 text-[13px] text-(color:--c-38332e) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-b87819)"
    >
      {options.map((one) => (
        <option key={one.id} value={one.id}>
          {one.label}
        </option>
      ))}
    </select>
  );
}

/** 全角的数字、小数点、负号换成半角：中文输入法开着时敲出来的「２０」「０．５」照样认。 */
function halfWidth(raw: string): string {
  return raw.replace(/[０-９．－]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
}

/** 越界提示留多久（ms）。 */
const NOTE_MS = 4000;

/**
 * 一格数字：手填（失焦或回车算数）、上下小箭头、键盘 ↑ / ↓ 各走一步（`range.step`）。越界的夹到范围内，框下面照实说一句（`role="status"`，读屏也念）；
 * 不是数字的（空、乱填）不改，说一句「请输入数字」。单位写在框后面。
 */
export function NumberField({
  label,
  range,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  range: NumberRange;
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<number | undefined>(undefined);
  const noteId = useId();
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);
  const say = (text: string | null) => {
    window.clearTimeout(noteTimer.current);
    setNote(text);
    if (text !== null) noteTimer.current = window.setTimeout(() => setNote(null), NOTE_MS);
  };
  const unit = range.unit === "px" ? " px" : ` ${range.unit}`;
  const commit = (raw: string | number) => {
    setDraft(null);
    const fit = fitNumber(range, typeof raw === "string" ? halfWidth(raw) : raw);
    if (fit === null) {
      say("请输入数字");
      return;
    }
    if (fit.clamped === "max") say(`最大 ${formatNumber(range, range.max)}${unit}，已改为 ${formatNumber(range, range.max)}`);
    else if (fit.clamped === "min") say(`最小 ${formatNumber(range, range.min)}${unit}，已改为 ${formatNumber(range, range.min)}`);
    else say(null);
    if (fit.value !== value) onChange(fit.value);
  };
  const step = (direction: 1 | -1) => commit(value + direction * range.step);
  return (
    <div className="inline-flex flex-col">
      <div className={`inline-flex items-center gap-1.5 ${disabled ? "opacity-50" : ""}`}>
        <div className="inline-flex h-7 items-stretch overflow-hidden rounded-md border border-(color:--c-d8cfc4) bg-white focus-within:ring-2 focus-within:ring-(color:--c-b87819)">
          <input
            type="text"
            inputMode="decimal"
            aria-label={label}
            aria-describedby={note === null ? undefined : noteId}
            data-number-field={label}
            disabled={disabled}
            value={draft ?? formatNumber(range, value)}
            onChange={(event) => setDraft(event.currentTarget.value)}
            onBlur={() => {
              if (draft !== null) commit(draft);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") {
                event.preventDefault();
                commit(draft ?? value);
              } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                event.preventDefault();
                step(event.key === "ArrowUp" ? 1 : -1);
              }
            }}
            className="w-[58px] bg-transparent px-1.5 text-right text-[13px] tabular-nums text-(color:--c-38332e) outline-none disabled:cursor-not-allowed"
          />
          <div className="flex w-4 flex-col border-l border-(color:--c-ebe4da)">
            <StepButton label={`${label}增大`} disabled={disabled} up onStep={() => step(1)} />
            <StepButton label={`${label}减小`} disabled={disabled} onStep={() => step(-1)} />
          </div>
        </div>
        <span className="text-[12px] text-(color:--c-8d8277)">{range.unit}</span>
      </div>
      {note !== null && (
        <span id={noteId} role="status" data-number-note={label} className="mt-1 text-[11.5px] text-(color:--c-9a5a00)">
          {note}
        </span>
      )}
    </div>
  );
}

function StepButton({ label, up = false, disabled, onStep }: { label: string; up?: boolean; disabled: boolean; onStep: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      tabIndex={-1}
      disabled={disabled}
      onClick={onStep}
      className="grid flex-1 place-items-center text-(color:--c-8d8277) transition hover:bg-(color:--c-f4efe8) hover:text-(color:--c-38332e) disabled:cursor-not-allowed"
    >
      <svg aria-hidden="true" viewBox="0 0 8 5" className="h-[5px] w-2" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
        <path d={up ? "M1 4l3-3 3 3" : "M1 1l3 3 3-3"} />
      </svg>
    </button>
  );
}

const PREVIEW_BEFORE = "前一段文字。".repeat(14);
const PREVIEW_THIS = "示例文字，照现在的字体、字号、缩进、间距排出来的样子。".repeat(3);
const PREVIEW_AFTER = "后一段文字。".repeat(14);

/**
 * 预览一小块（照 Word「段落」对话框最下面那一块）：前一段淡、这一段照设置排、后一段淡，改哪一项当场变。排法就是正文那一套（`manuscriptLook`：同一份
 * 行高、段距占位、缩进），整体按 `scale` 缩小——字号、固定行距、宽度一起乘，缩进按字算、跟着字号走，于是比例和正文一样。
 */
function TextPreview({ appearance, scale }: { appearance: Appearance; scale: number }) {
  const small: Appearance = {
    ...appearance,
    fontSize: appearance.fontSize * scale,
    lineFixed: appearance.lineFixed * scale,
    measureWidth: appearance.measureWidth * scale,
  };
  const look = manuscriptLook(small);
  const gap = paragraphGapStyle(look.metrics.gapHeight);
  const indent = look.indent === null ? null : paragraphIndentStyle(look.metrics.textIndent);
  const faint = "var(--c-b8afa6)";
  return (
    <div data-text-preview="" aria-hidden="true" className="h-[132px] overflow-hidden rounded-md border border-(color:--c-ebe4da) bg-(color:--c-fffdf9) px-3 py-2">
      <div style={{ ...look.column }} className="mx-0">
        <div style={{ ...look.text, color: undefined }} className="whitespace-pre-wrap break-words px-1 tracking-[0.01em]">
          <span style={{ color: faint }}>{PREVIEW_BEFORE}</span>
          <span style={gap} />
          {"\n"}
          {indent !== null && <span style={indent} />}
          <span data-text-preview-this="" style={{ color: "var(--c-302d2a)" }}>
            {PREVIEW_THIS}
          </span>
          <span style={gap} />
          {"\n"}
          {indent !== null && <span style={indent} />}
          <span style={{ color: faint }}>{PREVIEW_AFTER}</span>
        </div>
      </div>
    </div>
  );
}
