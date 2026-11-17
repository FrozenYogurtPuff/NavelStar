import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";
import type { FieldDef, FieldValue } from "../types";

/**
 * 选项多的单选 / 多选：**能搜的下拉框**（作者 10-21：「前端把选项多的单选、多选改成能搜的下拉框，这对所有字段都生效，不只这两种卡」）。期待卡
 * 85 个选项、故事卡 91 个，排成一排按钮就是一大片，找不到。
 *
 * - 多过 `OPTION_PICKER_THRESHOLD`（12）个选项才换成它（`usesOptionPicker`）；门槛以内各处照旧是原来的控件（节点详情一排按钮、设定卡的下拉 /
 *   勾选），一个像素不变。
 * - **所有改字段值的地方都走这一个**：计划节点详情（`outline/OutlineDetails.tsx` 的 `FieldValueControl`）、设定卡 / 关系卡的字段值
 *   （`TensedEditor.tsx` 的 `FieldValueRow`）。样子跟着各处原来那一格（`look`），行为一份。
 * - **单选**：一颗显示当前那个选项（没选是「未填」）的按钮，点开一个能打字过滤的列表；按选项文字的任意一截认（「冲突」认得「1.5 冲突必爆」，
 *   「1.5」也认得）。↑↓ 挪、回车选、Esc 关；没打字时列表最上面一项「未填」清掉这一格。
 * - **多选**：选着的几项摆成小签、各带 ×；后面一颗「＋ 添加」点开同样的列表，选着的打勾，再点一次取消，列表不关。
 * - 列表长了在框里滚，不撑开页面。浮层挂到 `<body>` 上（详情栏、卡片那一格都会滚、会裁），层级是 `LAYER.popup`（「临时弹出、贴着某一处、
 *   要作者当下处理的」那一档）；贴着那颗按钮，下面放不下就往上翻。
 * - 只读（live 锁着）：照样显示，点不开、小签上没有 ×、没有「＋ 添加」。
 */
export const OPTION_PICKER_THRESHOLD = 12;

/** 这一格要不要换成能搜的下拉框：单选 / 多选，选项多过门槛。 */
export function usesOptionPicker(field: FieldDef): boolean {
  return field.type !== "text" && field.options.length > OPTION_PICKER_THRESHOLD;
}

/** 按选项文字的任意一截认（不分大小写，首尾空白不算）。空串全认。 */
export function optionMatches(label: string, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  return wanted === "" || label.toLowerCase().includes(wanted);
}

const LOOK = {
  /** 节点详情：同那一排按钮（`OutlineDetails.tsx` 的 `CHOICE`），选着的是大纲那一行小标签的紫。 */
  node: {
    trigger: "inline-flex min-h-7 max-w-full items-center gap-1 rounded-md px-2 py-0.5 text-left text-[12.5px] ring-1 transition disabled:cursor-default",
    filled: "bg-(color:--c-ece5f1) text-(color:--c-5d4d72) ring-(color:--c-cbbbd9) enabled:hover:ring-(color:--c-b9a6cb)",
    empty: "bg-(color:--c-f3efea) text-(color:--c-8d8176) ring-(color:--c-e0d6c9) enabled:hover:ring-(color:--c-c9b9d6)",
    chip: "inline-flex min-h-7 max-w-full items-center gap-1 rounded-md bg-(color:--c-ece5f1) py-0.5 pl-2 pr-1 text-[12.5px] text-(color:--c-5d4d72) ring-1 ring-(color:--c-cbbbd9)",
    add: "inline-flex min-h-7 items-center rounded-md bg-white px-2 py-0.5 text-[12.5px] text-(color:--c-927044) ring-1 ring-(color:--c-e4ddd5) transition hover:ring-(color:--c-c9b9d6)",
    gap: "mt-1 flex flex-wrap gap-1.5",
  },
  /** 设定卡 / 关系卡：同那一格原来的下拉（`TensedEditor.tsx` 的 `inputClass`）。 */
  card: {
    trigger:
      "inline-flex max-w-full items-center gap-1.5 rounded-lg border border-(color:--c-e4ddd5) bg-white px-3 py-1.5 text-left text-[14px] outline-none transition focus:border-(color:--c-c69745) enabled:hover:border-(color:--c-d6c3a3) disabled:bg-(color:--c-f7f4ef) disabled:text-(color:--c-7b736c)",
    filled: "text-(color:--c-3b3631)",
    empty: "text-(color:--c-a0958a)",
    chip: "inline-flex max-w-full items-center gap-1 rounded-md bg-(color:--c-f3efea) py-0.5 pl-2 pr-1 text-[14px] text-(color:--c-3b3631)",
    add: "inline-flex items-center rounded-md px-2 py-0.5 text-[13px] text-(color:--c-927044) transition hover:bg-(color:--c-f7f3ee)",
    gap: "flex flex-wrap items-center gap-1.5 pt-1",
  },
} as const;

