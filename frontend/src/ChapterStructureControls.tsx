import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MERGE_SIDE_LABEL, SPLIT_MODE_LABEL, SPLIT_MODE_SHORT, type MergeSide, type SplitMode } from "./chapterSplit";
import { LAYER } from "./layers";
import { Glyph } from "./ui";

/**
 * 正文工具条上拆章、合章那两颗（作者 11-12「拆章的功能非常难用，不知所云」，单子 `orders/order-split-merge-redesign.md`）：
 *
 * - **拆分**：图标还在原来那一格（作者：「保留工具栏拆章 icon 位置不变，是可以被按下去的按钮」）。点它出下拉「拆分内容并入下一章」「拆分内容独立成章」，
 *   选了以后按钮一直按着（`aria-pressed`），旁边标着是哪一种；再点一次、按 Esc、拆完一次都松开（松开由外面管，这里只报 `onSplitMode(null)`）。
 *   按着的时候正文里段与段之间出那条细线（`PlainTextManuscript` 的 `splitLine`）。
 * - **合并**：拆分旁边一颗，点它出下拉「与上一章合并」「与下一章合并」，点了直接合（不再确认，CONTROL 补定）。
 *
 * 下拉里选不了的那一项灰着、底下一行说为什么（全书最后一章没有下一章、卷里第一章没有上一章……），点了什么都不发。
 * ~~「从光标处拆成两章」一颗、点了开起名的大框；章树每一行「和下一章合并」~~：作者 11-12 改掉。
 */

export type ChapterStructureControls = {
  /** 两颗都按不下去时的那一句（画着 AI 影子、这一章正被拆 / 合）；`null` = 按得动。 */
  blocked: string | null;
  /** 按不下去时点了：外面在工具条下面那一行说为什么。 */
  onBlocked: (why: string) => void;
  splitMode: SplitMode | null;
  onSplitMode: (mode: SplitMode | null) => void;
  /** 拆分下拉里每一项为什么选不了；`null` = 选得了。 */
  splitBlocked: Readonly<Record<SplitMode, string | null>>;
  /** 合并下拉里每一项为什么选不了；`null` = 选得了。 */
  mergeBlocked: Readonly<Record<MergeSide, string | null>>;
  onMerge: (side: MergeSide) => void;
};

/** 两颗按钮的名字（读屏器念的、悬停时出的）。 */
export const SPLIT_BUTTON_LABEL = "拆分章节";
export const MERGE_BUTTON_LABEL = "合并章节";

const SPLIT_ORDER: readonly SplitMode[] = ["intoNext", "independent"];
const MERGE_ORDER: readonly MergeSide[] = ["previous", "next"];

type MenuItem = { key: string; label: string; why: string | null; onPick: () => void };

