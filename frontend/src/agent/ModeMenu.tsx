import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { EDIT_HINT, EDIT_LABEL, MODE_HINT, MODE_LABEL, SUB_LABEL, type EditMode, type ModeChoice } from "../api/aiMode";
import { LAYER } from "../layers";
import { Chevron, Glyph } from "../ui";

/**
 * 协作框左下角那个下拉：三个模式（作者 10-26，调研第十一节；单子 order-fe-ai-modes 第 1 条）。替掉~~左下角「自动模式」那颗开关~~和~~右边「只读锁定」
 * 那颗按钮~~。
 *
 * - 第一层三项：只读锁定 / 允许修改 › / 全自动模式，每项下面一行小字说这一档 AI 能做到哪一步（`MODE_HINT`；「允许修改」那一行是固定的 `EDIT_HINT`）。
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
 *
 * **样子**（作者 10-27：「没有质感，不要加边框，而且不同模式请使用不同 icon」「> 的弯曲程度和字体太小了，改变icon」；单子 order-fe-mode-menu-polish，
 * 设计 CONTROL 定）：
 * - 一个模式一个画的图标（`LOOK`；图标在 `ui.tsx` 的 `drawnGlyphs`）：只读锁定一把锁（琥珀）、允许修改一支墨色的笔、正文需复核同一支笔 + 右下角
 *   黄点、连贯修改同一支笔 + 右下角绿点（作者 10-27 改：「正文需复核，是笔右下角一个黄点；连贯修改是笔右下角一个绿点」）、全自动模式四角星（`auto-*`
 *   那一家，同「AI 自动 · 第 N 步」）。
 * - 收起时：~~带边框的小胶囊 + 小圆点~~，不画边框、不铺底，同右边模型那两个下拉（`AgentPicker` 的 `inline`）；指上去、展开时铺一层淡暖灰。只读锁定
 *   时一直铺淡琥珀底：作者 10-21 要过「不用点开就看得出这本书锁着」。
 * - 菜单：~~描边的白框~~，只靠阴影和暖白底分出来；每一行左边图标装在模式色很淡的小圆底里，中间名字 14px、小字 12.5px（~~11px~~，作者嫌小），
 *   右边现在这一档一个对勾（颜色跟这一档的记号走）；「允许修改」那一行右边是画的 `Chevron` 朝右（~~打出来的 `›` 装在小方框里~~：仓库的规矩是箭头一律画，见 `ui.tsx` 的
 *   `Chevron` 上面那段）。
 */

type Row = "readonly" | "edit" | "auto";
const ROWS: readonly Row[] = ["readonly", "edit", "auto"];
const SUBS: readonly EditMode[] = ["review", "continuous"];
/**
 * 菜单的宽（`w-[320px]`）、子菜单的宽（`w-[300px]`）：量右边放不放得下用。~~300 / 280~~（单子给的数）：小字不截以后，加 20px 让长的那两句少折一行。
 */
const MENU_WIDTH = 320;
const SUB_WIDTH = 300;
const SUB_GAP = 4;
/** 离窗口右边至少留这么多。 */
const EDGE = 8;

const rowOf = (value: ModeChoice): Row => (value === "readonly" ? "readonly" : value === "auto" ? "auto" : "edit");

/**
 * 每一样的图标（`drawnGlyphs` 里的名字）、图标的颜色、小圆底那一层淡色（同时是点外面那一圈的底色，`--glyph-halo`）、选中时名字的样子、对勾的颜色。
 * 收起的按钮按停在哪一档取（复核 / 连贯取子选项那一份），菜单第一层「允许修改」那一行取 `edit`。类名写全，Tailwind 才扫得到。
 *
 * 「允许修改」下面两档（作者 10-27 改）：同一支墨色笔，靠右下角的点分——复核暖黄、连贯绿（点的颜色在图标里）；小圆底中性暖灰；选中时名字墨色加粗，
 * 对勾跟点的颜色走。~~墨绿笔加对勾 / 靛蓝笔拖波浪线、各铺一层同色的淡底~~（单子第一版）。第一层「允许修改」是不带点的那支笔，底子同这两档。
 */
