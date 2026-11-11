import { API_BASE } from "./client";
import type { components } from "./schema";
import { request } from "./writes";

/**
 * 这本书上次开着哪条对话（EXP-BATCH13 单 32，作者 11-10「刷新后，停在原来开着的那一条」；后端 be-threadstay `GET` / `PUT /agent/open-thread`）。
 *
 * **记在后端的协作库里，不记浏览器**（CONTROL 定）：打包版换端口就换了 origin，记在浏览器里的那一份跟着没了；书里已经有「整本书一个档」的先例
 * （`aiMode.ts`）。不动书的 revision、不打快照（后端那一半的事）。
 *
 * 三种：
 *
 * | `kind` | 是什么 | 开页落到哪 |
 * |---|---|---|
 * | `thread` | 一条建起来的对话（`threadId`） | 那一条里；后端核过它还在才回 thread，不在了回 list |
 * | `list` | 停在对话目录上 | 目录 |
 * | `new` | 一条还没说过话的新对话 | 新对话界面，框里没发的字照单 14 U4 那一格（`chatDrafts.ts`「新对话」）还在 |
 *
 * **几个标签页各开各的：后切换的那一个算**（CONTROL 定）——每切一次就写一次，刷新时读到的是最后写的那一份。
 */
export type OpenThread = Readonly<components["schemas"]["OpenThreadState"]>;

/** 读不到（老后端、连不上、还没记过）时：停在目录。同后端「还没记过 → list」。 */
export const OPEN_THREAD_LIST: OpenThread = { kind: "list", threadId: null };

/** 认一份 `OpenThreadState`；形状不对是 `null`（不编一条对话）。 */
export function parseOpenThread(value: unknown): OpenThread | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (record.kind === "thread") {
    return typeof record.threadId === "string" && record.threadId !== "" ? { kind: "thread", threadId: record.threadId } : null;
  }
  if (record.kind === "list" || record.kind === "new") return { kind: record.kind, threadId: null };
  return null;
}

/** 两份是不是同一处（写之前比一下：同一处不重写）。 */
export function sameOpenThread(a: OpenThread, b: OpenThread): boolean {
  return a.kind === b.kind && a.threadId === b.threadId;
}

/** 开书时读一次。读不到、认不出都当「停在目录」——不报错（单 32「记着的那一条没了 → 回目录、不报错」，后端那一头已经核过在不在）。 */
export async function fetchOpenThread(signal?: AbortSignal): Promise<OpenThread> {
  try {
    const response = await fetch(`${API_BASE}/agent/open-thread`, { signal });
    if (!response.ok) return OPEN_THREAD_LIST;
    return parseOpenThread(await response.json().catch(() => null)) ?? OPEN_THREAD_LIST;
  } catch {
    return OPEN_THREAD_LIST;
  }
}

/**
 * 记下这一刻开着哪条（切一下就写一次）。走写入那一条（`writes.ts` 的 `request`：代次头、换了作品那一种照旧挡下）。
 *
 * **写不上不说**：它不是作者的字，没存上的代价是下次刷新落在上一次记下的那一处（或者目录），屏幕上挂一条横条反而让作者以为字丢了。交回写没写上，给测试问。
 */
export async function putOpenThread(state: OpenThread): Promise<boolean> {
  const body = state.kind === "thread" ? { kind: "thread", threadId: state.threadId } : { kind: state.kind };
  const answered = await request("/agent/open-thread", "PUT", body);
  return answered.ok;
}
