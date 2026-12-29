import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "./VariantA";

/*
  数字数那一下（`manuscriptCharacterCount`）每数一整章就记下那一份正文（从头数到尾的那几次；节拍那一截只数一段，不记）：打一个字之后记下来的，
  就是这一拍重数了哪几章。
*/
const counted = vi.hoisted(() => ({ texts: [] as string[] }));
vi.mock("../manuscript", async (importOriginal) => {
  const real = await importOriginal<typeof import("../manuscript")>();
  return {
    ...real,
    manuscriptCharacterCount: (text: string, start: number, end: number) => {
      if (start === 0 && end === text.length) counted.texts.push(text);
      return real.manuscriptCharacterCount(text, start, end);
    },
  };
});

/*
  章树每一章那一行画一次就画一次它那颗锁（`ChapterRow` 里的 `LockButton`，`targetKey` 是「chapter:<章 id>」）：包一层探针（真组件照跑；包上以后
  外面这一层不 memo，那一行一画它就跟着画），记下这一拍画了哪几章。~~按名字记（`LiveName`）~~：样例书里「名册」既是第 2 章，又是第 1 章底下的一拍。
*/
const rows = vi.hoisted(() => ({ keys: [] as string[] }));
vi.mock("./LockToggle", async (importOriginal) => {
  const real = await importOriginal<typeof import("./LockToggle")>();
  return {
    ...real,
    LockButton: (props: Parameters<typeof real.LockButton>[0]) => {
      if (props.targetKey?.startsWith("chapter:")) rows.keys.push(props.targetKey);
      // 真的那一颗是 memo 的（不是一个能直接调的函数）：当元素摆出来。
      return <real.LockButton {...props} />;
    },
  };
});

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

/** 作者在正打开的那一章末尾打一个字（同编辑器那一下：`setDraftText`）。 */
function typeOne(char: string) {
  const id = session().chapterId;
  if (id === null) throw new Error("没有打开的章");
  const text = session().drafts[id] ?? session().bookWork.chapters.find((one) => one.id === id)?.text ?? "";
  act(() => {
    session().setDraftText(id, `${text}${char}`);
  });
  return { id, text: `${text}${char}` };
}

/**
 * 长书上打字不卡（EXP-BATCH2 单 5 · M4，exp W8）：章树每一章报的字数按这一份正文记住（`chapterTextCount`），每一章那一行照它自己的数据 memo
 * （`ChapterRow`）。作者打一个字：只重数打字的那一章、只重画那一行。~~每画一次全书每章重数一遍、整棵树全画~~——310 章 180 万字的书上每个字
 * 76–82 ms 脚本（真浏览器，开发构建），按住退格页面 4 秒不空闲。
 */
describe("章树：打一个字只动那一章（EXP-BATCH2 单 5 · M4）", () => {
  it("只换一个字且节拍范围没动时保留章树，改动范围时更新章树", () => {
    open();
    const before = session().bookWork.chapters;
    const chapter = before.find((item) => item.id === session().chapterId)!;
    expect(chapter.beats.some((beat) => beat.range !== null)).toBe(true);
    const text = "新" + chapter.text.slice(1);
    expect(text).not.toBe(chapter.text);
    act(() => { session().setDraftText(chapter.id, text); });
    expect(session().drafts[chapter.id]).toBe(text);
    expect(session().bookWork.chapters).toBe(before);
    act(() => { session().setDraftText(chapter.id, ""); });
    const cleared = session().bookWork.chapters.find((item) => item.id === chapter.id)!;
    expect(cleared.beats.every((beat) => beat.range === null)).toBe(true);
  });

  it("字数：打一个字只重数打字的那一章，别的章的正文一章都不再数（~~每画一次全书每章重数一遍~~）", () => {
    open();
    const id = session().chapterId;
    const others = work.chapters.filter((one) => one.id !== id).map((one) => one.text);
    expect(others.length).toBeGreaterThan(3);
    // 先确认开书那一下每一章都数过（不然下面那一句「一章都没数」问不出东西）。
    expect(counted.texts).toEqual(expect.arrayContaining(others));
    counted.texts.length = 0;
    const typed = typeOne("字");
    expect(counted.texts.filter((text) => others.includes(text))).toEqual([]);
    // 打字那一章照样跟着字走（数的是打完这个字的那一份）。
    expect(counted.texts).toContain(typed.text);
  });

  it("章树：打一个字只重画打字的那一行，别的章一行都不重画（~~整棵树一个组件、每打一个字全画~~）", () => {
    open();
    const id = session().chapterId;
    const others = work.chapters.filter((one) => one.id !== id).map((one) => `chapter:${one.id}`);
    expect(rows.keys).toEqual(expect.arrayContaining(others));
    rows.keys.length = 0;
    typeOne("字");
    expect(rows.keys.filter((key) => others.includes(key))).toEqual([]);
    // 打字的那一章那一行照样跟着画（字数变了）——这一拍里有它，说明探针接着、不是一行都没画。
    expect(rows.keys).toContain(`chapter:${id}`);
  });
});
