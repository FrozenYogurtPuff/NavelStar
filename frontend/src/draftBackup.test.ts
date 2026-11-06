import { afterEach, describe, expect, it, vi } from "vitest";
import { backupKey, backupOffers, dropBackups, readBackups, writeBackups, type BookBackups } from "./draftBackup";

/**
 * 没存上的正文在浏览器里留底（EXP-BATCH2 单 4 · M1）：读写都包 try/catch，存不下、读到坏的都当没有，绝不挡作者打字；找回时只贴「那一章存好的那一份
 * 还是留底时那一份」的，后来在别处改过的不贴，章不在了 / 其实存上了的不提。
 */

const one = (text: string, base: string) => ({ text, base, at: "2026-11-06T04:00:00.000Z" });

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("留底读写", () => {
  it("一本书一个键，书和书互不相干；空了就把键删掉", () => {
    writeBackups("甲.navelstar", { c3: one("新", "旧") });
    writeBackups("乙.navelstar", { c1: one("别的", "") });
    expect(readBackups("甲.navelstar")).toEqual({ c3: one("新", "旧") });
    expect(readBackups("乙.navelstar")).toEqual({ c1: one("别的", "") });
    dropBackups("甲.navelstar", ["c3"]);
    expect(localStorage.getItem(backupKey("甲.navelstar"))).toBeNull();
    expect(readBackups("乙.navelstar")).toEqual({ c1: one("别的", "") });
  });

  it("读到坏的（不是 JSON、形状不对的那几章）：当没有，不抛", () => {
    localStorage.setItem(backupKey("甲"), "{坏的");
    expect(readBackups("甲")).toEqual({});
    localStorage.setItem(backupKey("甲"), JSON.stringify({ c1: one("好", ""), c2: { text: 3 }, c3: null }));
    expect(readBackups("甲")).toEqual({ c1: one("好", "") });
  });

  it("存不下（满了、被禁、隐私模式拿不到 localStorage）：读写都不抛", () => {
    const throwing = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {
        throw new Error("SecurityError");
      },
    };
    vi.stubGlobal("localStorage", throwing);
    expect(() => writeBackups("甲", { c1: one("新", "旧") })).not.toThrow();
    expect(() => writeBackups("甲", {})).not.toThrow();
    expect(readBackups("甲")).toEqual({});
    expect(() => dropBackups("甲", ["c1"])).not.toThrow();
  });
});

describe("再打开时提不提、贴不贴", () => {
  const backups: BookBackups = {
    c1: one("留底的字", "存好的那一份"),
    c2: one("留底的字", "当时存好的"),
    c3: one("已经存上的", "旧"),
    gone: one("这一章删了", ""),
  };
  const saved: Record<string, string> = { c1: "存好的那一份", c2: "后来在别处改过", c3: "已经存上的" };

  it("存好的还是留底时那一份：能贴回去；后来在别处改过：不贴；章不在了、其实存上了：不提", () => {
    expect(backupOffers(backups, (id) => saved[id])).toEqual([
      { chapterId: "c1", backup: backups.c1, kind: "recoverable" },
      { chapterId: "c2", backup: backups.c2, kind: "changed" },
    ]);
  });
});