/** 一颗按钮 + 它下面那一张下拉（同 `DiffViewPicker` 的画法：贴着按钮底下、点外面 / Esc 收起）。 */
function MenuButton({
  look,
  label,
  title,
  pressed,
  blocked,
  onBlocked,
  onPress,
  menuLabel,
  items,
  dataKey,
  children,
}: {
  look: string;
  label: string;
  title: string;
  /** 拆分那一颗按着的时候：点它是松开，不开下拉。 */
  pressed?: boolean;
  blocked: string | null;
  onBlocked: (why: string) => void;
  onPress?: () => void;
  menuLabel: string;
  items: readonly MenuItem[];
  dataKey: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    if (button === null) return;
    const box = button.getBoundingClientRect();
    setPlace({ left: box.left, top: box.bottom + 6 });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null) return;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // 收下拉的这一下不顺带松开拆分（外面那一层也听 Esc）：先收下拉。
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  // 开了以后焦点进第一项能选的（键盘的人接着上下键 / Tab 走）。
  useEffect(() => {
    if (!open || place === null) return;
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus();
  }, [open, place]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        {...{ [`data-${dataKey}`]: "" }}
        aria-haspopup={pressed ? undefined : "menu"}
        aria-expanded={pressed ? undefined : open}
        aria-pressed={pressed}
        aria-disabled={blocked !== null}
        aria-label={label}
        title={blocked ?? title}
        onClick={() => {
          if (blocked !== null) {
            onBlocked(blocked);
            return;
          }
          if (pressed && onPress !== undefined) {
            onPress();
            return;
          }
          setOpen(!open);
        }}
        className={`${look} ${pressed ? "bg-white ring-(color:--c-dfd2bd) text-(color:--c-9a5a00)" : ""} ${
          blocked !== null ? "opacity-35 hover:bg-transparent hover:ring-transparent" : ""
        }`}
      >
        {children}
      </button>
      {open &&
        place !== null &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={menuLabel}
            {...{ [`data-${dataKey}-menu`]: "" }}
            style={{ left: place.left, top: place.top }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              const all = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []);
              const at = all.indexOf(document.activeElement as HTMLButtonElement);
              const next = all[(at + (event.key === "ArrowDown" ? 1 : all.length - 1)) % all.length];
              next?.focus();
            }}
            className={`fixed ${LAYER.popup} flex min-w-[12rem] max-w-[18rem] flex-col rounded-xl border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) p-1 shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]`}
          >
            {items.map((item) => (
              <button
                key={item.key}
                type="button"
                role="menuitem"
                data-menu-key={item.key}
                aria-disabled={item.why !== null}
                aria-describedby={item.why !== null ? `${dataKey}-${item.key}-why` : undefined}
                onClick={() => {
                  if (item.why !== null) return;
                  setOpen(false);
                  item.onPick();
                }}
                className={`flex flex-col items-start rounded-lg px-2.5 py-1.5 text-left text-[13px] leading-5 transition-colors ${
                  item.why !== null ? "cursor-not-allowed text-(color:--c-b6aca1)" : "text-(color:--c-3f372f) hover:bg-(color:--c-f2eee8)"
                }`}
              >
                <span>{item.label}</span>
                {item.why !== null && (
                  <span id={`${dataKey}-${item.key}-why`} data-menu-why="" className="text-[11.5px] leading-4 text-(color:--c-a99e93)">
                    {item.why}
                  </span>
                )}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

/** 工具条上那两颗 + 按着时旁边那几个字。 */
export function ChapterStructureButtons({ look, controls }: { look: string; controls: ChapterStructureControls }) {
  const { blocked, onBlocked, splitMode, onSplitMode, splitBlocked, mergeBlocked, onMerge } = controls;
  return (
    <>
      <MenuButton
        look={look}
        dataKey="split-chapter"
        label={SPLIT_BUTTON_LABEL}
        title={splitMode === null ? "拆分章节：选一种拆法，再在正文里点两段之间那条线" : `正在拆分章节（${SPLIT_MODE_SHORT[splitMode]}）：再点一次或按 Esc 退出`}
        pressed={splitMode !== null}
        blocked={blocked}
        onBlocked={onBlocked}
        onPress={() => onSplitMode(null)}
        menuLabel="拆分章节"
        items={SPLIT_ORDER.map((mode) => ({ key: mode, label: SPLIT_MODE_LABEL[mode], why: splitBlocked[mode], onPick: () => onSplitMode(mode) }))}
      >
        <Glyph name="splitChapter" />
      </MenuButton>
      {splitMode !== null && (
        <span data-split-mode={splitMode} className="shrink-0 rounded-md bg-(color:--c-f6ead6) px-1.5 py-0.5 text-[12px] leading-4 text-(color:--c-8a5a1c)">
          {SPLIT_MODE_SHORT[splitMode]}
        </span>
      )}
      <MenuButton
        look={look}
        dataKey="merge-chapter"
        label={MERGE_BUTTON_LABEL}
        title="合并章节：与上一章或下一章合并"
        blocked={blocked}
        onBlocked={onBlocked}
        menuLabel="合并章节"
        items={MERGE_ORDER.map((side) => ({ key: side, label: MERGE_SIDE_LABEL[side], why: mergeBlocked[side], onPick: () => onMerge(side) }))}
      >
        <Glyph name="mergeChapter" />
      </MenuButton>
    </>
  );
}

/**
 * 点了正文里那条线之后的小确认（CONTROL 补定，锚在线下面，`PlainTextManuscript` 的 `splitLine.confirm`）：
 *
 * - 独立成章：「新章节名」输入框（默认「{原章名}（下）」，作者 11-12「点击后也有 textbox，默认是你刚才说的章名，但是也可以手工修改」）+「拆分」「取消」。
 * - 并入下一章：「后面 N 字将移到「第M章 X」开头。」+「移动」「取消」。
 * - 拆点落在一个节拍中间：多一句（`crossingSentence`），不拦。
 *
 * 不是模态框：正文照样看得见、滚得动；Esc 收它（外面那一层管：先收确认，再按一次松开拆章）。
 */
export function SplitConfirm({
  mode,
  characters,
  nextLabel,
  crossing,
  name,
  onName,
  problem,
  busy,
  onConfirm,
  onCancel,
}: {
  mode: SplitMode;
  /** 拆走的那一截多少字（空白不算）。 */
  characters: number;
  /** 并入下一章时，下一章叫什么（「第M章 X」）。 */
  nextLabel: string;
  /** 跨节拍那一句；不跨是 `null`。 */
  crossing: string | null;
  name: string;
  onName: (value: string) => void;
  /** 新章节名哪里不对（独立成章才有）；`null` = 没问题。 */
  problem: string | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (mode === "independent") {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else {
      confirmRef.current?.focus();
    }
  }, [mode]);
  const blocked = busy || (mode === "independent" && problem !== null);
  return (
    <div
      role="dialog"
      aria-label={mode === "independent" ? "拆分为新章节" : "拆分内容并入下一章"}
      data-split-confirm={mode}
      className="w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-(color:--c-e4d9cb) bg-(color:--c-fffdf9) p-3 text-[13px] leading-5 text-(color:--c-3f372f) shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]"
    >
      {mode === "independent" ? (
        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-medium text-(color:--c-5c554e)">新章节名</span>
          <input
            ref={inputRef}
            value={name}
            disabled={busy}
            aria-invalid={problem !== null ? true : undefined}
            onChange={(event) => onName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && !blocked) {
                event.preventDefault();
                onConfirm();
              }
            }}
            className={`w-full rounded-lg border bg-white px-2.5 py-1.5 text-[13px] outline-none focus:border-(color:--c-c59a62) ${
              problem !== null ? "border-(color:--c-d9a08f)" : "border-(color:--c-d8cfc4)"
            }`}
          />
          {problem !== null && <span className="text-[11.5px] text-(color:--c-a0524a)">{problem}</span>}
        </label>
      ) : (
        <p data-split-confirm-move="">
          后面 {characters} 字将移到「{nextLabel}」开头。
        </p>
      )}
      {crossing !== null && (
        <p data-split-confirm-crossing="" className="mt-2 text-[12px] text-(color:--c-8a6a3c)">
          {crossing}
        </p>
      )}
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1 text-[13px] text-(color:--c-5c554e) hover:bg-(color:--c-f7f3ec) disabled:opacity-50"
        >
          取消
        </button>
        <button
          ref={confirmRef}
          type="button"
          disabled={blocked}
          onClick={onConfirm}
          className="rounded-lg bg-(color:--c-1f2d2b) px-3 py-1 text-[13px] text-(color:--c-f6e7c8) hover:bg-(color:--c-2c3d3a) disabled:cursor-not-allowed disabled:opacity-40"
        >
          {mode === "independent" ? "拆分" : "移动"}
        </button>
      </div>
    </div>
  );
}