type Item = { id: string | null; label: string };

export function OptionPicker({
  field,
  value,
  locked,
  label,
  look,
  onChange,
}: {
  field: FieldDef;
  value: FieldValue | undefined;
  locked: boolean;
  /** 读屏 / e2e 叫它的名字（那一格的字段名）。 */
  label: string;
  look: keyof typeof LOOK;
  onChange: (next: FieldValue) => void;
}) {
  const tone = LOOK[look];
  const known = new Map(field.options.map((option) => [option.id, option.label]));
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const close = (focusBack: boolean) => {
    setOpen(false);
    if (focusBack) anchorRef.current?.focus();
  };

  if (field.type === "single") {
    // 认不出的 id（不该有：删选项时值跟着清）当没填，同 `valueLabels`。
    const chosen = typeof value === "string" && known.has(value) ? value : null;
    return (
      <>
        <button
          ref={anchorRef}
          type="button"
          aria-label={label}
          aria-haspopup="listbox"
          aria-expanded={open}
          data-option-picker={field.id}
          disabled={locked}
          onClick={() => setOpen((now) => !now)}
          className={`${tone.trigger} ${chosen === null ? tone.empty : tone.filled}`}
        >
          <span className="min-w-0 truncate">{chosen === null ? "未填" : known.get(chosen)}</span>
          <span aria-hidden="true" className="shrink-0 text-[10px] opacity-60">
            ▾
          </span>
        </button>
        {open && !locked && (
          <OptionList
            anchor={anchorRef}
            label={label}
            options={field.options.map((option) => ({ id: option.id, label: option.label }))}
            isChosen={(id) => id === chosen}
            withEmpty
            multi={false}
            onPick={(id) => {
              close(true);
              if (id !== chosen) onChange(id);
            }}
            onClose={close}
          />
        )}
      </>
    );
  }

  const chosen = Array.isArray(value) ? value.filter((id) => known.has(id)) : [];
  const toggle = (id: string) => {
    if (locked) return;
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(field.options.map((option) => option.id).filter((one) => next.has(one)));
  };
  return (
    <span data-option-picker={field.id} className={tone.gap}>
      {field.options
        .filter((option) => chosen.includes(option.id))
        .map((option) => (
          <span key={option.id} data-picked-option={option.label} className={tone.chip}>
            <span className="min-w-0 truncate">{option.label}</span>
            {!locked && (
              <button
                type="button"
                aria-label={`去掉「${option.label}」`}
                onClick={() => toggle(option.id)}
                className="grid h-5 w-5 shrink-0 place-items-center rounded text-[12px] leading-none opacity-60 transition hover:bg-white/70 hover:opacity-100"
              >
                ×
              </button>
            )}
          </span>
        ))}
      {chosen.length === 0 && locked && <span className="text-[13px] text-(color:--c-b0a498)">未填</span>}
      {!locked && (
        <button
          ref={anchorRef}
          type="button"
          aria-label={`给「${label}」添加`}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen((now) => !now)}
          className={tone.add}
        >
          ＋ 添加
        </button>
      )}
      {open && !locked && (
        <OptionList
          anchor={anchorRef}
          label={label}
          options={field.options.map((option) => ({ id: option.id, label: option.label }))}
          isChosen={(id) => id !== null && chosen.includes(id)}
          withEmpty={false}
          multi
          onPick={(id) => {
            if (id !== null) toggle(id);
          }}
          onClose={close}
        />
      )}
    </span>
  );
}

/** 列表放在那颗按钮哪儿：贴着它下面，下面放不下（不到 320）而上面更宽就翻到上面。宽至少 240、至多 360，不出窗口。 */
function placeNear(anchor: HTMLElement): CSSProperties {
  const box = anchor.getBoundingClientRect();
  const width = Math.min(360, Math.max(240, box.width));
  const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
  const below = window.innerHeight - box.bottom;
  const up = below < 320 && box.top > below;
  return up ? { left, width, bottom: window.innerHeight - box.top + 4 } : { left, width, top: box.bottom + 4 };
}

/**
 * 能搜的那张列表（单选、多选共用）：顶上一格打字过滤，底下是选项。焦点在打字那一格里，↑↓ 挪的是「当前那一项」（`aria-activedescendant`），
 * 回车选它；单选选了就关、多选不关。点在外面、Esc 关。
 */
