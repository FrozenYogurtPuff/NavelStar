import { useEffect, useSyncExternalStore } from "react";
import { fetchCollaborationSettings, type CollaborationSettings } from "../api/settings";
import {
  DEFAULT_CONTINUATION_SETTINGS,
  normalizeTimeoutMinutes,
  type ContinuationSettings,
} from "../agent/continuation";

/**
 * 协作那两项设置的**唯一**一份，以及订阅它的那些人。形状照 `settings/store.ts`（模型那一份）
 * 整个抄一遍，理由也是同一条：同一份状态存在两个副本且不通消息，就是「面板里改完、别处还读着
 * 旧的」那个洞。
 *
 * 多出来的一件事是这一层存在的主要理由：**发问那一刻要能同步读到它**。
 * `sendFromComposer` 是一个回调、不是渲染体，挂不了 hook；判定也不许等一趟网络（等了就是在
 * 作者按下发送之后卡一下）。所以除了那个 hook，还出一个非 hook 的 `currentContinuationSettings()`。
 *
 * 和 `store.ts` 一样：**没有定时器、没有 `focus`/`visibilitychange` 监听、没有轮询**——新的一份
 * 是被人写进来的（`reloadCollabSettings()`），不是被人反复问出来的。
 */

export type CollabSettingsSnapshot =
  | { state: "loading" }
  | { state: "failed"; detail: string }
  | { state: "ready"; settings: CollaborationSettings };

const LOADING: CollabSettingsSnapshot = { state: "loading" };

let snapshot: CollabSettingsSnapshot = LOADING;
const listeners = new Set<() => void>();
/** 有没有人已经去问过后端了。没有这一道，每多挂一个订阅者就多发一次读。 */
let asked = false;
/** 有没有一次读正在路上。两个订阅者同一拍挂上来时，只发一次。 */
let inFlight = false;

function getSnapshot(): CollabSettingsSnapshot {
  return snapshot;
}

function emit(next: CollabSettingsSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 重新问一次后端，把结果发给**所有**订阅者。面板保存完走的就是这一条。 */
export async function reloadCollabSettings(): Promise<void> {
  asked = true;
  inFlight = true;
  try {
    const result = await fetchCollaborationSettings();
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
export function ensureCollabSettings(): void {
  if (asked || inFlight) return;
  void reloadCollabSettings();
}

/** 打开设置面板时走这一条：作者是来看**当前**设置的。已经有一次读在路上就等它。 */
export function refreshCollabSettings(): void {
  if (inFlight) return;
  void reloadCollabSettings();
}

/**
 * 判定路读的就是这一条：**同步、不等网络、读不回来就是那两个默认值**。
 *
 * 超时分钟数再夹一道（`normalizeTimeoutMinutes`）：后端两侧都挡过了，可作者的配置文件是他
 * 自己能编辑的一个 JSON，而这一侧拿到什么就照什么算。夹的结果是**退回默认**，不是夹到 0——
 * `0` 在这条规则里是一个有意义的设置（「跨章就一定换对话」），把坏值悄悄变成它，等于替作者
 * 选了一个他没选过的行为。
 */
export function currentContinuationSettings(): ContinuationSettings {
  if (snapshot.state !== "ready") return DEFAULT_CONTINUATION_SETTINGS;
  return {
    timeoutMinutes: normalizeTimeoutMinutes(snapshot.settings.collabNewThreadTimeoutMinutes),
    newThreadOnCrossChapterTimeout: snapshot.settings.collabNewThreadOnCrossChapterTimeout,
  };
}

/*
 * ~~`currentLiveModeEnabled()`：live mode 那个全局开关，同步读、读不回来按 `true` 走~~、~~`setLiveModeEnabled(enabled)`：改这个开关，两处开关
 * 走的都是这一条~~——作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的默认启用项，不再支持禁用。」
 * 两个一起拿掉：设置里没有这一项了，会话也不再读它（`session.tsx` 起手就开着）。
 */

/**
 * 只订阅，**不顺手去读**。
 *
 * 会话那一层用的是这一个：它挂在每一次 `SessionProvider` 上，用 `useCollabSettings`
 * 的话每挂一次会话就多发一次 `GET /settings/collaboration`——而一大批测试断的是
 * 「这一串操作只发了哪几条请求」，多出来的那一条把 26 条判据一起打翻（真跑出来过）。
 * 读那一趟由外壳发一次就够（`VariantA` 里的 `ensureCollabSettings`）。
 */
export function useCollabSettingsQuiet(): CollabSettingsSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** 订阅那一份设置。第一个订阅者顺手把它读回来。 */
export function useCollabSettings(): CollabSettingsSnapshot {
  const current = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => {
    ensureCollabSettings();
  }, []);
  return current;
}

/**
 * 只给测试用：把模块级状态清回「没人读过」。
 *
 * 模块级的东西活得比一个测试长。不清，第二个测试一挂上就拿到上一个测试的设置，而它自己桩的
 * 那份后端一次都没被问过——**那种绿是假的**。`test-setup.ts` 的 `beforeEach` 里统一清一次。
 */
export function resetCollabSettingsStore(): void {
  snapshot = LOADING;
  asked = false;
  inFlight = false;
  listeners.clear();
}
