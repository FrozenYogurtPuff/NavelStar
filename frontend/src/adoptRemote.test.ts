import { describe, expect, it } from "vitest";
// 两边共读的那份名单（后端 `test_adopt.py` 读同一个文件）。`?raw`：tsconfig 没开 resolveJsonModule。
import listRaw from "../../contracts/adopt-on-backend.json?raw";
import { ADOPT_ON_BACKEND, adoptsOnBackend, chaptersTouchedBy, seenOf } from "./adoptRemote";
import { changeKinds, type BeatNow, type ChangeApply, type ChangeDetail, type ChangeVerdict, type WorkText } from "./changeList";

describe("已经搬到后端的类（contracts/adopt-on-backend.json）", () => {
  it("这一份抄的名单就是那一份：一样多、一样的几类", () => {
    const listed = (JSON.parse(listRaw) as { kinds: string[] }).kinds;
    expect([...ADOPT_ON_BACKEND].sort()).toEqual([...listed].sort());
  });

  it("名单正好覆盖前端全部 69 类（防第 70 类漏接后端）；未知类与未给的不在名单里", () => {
    const known = changeKinds().map((one) => one.kind).sort();
    expect([...ADOPT_ON_BACKEND].sort()).toEqual(known);
    expect(ADOPT_ON_BACKEND.size).toBe(69);
    expect(adoptsOnBackend("chapter.remove")).toBe(true);
    expect(adoptsOnBackend("chapter.split")).toBe(true);
    expect(adoptsOnBackend("chapter.merge")).toBe(true);
    expect(adoptsOnBackend("beat.split")).toBe(true);
    expect(adoptsOnBackend("beat.merge")).toBe(true);
    expect(adoptsOnBackend("constructor")).toBe(false);
    expect(adoptsOnBackend(undefined)).toBe(false);
  });
});

/*
  按下「应用」到接完书之间冻住哪几章（设计 4.1 第 2 步那张小表）：一种写法一行，69 类每一类的判定都只交出一种写法（正文两类共用 `chapter`）。
  会冻的那几种逐个给一份、钉它冻哪几章；不冻的那几种列成一张表，钉它们一章都不冻。两张表合起来**必须**是 `ChangeApply` 的全部写法（下面那一行类型
  断言：漏一种就编译不过），新加一类不往这里登记就是一条红的 typecheck。
*/
const BEATS: Record<string, string> = { b1: "c1", b2: "c1", b9: "c4" };
const work: Pick<WorkText, "beat"> = {
  beat: (id) => (id in BEATS ? ({ id, chapterId: BEATS[id] } as BeatNow) : undefined),
};

type Touching = {
  [K in ChangeApply["to"]]?: { apply: Extract<ChangeApply, { to: K }>; chapters: string[] };
};
const TOUCHING = {
  chapter: { apply: { to: "chapter", chapterId: "c1", text: "改过的正文" }, chapters: ["c1"] },
  chapterOutline: { apply: { to: "chapterOutline", chapterId: "c2", outline: "改过的章纲" }, chapters: ["c2"] },
  chapterSplit: { apply: { to: "chapterSplit", chapterId: "c1", newChapterId: "c9", offset: 3, newTitle: "下半" }, chapters: ["c1"] },
  chapterMerge: { apply: { to: "chapterMerge", chapterIds: ["c1", "c2"], keepChapterId: "c1" }, chapters: ["c1", "c2"] },
  chapterRemove: { apply: { to: "chapterRemove", id: "c3" }, chapters: ["c3"] },
  beatAdd: {
    apply: { to: "beatAdd", beatId: "b7", chapterId: "c2", afterId: null, title: "新的一拍", rangeStart: null, rangeEnd: null, color: "", tailFollowing: false },
    chapters: ["c2"],
  },
  beatMove: { apply: { to: "beatMove", beatId: "b1", chapterId: "c1", afterId: "b2" }, chapters: ["c1"] },
  beatRemove: { apply: { to: "beatRemove", id: "b9" }, chapters: ["c4"] },
  beatRange: { apply: { to: "beatRange", beatId: "b1", rangeStart: 0, rangeEnd: 4 }, chapters: ["c1"] },
  beatFields: { apply: { to: "beatFields", beatId: "b2", patch: { title: "改名" } }, chapters: ["c1"] },
  beatSplit: { apply: { to: "beatSplit", beatId: "b1", newBeatId: "b8", offset: 2, newTitle: "后半" }, chapters: ["c1"] },
  beatMerge: { apply: { to: "beatMerge", beatIds: ["b1", "b2"], keepBeatId: "b1" }, chapters: ["c1"] },
} satisfies Touching;

