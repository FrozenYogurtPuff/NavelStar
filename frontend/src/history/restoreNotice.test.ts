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
    stashRestoreNotice(
      { message: "已经换回今天 14:02 存下的那一份。", undoInHistory: true },
      store,
    );
    // 落在那个键上（**这一条不管它在里面长什么样**——编码是这个文件自己的事，钉住它
    // 等于把「换一种编码」变成一次测试失败）。
    expect(store.getItem(RESTORE_NOTICE_KEY)).not.toBeNull();
    expect(readRestoreNotice(store)).toEqual({
      message: "已经换回今天 14:02 存下的那一份。",
      undoInHistory: true,
    });
  });

  /**
   * **重载之后那句话该长什么样，得跟着它一起活过来。**
   *
   * 屏幕上分得清「这一路回不回得去」，是因为调用点自己知道；穿过一次整页重载之后调用
   * 点早没了，只剩存下来的这点东西。少带这一个字段，导入的那句回执在兜底路上会重新长
   * 出一颗「打开历史版本」——而那正是作者刚裁掉的东西。
   */
  it("「回不回得去」跟着那句话一起活过重载", () => {
    const store = fakeStore();
    stashRestoreNotice({ message: "已经导入这个作品包。", undoInHistory: false }, store);
    expect(readRestoreNotice(store)?.undoInHistory).toBe(false);

    stashRestoreNotice({ message: "已经换回那一份。", undoInHistory: true }, store);
    expect(readRestoreNotice(store)?.undoInHistory).toBe(true);
  });

  /**
   * **正在升级的那一次**：旧标签页存下的是一句裸字符串，新代码来读。
   *
   * 和这个文件不改键名是同一条理由——旧的存进去、新的读出来，那句话不许丢在中间。认
   * 不出形状时当作还原那一路：裸字符串只可能来自升级前，而升级前存进去的每一句都带着
   * 那颗按钮，照原样显示就是那一次的正确结果。
   */
  it("旧标签页存下的裸字符串照样说得出来，按还原那一路算", () => {
    const store = fakeStore();
    store.setItem(RESTORE_NOTICE_KEY, "已经换回今天 14:02 存下的那一份。");
    expect(readRestoreNotice(store)).toEqual({
      message: "已经换回今天 14:02 存下的那一份。",
      undoInHistory: true,
    });
  });

  it("形状对不上的一坨东西也不吞掉——宁可多一颗按钮", () => {
    const store = fakeStore();
    // 它是合法 JSON，但不是这里存的那个形状：整串当成那句话本身。
    store.setItem(RESTORE_NOTICE_KEY, "12345");
    expect(readRestoreNotice(store)).toEqual({
      message: "12345",
      undoInHistory: true,
    });
  });

  it("读是纯的：读两次还在，不会被第一次读掉", () => {
    // 这一条守的是 StrictMode 下那个「取决于 React 保留哪一次结果」的偶然。
    const store = fakeStore();
    stashRestoreNotice({ message: "回执", undoInHistory: true }, store);
    expect(readRestoreNotice(store)?.message).toBe("回执");
    expect(readRestoreNotice(store)?.message).toBe("回执");
  });

  it("清是幂等的：清三次和清一次一样", () => {
    const store = fakeStore();
    stashRestoreNotice({ message: "回执", undoInHistory: true }, store);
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
    // 形状对、话是空的，同样不该占一整条横幅。
    stashRestoreNotice({ message: "", undoInHistory: true }, store);
    expect(readRestoreNotice(store)).toBeNull();
  });

  it("storage 抛出来时三个函数都不炸，只是少一句提示", () => {
    const store = throwingStore();
    // 历史版本的回执再重要，也不值得为它把整个顶栏炸掉。
    expect(() =>
      stashRestoreNotice({ message: "回执", undoInHistory: true }, store),
    ).not.toThrow();
    expect(() => clearRestoreNotice(store)).not.toThrow();
    expect(readRestoreNotice(store)).toBeNull();
  });

  it("storage 整个取不到（传 null）时同样不炸", () => {
    expect(() =>
      stashRestoreNotice({ message: "回执", undoInHistory: true }, null),
    ).not.toThrow();
    expect(() => clearRestoreNotice(null)).not.toThrow();
    expect(readRestoreNotice(null)).toBeNull();
  });
});
