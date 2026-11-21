import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { LAYER } from "../layers";
import { Glyph } from "../ui";
import { onRailPopup } from "../variants/railPopup";
import type { Gesture } from "./lastGesture";
import type { GroupSide, Tab, TabsState } from "./tabModel";
import { TAB_GLYPH } from "./tabPlaces";

/**
 * 点到已经开着的那一页时弹的小列表（作者 11-19，单子 order-1119-layout-text D 第 2 条：「参考浮窗设计，上面会弹出一个tooltip显示所有开着的标签页：XXX [左]（开着的名字）、
 * XXX [右]（开着的名字），以及最下面的新建页面。点击新建页面时才新开标签，点击已有标签页时就切过去。如果同一侧存在多个相同标签页，那就显示多个。注意tooltip的每个item旁边也有 x，
 * 用户发现多了或者不需要也能顺手x关闭标签。」）。
 *
 * - 样子照图标栏「浮窗」那个列表（`FloatWindows.tsx` 的 `FloatLauncher`）：264 宽、白底圆角、每一行「名字 [左]」后面一颗 ×，最下面一行虚线框「新建页面」。在浮窗里的写「[浮窗]」。
 * - 贴着点的那一处弹（`Gesture`：点在谁身上；它后来没了就用点的那一刻记下的位置）：下面放得下往下、放不下往上，左右夹在窗口里。挂在 `body` 上（`fixed`、`popup` 那一层），
 *   不被标签栏、浮窗盖住，也不落在哪一组里头（点它不算点在那一组里）。
 * - 点一行：切过去（不挪）。×：关掉那个标签、这一行跟着没了，列表不收（行是外面照标签状态现算的）。「新建页面」：在正在操作的那一组新开一个。
 * - Esc、点外面收起，什么都不变（会话已经摆回刚才那一页）。键盘：开出来时焦点在第一行，↑ / ↓ 换行（含「新建页面」），回车点那一行，Delete / Backspace 关那一行的标签。
 *   收起时焦点在列表里就还给点的那一处（还在、能拿焦点的话）。
 */
export type OpenCopy = { side: GroupSide | null; tab: Tab };

/**
 * 这一个开着的标签此刻是不是它那一处**当前显示的那一个**（作者 11-21「如果现在正在打开的左、右是这个页面，条目应该显示成按下（或者说是激活）状态。已经被折叠起来的
 * 标签页也算」；浮窗 CONTROL 问过，作者选「浮窗开着算、最小化不算」；单子 order-copies-active）：
 * - 左组 / 右组里的：是那一组的当前标签（`active`）。**那一组折叠成竖条（`minimized`）也算**。
 * - 浮窗里的（`side` 是 `null`）：在 `floatShown` 里——没最小化的浮窗当前那一页（`TabsApi.floatShown`，`floatLayout.ts` 的 `shownPages`）。最小化了、或是那扇浮窗后面的标签页，不算。
 * 照标签状态现算，不另存一份。
 */
export function copyShown(state: TabsState, floatShown: ReadonlySet<string>, copy: OpenCopy): boolean {
  return copy.side === null ? floatShown.has(copy.tab.id) : state[copy.side].active === copy.tab.id;
}

const WIDTH = 264;
const MARGIN = 8;
const GAP = 4;

const SIDE_TAG: Record<"left" | "right" | "float", string> = { left: "[左]", right: "[右]", float: "[浮窗]" };
const SIDE_WORD: Record<"left" | "right" | "float", string> = { left: "左边", right: "右边", float: "浮窗里" };

