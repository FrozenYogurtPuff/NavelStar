import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { EDIT_LABEL, MODE_HINT, MODE_LABEL, SUB_LABEL, type EditMode, type ModeChoice } from "../api/aiMode";
import { LAYER } from "../layers";
import { Chevron } from "../ui";

/**
 * 协作框左下角那个下拉：三个模式（作者 10-26，调研第十一节；单子 order-fe-ai-modes 第 1 条）。替掉~~左下角「自动模式」那颗开关~~和~~右边「只读锁定」
 * 那颗按钮~~。
 *
 * - 第一层三项：只读锁定 / 允许修改 › / 全自动模式，每项下面一行小字说这一档 AI 能做到哪一步（`MODE_HINT`）。
 * - 「允许修改」那一行：**点字是直接换到上一次选的那一种**（`editMode`，第一次是「正文需复核」）；点 › 是展开子菜单（正文需复核 / 连贯修改；只开不收）。
 *   子菜单点一下、键盘方向键都能展开（在这一行上按 →），指上去也展开——不只靠悬停（作者 10-26）。
 * - 收起时按钮上的字（作者 10-26 定）：「只读锁定」「允许修改·复核」「允许修改·连贯」「全自动模式」（`MODE_LABEL`）。
 * - 全自动模式在跑：按钮灰着（`disabled`），悬停说怎么停。选了还没开跑的那一下照常能换回别的档。
 *
 * 弹出照协作框底栏另外那一个（思考深度那条滑动条，`EffortSlider`）：往上弹（底栏在页面最底下）、层级 `LAYER.popup`、点外面在 `pointerdown` 上收、
 * Esc 装在 `window` 捕获阶段只收这一片、焦点在里面就还给按钮。键盘照 WAI-ARIA 的 menu：↑ ↓ 在一层里走、Home / End、→ 进子菜单、← / Esc 退出来、
 * Enter / 空格选、Tab 收起。
 *
 * 菜单默认从按钮左边往右展开、子菜单默认往右飞出；右边放不下（窄窗口里协作栏缩成右下角那个浮窗、协作栏换到右边那一格的时候）就往左（`menuAlign` /
 * `subSide`）。
 */

type Row = "readonly" | "edit" | "auto";
const ROWS: readonly Row[] = ["readonly", "edit", "auto"];
const SUBS: readonly EditMode[] = ["review", "continuous"];
/** 菜单的宽（`w-[248px]`）、子菜单的宽（`w-[268px]`）：量右边放不放得下用。 */
const MENU_WIDTH = 248;
const SUB_WIDTH = 268;
const SUB_GAP = 4;
/** 离窗口右边至少留这么多。 */
const EDGE = 8;

const rowOf = (value: ModeChoice): Row => (value === "readonly" ? "readonly" : value === "auto" ? "auto" : "edit");

