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

/**
 * 占着这本书（`bookKey` 是书的包名；`null` = 还没开书，什么都不占）。换了书、这一页卸了：放掉。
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
    const stop = new AbortController();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let alive = true;
    const hold = () => {
      if (alive) setLease("mine");
      return held;
    };
    void locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (lock !== null) return hold();
        if (alive) setLease("elsewhere");
        // 拿不到：排队等先开的那一页放手（关掉、换书、崩了）。卸掉这一页时撤掉排队。
        void locks.request(name, { signal: stop.signal }, () => hold()).catch(() => undefined);
        return undefined;
      })
      .catch(() => {
        // 问锁本身出错（隐私模式之类）：当能写，同不认 Web Locks。
        if (alive) setLease("mine");
      });
    return () => {
      alive = false;
      stop.abort();
      release();
      setLease("checking");
    };
  }, [bookKey]);
  return lease;
}
