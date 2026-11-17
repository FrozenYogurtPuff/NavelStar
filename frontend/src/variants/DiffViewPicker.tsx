import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { setAppearance, useDiffView } from "../appearance";
import { DIFF_VIEWS, type DiffView } from "../diff";
import { LAYER } from "../layers";
import { useLiveActive, useSession } from "../session";

/**
 * diff 三种看法的开关（作者 10-15 第 3 条：「所有 diff 界面，在 livemode 胶囊上都支持选择『显示新版+/显示旧版-/显示对照』，默认显示对照」）：
 * 胶囊条上一颗小圆钮（`LiveBar`，同那一行别的圆钮一样大），**只摆这一档的记号**——「±」对照、「+」新版、「−」旧版，新版那一档底色是绿的、旧版
 * 是红的，一眼看得出现在是哪一种；点开是三行，字照作者的写（`DIFF_VIEWS`）。
 *
 * - 一个开关管全部：选了就存进界面偏好（`appearance.ts` 的 `diffView`），下次打开还是这一种；画红绿的每一处不读它，只挂记号（`diff.ts` 的
 *   `DIFF_SIDE`），藏 / 压淡由 `diffView.css` 一处说了算。
 * - 只改「怎么看」：不碰提议、不发请求。
 * - 胶囊条放不下折进「···」那一档时它跟着批阅那一组一起进去（`LiveBar`）。
 */
export function DiffViewPicker() {
  const session = useSession();
  const view = useDiffView();
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const current = DIFF_VIEWS.find((one) => one.id === view) ?? DIFF_VIEWS[0];

  useLayoutEffect(() => {
    if (!open) return;
    const button = buttonRef.current;
    if (button === null) return;
    const box = button.getBoundingClientRect();
    setPlace({ left: box.left, top: box.bottom + 6 });
  }, [open]);

  // 点外面、按 Esc 收起（同「···」摊开那一组）。
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target === null) return;
      if (menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const choose = (next: DiffView) => {
    setAppearance({ diffView: next });
    setOpen(false);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-diff-view-picker={view}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`diff 怎么看：${current.label}`}
        title={current.label}
        onClick={() => setOpen(!open)}
        className={`grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1 text-[13px] font-medium leading-none transition-colors ${PICKER_TONE[view]}`}
      >
        {current.glyph}
      </button>
      {open &&
        place !== null &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label="diff 怎么看"
            data-diff-view-menu=""
            style={{ left: place.left, top: place.top }}
            /*
              弹出来的那一档（同胶囊下面那一格）。~~live 自己开着「项目设置」框时（写作守则那几类）胶囊条叠在遮罩上面（`LAYER.liveBar`），这一块跟着叠上去~~——
              设置是一页（作者 11-15），没有遮罩。
            */
            className={`fixed ${LAYER.popup} flex min-w-[8.5rem] flex-col rounded-xl border border-(color:--c-e4d9cb) bg-(color:--c-fbf8f3) p-1 shadow-[0_10px_28px_var(--c-r73-58-43-0_18)]`}
          >
            {DIFF_VIEWS.map((one) => (
              <button
                key={one.id}
                type="button"
                role="menuitemradio"
                aria-checked={one.id === view}
                onClick={() => choose(one.id)}
                className={`flex items-center gap-2 rounded-lg px-2 py-1 text-left text-[12.5px] leading-5 transition-colors hover:bg-(color:--c-f2eee8) ${
                  one.id === view ? "font-medium text-(color:--c-3f372f)" : "text-(color:--c-6b6157)"
                }`}
              >
                <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded-full text-[11px] ${PICKER_TONE[one.id]}`}>
                  {one.glyph}
                </span>
                {one.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

/**
 * 那颗圆钮各档的底色：新版绿、旧版红（同 diff 那两种底色，`markClass`），对照不铺底。**不挂 `DIFF_SIDE` 的记号**：它是开关，不是一处改动，
 * 选了旧版它也不能被藏掉。
 */
const PICKER_TONE: Record<DiffView, string> = {
  compare: "text-(color:--c-6b6157) hover:bg-(color:--c-f2eee8) hover:text-(color:--c-3f372f)",
  new: "bg-(color:--c-dff0e2) text-(color:--c-2f6b41) hover:bg-(color:--c-cfe6d4)",
  old: "bg-(color:--c-f6e0e0) text-(color:--c-9c4c4c) hover:bg-(color:--c-efd2d2)",
};

/**
 * 此刻这一页按哪一档看：在 live 里是作者选的那一档，不在 live 里一律对照（开关只在胶囊条 live 那一段上，不在 live 里作者看不到它，屏幕就不该
 * 按一个看不见的开关少画一侧）。
 */
export function useShownDiffView(): DiffView {
  const live = useLiveActive();
  const view = useDiffView();
  return live ? view : "compare";
}

/**
 * 把此刻这一档挂到 `<html>` 上（`data-diff-view`），`diffView.css` 按它藏 / 压淡。对照就不挂（没挂就是对照，`diff.ts` 的 `diffViewOnPage`）。
 * 挂在胶囊条那一层（`LiveBar`，三页都在、只挂一份）。`useLayoutEffect`：换档、进出 live 那一下在画之前挂好，不先闪一帧对照。
 */
export function useDiffViewOnPage(on = true): void {
  const shown = useShownDiffView();
  useLayoutEffect(() => {
    // `on` 是 false：这一份不挂（第二期 2c：胶囊条搬进弹出栏后，挂这一下的是输入框上面那一条 `ProposalBar`——弹出栏收起时胶囊卸掉，这一下不能跟着没）。
    if (!on) return;
    const root = document.documentElement;
    if (shown === "compare") {
      delete root.dataset.diffView;
      return;
    }
    root.dataset.diffView = shown;
    return () => {
      delete root.dataset.diffView;
    };
  }, [shown, on]);
}
