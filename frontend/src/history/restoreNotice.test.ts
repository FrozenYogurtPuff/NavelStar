import { describe, expect, it } from "vitest";
import {
  clearRestoreNotice,
  readRestoreNotice,
  RESTORE_NOTICE_KEY,
  stashRestoreNotice,
} from "./restoreNotice";

/** 一份自己记账的 `Storage`，好让「存了什么、清没清」是可断言的。 */
function fakeStore(): Storage {
  const held = new Map<string, string>();
  return {
    get length() {
      return held.size;
    },
    clear: () => held.clear(),
    getItem: (key: string) => held.get(key) ?? null,
    key: (index: number) => [...held.keys()][index] ?? null,
    removeItem: (key: string) => void held.delete(key),
    setItem: (key: string, value: string) => void held.set(key, value),
  };
}

/** 无痕窗口 / 站点数据被禁用时的样子：取用本身就抛，不是回 null。 */
function throwingStore(): Storage {
  const boom = () => {
    throw new Error("SecurityError: storage is disabled");
  };
  return {
    get length(): number {
      return boom();
    },
    clear: boom,
    getItem: boom,
    key: boom,
    removeItem: boom,
    setItem: boom,
  };
}

describe("restoreNotice", () => {
  it("存进去的那句话读得回来", () => {
    const store = fakeStore();
    stashRestoreNotice("已经换回今天 14:02 存下的那一份。", store);
    expect(store.getItem(RESTORE_NOTICE_KEY)).toBe(
      "已经换回今天 14:02 存下的那一份。",
    );
    expect(readRestoreNotice(store)).toBe("已经换回今天 14:02 存下的那一份。");
  });

  it("读是纯的：读两次还在，不会被第一次读掉", () => {
    // 这一条守的是 StrictMode 下那个「取决于 React 保留哪一次结果」的偶然。
    const store = fakeStore();
    stashRestoreNotice("回执", store);
    expect(readRestoreNotice(store)).toBe("回执");
    expect(readRestoreNotice(store)).toBe("回执");
  });

  it("清是幂等的：清三次和清一次一样", () => {
    const store = fakeStore();
    stashRestoreNotice("回执", store);
    clearRestoreNotice(store);
    clearRestoreNotice(store);
    clearRestoreNotice(store);
    expect(readRestoreNotice(store)).toBeNull();
  });

  it("没存过就是没有", () => {
    expect(readRestoreNotice(fakeStore())).toBeNull();
  });

  it("空串当作没有——一条没有内容的回执不该占一整条横幅", () => {
    const store = fakeStore();
    store.setItem(RESTORE_NOTICE_KEY, "");
    expect(readRestoreNotice(store)).toBeNull();
  });

  it("storage 抛出来时三个函数都不炸，只是少一句提示", () => {
    const store = throwingStore();
    // 历史版本的回执再重要，也不值得为它把整个顶栏炸掉。
    expect(() => stashRestoreNotice("回执", store)).not.toThrow();
    expect(() => clearRestoreNotice(store)).not.toThrow();
    expect(readRestoreNotice(store)).toBeNull();
  });

  it("storage 整个取不到（传 null）时同样不炸", () => {
    expect(() => stashRestoreNotice("回执", null)).not.toThrow();
    expect(() => clearRestoreNotice(null)).not.toThrow();
    expect(readRestoreNotice(null)).toBeNull();
  });
});
