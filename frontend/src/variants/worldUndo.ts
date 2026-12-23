import { useEffect, useRef } from "react";

/**
 * 设定页上 ⌘Z 撤哪一下（EXP-BATCH4 单 20 · B7）。这一页有两处能撤：卡片编辑里「正文换成了『xx』的模板」那一句（`CardCategoryControl`）、
 * 卡片那一列删掉的卡（`CardList`）。**同时挂着时只撤最近那一下**：~~各自往 window 上挂一个 keydown~~——两个都挂着时按一下 ⌘Z 两样一起撤。
 *
 * 焦点在打字的框里（正文、标题、搜索框……）照旧是那个框自己的撤回：那里撤的是作者刚打的字，不该被这一页抢走。
 *
 * 每一处挂着时登记一笔（`useWorldUndo`），带着它是第几下（`nextUndoStamp`，挂上那一刻领的号）；只有一个 keydown，挑号最大的那一笔跑。
 */

type Entry = { at: number; run: () => void };

const live = new Map<symbol, Entry>();
let clock = 0;

/** 领一个号：比之前领过的都大。作者做了一下能撤的事，那一刻领。 */
export function nextUndoStamp(): number {
  clock += 1;
  return clock;
}

const isTextField = (element: unknown): boolean =>
  element instanceof HTMLElement && (element.isContentEditable || element.tagName === "TEXTAREA" || element.tagName === "INPUT");
/** 这一下是不是打在一个打字的框里：焦点在框里，或者按键本身就落在框上（`event.target`；12-23 大纲也登记进这张表以后要两样都看，单子 UIPOLISH 返修 1）。 */
function typingNow(event?: Event): boolean {
  return isTextField(document.activeElement) || (event !== undefined && isTextField(event.target));
}

/**
 * 撤最近那一下：登记着的里头号最大的那一笔跑（交回跑没跑）。**不看焦点**——给自己接了 ⌘Z 的那几处用（大纲页的标题框、摘要框、行：焦点在大纲里时
 * ⌘Z 归大纲，可最近那一步可能记在底下那一行，单子 UIPOLISH 返修 1「⌘Z 一次只撤最近的那一步，不管那一步记在哪一边」）。
 */
export function runLatestUndo(): boolean {
  let latest: Entry | null = null;
  for (const entry of live.values()) if (latest === null || entry.at > latest.at) latest = entry;
  if (latest === null) return false;
  latest.run();
  return true;
}
/** 已经挑过、跑过的那几下 ⌘Z（`claimUndoKey`）：window 上这一个 keydown 不再撤第二步。 */
const claimed = new WeakSet<Event>();
/**
 * 大纲页自己接了这一下 ⌘Z、已经走 `runLatestUndo` 挑过：记下这一个原生事件，冒到 window 上时这里不再撤一次。~~不记~~：大纲撤一步、这里又撤一步，
 * 一下撤两步（UIPOLISH 返修 1）。只认记下的那几个，不认 `defaultPrevented`——别的页拦了 ⌘Z 的照旧，不改它们。
 */
export function claimUndoKey(event: Event): void {
  claimed.add(event);
}
function onKey(event: KeyboardEvent) {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
  if (event.key !== "z" && event.key !== "Z") return;
  if (claimed.has(event)) return;
  if (typingNow(event)) return;
  if (live.size === 0) return;
  event.preventDefault();
  runLatestUndo();
}

/**
 * `at` 不是 `null` 时这一处能撤（`at` 是它领的号）；`run` 是撤的那一下（每次渲染给最新的那一个，不用 memo）。卸掉、`at` 回到 `null` 就撤销登记。
 */
export function useWorldUndo(at: number | null, run: () => void): void {
  const key = useRef<symbol | null>(null);
  if (key.current === null) key.current = Symbol("world-undo");
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    const mine = key.current;
    if (at === null || mine === null) return;
    if (live.size === 0) window.addEventListener("keydown", onKey);
    live.set(mine, { at, run: () => runRef.current() });
    return () => {
      live.delete(mine);
      if (live.size === 0) window.removeEventListener("keydown", onKey);
    };
  }, [at]);
}