export function ModeMenu({
  value,
  editMode,
  disabled = false,
  disabledTitle,
  onChoose,
}: {
  /** 此刻停在哪：书里存的那一档，或者选了全自动模式（还没开跑、正在跑都算）。 */
  value: ModeChoice;
  /** 直接点「允许修改」换到哪一种（上一次选的那一种）。 */
  editMode: EditMode;
  /** 全自动模式在跑：按钮灰着。 */
  disabled?: boolean;
  /** 灰着时悬停那一句。 */
  disabledTitle?: string;
  /** 选了哪一档（选的就是现在这一档也照样说一声，由调用处决定发不发）。 */
  onChoose: (choice: ModeChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [subSide, setSubSide] = useState<"right" | "left">("right");
  /** 菜单从按钮左边往右展开（`start`），还是从按钮右边往左展开（`end`）。 */
  const [menuAlign, setMenuAlign] = useState<"start" | "end">("start");
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Partial<Record<Row, HTMLDivElement | null>>>({});
  const subRefs = useRef<Partial<Record<EditMode, HTMLDivElement | null>>>({});
  /** Esc 那一道装在 `window` 上、只装一次：读当下子菜单开没开。 */
  const subOpenRef = useRef(subOpen);
  subOpenRef.current = subOpen;
  /** 这一次展开子菜单是键盘按 → 来的：展开那一拍把焦点落进去（鼠标指上去展开不抢焦点）。 */
  const focusSubRef = useRef(false);

  const close = (refocus: boolean) => {
    setOpen(false);
    setSubOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  // 打开的那一下焦点落在现在这一档那一行上：键盘的人点开就能上下走。
  useEffect(() => {
    if (!open) return;
    rowRefs.current[rowOf(value)]?.focus();
    // 只在打开那一下落：开着时 `value` 变了（选了一档，马上就收）不再挪焦点。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 跑起来了（灰掉）就收起，不留一个开着却点不了的菜单。
  useEffect(() => {
    if (disabled) close(false);
  }, [disabled]);

  // 点到别处就收起来。在 `pointerdown` 上收，不是 `click`——理由同 `EffortSlider` / `TypographyPanel`。
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const root = rootRef.current;
      if (root !== null && !root.contains(event.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);

  // Esc：子菜单开着先收子菜单（焦点回到「允许修改」那一行），不然收整个；不往下传、不选（同 `EffortSlider`）。
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (subOpenRef.current) {
        setSubOpen(false);
        rowRefs.current.edit?.focus();
        return;
      }
      close(rootRef.current?.contains(document.activeElement) === true);
    };
    window.addEventListener("keydown", escape, true);
    return () => window.removeEventListener("keydown", escape, true);
  }, [open]);

  // 键盘展开的那一下：焦点落在现在那一种上（正停在「允许修改」的某一种时），不然上一次选的那一种。
  useEffect(() => {
    if (!subOpen || !focusSubRef.current) return;
    focusSubRef.current = false;
    subRefs.current[value === "review" || value === "continuous" ? value : editMode]?.focus();
    // 只在展开那一拍。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subOpen]);

  // 菜单往哪边展开：按钮左边起往右放得下就往右，不然从按钮右边起往左（窄窗口里协作栏缩成右下角那个浮窗时，按钮离窗口右边不到一个菜单宽——宽 1024 时
  // 菜单右边出了窗口 5px，fe 10-27 的 e2e 量出来的）。在画出来之前定（`useLayoutEffect`），不先闪一下出框的那一版。jsdom 量出来都是 0，往右。
  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    if (button === null) return;
    setMenuAlign(button.getBoundingClientRect().left + MENU_WIDTH <= window.innerWidth - EDGE ? "start" : "end");
  }, [open]);

  // 子菜单往哪边飞出：量菜单右边到窗口右边还剩多少。jsdom 量出来都是 0，落在右边。
  useLayoutEffect(() => {
    if (!subOpen) return;
    const menu = menuRef.current;
    if (menu === null) return;
    const right = menu.getBoundingClientRect().right;
    setSubSide(right + SUB_GAP + SUB_WIDTH <= window.innerWidth - EDGE ? "right" : "left");
  }, [subOpen]);

  const choose = (choice: ModeChoice) => {
    close(true);
    onChoose(choice);
  };

  const openSub = (byKeyboard: boolean) => {
    // 指上去已经展开了，再按 →：不重渲，直接把焦点落进去。
    if (byKeyboard && subOpenRef.current) {
      subRefs.current[value === "review" || value === "continuous" ? value : editMode]?.focus();
      return;
    }
    if (byKeyboard) focusSubRef.current = true;
    setSubOpen(true);
  };

  const onRowKey = (row: Row, event: ReactKeyboardEvent) => {
    const at = ROWS.indexOf(row);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSubOpen(false);
      const next = ROWS[(at + (event.key === "ArrowDown" ? 1 : ROWS.length - 1)) % ROWS.length];
      rowRefs.current[next]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setSubOpen(false);
      rowRefs.current[event.key === "Home" ? ROWS[0] : ROWS[ROWS.length - 1]]?.focus();
    } else if (event.key === "ArrowRight" && row === "edit") {
      event.preventDefault();
      openSub(true);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(row === "edit" ? editMode : row);
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  const onSubKey = (sub: EditMode, event: ReactKeyboardEvent) => {
    const at = SUBS.indexOf(sub);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      subRefs.current[SUBS[(at + 1) % SUBS.length]]?.focus();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      setSubOpen(false);
      rowRefs.current.edit?.focus();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(sub);
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  const tone =
    value === "auto"
      ? "bg-auto-wash font-medium text-auto-ink ring-1 ring-auto-edge hover:bg-auto-bubble"
      : value === "readonly"
        ? "bg-[#fbecd0] font-medium text-[#7a4f0e] ring-1 ring-[#e3c58c] hover:bg-[#f7e2bb]"
        : "text-[#5c554e] ring-1 ring-[#e4ddd3] hover:bg-[#f2ede5]";
  const dot =
    value === "auto"
      ? `bg-auto-mark${disabled ? " animate-pulse" : ""}`
      : value === "readonly"
        ? "bg-[#c99a3e]"
        : value === "continuous"
          ? "bg-[#6f9a83]"
          : "bg-[#9db3a6]";
  const itemClass = (checked: boolean) =>
    `flex w-full cursor-pointer flex-col gap-0.5 rounded-lg px-2.5 py-1.5 text-left outline-none transition focus:bg-[#f2ede5] hover:bg-[#f6f2ec] ${
      checked ? "bg-[#f6f2ec]" : ""
    }`;
  const editChecked = value === "review" || value === "continuous";

  return (
    <div ref={rootRef} data-mode-menu="" className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`AI 模式：${MODE_LABEL[value]}`}
        data-mode-trigger={value}
        disabled={disabled}
        title={disabled ? disabledTitle : MODE_HINT[value]}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] transition disabled:cursor-not-allowed ${tone}`}
      >
        <span aria-hidden="true" className={`inline-block h-1.5 w-1.5 rounded-full ${dot}`} />
        <span data-mode-label="">{MODE_LABEL[value]}</span>
        <Chevron open={open} className="text-[#a0958a]" />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="AI 模式"
          data-mode-popover={menuAlign}
          className={`absolute bottom-[calc(100%+6px)] ${menuAlign === "start" ? "left-0" : "right-0"} ${LAYER.popup} w-[248px] rounded-xl border border-[#e3dbd2] bg-white p-1 shadow-[0_12px_32px_rgba(73,58,43,0.16)]`}
        >
          <div
            ref={(node) => {
              rowRefs.current.readonly = node;
            }}
            role="menuitemradio"
            aria-checked={value === "readonly"}
            tabIndex={-1}
            data-mode-item="readonly"
            onClick={() => choose("readonly")}
            onKeyDown={(event) => onRowKey("readonly", event)}
            onPointerEnter={() => setSubOpen(false)}
            className={itemClass(value === "readonly")}
          >
            <span className="text-[13px] text-[#3f3934]">{MODE_LABEL.readonly}</span>
            <span className="text-[11px] leading-4 text-[#8d8277]">{MODE_HINT.readonly}</span>
          </div>
          {/*
            「允许修改」那一行：点字（这一整行，除了 ›）是直接换到上一次选的那一种；› 那一格点一下是展开子菜单。一行只有一个能拿焦点的，键盘在这一行上
            按 → 展开（不在行里再放一颗按钮：菜单里的一项里面再嵌一颗按钮，读屏和方向键都说不清）。
          */}
          <div className="relative">
            <div
              ref={(node) => {
                rowRefs.current.edit = node;
              }}
              role="menuitemradio"
              aria-checked={editChecked}
              aria-haspopup="menu"
              aria-expanded={subOpen}
              tabIndex={-1}
              data-mode-item="edit"
              onClick={(event) => {
                // 点 › 只展开、不收：~~点一下开、再点一下收~~——鼠标挪到 › 上那一下（`pointerenter`）已经展开了，紧跟着的点击又把它收回去；触屏点一下也是先
                // `pointerenter` 再点击，一样开了就收（fe 10-27 写 e2e 时撞上的）。收起靠指到别的项、← / Esc、点外面。
                if ((event.target as HTMLElement).closest("[data-mode-sub-toggle]") !== null) {
                  openSub(false);
                  return;
                }
                choose(editMode);
              }}
              onKeyDown={(event) => onRowKey("edit", event)}
              onPointerEnter={() => openSub(false)}
              className={`${itemClass(editChecked)} pr-1`}
            >
              <span className="flex items-center justify-between gap-2">
                <span className="text-[13px] text-[#3f3934]">{EDIT_LABEL}</span>
                <span
                  data-mode-sub-toggle=""
                  aria-hidden="true"
                  title="选「正文需复核」还是「连贯修改」"
                  className={`grid h-6 w-6 place-items-center rounded-md text-[14px] leading-none text-[#8d8277] transition hover:bg-[#ebe4da] hover:text-[#3f3934] ${
                    subOpen ? "bg-[#ebe4da] text-[#3f3934]" : ""
                  }`}
                >
                  ›
                </span>
              </span>
              <span className="text-[11px] leading-4 text-[#8d8277]">直接点沿用「{SUB_LABEL[editMode]}」</span>
            </div>
            {subOpen && (
              <div
                role="menu"
                aria-label={EDIT_LABEL}
                data-mode-submenu={subSide}
                className={`absolute top-0 ${subSide === "right" ? "left-[calc(100%+4px)]" : "right-[calc(100%+4px)]"} ${LAYER.popup} w-[268px] rounded-xl border border-[#e3dbd2] bg-white p-1 shadow-[0_12px_32px_rgba(73,58,43,0.16)]`}
              >
                {SUBS.map((sub) => (
                  <div
                    key={sub}
                    ref={(node) => {
                      subRefs.current[sub] = node;
                    }}
                    role="menuitemradio"
                    aria-checked={value === sub}
                    tabIndex={-1}
                    data-mode-sub={sub}
                    onClick={() => choose(sub)}
                    onKeyDown={(event) => onSubKey(sub, event)}
                    className={itemClass(value === sub)}
                  >
                    <span className="text-[13px] text-[#3f3934]">{SUB_LABEL[sub]}</span>
                    <span className="text-[11px] leading-4 text-[#8d8277]">{MODE_HINT[sub]}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div
            ref={(node) => {
              rowRefs.current.auto = node;
            }}
            role="menuitemradio"
            aria-checked={value === "auto"}
            tabIndex={-1}
            data-mode-item="auto"
            onClick={() => choose("auto")}
            onKeyDown={(event) => onRowKey("auto", event)}
            onPointerEnter={() => setSubOpen(false)}
            className={itemClass(value === "auto")}
          >
            <span className="text-[13px] text-[#3f3934]">{MODE_LABEL.auto}</span>
            <span className="text-[11px] leading-4 text-[#8d8277]">{MODE_HINT.auto}</span>
          </div>
        </div>
      )}
    </div>
  );
}
