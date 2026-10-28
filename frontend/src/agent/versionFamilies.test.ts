import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import type { Round } from "./rounds";
import { familyOf, foldedVersions, isLaterVersion, outcomeNoteShown, rootOf, saidOf, versionVoices } from "./versionFamilies";

/*
  继续抽卡几版并行（作者 10-28；单子 order-fe-reroll-version-deck）那几样纯的：哪几条是同一家（只认后端那两格）、后来那几版各是哪一轮出的、哪一轮能
  折成一行。卡组怎么画在 `derived-versions.test.tsx`。
*/

function item(id: string, root: string, number: number, extra: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id,
    versionRootId: root,
    versionNumber: number,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "",
    base: {},
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...extra,
  };
}

function round(question: string, made: readonly ChangeItemView[], extra: Partial<Round> = {}): Round {
  return {
    id: `r-${question}`,
    question,
    answer: "",
    running: false,
    tools: made.map((one) => ({ proposedItem: one, proposedItemId: one.id })),
    ...extra,
  } as unknown as Round;
}

describe("哪几条是同一家", () => {
  it("只认后端那两格：同一个根的按第几版排；号是 1 的根就是它自己（根指着别的那种对不上的形状照它自己一家算）", () => {
    const items = [item("b3", "b1", 3), item("a1", "a1", 1), item("b1", "b1", 1), item("b2", "b1", 2), item("odd", "b1", 1)];
    expect(familyOf(items, item("b2", "b1", 2)).map((one) => one.id)).toEqual(["b1", "b2", "b3"]);
    expect(familyOf(items, items[1]).map((one) => one.id)).toEqual(["a1"]);
    expect(rootOf(items[4])).toBe("odd");
    expect(familyOf(items, items[4]).map((one) => one.id)).toEqual(["odd"]);
    expect([isLaterVersion(items[0]), isLaterVersion(items[2]), isLaterVersion(items[4])]).toEqual([true, false, false]);
  });

  it("~~顺着 `derivedFromItemId` 认亲~~：改自它、但后端说是别的一家的，不算这一家", () => {
    const items = [item("a1", "a1", 1), item("x1", "x1", 1, { derivedFromItemId: "a1" })];
    expect(familyOf(items, items[0]).map((one) => one.id)).toEqual(["a1"]);
  });
});

describe("后来那几版是哪一轮出的、哪一轮折成一行", () => {
  const rounds = [
    round("第一句", [item("a1", "a1", 1)]),
    round("（批量继续抽卡 1/2）再收一点", [item("a2", "a1", 2)], { answer: "  这一版收短了。 " }),
    round("顺手再改一处", [item("a3", "a1", 3), item("z1", "z1", 1)]),
  ];

  it("「你说」去掉批量那一截；「AI 说」是那一轮的回复；版本 1 不收", () => {
    const voices = versionVoices(rounds);
    expect([...voices.keys()]).toEqual(["a2", "a3"]);
    expect(voices.get("a2")).toEqual({ ordinal: 2, said: "再收一点", reply: "这一版收短了。", running: false });
    expect(saidOf("（批量重新抽卡 2/3）照旧书")).toBe("照旧书");
  });

  it("只出了某一家后来那几版的那一轮折成一行；还提了别的改动的、在跑的、什么都没提的不折", () => {
    expect(foldedVersions(rounds[1])?.map((one) => one.id)).toEqual(["a2"]);
    expect(foldedVersions(rounds[0])).toBeNull();
    expect(foldedVersions(rounds[2])).toBeNull();
    expect(foldedVersions({ ...rounds[1], running: true } as Round)).toBeNull();
    expect(foldedVersions(round("问问", []))).toBeNull();
  });
});

describe("旧书里存着的理由", () => {
  it("「重新抽卡后自动拒绝」照现在的叫法说，别的理由原样", () => {
    expect(outcomeNoteShown("重新抽卡后自动拒绝")).toBe("继续抽卡后自动拒绝");
    expect(outcomeNoteShown("选了版本 2，自动拒绝")).toBe("选了版本 2，自动拒绝");
  });
});
