import { useEffect, useSyncExternalStore } from "react";
import { fetchModelSettings, type ModelSettings } from "../api/settings";

/**
 * 模型设置的**唯一**一份，以及订阅它的那些人。
 *
 * 在这之前 `ModelPanel` 和 `AgentPicker` 各自 `fetch` 一遍、各自存进自己的
 * `useState`，中间没有任何通道：面板里勾上一个新模型并保存之后，右下角那个下拉还
 * 列着**它挂载那一刻**读到的启用池，只有整页刷新才对得上。作者报的就是这件事。
 *
 * 所以修在共同来源上。**在选择器上补轮询、补定时器、补 focus 重读、用 `key` 强制
 * 重挂，都不算修**：漏是「同一份状态存在两个副本且不通消息」，补刷新只是把两份副本
 * 不一致的时间窗缩短，影子擦掉了，漏还在。
 *
 * 为什么是模块级 store 而不是 React context：`SettingsModal` 挂在两个地方
 * （`variants/VariantA.tsx` 的作品菜单、`agent/CollabThread.tsx` 的停用态），而
 * `AgentPicker` 挂在 `CollabThread` 里——provider 得坐得比这两处都高，而那个位置上
 * 并没有一个「设置」该待的组件。也**不许塞进 `session.tsx` 的 `SessionContext`**：
 * 那是作品的上下文，设置不是作品内容（design 8.3），`api/settings.ts` 那条
 * 「这条路上不许出现 `/work`」的线就是刚划清的。
 *
 * 这一层只管**服务端那一份**：谁重新问过后端，谁就把结果发给所有人。界面上乐观切
 * 过去的那一下（`AgentPicker` 换模型时的即时反馈）留在组件自己那儿——它还没被后端
 * 确认，不该被当成大家共用的事实。
 */

export type SettingsSnapshot =
  | { state: "loading" }
  | { state: "failed"; detail: string }
  | { state: "ready"; settings: ModelSettings };

const LOADING: SettingsSnapshot = { state: "loading" };

let snapshot: SettingsSnapshot = LOADING;
const listeners = new Set<() => void>();
/** 有没有人已经去问过后端了。没有这一道，每多挂一个订阅者就多发一次读。 */
let asked = false;
/** 有没有一次读正在路上。两个订阅者同一拍挂上来时，只发一次。 */
let inFlight = false;

/**
 * `useSyncExternalStore` 要求同一份状态**返回同一个对象**，否则每次渲染都判成
 * 变了，直接无限循环。所以状态换成新对象只在 `emit()` 这一处发生。
 */
function getSnapshot(): SettingsSnapshot {
  return snapshot;
}

function emit(next: SettingsSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 重新问一次后端，把结果发给**所有**订阅者。
 *
 * 保存完服务商那一半之后走的就是这一条：面板拿到新的启用池，选择器也拿到——它们
 * 读的是同一个变量，不是两份各自 fetch 回来的副本。
 */
export async function reloadModelSettings(): Promise<void> {
  asked = true;
  inFlight = true;
  try {
    const result = await fetchModelSettings();
    emit(
      result.ok
        ? { state: "ready", settings: result.settings }
        : { state: "failed", detail: result.failure.detail },
    );
  } finally {
    inFlight = false;
  }
}

/** 还没人问过就问一次。问过了就用手里这一份，不重复发读。 */
export function ensureModelSettings(): void {
  if (asked || inFlight) return;
  void reloadModelSettings();
}

/**
 * 打开设置面板时走这一条：作者是来看**当前**设置的，手里那一份可能是应用启动时读
 * 回来的。已经有一次读在路上就等它——第一次打开时 `useModelSettings` 刚发过一次，
 * 这里再发一次就是白跑一趟。
 */
export function refreshModelSettings(): void {
  if (inFlight) return;
  void reloadModelSettings();
}

/**
 * 订阅那一份设置。第一个订阅者顺手把它读回来。
 *
 * 注意这里**没有**任何定时器、`focus`/`visibilitychange` 监听或轮询：新的一份是
 * 被人写进来的（`reloadModelSettings()`），不是被人反复问出来的。
 */
export function useModelSettings(): SettingsSnapshot {
  const current = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    ensureModelSettings();
  }, []);
  return current;
}

/**
 * 只给测试用：把模块级状态清回「没人读过」。
 *
 * 模块级的东西活得比一个测试长。不清，第二个测试一渲染就拿到上一个测试的设置，
 * 而它自己桩的那份后端一次都没被问过——那种绿是假的。`test-setup.ts` 的
 * `beforeEach` 里统一清一次。
 */
export function resetModelSettingsStore(): void {
  snapshot = LOADING;
  asked = false;
  inFlight = false;
  listeners.clear();
}
