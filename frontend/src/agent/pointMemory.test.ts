import { afterEach, describe, expect, it } from "vitest";
import { RESTORE_NOTICE_KEY } from "../history/restoreNotice";
import {
  POINT_MEMORY_KEY,
  pointStillFits,
  rememberPoint,
  workFingerprint,
} from "./pointMemory";

/**
 * 「记住，但正文变了就再存」那一半的记忆。作者 2026-09-11 裁决。
 *
 * 面板那一侧（真的少打 / 多打一个点）在 `ChangeListPanel.test.tsx` 里问；这里问的是
 * 这几个纯函数自己：指纹算的是哪两张表、取不到记忆时往哪个方向兜。
 */

const work = (chapters: Record<string, string>, nodeBodies: Record<string, string> = {}) => ({
  chapters,
  nodeBodies,
});

/** 无痕窗口 / 站点数据被关掉：取用本身就抛，不是回 null。 */
const angry = {
  getItem: () => {
    throw new Error("站点数据被关掉了");
  },
  setItem: () => {
    throw new Error("站点数据被关掉了");
  },
} as unknown as Storage;

afterEach(() => {
  sessionStorage.clear();
});

describe("打点的记忆 · 指纹", () => {
  it("正文一个字没动就是同一个指纹", () => {
    expect(workFingerprint(work({ c1: "开头甲乙丙结尾。" }))).toBe(
      workFingerprint(work({ c1: "开头甲乙丙结尾。" })),
    );
  });

  it("章正文改了，指纹就变", () => {
    expect(workFingerprint(work({ c1: "开头甲乙丙结尾。" }))).not.toBe(
      workFingerprint(work({ c1: "开头丁戊己结尾。" })),
    );
  });

  it("节点正文改了也算——`nodeBodies` 那张表真的进了指纹", () => {
    // 少算这一张，作者在大纲里写的那几个字就没人护着。
    expect(workFingerprint(work({}, { n1: "这一章收掉墨点" }))).not.toBe(
      workFingerprint(work({}, { n1: "这一章先放着" })),
    );
  });

  it("两张表不串味——章 a 写着 x 不等于节点 a 写着 x", () => {
    expect(workFingerprint(work({ a: "x" }))).not.toBe(workFingerprint(work({}, { a: "x" })));
  });

  it("键的插入顺序不算数——那是同一份正文", () => {
    expect(workFingerprint(work({ c1: "甲", c2: "乙" }))).toBe(
      workFingerprint(work({ c2: "乙", c1: "甲" })),
    );
  });

  it("多一章、少一章都算变", () => {
    expect(workFingerprint(work({ c1: "甲" }))).not.toBe(
      workFingerprint(work({ c1: "甲", c2: "" })),
    );
  });

  it("64 位是两条混法拼出来的 —— 不是一条 32 位印两遍", () => {
    // `djb2` 头上那句「混法和 `fnv1a` 不一样」是一条正面主张，这是它的判据之一：
    // 把 `djb2` 的函数体换成 `return fnv1a(text);`，两半当场相等，这条红。
    for (const fingerprint of [
      workFingerprint(work({ c1: "开头甲乙丙结尾。" })),
      workFingerprint(work({})),
      workFingerprint(work({}, { n1: "这一章收掉墨点" })),
    ]) {
      expect(fingerprint).toHaveLength(16);
      expect(fingerprint.slice(0, 8)).not.toBe(fingerprint.slice(8));
    }
  });

  it("一条混法撞了，另一条还拦得住 —— 第二条不是装饰", () => {
    /*
      这两段正文在 FNV-1a 那一半上**真的撞成同一个值**——下面第一句就是证据，不是
      这段话在自说自话。它们是照 `workFingerprint` 的拼法搜出来的一对（13 万条候选里
      的第一对），不是编的；哪天 `canonical` 的拼法改了，得重搜一对，而第一句会先红
      来告诉你。

      少了第二条混法，这一对的指纹**完全相等**：作者明明改过正文，面板会判成「没改
      过」，于是沿用旧点——那一次的「改之前」就没存下来。判据：把 `djb2` 的函数体
      换成 `return fnv1a(text);`，第二句红。
    */
    const first = workFingerprint(work({ c1: "墨风段幕老" }));
    const second = workFingerprint(work({ c1: "墨风鸦段砚" }));

    expect(first.slice(0, 8)).toBe(second.slice(0, 8));
    expect(first).not.toBe(second);
  });
});