type Look = {
  readonly icon: string;
  readonly ink: string;
  readonly wash: string;
  readonly picked: string;
  readonly check: string;
};
const LOOK: Readonly<Record<ModeChoice | "edit", Look>> = {
  readonly: { icon: "lock", ink: "text-(color:--c-9a6a16)", wash: "bg-(color:--c-fbf1df) [--glyph-halo:var(--c-fbf1df)]", picked: "font-medium text-(color:--c-9a6a16)", check: "text-(color:--c-9a6a16)" },
  edit: { icon: "pen", ink: "text-(color:--c-4a4540)", wash: "bg-(color:--c-f2ede5) [--glyph-halo:var(--c-f2ede5)]", picked: "font-semibold text-(color:--c-4a4540)", check: "text-(color:--c-4a4540)" },
  review: { icon: "penReview", ink: "text-(color:--c-4a4540)", wash: "bg-(color:--c-f2ede5) [--glyph-halo:var(--c-f2ede5)]", picked: "font-semibold text-(color:--c-4a4540)", check: "text-(color:--c-e2a81f)" },
  continuous: { icon: "penContinuous", ink: "text-(color:--c-4a4540)", wash: "bg-(color:--c-f2ede5) [--glyph-halo:var(--c-f2ede5)]", picked: "font-semibold text-(color:--c-4a4540)", check: "text-(color:--c-3f9a6b)" },
  auto: { icon: "sparkle", ink: "text-auto-mark", wash: "bg-auto-wash [--glyph-halo:var(--color-auto-wash)]", picked: "font-medium text-auto-mark", check: "text-auto-mark" },
};

/** 菜单、子菜单那一身：不画边框，暖白底 + 两层阴影；弹出时淡入、往上浮 4px（`index.css` 的 `mode-menu-in`，减少动态效果时不动）。 */
const PANEL_CLASS =
  "flex flex-col gap-0.5 rounded-xl bg-(color:--c-fffdf9) p-1.5 shadow-[0_12px_32px_-8px_var(--c-r23-44-42-0_18),0_2px_6px_var(--c-r23-44-42-0_06)] motion-safe:animate-[mode-menu-in_120ms_ease-out]";

/** 一行：最矮 44px；指上去、键盘停在上面铺一层淡暖灰，键盘焦点另有一圈。 */
const ROW_CLASS =
  "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left outline-none transition-colors hover:bg-(color:--c-f5f0e8) focus:bg-(color:--c-f5f0e8) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(color:--c-2f6b62)/35";

