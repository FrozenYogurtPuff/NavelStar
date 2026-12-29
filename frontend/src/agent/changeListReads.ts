import {
  listChangeItems,
  listChangeSets,
  type ChangeItemView,
  type ChangeSetView,
} from "../api/writes";

/**
 * 同一条对话的变更清单，**同一时刻只有一个在路上的请求**，挂着的几张卡共用它的结果（CONTROL 2026-09-23）。
 *
 * 从前每张卡（每个只画一条的 `ChangeListPanel`）各读各的：作者点一下「应用」，挂着的每张卡都听「做了决定」重读一遍
 * （`5600495`），一轮 37 张卡就是 37 趟「列出变更集 + 逐集列出条目」。现在按对话 id 去重。
 *
 * ## 什么时候能共用：要看**够不够新**
 *
 * 共用的风险是拿到一份**比要的旧**的清单：比如 agent 刚提了一条、那张新卡挂上来读，却搭上了一趟在那一条落库之前就发出去的请求
 * ——它会说「这一条提议已经不在变更清单上了」，直到下一次动静。所以每次读都说清要多新：
 *
 * - `since`：要反映到第几次动静。动静的计数就是卡上那个 `activity`（接线层给的是「协作活动 + 做了决定」，每次 +1，挂着的每张卡
 *   看到的是同一个数）。一趟请求记着它**发出去那一刻**已知的最大计数（`tag`）——那几次动静都发生在它之前，它看得见。
 *   `tag >= since` 的，在路上的或者刚读回来的都能共用；不够新就排一趟，等在路上那一趟回来再发，后来的都搭这一趟。
 * - `after: "now"`：刚写过（状态、改写、撤回），要一趟**此刻之后**才发的。`tag` 由调用方说：做了决定、马上会让计数 +1 的那张卡，
 *   说的是 +1 之后那个数——这一趟本来就是在它写完之后发的，看得见这一次决定；于是其余几张卡听到 +1 重读时，搭的就是这一趟。
 *
 * 本机写过（`wroteChangeList`）：手上那份和在路上那一趟都作废，谁也不许再搭。
 *
 * **读回来的那一份，只给听到动静的重读复用**（`since`，不带 `mount`）：一次决定之后，做决定的那张卡那一趟可能在其余几张卡
 * 听到动静之前就读回来了，它们照样搭它。**卡挂上来那一刻（`mount`）只搭还在路上的那一趟**：~~复用读回来的那一份，重挂就
 * 不重读~~——那是这一单没要的行为变化（从前重挂就重读，别处改了清单、重挂那一下看得见），先不动。
 */

export type ListRead =
  | { readonly ok: false; readonly detail: string }
  | {
      readonly ok: true;
      readonly sets: ChangeSetView[];
      readonly items: Record<string, ChangeItemView[]>;
      /** 有一个集读不回来时那一句（其余照用）。 */
      readonly detail: string | null;
      /** 这一趟是第几次读（`nextRead`，全局递增，发请求那一刻取）。共用这一趟的拿的是同一个号。 */
      readonly readAt: number;
    };

export type Freshness =
  /** `mount`：卡刚挂上来——只搭还在路上的那一趟，读回来的那一份不复用。 */
  | { readonly since: number; readonly mount?: true }
  | { readonly after: "now"; readonly tag: number };

type Flight = {
  readonly tag: number;
  readonly promise: Promise<ListRead>;
  /** 本机在它发出去之后又写过：它看不见那一笔，谁也不许再搭。 */
  stale: boolean;
  /** 已经读回来了（读回来的那一份，在下一次动静 / 下一笔写之前可以复用）。 */
  settled: boolean;
};

/** 每条对话：最近发出去的那一趟（在路上，或者刚读回来）。 */
const latest = new Map<string, Flight>();
/** 每条对话：排着的那一趟（在路上那一趟不够新，等它回来再发）。 */
const queued = new Map<string, Promise<ListRead>>();
/** 每条对话：见过的最大动静计数。一趟请求发出去那一刻的 `tag` 就是它。 */
const known = new Map<string, number>();

