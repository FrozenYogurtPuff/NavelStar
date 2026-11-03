import { describe, expect, it } from "vitest";
import { mapThroughChange, mergeTyping, plainText, textChangeSpan } from "./textChange";

/**
 * 外面改了字以后光标、组到一半的字怎么跟过去（单子 order-fe-editor-b2 第一、二条）的纯文本那一层。DOM 那一层（重铺、放光标）只有真浏览器量得准，
 * 在 `e2e/editor-outside-caret.spec.ts`、`e2e/editor-ime-outside.spec.ts`。
 */
describe("plainText：粘贴、拖放进来的字换行规整", () => {
  it("\\r\\n、\\r 都换成 \\n，别的不动", () => {
    expect(plainText("一行\r\n二行\r三行\n四行")).toBe("一行\n二行\n三行\n四行");
    expect(plainText("\r\r\n\n")).toBe("\n\n\n");
    expect(plainText("没有换行")).toBe("没有换行");
  });
});

describe("textChangeSpan：两版字之间改了哪一段", () => {
  it("一样是 null；插入、删除、替换各认出那一段", () => {
    expect(textChangeSpan("甲乙丙", "甲乙丙")).toBeNull();
    expect(textChangeSpan("甲乙丙", "甲乙X丙")).toEqual({ start: 2, beforeEnd: 2, afterEnd: 3 });
    expect(textChangeSpan("甲乙丙丁", "甲丁")).toEqual({ start: 1, beforeEnd: 3, afterEnd: 1 });
    expect(textChangeSpan("雨落到第三更才停。", "雨下到三更才歇。")).toEqual({ start: 1, beforeEnd: 8, afterEnd: 7 });
  });

  it("末尾追加、整章清空：尾不和头重叠", () => {
    expect(textChangeSpan("结尾。", "结尾。打错了字")).toEqual({ start: 3, beforeEnd: 3, afterEnd: 7 });
    expect(textChangeSpan("结尾。打错了字", "结尾。")).toEqual({ start: 3, beforeEnd: 7, afterEnd: 3 });
    expect(textChangeSpan("啊啊", "啊")).toEqual({ start: 1, beforeEnd: 2, afterEnd: 1 });
    expect(textChangeSpan("啊", "")).toEqual({ start: 0, beforeEnd: 1, afterEnd: 0 });
  });
});

describe("mapThroughChange：旧版里的一个偏移换到新版", () => {
  // 第一段「雨落到第三更才停」改成「雨下到三更才歇」（短一个字），光标在后面那一段里。
  const span = textChangeSpan("雨落到第三更才停。\n\n可火光已经亮了。", "雨下到三更才歇。\n\n可火光已经亮了。")!;

  it("改动在前面：跟着挪长度差；在后面：不动", () => {
    expect(mapThroughChange(14, span)).toEqual({ at: 13, inside: false });
    expect(mapThroughChange(0, span)).toEqual({ at: 0, inside: false });
    expect(mapThroughChange(1, span)).toEqual({ at: 1, inside: false });
  });

  it("落在被改的那一段里面：放到那一段新字的末尾", () => {
    expect(mapThroughChange(4, span)).toEqual({ at: 7, inside: true });
  });

  it("正好从光标这里开始的插入：光标不动（插进来的字在它后面）；光标在被删那一段的末尾：落到删完那一处", () => {
    const insert = textChangeSpan("甲乙", "甲新乙")!;
    expect(mapThroughChange(1, insert)).toEqual({ at: 1, inside: false });
    const undo = textChangeSpan("结尾。打错了字", "结尾。")!;
    expect(mapThroughChange(7, undo)).toEqual({ at: 3, inside: false });
  });
});

describe("mergeTyping：组字那一阵外面改了这一章，组完以后合", () => {
  it("组进来的字在外面那一笔后面：落在外面那一版里同一处（挪过长度差），外面那一笔照留", () => {
    const base = "雨落到第三更才停。\n\n可火光已经亮了。";
    const typed = "雨落到第三更才停。\n\n可火光深已经亮了。";
    const outside = "雨下到三更才歇。\n\n可火光已经亮了。";
    expect(mergeTyping(base, typed, outside)).toEqual({ text: "雨下到三更才歇。\n\n可火光深已经亮了。", caret: 14 });
  });

  it("组进来的字在外面那一笔前面：位置不动", () => {
    expect(mergeTyping("甲乙丙丁", "甲深乙丙丁", "甲乙丙X")).toEqual({ text: "甲深乙丙X", caret: 2 });
  });

  it("落进外面改的那一段里面：插在那一段新字的末尾；组字前选着的那一截碰到外面那一段就不删了", () => {
    expect(mergeTyping("甲乙丙丁", "甲乙深丙丁", "甲XYZ丁")).toEqual({ text: "甲XYZ深丁", caret: 5 });
    expect(mergeTyping("甲乙丙丁", "甲深丁", "甲乙X丁")).toEqual({ text: "甲乙X深丁", caret: 4 });
  });

  it("外面没改：就是组完的那一份；作者什么都没组进来（撤掉了）：就是外面那一版", () => {
    expect(mergeTyping("甲乙", "甲深乙", "甲乙")).toEqual({ text: "甲深乙", caret: 2 });
    expect(mergeTyping("甲乙", "甲乙", "甲X乙")).toEqual({ text: "甲X乙", caret: -1 });
  });
});