const UNTOUCHED = [
  "card",
  "cardAdd",
  "cardCategoryAdd",
  "cardCategoryMove",
  "cardCategoryRemove",
  "cardCategoryRename",
  "cardCategorySettings",
  "cardExistence",
  "cardFields",
  "cardFieldValues",
  "chapterAdd",
  "chapterMove",
  "chapterRename",
  "conceptRemove",
  "materialAdd",
  "materialEdit",
  "materialMove",
  "materialRemove",
  "node",
  "noteAdd",
  "noteEdit",
  "noteFolderAdd",
  "noteFolderMove",
  "noteFolderRemove",
  "noteFolderRename",
  "noteMove",
  "noteRemove",
  "planNodeAdd",
  "planNodeFields",
  "planNodeMove",
  "planNodeRefAdd",
  "planNodeRefRemove",
  "planNodeRefUpdate",
  "planNodeRemove",
  "relationAdd",
  "relationRemove",
  "storyLineAdd",
  "storyLineMove",
  "storyLineRemove",
  "storyLineRename",
  "storyLineSettings",
  "timeFolderAdd",
  "timeFolderDissolve",
  "timePointAdd",
  "timePointEdit",
  "timePointMove",
  "timePointRemove",
  "volumeAdd",
  "volumeMove",
  "volumeOutline",
  "volumeRemove",
  "volumeRename",
  "workTitle",
  "writingRuleAdd",
  "writingRuleEdit",
  "writingRuleRemove",
] as const satisfies readonly ChangeApply["to"][];

// 两张表合起来就是全部写法：漏一种，`Missing` 不是 `never`，这一行编译不过。
type Missing = Exclude<ChangeApply["to"], keyof typeof TOUCHING | (typeof UNTOUCHED)[number]>;
const COMPLETE: [Missing] extends [never] ? true : never = true;

describe("冻结那张小表（chaptersTouchedBy）", () => {
  it("两张表没有重的", () => {
    expect(COMPLETE).toBe(true);
    expect(UNTOUCHED.filter((to) => to in TOUCHING)).toEqual([]);
    expect(new Set(UNTOUCHED).size).toBe(UNTOUCHED.length);
  });

  for (const [to, row] of Object.entries(TOUCHING)) {
    it(`${to}：冻 ${row.chapters.join("、")}`, () => {
      expect(chaptersTouchedBy(row.apply as ChangeApply, work)).toEqual(row.chapters);
    });
  }

  for (const to of UNTOUCHED) {
    it(`${to}：一章都不冻`, () => {
      // 不冻的那几种这一层一格都不读，只给 `to`。
      expect(chaptersTouchedBy({ to } as ChangeApply, work)).toEqual([]);
    });
  }

  it("节拍那几类：那一拍已经不在就不冻（判定会说找不到，后端也不会写）", () => {
    expect(chaptersTouchedBy({ to: "beatRemove", id: "gone" }, work)).toEqual([]);
    expect(chaptersTouchedBy({ to: "beatRange", beatId: "gone", rangeStart: null, rangeEnd: null }, work)).toEqual([]);
    expect(chaptersTouchedBy({ to: "beatMerge", beatIds: [], keepBeatId: "b1" }, work)).toEqual([]);
  });
});

describe("交给后端的「按下那一刻卡上是哪一种」（seenOf）", () => {
  const detail: ChangeDetail = { of: "structural", before: {}, after: {} };
  it("能按「应用」的两种原样交；别的交不出", () => {
    expect(seenOf({ outcome: "ready", detail, apply: { to: "chapterRemove", id: "c1" } })).toEqual({ outcome: "ready" });
    expect(seenOf({ outcome: "drifted", detail, changedField: "标题", apply: { to: "chapterRemove", id: "c1" } })).toEqual({ outcome: "drifted" });
    const refused: ChangeVerdict[] = [
      { outcome: "missing", detail: { of: "structural", after: {} } },
      { outcome: "unrecognised", kind: "x" },
      { outcome: "ambiguous", occurrences: [], proposed: "" },
    ];
    for (const one of refused) expect(seenOf(one)).toBeNull();
  });
});