/**
 * 读清单的全局序号：每一趟发请求那一刻取一个，**所有面板共用这一个计数**。
 *
 * 报给会话的每一条都带着它（`onLocated` / `onSettled` 的 `readAt`）：每张卡底下各挂一个面板，会话要分得出「旧清单照旧再报一遍」
 * 和「后端真的变了」——撤回之后那一条真的回到待处理（作者 2026-09-23「撤销后可以再应用」），光看报的是什么分不出来。取在发请求
 * 那一刻而不是回来那一刻：序号大的那一次，读的一定不比序号小的那一次旧。共用同一趟的几张卡拿同一个号，这条照旧成立。
 */
let readSequence = 0;
const nextRead = () => {
  readSequence += 1;
  return readSequence;
};

/**
 * 这一份清单的键：对话 id，「协作对话管理」要连已删除那几轮一起读的那一份（`includeDeleted`，EXP-BATCH15 单 35）另记一份——两份回的东西不一样，
 * 谁也不许搭谁那一趟。本机写过（`wroteChangeList`）两份一起作废。
 */
const ALL = "\u0000all";
const keyOf = (threadId: string, includeDeleted: boolean) => (includeDeleted ? `${threadId}${ALL}` : threadId);

export function readChangeList(threadId: string, want: Freshness, includeDeleted = false): Promise<ListRead> {
  const key = keyOf(threadId, includeDeleted);
  const need = "since" in want ? want.since : want.tag;
  known.set(key, Math.max(known.get(key) ?? need, need));

  const current = latest.get(key);
  const joinable =
    current !== undefined &&
    !current.stale &&
    "since" in want &&
    current.tag >= want.since &&
    !(want.mount === true && current.settled);
  if (joinable) return current.promise;
  // 没有在路上的（或者手上那份已经不够新、读回来了）：现在就发。
  if (current === undefined || current.settled) return start(threadId, includeDeleted);

  // 在路上那一趟不够新（或者调用方要一趟此刻之后才发的）：排一趟，后来的都搭它。
  const waiting = queued.get(key);
  if (waiting !== undefined) return waiting;
  const next = current.promise.then(
    () => undefined,
    () => undefined,
  ).then(() => {
    queued.delete(key);
    return start(threadId, includeDeleted);
  });
  queued.set(key, next);
  return next;
}

/** 本机刚写过这条对话的清单：手上那份、在路上那一趟都作废（排着的那一趟还没发，照旧）。带不带已删除那两份一起。 */
export function wroteChangeList(threadId: string): void {
  for (const key of [keyOf(threadId, false), keyOf(threadId, true)]) {
    const current = latest.get(key);
    if (current !== undefined) current.stale = true;
  }
}

/** 测试之间清空（模块级的状态活得比一条测试长，见 `test-setup.ts`）。 */
export function forgetChangeListReads(): void {
  latest.clear();
  queued.clear();
  known.clear();
}

function start(threadId: string, includeDeleted: boolean): Promise<ListRead> {
  const key = keyOf(threadId, includeDeleted);
  const readAt = nextRead();
  const flight: Flight = {
    tag: known.get(key) ?? 0,
    promise: fetchList(threadId, readAt, includeDeleted),
    stale: false,
    settled: false,
  };
  latest.set(key, flight);
  void flight.promise.then(
    (result) => {
      flight.settled = true;
      // 读失败的那一份不留着给别人复用：下一次谁要，谁再发。
      if (!result.ok && latest.get(key) === flight) latest.delete(key);
    },
    () => {
      flight.settled = true;
      if (latest.get(key) === flight) latest.delete(key);
    },
  );
  return flight.promise;
}

async function fetchList(threadId: string, readAt: number, includeDeleted: boolean): Promise<ListRead> {
  const listed = await listChangeSets(threadId, includeDeleted, true);
  if (!listed.ok) return { ok: false, detail: listed.failure.detail };
  // 新后端一次读完各轮。旧后端忽略 includeItems 时才逐组补读。
  const items: Record<string, ChangeItemView[]> = {};
  const missing = listed.value.filter((set) => {
    if (set.items == null) return true;
    items[set.id] = set.items;
    return false;
  });
  const loaded = await Promise.all(
    missing.map(async (set) => [set.id, await listChangeItems(set.id, includeDeleted)] as const),
  );
  let detail: string | null = null;
  for (const [setId, listedItems] of loaded) {
    if (listedItems.ok) items[setId] = listedItems.value;
    else detail = listedItems.failure.detail;
  }
  return { ok: true, sets: listed.value, items, detail, readAt };
}
