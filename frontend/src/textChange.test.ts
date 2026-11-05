import { describe, expect, it } from "vitest";
import { mapSelection, mapThroughChanges, mergeTyping, placeOfSpan, plainText, textChangePlaces, textChangeSpan } from "./textChange";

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

describe("mapThroughChanges：旧版里的一个偏移换到新版（只改一处：同原来那一份）", () => {
  // 第一段「雨落到第三更才停」改成「雨下到三更才歇」（短一个字），光标在后面那一段里。剥头尾出来的那一段当一处。
  const span = [placeOfSpan(textChangeSpan("雨落到第三更才停。\n\n可火光已经亮了。", "雨下到三更才歇。\n\n可火光已经亮了。")!)];

  it("改动在前面：跟着挪长度差；在后面：不动", () => {
    expect(mapThroughChanges(14, span)).toEqual({ at: 13, inside: false });
    expect(mapThroughChanges(0, span)).toEqual({ at: 0, inside: false });
    expect(mapThroughChanges(1, span)).toEqual({ at: 1, inside: false });
  });

  it("落在被改的那一段里面：放到那一段新字的末尾", () => {
    expect(mapThroughChanges(4, span)).toEqual({ at: 7, inside: true });
  });

  it("正好从光标这里开始的插入：光标不动（插进来的字在它后面）；光标在被删那一段的末尾：落到删完那一处", () => {
    const insert = [placeOfSpan(textChangeSpan("甲乙", "甲新乙")!)];
    expect(mapThroughChanges(1, insert)).toEqual({ at: 1, inside: false });
    const undo = [placeOfSpan(textChangeSpan("结尾。打错了字", "结尾。")!)];
    expect(mapThroughChanges(7, undo)).toEqual({ at: 3, inside: false });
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

describe("外面一次改了两处（单子 order-fe-editor-r 第二条，exp 11-04 R2 的演示）：光标、组进来的字按每一处分别跟过去", () => {
  // 一条改写把第一段、第三段里的「张三」都改成「李四」，作者在第二段「天色 | 已晚」中间。
  const before = "第一段：张三出门。\n第二段：天色已晚。\n第三段：张三出门。";
  const after = before.replaceAll("张三", "李四");
  const caret = before.indexOf("已晚");

  it("textChangePlaces：认出两处，中间没动的那一截不算进去", () => {
    expect(textChangePlaces(before, after)).toEqual([
      { beforeStart: 4, beforeEnd: 6, afterStart: 4, afterEnd: 6 },
      { beforeStart: 24, beforeEnd: 26, afterStart: 24, afterEnd: 26 },
    ]);
    expect(textChangePlaces("甲乙丙", "甲乙丙")).toEqual([]);
    // 长短不一样的两处：后一处的位置带着前一处的长度差。
    expect(textChangePlaces("甲乙丙丁戊", "甲XX丙丁")).toEqual([
      { beforeStart: 1, beforeEnd: 2, afterStart: 1, afterEnd: 3 },
      { beforeStart: 4, beforeEnd: 5, afterStart: 5, afterEnd: 5 },
    ]);
  });

  it("光标停在「天色|已晚」（编辑区那一路，mapSelection）：照原样留在那里", () => {
    const at = after.indexOf("已晚");
    expect(mapSelection(before, after, { anchor: caret, focus: caret })).toEqual({ anchor: at, focus: at });
  });

  it("组字「好」合成「天色好已晚」，两处「李四」都在", () => {
    const typed = before.slice(0, caret) + "好" + before.slice(caret);
    const merged = mergeTyping(before, typed, after);
    expect(merged.text).toBe("第一段：李四出门。\n第二段：天色好已晚。\n第三段：李四出门。");
    expect(merged.caret).toBe(after.indexOf("已晚") + 1);
  });

  it("选区两头分别落在两处外面：各自跟过去（一头在前一处前面、一头在两处之间，挪的长度差各是各的）", () => {
    const text = "甲乙丙丁戊己庚";
    const changed = "甲乙XX丁戊庚"; // 「丙」→「XX」（长一个字），「己」删掉
    // 编辑区那一路：选着「乙丙丁戊」（一头在前一处前面，一头在两处之间）。
    expect(mapSelection(text, changed, { anchor: 1, focus: 5 })).toEqual({ anchor: 1, focus: 6 });
    // 一头落进被改的字（选着「乙丙」，外面把「丙丙」换成了「XX」）：收成一个光标，放在那一处新字末尾。
    expect(mapSelection("甲乙丙丙丁", "甲乙XX丁", { anchor: 1, focus: 3 })).toEqual({ anchor: 4, focus: 4 });
    const places = textChangePlaces(text, changed);
    expect(mapThroughChanges(1, places)).toEqual({ at: 1, inside: false }); // 「甲|乙」：两处都在后面
    expect(mapThroughChanges(4, places)).toEqual({ at: 5, inside: false }); // 「丁|戊」：前一处在前面，挪 +1
    expect(mapThroughChanges(5, places)).toEqual({ at: 6, inside: false }); // 「戊|己」：后一处从这里开始删，那一处不管它（只挪前一处的 +1）
    expect(mapThroughChanges(6, places)).toEqual({ at: 6, inside: false }); // 「己|庚」：被删那一处的末尾，落到删完那一处
    expect(mapThroughChanges(7, places)).toEqual({ at: 7, inside: false }); // 末尾：两处都在前面，+1 −1 抵掉
  });

  it("组字前选着的那一截碰到了两处里的一处：那一截不删，组进来的字插在碰到的那一处新字末尾；另一处照留", () => {
    // 作者选着「张三」（第三段那个）组「王」，外面同时把两处「张三」都改了。
    const at = before.lastIndexOf("张三");
    const typed = before.slice(0, at) + "王" + before.slice(at + 2);
    const merged = mergeTyping(before, typed, after);
    expect(merged.text).toBe("第一段：李四出门。\n第二段：天色已晚。\n第三段：李四王出门。");
    expect(merged.caret).toBe(after.lastIndexOf("李四") + 3);
  });
});