/** 现在这一档右边那个对勾（14px；颜色同这一档的记号：锁的琥珀、点的黄 / 绿、四角星的灰绿）。 */
function Check({ ink }: { ink: string }) {
  return (
    <svg
      aria-hidden="true"
      data-mode-check=""
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-3.5 w-3.5 shrink-0 ${ink}`}
    >
      <path d="M3.4 8.4l3 3 6.2-6.8" />
    </svg>
  );
}

/** 一行里左中两格：小圆底里的图标；名字（选中时换成 `picked` 那样）、下面那行小字。右边那一格由调用处给。 */
function RowBody({ look, name, hint, checked }: { look: Look; name: string; hint: string; checked: boolean }) {
  return (
    <>
      <span aria-hidden="true" className={`grid h-7 w-7 shrink-0 place-items-center rounded-full ${look.wash}`}>
        <Glyph name={look.icon} className={`text-[16px] ${look.ink}`} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span data-mode-name="" className={`text-[14px] leading-5 ${checked ? look.picked : "font-medium text-(color:--c-3f4844)"}`}>
          {name}
        </span>
        {/*
          ~~最多两行（`line-clamp-2`）~~：作者 10-27 改字以前，全自动模式那一句、连贯修改那一句在这个宽度里要三行，截掉的正好是那两句的后半截——
          说清这一档能做到哪一步是这一行小字的全部用处，不截（fe 10-27 截图里看出来的）。改字以后最长两行，照旧不截：以后改长了也不会被藏掉。
          `text-pretty`：末行别只剩一个字；不认它的浏览器照常折，只是难看一点，不用兜底。
        */}
        <span className="text-pretty text-[12.5px] leading-[1.5] text-(color:--c-8d8277)">{hint}</span>
      </span>
    </>
  );
}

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

  /*
    收起的按钮底色：~~带边框（`ring-1`）的小胶囊~~。平时不铺底，指上去、展开时一层淡暖灰（底栏里别的按钮悬停也是这一色）；只读锁定一直铺淡琥珀，
    指上去、展开时深一点点。全自动模式跑着时按钮灰着，悬停不变色（`enabled:`）。
  */
  // `--glyph-halo`：复核 / 连贯那颗点外面垫的那一圈，跟着按钮此刻的底色（平时是输入框那个白盒子）。
  const tone =
    value === "readonly"
      ? open
        ? "bg-(color:--c-f7e7c9) text-(color:--c-7a4f0e)"
        : "bg-(color:--c-fbf1df) text-(color:--c-7a4f0e) enabled:hover:bg-(color:--c-f7e7c9)"
      : open
        ? "bg-(color:--c-f2ede5) text-(color:--c-4a4540) [--glyph-halo:var(--c-f2ede5)]"
        : "text-(color:--c-4a4540) [--glyph-halo:var(--c-ffffff)] enabled:hover:bg-(color:--c-f2ede5) enabled:hover:[--glyph-halo:var(--c-f2ede5)]";
  const look = LOOK[value];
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
        // 键盘焦点：~~浏览器那一圈蓝框~~（Esc 收起后焦点回到这里就冒出来），换成和菜单里那几行同一圈淡墨绿，只在键盘焦点时有。
        // 全自动模式跑着：名字转淡、四角星闪（灰着，点不开）。
        className={`inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-[13px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-(color:--c-2f6b62)/35 disabled:cursor-not-allowed disabled:text-(color:--c-9c9289) ${tone}`}
      >
        {/* 全自动模式跑着：四角星慢慢闪（~~那个小圆点闪~~），同原来。 */}
        <Glyph
          name={look.icon}
          className={`text-[15px] ${look.ink}${value === "auto" && disabled ? " motion-safe:animate-pulse" : ""}`}
        />
        <span data-mode-label="">{MODE_LABEL[value]}</span>
        <Chevron open={open} className="!h-3 !w-3 text-(color:--c-978c82) motion-reduce:transition-none" />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          aria-label="AI 模式"
          data-mode-popover={menuAlign}
          className={`absolute bottom-[calc(100%+6px)] ${menuAlign === "start" ? "left-0" : "right-0"} ${LAYER.popup} w-[320px] ${PANEL_CLASS}`}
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
            className={ROW_CLASS}
          >
            <RowBody look={LOOK.readonly} name={MODE_LABEL.readonly} hint={MODE_HINT.readonly} checked={value === "readonly"} />
            {value === "readonly" && <Check ink={LOOK.readonly.check} />}
          </div>
          {/*
            「允许修改」那一行：点字（这一整行，除了右边那个朝右的箭头）是直接换到上一次选的那一种；箭头那一格点一下是展开子菜单，指到这一行上也展开。
            一行只有一个能拿焦点的，键盘在这一行上按 → 展开（不在行里再放一颗按钮：菜单里的一项里面再嵌一颗按钮，读屏和方向键都说不清）。
            ~~打出来的 `›` 装在一个小方框里~~（作者 10-27：「> 的弯曲程度和字体太小了，改变icon」）：换成画的 `Chevron` 转过来朝右，不装方框。
            这一行右边是箭头、不打对勾：停在复核 / 连贯时名字用模式色，对勾打在子菜单里那一项上。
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
              className={`${ROW_CLASS}${subOpen ? " bg-(color:--c-f5f0e8)" : ""}`}
            >
              <RowBody look={LOOK.edit} name={EDIT_LABEL} hint={EDIT_HINT} checked={editChecked} />
              <span
                data-mode-sub-toggle=""
                aria-hidden="true"
                title="选「正文需复核」还是「连贯修改」"
                className="grid h-7 w-7 shrink-0 place-items-center text-(color:--c-8d8277)"
              >
                <Chevron className="-rotate-90" />
              </span>
            </div>
            {subOpen && (
              <div
                role="menu"
                aria-label={EDIT_LABEL}
                data-mode-submenu={subSide}
                // 菜单有 6px 内边距：从这一行的边量出去 10px，就是离菜单的边 4px（`SUB_GAP`）。
                className={`absolute top-0 ${subSide === "right" ? "left-[calc(100%+10px)]" : "right-[calc(100%+10px)]"} ${LAYER.popup} w-[300px] ${PANEL_CLASS}`}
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
                    className={ROW_CLASS}
                  >
                    <RowBody look={LOOK[sub]} name={SUB_LABEL[sub]} hint={MODE_HINT[sub]} checked={value === sub} />
                    {value === sub && <Check ink={LOOK[sub].check} />}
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
            className={ROW_CLASS}
          >
            <RowBody look={LOOK.auto} name={MODE_LABEL.auto} hint={MODE_HINT.auto} checked={value === "auto"} />
            {value === "auto" && <Check ink={LOOK.auto.check} />}
          </div>
        </div>
      )}
    </div>
  );
}