export function OpenCopiesMenu({
  anchor,
  rows,
  shown,
  labelOf,
  onPick,
  onCreate,
  onClose,
  onDismiss,
}: {
  anchor: Gesture;
  rows: readonly OpenCopy[];
  /** 哪几行画成按下（`copyShown`）。 */
  shown: (copy: OpenCopy) => boolean;
  labelOf: (tab: Tab) => string;
  onPick: (copy: OpenCopy) => void;
  onCreate: () => void;
  onClose: (copy: OpenCopy) => void;
  onDismiss: () => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  /** 开出来那一刻（`performance.now()`）：这之前按下去的那一下（就是点出这个列表的那一下）不算「点外面」。 */
  const openedAt = useRef(performance.now());
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  /*
    图标栏上弹出来哪一张（悬停列表、浮窗列表、「更多」菜单），这一张当场收，屏幕上只留一张（`variants/railPopup.ts` 那一声，同一个事件里收、同一次画出来）。
    ~~只有悬停列表弹出来时收它（`TabsApi.dismissCopies`）~~：开着时移到「浮窗」上，浮窗列表照样弹、两张叠着（RAILONEPOPUP 报告第 5 节，SIDEBARSTRIP fe 那一支顺手改）。
  */
  useEffect(() => onRailPopup(() => onDismissRef.current()), []);

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null) return;
    const live = anchor.anchor !== null && anchor.anchor.isConnected ? anchor.anchor.getBoundingClientRect() : null;
    const rect = live ?? anchor.rect;
    const width = window.innerWidth;
    const height = window.innerHeight;
    const own = box.offsetHeight;
    if (rect === null) {
      setAt({ left: Math.max(MARGIN, (width - WIDTH) / 2), top: Math.max(MARGIN, (height - own) / 2) });
      return;
    }
    const left = Math.min(Math.max(MARGIN, rect.left), Math.max(MARGIN, width - WIDTH - MARGIN));
    const below = rect.bottom + GAP;
    const above = rect.top - GAP - own;
    const top = below + own <= height - MARGIN || above < MARGIN ? Math.min(below, Math.max(MARGIN, height - MARGIN - own)) : above;
    setAt({ left, top });
    // 只在开出来那一刻摆（行少了不挪：作者正对着那几行点 ×）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor]);

  // 开出来时焦点交给第一行（键盘接着就能 ↑ / ↓）。等摆好了再给（`placed`）：摆好之前这一块是 `visibility: hidden`，真浏览器里拿不到焦点（jsdom 不管这个）。
  const placed = at !== null;
  useEffect(() => {
    if (!placed) return;
    boxRef.current?.querySelector<HTMLButtonElement>("[data-open-copy-main], [data-open-copy-new]")?.focus({ preventScroll: true });
  }, [placed, anchor]);

  useEffect(() => {
    const returnFocus = () => {
      if (boxRef.current?.contains(document.activeElement) !== true) return;
      const back = anchor.anchor;
      if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
    };
    const onDown = (event: PointerEvent) => {
      if (event.timeStamp <= openedAt.current) return;
      if (event.target instanceof Node && boxRef.current?.contains(event.target) === true) return;
      onDismissRef.current();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      returnFocus();
      onDismissRef.current();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={boxRef}
      role="group"
      aria-label="这一页已经开着"
      data-open-copies=""
      style={{ left: at?.left ?? 0, top: at?.top ?? 0, width: WIDTH, visibility: at === null ? "hidden" : undefined }}
      className={`fixed ${LAYER.popup} ${COPIES_BOX}`}
    >
      <CopiesRows boxRef={boxRef} rows={rows} shown={shown} labelOf={labelOf} onPick={onPick} onCreate={onCreate} onClose={onClose} />
    </div>,
    document.body,
  );
}

/** 那一张的盒子（点出来那张、图标栏悬停那张共用，同浮窗列表 `FloatWindows.tsx` 的 `listBox`）：白底圆角、一道边、一层影；宽 `COPIES_WIDTH` 写在用的那一处的 `style` 里。 */
export const COPIES_BOX =
  "rounded-xl border border-(color:--c-dbd0c2) bg-white p-1.5 text-[13px] text-(color:--c-4d4742) shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]";
export const COPIES_WIDTH = WIDTH;

/**
 * 那一张里面：每一个开着的一行（「名字 [左]」+ ×），最下面「新建页面」（作者 11-19 D 第 2 条那几句；点出来那张和图标栏悬停那张一份样子，作者 11-20 / 单子 order-rail-hover）。
 * 键盘：↑ / ↓ 在这几行之间换（含「新建页面」，到头接另一头），回车点那一行，Delete / Backspace 关那一行的标签、焦点落到下一行。`boxRef` 是装着这几行的那一层。
 * `tabbable` 为 false（图标栏悬停那张）：这几行不进 Tab 的先后，Tab 从这一颗直接到图标栏下一颗（每一颗都弹一张，Tab 一路走过去不该每张都要走一遍），↓ / ↑ 从按钮进来。
 *
 * 此刻显示着的那几行（`shown`，两张都用 `copyShown` 现算）画成按下（作者 11-21，单子 order-copies-active）：底色深一档 `--c-ebe4da` + 琥珀色粗体字
 * （字同「更多」里挪进去那几行当前时 `IconRail.tsx` 的 `MovedPageRow`），读屏 `aria-current="true"`（同标签栏折叠竖条、侧栏竖条那几颗当前的）。
 * ~~底色用 `MovedPageRow` 那一身的 `--c-f5f1eb`~~：那是这张列表的悬停底色，鼠标停在别的行上时两行一个底，分不开；`--c-ebe4da` 是侧栏竖条那几颗的悬停底色，
 * 这一行上 × 的悬停跟着换深一档（`--c-dbd0c2`，这张盒子的边框色），不然 × 悬停在按下那一行上看不出来。点它、×、键盘照旧。
 */
export function CopiesRows({
  boxRef,
  rows,
  shown,
  labelOf,
  onPick,
  onCreate,
  onClose,
  tabbable = true,
}: {
  boxRef: RefObject<HTMLElement | null>;
  rows: readonly OpenCopy[];
  /** 哪几行画成按下（`copyShown`）。 */
  shown: (copy: OpenCopy) => boolean;
  labelOf: (tab: Tab) => string;
  onPick: (copy: OpenCopy) => void;
  onCreate: () => void;
  onClose: (copy: OpenCopy) => void;
  tabbable?: boolean;
}) {
  /** ↑ / ↓ 在这几行（每一行的那一颗 + 最下面「新建页面」）之间换；到头接另一头。 */
  const move = (event: ReactKeyboardEvent<HTMLElement>, delta: 1 | -1) => {
    const items = [...(boxRef.current?.querySelectorAll<HTMLButtonElement>("[data-open-copy-main], [data-open-copy-new]") ?? [])];
    if (items.length === 0) return;
    event.preventDefault();
    const at = items.indexOf(event.currentTarget as HTMLButtonElement);
    items[(at + delta + items.length) % items.length].focus({ preventScroll: true });
  };

  const close = (copy: OpenCopy, index: number) => {
    // 关掉以后焦点落到下一行（没有下一行就上一行，都没有就「新建页面」）：键盘连着按 Delete 一行行关。
    const items = [...(boxRef.current?.querySelectorAll<HTMLButtonElement>("[data-open-copy-main]") ?? [])];
    const keep = items[index + 1] ?? items[index - 1] ?? null;
    const focusKeep = boxRef.current?.contains(document.activeElement) === true;
    onClose(copy);
    if (!focusKeep) return;
    window.requestAnimationFrame(() => {
      if (keep !== null && keep.isConnected) keep.focus({ preventScroll: true });
      else boxRef.current?.querySelector<HTMLButtonElement>("[data-open-copy-new]")?.focus({ preventScroll: true });
    });
  };

  return (
    <>
      {rows.map((copy, index) => {
        const where = copy.side ?? "float";
        const name = labelOf(copy.tab);
        const on = shown(copy);
        return (
          <div
            key={copy.tab.id}
            data-open-copy={copy.tab.id}
            data-open-copy-side={where}
            className={`flex items-center gap-0.5 rounded-lg ${on ? "bg-(color:--c-ebe4da)" : "hover:bg-(color:--c-f5f1eb)"}`}
          >
            <button
              type="button"
              data-open-copy-main=""
              aria-label={`切到${SIDE_WORD[where]}的「${name}」`}
              aria-current={on ? "true" : undefined}
              tabIndex={tabbable ? undefined : -1}
              onClick={() => onPick(copy)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") move(event, 1);
                else if (event.key === "ArrowUp") move(event, -1);
                else if (event.key === "Delete" || event.key === "Backspace") {
                  event.preventDefault();
                  close(copy, index);
                }
              }}
              className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-2 pl-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-(color:--c-c59a62)"
            >
              <Glyph name={TAB_GLYPH[copy.tab.kind]} className={`shrink-0 text-[13px] ${on ? "text-(color:--c-8b5716)" : "text-(color:--c-9b9086)"}`} />
              <span data-open-copy-name="" className={`min-w-0 truncate ${on ? "font-semibold text-(color:--c-8b5716)" : "text-(color:--c-38332e)"}`}>
                {name}
              </span>
              <span data-open-copy-tag="" className="shrink-0 text-(color:--c-a0958a)">
                {SIDE_TAG[where]}
              </span>
            </button>
            <button
              type="button"
              aria-label={`关闭${SIDE_WORD[where]}的「${name}」`}
              title="关闭"
              tabIndex={-1}
              onClick={() => close(copy, index)}
              className={`grid h-7 w-7 shrink-0 place-items-center rounded-md text-[15px] text-(color:--c-8d8277) hover:text-(color:--c-4d4742) ${
                on ? "hover:bg-(color:--c-dbd0c2)" : "hover:bg-(color:--c-ebe4da)"
              }`}
            >
              <Glyph name="close" />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        data-open-copy-new=""
        tabIndex={tabbable ? undefined : -1}
        onClick={onCreate}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") move(event, 1);
          else if (event.key === "ArrowUp") move(event, -1);
        }}
        className={`flex w-full items-center gap-2 rounded-lg border border-dashed border-(color:--c-d8cfc4) px-2.5 py-2 text-left text-(color:--c-8d8277) outline-none transition-colors hover:border-(color:--c-c4b5a3) hover:bg-(color:--c-faf7f3) hover:text-(color:--c-5c554e) focus-visible:ring-2 focus-visible:ring-(color:--c-c59a62) ${
          rows.length > 0 ? "mt-1" : ""
        }`}
      >
        <Glyph name="plus" className="text-[15px]" />
        新建页面
      </button>
    </>
  );
}
