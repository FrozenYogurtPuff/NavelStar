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
/**
 * 最新那一次读回来了没有。两个订阅者同一拍挂上来时，只发一次。
 *
 * ~~有没有一次读正在路上（每一次读开始置 true、结束置 false）~~：两次重叠时，先结束的那一次把它清成 false，后发的那一次
 * 其实还在路上，打开设置面板就又多发一次。所以它只跟着**最新那一次**（`reads` 那个号）走。
 */
let inFlight = false;
/**
 * 发过几次读：每一次读拿一个号，回来时号不是最新的就扔掉（同 `session.tsx` 的 `refreshCardCategories`）。
 * ~~谁后回来谁算~~：两次重读同时在路上，先发的那一次晚回来，会把后发那一次的结果盖回先发那一刻的样子——同一类毛病已经
 * 出过两处真毛病（协议下拉被读回盖掉编辑态 be 3d5442d、分类拖拽 fe 0cee151）。
 */
let reads = 0;
/** 最新那一次读（`reads` 那个号的那一次）。被顶掉的那一次要等它落定才回调用者。 */
let latest: Promise<void> = Promise.resolve();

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
  const ticket = (reads += 1);
  inFlight = true;
  const read = (async () => {
    try {
      const result = await fetchModelSettings();
      // 后发的那一次已经在路上：这一次是它之前问的，回来得再晚也不许盖它。
      if (ticket !== reads) return;
      emit(
        result.ok
          ? { state: "ready", settings: result.settings }
          : { state: "failed", detail: result.failure.detail },
      );
    } finally {
      if (ticket === reads) inFlight = false;
    }
  })();
  latest = read;
  await read;
  /*
    被顶掉的那一次：结果扔掉了，可调用者 `await` 它是要看「读回来之后」的设置（`ModelPanel` 保存后「读回来之后才锁」）。
    这时就放它走，它看到的还是两次都没回来之前那一份——所以等最新那一次落定；等的时候又被顶掉，接着等新的那一次。
  */
  while (ticket !== reads) {
    const waiting = latest;
    await waiting.catch(() => undefined);
    if (waiting === latest) break;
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
 * 「这本书用哪个模型 / 想多久」在后端**写成了**几次（`AgentPicker` 那一笔 `PUT /settings/agent` 回来成功）。
 *
 * 为什么不是「写完重读一次上面那份设置」：那样每一个读设置的人都会拿到一份新快照，而设置面板拿到新快照会把作者还没保存的
 * Base URL / key 草稿重来一遍——`settings/hotRefresh.test.tsx`「在选择器里换模型，不会把面板里还没保存的草稿冲掉」守的就是
 * 这一条，所以选择器写完**一直不重读**。可「这本书现在能不能说话」那一次探测（`CollabThread` 的 `probeModel()`）只认那份
 * 快照变没变，于是作者在底下把停用档的模型换成能用的，「对话暂时停用」不走，要等别的事碰巧刷新它（作者 10-05 报的）。
 *
 * 所以这里多一个数，**只说一件事：后端那份模型选择刚变了**。要知道这件事的人（今天只有那次探测）订阅它；设置面板不订阅，
 * 草稿照旧不动。和上面那份是同一个来源、同一种订阅：没有轮询、没有定时器、没有 focus 重读，也没有从选择器往协作框穿的回调。
 *
 * 只在**写成功**时加一：没存进去，后端那份没变，探测重来一遍也只会得到原来那个答案——而且屏幕上已经退回原来那一个了。
 */
let agentWrites = 0;
const agentListeners = new Set<() => void>();

function subscribeAgentWrites(listener: () => void): () => void {
  agentListeners.add(listener);
  return () => {
    agentListeners.delete(listener);
  };
}

/** `PUT /settings/agent` 成功之后调一次。只有 `AgentPicker` 调它。 */
export function noteAgentWritten(): void {
  agentWrites += 1;
  for (const listener of agentListeners) listener();
}

/** 后端那份模型选择写成过几次。数本身没有意思，变了才有意思——拿它当 effect 的依赖。 */
export function useAgentWrites(): number {
  return useSyncExternalStore(subscribeAgentWrites, () => agentWrites);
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
  reads = 0;
  latest = Promise.resolve();
  listeners.clear();
  agentWrites = 0;
  agentListeners.clear();
}