function OptionList({
  anchor,
  label,
  options,
  isChosen,
  withEmpty,
  multi,
  onPick,
  onClose,
}: {
  anchor: RefObject<HTMLButtonElement | null>;
  label: string;
  options: readonly Item[];
  isChosen: (id: string | null) => boolean;
  /** 单选：没打字时最上面一项「未填」（清掉这一格）。打了字、字也对得上「未填」时照样列。 */
  withEmpty: boolean;
  multi: boolean;
  onPick: (id: string | null) => void;
  onClose: (focusBack: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  /**
   * 一挂上就算好位置（那颗按钮已经在页面上了）：~~先藏着（`visibility: hidden`）、挂上之后再量~~——藏着的那一拍里打字那一格拿不到焦点
   * （浏览器不给 `visibility: hidden` 里的元素焦点，jsdom 给），真浏览器里点开以后打的字落不进去（e2e 量到）。
   */
  const [place, setPlace] = useState<CSSProperties | null>(() => (anchor.current === null ? null : placeNear(anchor.current)));
  const popupRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listId = useId();
  const items: Item[] = [
    ...(withEmpty && optionMatches("未填", query) ? [{ id: null, label: "未填" }] : []),
    ...options.filter((option) => optionMatches(option.label, query)),
  ];
  // 一打开，当前那一项落在已经选着的那一个上（没打字时）；打了字落在第一个对得上的上。
  const startAt = () => {
    if (query.trim() !== "") return 0;
    const at = items.findIndex((item) => isChosen(item.id));
    return at === -1 ? 0 : at;
  };
  const [active, setActive] = useState(startAt);
  const current = Math.min(active, items.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;

  useLayoutEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 页面滚了、窗口变了：跟着那颗按钮挪。点在列表和那颗按钮以外：关（焦点不抢回来，作者点的是别处）。
  useEffect(() => {
    const follow = () => {
      if (anchor.current !== null) setPlace(placeNear(anchor.current));
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target !== null && (popupRef.current?.contains(target) || anchor.current?.contains(target))) return;
      onClose(false);
    };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [anchor, onClose]);

  useEffect(() => {
    if (current < 0) return;
    document.getElementById(optionId(current))?.scrollIntoView?.({ block: "nearest" });
  });

  const onKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(Math.min(current + 1, items.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(Math.max(current - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current >= 0 && items[current] !== undefined) onPick(items[current].id);
    } else if (event.key === "Escape") {
      // 只关这张列表：外面的框（设置框、浮窗）不跟着关。
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    }
  };

  return createPortal(
    <div
      ref={popupRef}
      data-option-list=""
      role="presentation"
      style={place ?? { visibility: "hidden" }}
      className={`fixed ${LAYER.popup} flex max-h-[320px] flex-col overflow-hidden rounded-xl border border-(color:--c-e0d6c9) bg-white p-1 text-left shadow-lg`}
    >
      <input
        ref={inputRef}
        role="combobox"
        aria-label={`搜索「${label}」的选项`}
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={current >= 0 ? optionId(current) : undefined}
        value={query}
        placeholder="打几个字找"
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={onKey}
        className="mb-1 w-full shrink-0 rounded-lg bg-(color:--c-faf6ef) px-2.5 py-1.5 text-[13px] text-(color:--c-3b3631) outline-none ring-1 ring-(color:--c-ebe2d6) placeholder:text-(color:--c-c2b5a7) focus:bg-white focus:ring-(color:--c-d2ad6b)"
      />
      <div id={listId} role="listbox" aria-label={`「${label}」的选项`} aria-multiselectable={multi || undefined} className="min-h-0 overflow-y-auto">
        {items.length === 0 && <div className="px-2.5 py-1.5 text-[13px] text-(color:--c-b0a498)">没有对得上的选项</div>}
        {items.map((item, index) => {
          const picked = isChosen(item.id);
          return (
            <div
              key={item.id ?? "__empty"}
              id={optionId(index)}
              role="option"
              aria-selected={picked}
              data-active={index === current ? "" : undefined}
              // 按下就选：等到 click 时焦点已经离开打字那一格。
              onMouseDown={(event) => {
                event.preventDefault();
                onPick(item.id);
              }}
              onMouseEnter={() => setActive(index)}
              className={`flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px] ${
                index === current ? "bg-(color:--c-f4efe8)" : ""
              } ${item.id === null ? "text-(color:--c-8b8177)" : picked ? "font-medium text-(color:--c-4d4540)" : "text-(color:--c-5a5149)"}`}
            >
              {multi && (
                <span aria-hidden="true" className={`w-3 shrink-0 text-[12px] ${picked ? "text-(color:--c-7d6a93)" : "text-transparent"}`}>
                  ✓
                </span>
              )}
              <span className="min-w-0 break-words">{item.label}</span>
            </div>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
