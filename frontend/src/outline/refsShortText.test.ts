import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { refsShortText } from "./OutlineWorkbench";

/**
 * 对应正文那一枚只写章号（单子 UIPOLISH 5：「第 1–45 章」，悬停看章名）。夹具第 1–8 章各是第 1–8 章（`chapterHeading` 按叙事次序数）。
 */
const span = (from: string, to: string) => ({ from: { chapterId: from, beatId: null }, to: { chapterId: to, beatId: null } });

describe("refsShortText · 对应正文写短", () => {
  it("一处、跨几章：「第 1–3 章」", () => {
    expect(refsShortText(work, [span("c1", "c3")])).toBe("第 1–3 章");
  });
  it("一处、一章：「第 2 章」", () => {
    expect(refsShortText(work, [span("c2", "c2")])).toBe("第 2 章");
  });
  it("几处（不多过三处）：「第 1–2、6 章」", () => {
    expect(refsShortText(work, [span("c1", "c2"), span("c6", "c6")])).toBe("第 1–2、6 章");
  });
  it("多过三处：只写头一处「第 1 章 等 5 处」", () => {
    expect(refsShortText(work, ["c1", "c2", "c3", "c6", "c8"].map((id) => span(id, id)))).toBe("第 1 章 等 5 处");
  });
  it("认不出号（已经没了的章）：交回 null，照旧写章名", () => {
    expect(refsShortText(work, [span("c1", "gone")])).toBeNull();
  });
});
