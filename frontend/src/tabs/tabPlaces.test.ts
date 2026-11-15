import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import type { NavPoint } from "../session";
import type { Work } from "../types";
import { navForPlace, placeExists, placeOfNav, tabFullTitle, tabTitle } from "./tabPlaces";

/** 标签页和会话导航之间的翻译（作者 11-15 批，单子 order-tabs 第 1 节；`tabPlaces.ts`）。 */
const base: NavPoint = {
  surface: "write",
  page: "write",
  chapterId: "c3",
  paragraph: 1,
  beatId: null,
  planPane: "tree",
  lineId: null,
  nodeId: null,
  planFocusId: null,
  timelineNodeOverride: undefined,
  worldPane: "setting",
  settingView: "concept",
  conceptId: "k1",
  relationId: null,
  cardCategoryId: null,
  worldTimeOverride: undefined,
  materialId: null,
  settingsCategory: null,
  manuscript: null,
};

describe("placeOfNav / navForPlace：一个地方摆成导航再认回来是同一个地方", () => {
  it("正文按章、故事计划四格各一份、设定卡按卡 / 关系、参考资料按份、设置一份", () => {
    const places = [
      { kind: "write", target: "c1" },
      { kind: "tree", target: null },
      { kind: "volumes", target: null },
      { kind: "timeline", target: null },
      { kind: "chronology", target: null },
      { kind: "setting", target: "concept:k4" },
      { kind: "setting", target: "relation:rel1" },
      { kind: "material", target: "m2" },
      { kind: "settings", target: null },
    ] as const;
    for (const place of places) expect(placeOfNav(navForPlace(base, place), null)).toEqual(place);
  });

  it("历史页按当前标签认：当前是历史 · 单项就还是那一项；不是历史就是全书那一份", () => {
    const history = navForPlace(base, { kind: "history", target: null });
    expect(placeOfNav(history, null)).toEqual({ kind: "history", target: null });
    expect(placeOfNav(history, { id: "t3", kind: "history", target: "concept:k1" })).toEqual({ kind: "history", target: "concept:k1" });
  });

  it("换一章：节拍不跟过去（那是上一章的）；同一章节拍留着", () => {
    expect(navForPlace({ ...base, beatId: "b4" }, { kind: "write", target: "c1" }).beatId).toBeNull();
    expect(navForPlace({ ...base, beatId: "b4" }, { kind: "write", target: "c3" }).beatId).toBe("b4");
  });
});

describe("tabTitle：标签上写什么", () => {
  it("正文「章号 + 章名」分开交（全书连着数、跨卷不重头），设定卡写卡名、关系写「A → B」、协作写「协作」、整书视图写页名", () => {
    expect(tabTitle(work, { kind: "write", target: "c3" })).toEqual({ number: "3", name: "青绫纸" });
    expect(tabFullTitle(work, { kind: "write", target: "c3" })).toBe("3 青绫纸");
    const last = work.chapters.at(-1)!;
    expect(tabTitle(work, { kind: "write", target: last.id }).number).toBe(String(work.chapters.length));
    expect(tabFullTitle(work, { kind: "setting", target: "concept:k4" })).toBe("北衙");
    expect(tabFullTitle(work, { kind: "setting", target: "relation:rel1" })).toBe("沈砚 → 程录事");
    expect(tabFullTitle(work, { kind: "collab", target: null })).toBe("协作");
    expect(tabFullTitle(work, { kind: "timeline", target: null })).toBe("时间轴");
    expect(tabFullTitle(work, { kind: "history", target: null })).toBe("历史");
    expect(tabFullTitle(work, { kind: "history", target: "concept:k1" })).toBe("历史 · 沈砚");
  });

  it("改章名、挪章（章号变了）：标签跟着变（每次现算）", () => {
    const renamed: Work = { ...work, chapters: work.chapters.map((one) => (one.id === "c3" ? { ...one, title: "青绫纸·改" } : one)) };
    expect(tabFullTitle(renamed, { kind: "write", target: "c3" })).toBe("3 青绫纸·改");
    const moved: Work = { ...work, chapters: [work.chapters[2], ...work.chapters.filter((one) => one.id !== "c3")].map((one, position) => ({ ...one, position })) };
    expect(tabTitle(moved, { kind: "write", target: "c3" }).number).toBe("1");
  });
});

describe("placeExists：存着的标签读回来时那个东西还在不在", () => {
  it("没了的章 / 卡 / 关系 / 资料不在；整书视图一直在", () => {
    expect(placeExists(work, { kind: "write", target: "c3" })).toBe(true);
    expect(placeExists(work, { kind: "write", target: "gone" })).toBe(false);
    expect(placeExists(work, { kind: "setting", target: "concept:gone" })).toBe(false);
    expect(placeExists(work, { kind: "setting", target: "relation:rel1" })).toBe(true);
    expect(placeExists(work, { kind: "material", target: "gone" })).toBe(false);
    expect(placeExists(work, { kind: "tree", target: null })).toBe(true);
  });
});
