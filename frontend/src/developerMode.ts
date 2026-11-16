import { useSyncExternalStore } from "react";

/**
 * 「开发者模式」开没开（作者 11-15 批，单子 order-debug-mode 第 1 节：「在设置界面打开开发者模式后，侧边栏有一个单独的调试按钮在历史上」）。
 *
 * - **跟着这台电脑**，同 `appearance.ts` 那种存法（localStorage 一把钥匙、别的窗口改了跟着变、读不到当没开）：开发者模式是「这个人在这台机器上想看什么」，不是书的
 *   内容，也不用后端知道——后端照常每一轮都记（单子第 3 节「开发者模式只是前端的显示开关」）。
 * - 单独一把钥匙、不并进 `appearance` 那一整份：那一份拖栏宽时每一帧都在写，这一格一年改不了几次，并进去要多一格比较、多一格过筛，换来的只是少一个文件。
 * - 这个文件除了 React 什么都不 import（`test-setup.ts` 从这里拿 `resetDeveloperModeStore`，见 `tabModel.ts` 头上那一条）。
 */
export const DEVELOPER_MODE_KEY = "navelstar.developer.v1";

let current = false;
let loaded = false;
const listeners = new Set<() => void>();

/** 存下的那一串读成开没开：只认 `{"on": true}`，别的（没存过、坏掉的、人手改的）都是没开。 */
function parse(raw: string | null): boolean {
  if (raw === null) return false;
  try {
    const value = JSON.parse(raw) as unknown;
    return typeof value === "object" && value !== null && (value as { on?: unknown }).on === true;
  } catch {
    return false;
  }
}

function load(): void {
  if (loaded) return;
  loaded = true;
  try {
    current = parse(window.localStorage.getItem(DEVELOPER_MODE_KEY));
  } catch {
    // 读不到（隐私模式、被禁）：当没开，不报错。
    current = false;
  }
}

/** 别的窗口改了（同一个地址开着两页）：重读、通知重画，不写回去（同 `appearance.ts` 的 `onStorage`）。`key === null` 是那边 `localStorage.clear()`。 */
function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== DEVELOPER_MODE_KEY) return;
  if (!loaded) return;
  current = parse(event.newValue);
  listeners.forEach((listener) => listener());
}

if (typeof window !== "undefined") window.addEventListener("storage", onStorage);

export function getDeveloperMode(): boolean {
  load();
  return current;
}

export function setDeveloperMode(on: boolean): void {
  load();
  if (on === current) return;
  current = on;
  try {
    window.localStorage.setItem(DEVELOPER_MODE_KEY, JSON.stringify({ on }));
  } catch {
    // 存不下：这一次照新值画，下次打开回到没开。
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDeveloperMode(): boolean {
  return useSyncExternalStore(subscribe, getDeveloperMode, () => false);
}

/** 只给测试：抹回没开，并且忘掉「已经读过」。 */
export function resetDeveloperModeStore(): void {
  current = false;
  loaded = false;
  try {
    window.localStorage.removeItem(DEVELOPER_MODE_KEY);
  } catch {
    /* 读写不了就算了。 */
  }
  listeners.forEach((listener) => listener());
}

/** 只给测试：忘掉「已经读过」但不抹 localStorage——等于刷新一次页面。 */
export function reloadDeveloperModeStore(): void {
  loaded = false;
  listeners.forEach((listener) => listener());
}
