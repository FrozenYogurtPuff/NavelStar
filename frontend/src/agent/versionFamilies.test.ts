import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import type { Round } from "./rounds";
import { familyOf, foldedVersions, hostOf, isLaterVersion, latestHostIds, outcomeNoteShown, rootOf, saidOf, versionVoices } from "./versionFamilies";

/*
  继续抽卡几版并行（作者 10-28；单子 order-fe-reroll-version-deck；2026-11-29 改定画在最新一版所在轮）：哪几条是同一家（只认后端那两格）、
  哪一版当宿主（最新一版）、每一版各是哪一轮出的、哪一轮能折成一行（绝不折叠含当前最新宿主的轮）。卡组怎么画在 `derived-versions.test.tsx`。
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

describe("哪几条是同一家与宿主", () => {
  it("只认后端那两格：同一个根的按第几版排；宿主是最新一版；号是 1 的根就是它自己（根指着别的那种对不上的形状照它自己一家算）", () => {
    const items = [item("b3", "b1", 3), item("a1", "a1", 1), item("b1", "b1", 1), item("b2", "b1", 2), item("odd", "b1", 1)];
    const bFamily = familyOf(items, item("b2", "b1", 2));
    expect(bFamily.map((one) => one.id)).toEqual(["b1", "b2", "b3"]);
    expect(hostOf(bFamily)?.id).toBe("b3");
    expect(hostOf([])).toBeUndefined();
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

describe("各版所在轮信息与旧抽卡轮折叠（作者 2026-11-29 宿主在最新一版）", () => {
  const r1 = round("第一句", [item("a1", "a1", 1)], { answer: "  第 1 轮回复。 " });
  const r2 = round("（批量继续抽卡 1/2）再收一点", [item("a2", "a1", 2)], { answer: "  这一版收短了。 " });
  const r3Pure = round("再狠一点", [item("a3", "a1", 3)], { answer: "第 3 轮纯抽卡。" });
  const r3Mixed = round("顺手再改一处", [item("a3", "a1", 3), item("z1", "z1", 1)]);

  it("`versionVoices` 收集全家族各版（含版本 1）；「你说」去掉批量那一截；「AI 说」是那一轮的回复", () => {
    const voices = versionVoices([r1, r2, r3Mixed]);
    expect([...voices.keys()]).toEqual(["a1", "a2", "a3", "z1"]);
    expect(voices.get("a1")).toEqual({ ordinal: 1, said: "第一句", reply: "第 1 轮回复。", running: false });
    expect(voices.get("a2")).toEqual({ ordinal: 2, said: "再收一点", reply: "这一版收短了。", running: false });
    expect(saidOf("（批量重新抽卡 2/3）照旧书")).toBe("照旧书");
  });

  it("2 版场景（R1 v1 + R2 v2）：R2 含最新宿主 a2，绝不折叠", () => {
    const twoRounds = [r1, r2];
    const hosts = latestHostIds(twoRounds);
    expect([...hosts]).toEqual(["a2"]);
    expect(foldedVersions(r1, hosts)).toBeNull();
    expect(foldedVersions(r2, hosts)).toBeNull();
  });

  it("3 版场景（R1 v1 + R2 v2 + R3 v3）：R2 纯抽卡旧轮被 R3 接管后折成一行；R3 作为宿主不折；删掉 R3 后 R2 重新接管宿主不再折叠", () => {
    const threeRounds = [r1, r2, r3Pure];
    const hosts3 = latestHostIds(threeRounds);
    expect([...hosts3]).toEqual(["a3"]);
    expect(foldedVersions(r1, hosts3)).toBeNull();
    expect(foldedVersions(r2, hosts3)?.map((one) => one.id)).toEqual(["a2"]);
    expect(foldedVersions(r3Pure, hosts3)).toBeNull();
    expect(foldedVersions({ ...r2, running: true } as Round, hosts3)).toBeNull();
    expect(foldedVersions(round("问问", []), hosts3)).toBeNull();

    // 删掉第 3 轮：a2 重新接管最新宿主，第 2 轮自动恢复展开。
    const hostsAfterDelete = latestHostIds([r1, r2]);
    expect([...hostsAfterDelete]).toEqual(["a2"]);
    expect(foldedVersions(r2, hostsAfterDelete)).toBeNull();
  });

  it("混合轮与批量多家族：只要包含 v1 或仍由本轮托管的任一家族宿主，绝不折叠", () => {
    // 混合轮（a3 + z1），即便后面还有 a4 接管 a，R3 里有 z1 也不折。
    const r4 = round("再来一版", [item("a4", "a1", 4)]);
    const mixedHosts = latestHostIds([r1, r2, r3Mixed, r4]);
    expect(foldedVersions(r2, mixedHosts)?.map((one) => one.id)).toEqual(["a2"]);
    expect(foldedVersions(r3Mixed, mixedHosts)).toBeNull();

    // 批量抽卡轮（同时抽了 a2 和 b2），后来只有 a 抽了 a3，b2 仍在 R2 当宿主 → R2 绝不折。
    const r1Both = round("起手两处", [item("a1", "a1", 1), item("b1", "b1", 1)]);
    const r2Batch = round("（批量继续抽卡 1/2）两处都抽", [item("a2", "a1", 2), item("b2", "b1", 2)]);
    const r3OnlyA = round("只抽 a", [item("a3", "a1", 3)]);
    const batchHosts = latestHostIds([r1Both, r2Batch, r3OnlyA]);
    expect(batchHosts.has("a3")).toBe(true);
    expect(batchHosts.has("b2")).toBe(true);
    expect(foldedVersions(r2Batch, batchHosts)).toBeNull();
  });
});

describe("旧书里存着的理由", () => {
  it("「重新抽卡后自动拒绝」照现在的叫法说，别的理由原样", () => {
    expect(outcomeNoteShown("重新抽卡后自动拒绝")).toBe("继续抽卡后自动拒绝");
    expect(outcomeNoteShown("选了版本 2，自动拒绝")).toBe("选了版本 2，自动拒绝");
  });
});
