import { useEffect, useState } from "react";

/**
 * 同一本书开两页（EXP-BATCH2 单 4 · H5，作者 11-03 定 D-2）：后打开的那一页只能看、不能写，顶上说「这本书在另一个页面里开着」；那一页关了以后这一页能接着写。
 * ~~两页都能写、旧页写入被拒~~：作者没选那一种。
 *
 * 用浏览器的 Web Locks（`navigator.locks`，MDN 兼容数据按 caniuse 全球用量算 96.57%，Chrome 69 / Firefox 96 / Safari 15.4 起；`.trellis/spec/frontend/browser-support.md`
 * 那条 ≥ 95% 的线以上）：每一本书一把锁，名字是书的包名。先开的那一页拿着它直到这一页关掉（或者换了书），后开的那一页拿不到（`ifAvailable`）就只能看，同时
 * 排队等它——先开的那一页一关，浏览器把锁交给它，它就能写了（锁随页面一起放，崩了也放）。
 *
 * 不认 Web Locks 的浏览器（那 3% 多）：当「能写」，同加这一格之前——拿不准就不挡作者写。
 */

/** `mine`：这一页拿着这本书，能写。`elsewhere`：另一个页面拿着，这一页只能看。`checking`：刚打开、还没问到（一拍以内），当能写。 */
export type BookLease = "mine" | "elsewhere" | "checking";

/** 这本书那一把锁的名字（同一个浏览器里、同一个来源下的每一页共用）。 */
export const bookLockName = (bookKey: string): string => `navelstar-book:${bookKey}`;

type LockManagerLike = {
  request: (
    name: string,
    options: { ifAvailable?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown> | unknown,
  ) => Promise<unknown>;
};

function lockManager(): LockManagerLike | null {
  const locks = (globalThis.navigator as { locks?: LockManagerLike } | undefined)?.locks;
  return locks !== undefined && typeof locks.request === "function" ? locks : null;
}

/** 这一页对某一本书的占用：问到了什么、谁在看它、放手的那一下。 */
type Claim = {
  state: BookLease;
  users: number;
  readonly listeners: Set<(state: BookLease) => void>;
  readonly letGo: () => void;
  releaseTimer: ReturnType<typeof setTimeout> | null;
};

/**
 * 这一页手上的占用，按书记（再按 LockManager 分开：换一个就是另一套锁，测试的桩互不串）。
 *
 * ~~每挂一次 effect 问一次锁、卸的时候当场放~~：同一页卸了马上又挂上同一本（React StrictMode 开发时每次挂载都先卸一次再挂；`5174` 和 e2e 跑的都是开发版），
 * 当场放的那一下要过一拍浏览器才真放掉，紧跟着那一问 `ifAvailable` 拿不到——这一页把自己挡成「别处开着」，闪一下那一句，等排队拿到以后再重读一遍书。那一遍
 * 重读正撞上作者头一下操作（11-06 门槛：点「建第一章」，章建进了包、屏幕上被重读回来的旧那一份盖掉）。现在卸的时候放手推到下一拍，下一拍之前同一页又挂上
 * 同一本就接着拿着。
 */
const claimsByManager = new WeakMap<LockManagerLike, Map<string, Claim>>();

function claimBook(locks: LockManagerLike, name: string): Claim {
  const claims = claimsByManager.get(locks) ?? new Map<string, Claim>();
  claimsByManager.set(locks, claims);
  const existing = claims.get(name);
  if (existing !== undefined) {
    if (existing.releaseTimer !== null) clearTimeout(existing.releaseTimer);
    existing.releaseTimer = null;
    return existing;
  }
  const stop = new AbortController();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const claim: Claim = {
    state: "checking",
    users: 0,
    listeners: new Set(),
    letGo: () => {
      stop.abort();
      release();
    },
    releaseTimer: null,
  };
  const set = (state: BookLease) => {
    if (claims.get(name) !== claim) return;
    claim.state = state;
    for (const listener of claim.listeners) listener(state);
  };
  const hold = () => {
    set("mine");
    return held;
  };
  // 先登记再问：回调可能当场就回来（`set` 只认登记着的这一份）。
  claims.set(name, claim);
  void locks
    .request(name, { ifAvailable: true }, (lock) => {
      if (lock !== null) return hold();
      set("elsewhere");
      // 拿不到：排队等先开的那一页放手（关掉、换书、崩了）。这一页放手时撤掉排队。
      void locks.request(name, { signal: stop.signal }, () => hold()).catch(() => undefined);
      return undefined;
    })
    .catch(() => {
      // 问锁本身出错（隐私模式之类）：当能写，同不认 Web Locks。
      set("mine");
    });
  return claim;
}

/**
 * 占着这本书（`bookKey` 是书的包名；`null` = 还没开书，什么都不占）。换了书、这一页卸了：放掉（推到下一拍，见 `claimsByManager`）。
 */
export function useBookLease(bookKey: string | null): BookLease {
  const [lease, setLease] = useState<BookLease>("checking");
  useEffect(() => {
    if (bookKey === null) return;
    const locks = lockManager();
    if (locks === null) {
      setLease("mine");
      return;
    }
    const name = bookLockName(bookKey);
    const claim = claimBook(locks, name);
    claim.users += 1;
    claim.listeners.add(setLease);
    setLease(claim.state);
    return () => {
      claim.listeners.delete(setLease);
      claim.users -= 1;
      setLease("checking");
      if (claim.users > 0) return;
      claim.releaseTimer = setTimeout(() => {
        claim.releaseTimer = null;
        if (claim.users > 0) return;
        claimsByManager.get(locks)?.delete(name);
        claim.letGo();
      }, 0);
    };
  }, [bookKey]);
  return lease;
}
