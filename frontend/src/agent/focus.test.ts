import { describe, expect, it } from "vitest";
import {
  chapterFocus,
  collabFocus,
  DELETED_CHAPTER,
  focusChapterId,
  focusHeader,
  focusLabel,
  liveNowTimeId,
  parseFocus,
  sameFocus,
  threadIdForFocus,
  WHOLE_BOOK,
  WORK_FOCUS,
  type AgentFocus,
} from "./focus";
import { newThreadId } from "./activeThread";

const CHAPTER: AgentFocus = { kind: "chapter", id: "01J8ZC" };

describe("焦点", () => {
  it("同一个焦点每次给出同一个 header —— 它每一轮都要落库，不稳定就是历史里同一章印成两条", () => {
    const first = focusHeader({ kind: "chapter", id: "01J8ZC" });
    const second = focusHeader({ id: "01J8ZC", kind: "chapter" });
    expect(first).toBe(second);
    expect(first).toBe('{"id":"01J8ZC","kind":"chapter"}');
  });

  it("焦点里没有标题这一类跟着作者改的东西", () => {
    // 焦点只有 kind 与 id 两把钥匙。多一个跟着作品变的字段，作者改一次名，同一条对话里
    // 改名前后的两轮就带着两个不同的焦点，历史里同一章会印出两个名字。
    expect(Object.keys(JSON.parse(focusHeader(CHAPTER))).sort()).toEqual(["id", "kind"]);
  });

  it("非 ASCII 的 id escape 成 \\uXXXX —— header 值只收 ByteString", () => {
    const header = focusHeader({ kind: "chapter", id: "第三章" });
    expect(/^[\u0000-\u007F]*$/.test(header)).toBe(true);
    expect(JSON.parse(header)).toEqual({ kind: "chapter", id: "第三章" });
  });

  it("thread id 是焦点的纯函数", () => {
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

describe("整本书那一种焦点（书里还没有章，2026-10-01）", () => {
  it("没有章就钉在整本书上，有章照旧钉在章上——协作这一格永远有焦点", () => {
    expect(collabFocus(null)).toEqual(WORK_FOCUS);
    expect(collabFocus(undefined)).toEqual(WORK_FOCUS);
    expect(collabFocus("")).toEqual(WORK_FOCUS);
    expect(collabFocus("c1")).toEqual({ kind: "chapter", id: "c1" });
  });

  it("header 只有 kind 一个键——不带 id，不带书名", () => {
    expect(focusHeader(WORK_FOCUS)).toBe('{"kind":"work"}');
    expect(JSON.parse(focusHeader(WORK_FOCUS))).toEqual({ kind: "work" });
  });

  it("thread id：旧形状的章 id 一个字没动；整本书那一条新对话是 work~<ULID>", () => {
    expect(threadIdForFocus({ kind: "chapter", id: "a" })).toBe("chapter:a");
    expect(threadIdForFocus(WORK_FOCUS)).toBe("work");
    expect(newThreadId(WORK_FOCUS, "01J8ZC")).toBe("work~01J8ZC");
    expect(newThreadId({ kind: "chapter", id: "c1" }, "01J8ZC")).toBe("chapter:c1~01J8ZC");
  });

  it("落在哪一章：整本书是 null", () => {
    expect(focusChapterId(WORK_FOCUS)).toBeNull();
    expect(focusChapterId(null)).toBeNull();
    expect(focusChapterId(CHAPTER)).toBe("01J8ZC");
    expect(sameFocus(WORK_FOCUS, { kind: "work" })).toBe(true);
    expect(sameFocus(WORK_FOCUS, CHAPTER)).toBe(false);
  });

  it("屏幕上怎么叫：整本书 / 章名 / 已删除的章", () => {
    const names = (id: string) => (id === "c1" ? "第1章 夜巡" : null);
    expect(focusLabel(WORK_FOCUS, names)).toBe(WHOLE_BOOK);
    expect(focusLabel({ kind: "chapter", id: "c1" }, names)).toBe("第1章 夜巡");
    expect(focusLabel({ kind: "chapter", id: "gone" }, names)).toBe(DELETED_CHAPTER);
  });

  it("服务端那个自由形状的焦点：整本书认得出，不和「认不出」混成一个 null", () => {
    expect(parseFocus({ kind: "work" })).toEqual(WORK_FOCUS);
    expect(parseFocus({ kind: "chapter", id: "c1" })).toEqual({ kind: "chapter", id: "c1" });
    for (const unreadable of [null, undefined, "work", {}, { kind: "chapter" }, { kind: "chapter", id: "" }, { kind: "beat", id: "b1" }]) {
      expect(parseFocus(unreadable)).toBeNull();
    }
  });
});

describe("这个 id 能不能当「此刻」", () => {
  const point = (id: string) => ({ id, kind: "point" as const });
  const folder = (id: string) => ({ id, kind: "folder" as const });
  const NODES = [folder("sf1"), point("t0"), point("t1")];

  it("还在、而且是时点 —— 原样留下", () => {
    expect(liveNowTimeId(NODES, "t1")).toBe("t1");
  });

  it("已经删掉的时间点退回「初始」，不原样送出去", () => {
    // 服务端不校验这个 id：送一个删掉的进去，五个工具会一致地答「此刻尚未出
    // 现」，一句报错都没有。
    expect(liveNowTimeId(NODES, "t9")).toBeNull();
  });

  it("**文件夹的 id 也退回「初始」**，哪怕它确实存在", () => {
    // 这一条是这个函数存在的第二个理由，也是更隐蔽的那个：文件夹的 id 是存在
    // 的，所以只查「在不在」会放行它；而后端 point_ranks() 不给文件夹 rank，
    // point_rank() 返回 -inf，等同「初始」——模型按初始时点作答，作者以为自己
    // 钉在某个时刻上，两边都不报错。
    expect(liveNowTimeId(NODES, "sf1")).toBeNull();
  });

  it("null 本来就是「初始」，不是查不到", () => {
    expect(liveNowTimeId(NODES, null)).toBeNull();
  });

  it("一个时点都没有的作品里，什么都当不成此刻", () => {
    expect(liveNowTimeId([], "t1")).toBeNull();
    expect(liveNowTimeId([folder("sf1")], "sf1")).toBeNull();
  });
});
