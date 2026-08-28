import { describe, expect, it } from "vitest";
import {
  chapterFocus,
  focusHeader,
  liveNowTimeId,
  sameFocus,
  threadIdForFocus,
  type AgentFocus,
} from "./focus";

const CHAPTER: AgentFocus = { kind: "chapter", id: "01J8ZC" };

describe("焦点", () => {
  it("同一个焦点每次给出同一个 header —— 服务端拿它比对，不稳定就是 409", () => {
    const first = focusHeader({ kind: "chapter", id: "01J8ZC" });
    const second = focusHeader({ id: "01J8ZC", kind: "chapter" });
    expect(first).toBe(second);
    expect(first).toBe('{"id":"01J8ZC","kind":"chapter"}');
  });

  it("焦点里没有标题这一类跟着作者改的东西", () => {
    // 焦点只有 kind 与 id 两把钥匙。多一个跟着作品变的字段，作者改一次名整条
    // 脉络就锁死了，而且报的错是「钉在另一个焦点上」。
    expect(Object.keys(JSON.parse(focusHeader(CHAPTER))).sort()).toEqual(["id", "kind"]);
  });

  it("非 ASCII 的 id escape 成 \\uXXXX —— header 值只收 ByteString", () => {
    const header = focusHeader({ kind: "chapter", id: "第三章" });
    expect(/^[\u0000-\u007F]*$/.test(header)).toBe(true);
    expect(JSON.parse(header)).toEqual({ kind: "chapter", id: "第三章" });
  });

  it("换焦点就是换脉络：thread id 是焦点的纯函数", () => {
    expect(threadIdForFocus({ kind: "chapter", id: "a" })).toBe("chapter:a");
    expect(threadIdForFocus({ kind: "chapter", id: "a" })).toBe(
      threadIdForFocus({ kind: "chapter", id: "a" }),
    );
    expect(threadIdForFocus({ kind: "chapter", id: "a" })).not.toBe(
      threadIdForFocus({ kind: "chapter", id: "b" }),
    );
  });

  it("thread id 也是 ASCII —— 它同样要进 header", () => {
    const id = threadIdForFocus({ kind: "chapter", id: "第三章" });
    expect(/^[\u0000-\u007F]*$/.test(id)).toBe(true);
  });

  it("没有章就没有焦点", () => {
    expect(chapterFocus(null)).toBeNull();
    expect(chapterFocus("")).toBeNull();
    expect(chapterFocus("c1")).toEqual({ kind: "chapter", id: "c1" });
  });

  it("sameFocus 把 null 当成一个值，不当成「随便什么都行」", () => {
    expect(sameFocus(null, null)).toBe(true);
    expect(sameFocus(null, CHAPTER)).toBe(false);
    expect(sameFocus(CHAPTER, { kind: "chapter", id: "01J8ZC" })).toBe(true);
    expect(sameFocus(CHAPTER, { kind: "chapter", id: "other" })).toBe(false);
  });
});

describe("此刻的 id 还活着吗", () => {
  it("已经删掉的时间点退回「初始」，不原样送出去", () => {
    // 服务端不校验这个 id：送一个删掉的进去，五个工具会一致地答「此刻尚未出
    // 现」，一句报错都没有。所以这一关只能在这一侧把住。
    expect(liveNowTimeId(new Set(["t1", "t2"]), "t9")).toBeNull();
  });

  it("还活着的原样留下", () => {
    expect(liveNowTimeId(new Set(["t1", "t2"]), "t2")).toBe("t2");
  });

  it("null 本来就是「初始」，不是查不到", () => {
    expect(liveNowTimeId(new Set(["t1"]), null)).toBeNull();
  });
});
