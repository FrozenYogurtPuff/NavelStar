import { useEffect } from "react";
import { isAccelKey } from "./platform";
import { useSession } from "./session";

/**
 * 「搜索全书」的快捷键（⌘K / Ctrl+K），**哪一页都能开**（单子 SEARCHALL，EXP-BATCH46 第 3 条，作者 12-08 批）。
 *
 * ~~装在创作页左栏「搜索全书」那颗按钮所在的那一栏（`VariantAWrite` 的 `StructureTree`），「按钮在哪儿、键就在哪儿」~~：停在故事线、
 * 设定卡这些页时按 ⌘K 没反应；11 月有了标签页以后，作者停在别的页的时候更多了。现在挂在搜索那一层旁边（`SearchLayer`，`App` 的 `Shell`
 * 里，开着书时哪一页、哪个标签都在）。**书架上（还没开书）不挂**：那时 `SessionProvider` 画的是书架、不画 `Shell`，键按了什么都不做。
 *
 * 原来那几条规矩照旧，一条没少：
 * - **在正文里打字时也要开得出来**：装在 `window` 的捕获阶段，先于正文和别的任何一层；`preventDefault`，别让浏览器接走
 *   （Windows 上 Ctrl+K 是跳到地址栏搜索）。
 * - **不叠第二层**：搜索已经开着就只把光标送回搜索框；页面上开着别的模态框（`aria-modal="true"`：设置、改名、历史版本……）就吞掉、
 *   不开——两层模态叠在一起，Esc 先关哪一层作者说不准。
 * - **节拍调整那一阵不开**：那一阵创作页左栏是灰的、「搜索全书」按不下去，键也不开（同从前：从前那一栏灰着时监听整个不装，
 *   浏览器那一下也不拦）。灰不灰只有创作页知道，由它报上来（`useSearchHotkeyPause`）。
 * - **输入法组字中不抢**、苹果那一边只认 ⌘、别的只认 Ctrl：`isAccelKey` 管（印的字跟着变，`platform.ts`）。
 *
 * Esc 那一半在 `SearchLayer` 里。
 */
export function useSearchHotkey(): void {
  const session = useSession();
  const open = session.searchOpen;
  const setOpen = session.setSearchOpen;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isAccelKey(event, "k")) return;
      if (pauses.size > 0) return;
      event.preventDefault();
      if (open) {
        document.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
        return;
      }
      if (document.querySelector('[aria-modal="true"]') !== null) return;
      setOpen(true);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, setOpen]);
}

/**
 * 这会儿谁在叫停。一处一个记号、全撤了才放开：同一时刻有不止一页创作页挂着（标签切换时旧的卸、新的挂那一拍）也不会一页替另一页放开。
 * 挂在模块上，不进会话：它只是「此刻有没有哪一页灰着」，不是书的状态，也不该让会话为它重画一遍。
 */
const pauses = new Set<symbol>();

/** 创作页报「此刻节拍调整着、左栏灰着」（`WriteSurface` 的 `beatModeActive`）。卸载、退出节拍调整就撤掉。 */
export function useSearchHotkeyPause(paused: boolean): void {
  useEffect(() => {
    if (!paused) return;
    const mark = Symbol("search-hotkey-pause");
    pauses.add(mark);
    return () => {
      pauses.delete(mark);
    };
  }, [paused]);
}
