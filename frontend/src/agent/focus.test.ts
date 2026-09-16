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
