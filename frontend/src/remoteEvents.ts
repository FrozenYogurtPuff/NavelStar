import { API_BASE } from "./api/client";

/**
 * 后台推过来的「什么变了」（MCP 第一步 1b，单子第 1 条；设计 docs/ai-decide/design-mcp.md 第四节，后台那一半是 1a-2 的 `backend/events.py`）。
 *
 * 外面的 AI 工具（Claude Code / Codex / Gemini CLI）经 MCP 读书、提修改、采纳，页面自己不知道——没这一条的话作者要刷新才看得到。后台开着一条
 * `GET /events`（服务器推送事件，浏览器 `EventSource`），**只推编号**（对话 id、回合 id、交接单 id、书的 revision、代次），不推书和提议的内容，页面自己去取。
 *
 * 一个页面只开**一条**连接（`subscribeRemoteEvents` 头一个订阅的打开、最后一个退订的关掉），订阅的地方各自挑自己要的那几种：
 * - `book`：外面那一路采纳写了书（带写完那一刻的 `revision`）→ 接书（`session.tsx` 那一块）；
 * - `items`：某条对话的提议清单变了 / `rounds`：某条外部对话开了一轮、多一次调用（被后台退回的那一次带 `refused`）、收了尾 / `handoffs`：某张交接单换了状态
 *   → 协作栏重读那几样；
 * - `refused`：外面的工具没开轮就调（「协作对话管理」里那本账）；`package`：开着的书换了。
 * - 另有两种是这里自己发的，**重读一遍**（`resync`）：断线重连上的那一下（浏览器自己重连，后台补发漏掉的；漏得太多后台先发一条 `reset`，也算这一种）、
 *   页面从后台切回前台（`visibilitychange`，同 `StaleVersionNotice` 那一处）——这几种时候可能漏了事件，订阅的地方各自整份重读（书比一次 revision）。
 *
 * 每一条都带 `generation`（发出那一刻开着的书的代次）：订阅的地方拿它和自己手上那一代比，换过书的旧事件不理（这里不过滤：`ready` 也带代次，
 * 订阅的地方要知道连上的是哪一代）。浏览器不支持 `EventSource` 的（caniuse 远在 95% 以上，`tools/control/browser-audit` 那条线）就不连，页面照旧要刷新。
 */

export type RemoteEvent =
  | { kind: "book"; id: number; generation: number; threadId?: string; revision?: number }
  | { kind: "items"; id: number; generation: number; threadId?: string }
  | { kind: "rounds"; id: number; generation: number; threadId?: string; roundId?: string; state?: "open" | "call" | "closed"; tool?: string; refused?: boolean }
  | { kind: "handoffs"; id: number; generation: number; threadId?: string; handoffId?: string; status?: string }
  | { kind: "refused"; id: number; generation: number; tool?: string }
  | { kind: "package"; id: number; generation: number };

/** 连上那一下后台交的（当前代次、书的 revision、最后一条的编号）。 */
export type RemoteReady = { generation: number; revision: number; lastId: number };

export type RemoteSignal =
  | { type: "event"; event: RemoteEvent }
  /** 头一次连上（`ready`）。 */
  | { type: "ready"; ready: RemoteReady }
  /** 可能漏了事件：重连上了、后台说漏得太多（`reset`）、页面切回前台。订阅的地方各自整份重读。 */
  | { type: "resync"; reason: "reconnected" | "reset" | "visible"; ready?: RemoteReady };

export type RemoteListener = (signal: RemoteSignal) => void;

export const EVENTS_URL = `${API_BASE}/events`;

const KINDS = ["book", "items", "rounds", "handoffs", "refused", "package"] as const;

/** 这里用到的 `EventSource` 那几样（测试里换成假的，`setEventSourceFactory`）。 */
export type EventSourceLike = {
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  close(): void;
  onerror: ((event: Event) => unknown) | null;
};
type Source = EventSourceLike;

let factory: ((url: string) => Source) | null =
  typeof EventSource === "undefined" ? null : (url) => new EventSource(url) as unknown as EventSourceLike;

export function setEventSourceFactory(next: ((url: string) => Source) | null): void {
  factory = next;
}

const listeners = new Set<RemoteListener>();
let source: Source | null = null;
let connectedOnce = false;
let lostSinceReady = false;

function emit(signal: RemoteSignal): void {
  for (const listener of [...listeners]) {
    try {
      listener(signal);
    } catch (error) {
      // 一个订阅的地方出错不挡别的（同 `appearance.ts` 那几个 listener）；打到控制台，测试里看得见。
      console.error(error);
    }
  }
}

function parse(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readyOf(data: Record<string, unknown>): RemoteReady | null {
  const { generation, revision, lastId } = data;
  return typeof generation === "number" && typeof revision === "number" ? { generation, revision, lastId: typeof lastId === "number" ? lastId : 0 } : null;
}

const onVisible = () => {
  if (document.visibilityState === "visible" && source !== null) emit({ type: "resync", reason: "visible" });
};

function open(): void {
  if (factory === null || source !== null) return;
  const next = factory(EVENTS_URL);
  source = next;
  connectedOnce = false;
  lostSinceReady = false;
  next.addEventListener("ready", (message) => {
    const ready = readyOf(parse((message as MessageEvent).data) ?? {});
    if (ready === null) return;
    // 头一次是「连上了」；之后每一次都是断了以后浏览器自己重连上的（后台补发漏掉的那几条紧跟在后面），订阅的地方整份重读一次兜底。
    if (connectedOnce) emit({ type: "resync", reason: "reconnected", ready });
    else emit({ type: "ready", ready });
    connectedOnce = true;
    lostSinceReady = false;
  });
  next.addEventListener("reset", () => emit({ type: "resync", reason: "reset" }));
  for (const kind of KINDS) {
    next.addEventListener(kind, (message) => {
      const data = parse(message.data);
      if (data === null || data.kind !== kind || typeof data.generation !== "number") return;
      emit({ type: "event", event: data as RemoteEvent });
    });
  }
  next.onerror = () => {
    // 断了：浏览器照后台给的 `retry:` 自己重连，这里只记一下（重连上那一下的 `ready` 当 resync 发）。
    lostSinceReady = true;
  };
  document.addEventListener("visibilitychange", onVisible);
}

function close(): void {
  source?.close();
  source = null;
  document.removeEventListener("visibilitychange", onVisible);
}

/** 订阅；交回退订的函数。头一个订阅的打开连接，最后一个退订的关掉。 */
export function subscribeRemoteEvents(listener: RemoteListener): () => void {
  listeners.add(listener);
  open();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) close();
  };
}

/** 现在连没连着（测试、诊断用）：连上过一次、之后没报过断。 */
export function remoteEventsLive(): boolean {
  return source !== null && connectedOnce && !lostSinceReady;
}

/** 只回 revision 的那一条（`GET /work/revision`，1a-2 加的）：断线重连、切回前台时拿它和手上的比，不读整本书。读不到交回 `null`。 */
export async function fetchWorkRevision(baseFetch: typeof fetch = fetch): Promise<{ revision: number; generation: number } | null> {
  try {
    const response = await baseFetch(`${API_BASE}/work/revision`, { cache: "no-store", headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) return null;
    const { revision, generation } = body as { revision?: unknown; generation?: unknown };
    return typeof revision === "number" && typeof generation === "number" ? { revision, generation } : null;
  } catch {
    return null;
  }
}