describe("打点的记忆 · 记与取", () => {
  it("记过的 set，正文没动就还作数", () => {
    const fingerprint = workFingerprint(work({ c1: "开头甲乙丙结尾。" }));
    rememberPoint("s1", fingerprint);

    expect(pointStillFits("s1", fingerprint)).toBe(true);
  });

  it("记过的 set，正文变了就不作数", () => {
    rememberPoint("s1", workFingerprint(work({ c1: "开头甲乙丙结尾。" })));

    expect(pointStillFits("s1", workFingerprint(work({ c1: "作者自己改了这一句。" })))).toBe(
      false,
    );
  });

  it("没记过的那个 set 不作数——记忆是按 set 分的，不是一个总开关", () => {
    const fingerprint = workFingerprint(work({ c1: "开头甲乙丙结尾。" }));
    rememberPoint("s1", fingerprint);

    expect(pointStillFits("s2", fingerprint)).toBe(false);
  });

  it("记两个 set 互不覆盖", () => {
    const first = workFingerprint(work({ c1: "第一次" }));
    const second = workFingerprint(work({ c1: "第二次" }));
    rememberPoint("s1", first);
    rememberPoint("s2", second);

    expect([pointStillFits("s1", first), pointStillFits("s2", second)]).toEqual([true, true]);
  });

  it("记进去的东西就落在那个导出的键上", () => {
    rememberPoint("s1", workFingerprint(work({ c1: "开头甲乙丙结尾。" })));

    expect(sessionStorage.getItem(POINT_MEMORY_KEY)).not.toBeNull();
  });

  it("键和仓库里另一个用 `sessionStorage` 的地方同一个命名空间", () => {
    // 不把这个键抄进测试里：抄了就是两份手抄，改键的人顺手把测试也改了，照样全绿。
    // 断的是**规矩**——同一个 `sessionStorage` 是全站共用的，谁都得带前缀，而且
    // 两家不许撞成同一个键。
    expect(POINT_MEMORY_KEY.split(".")[0]).toBe(RESTORE_NOTICE_KEY.split(".")[0]);
    expect(POINT_MEMORY_KEY).not.toBe(RESTORE_NOTICE_KEY);
  });

  it("存的是指纹，不是正文原文", () => {
    // 整本书塞进 `sessionStorage` 迟早写不下，而写不下就退回「没有记忆」，
    // 这道门等于白开。
    rememberPoint("s1", workFingerprint(work({ c1: "开头甲乙丙结尾。" })));

    expect(sessionStorage.getItem(POINT_MEMORY_KEY) ?? "").not.toContain("开头甲乙丙结尾。");
  });
});

describe("打点的记忆 · 取不到的时候往安全的一侧兜", () => {
  const fingerprint = workFingerprint(work({ c1: "开头甲乙丙结尾。" }));

  it("取用会抛：答「不作数」，也就是照旧再打一个点", () => {
    expect(pointStillFits("s1", fingerprint, angry)).toBe(false);
  });

  it("取用会抛：写这一侧也不炸出去", () => {
    expect(() => rememberPoint("s1", fingerprint, angry)).not.toThrow();
  });

  it("压根没有存储：同样答「不作数」", () => {
    expect(pointStillFits("s1", fingerprint, null)).toBe(false);
  });

  it("存的东西烂了（不是 JSON）：当作没有记忆", () => {
    sessionStorage.setItem(POINT_MEMORY_KEY, "{这不是 JSON");

    expect(pointStillFits("s1", fingerprint)).toBe(false);
  });

  it("存的东西烂了之后还能记进去——不是从此一直写不了", () => {
    sessionStorage.setItem(POINT_MEMORY_KEY, "{这不是 JSON");
    rememberPoint("s1", fingerprint);

    expect(pointStillFits("s1", fingerprint)).toBe(true);
  });
});
