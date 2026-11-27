import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端采纳那几个模块的测试读的是同一个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule（同 lockTouches.golden.test.ts）。
import casesRaw from "../../contracts/adopt-cases.json?raw";
import movedRaw from "../../contracts/adopt-on-backend.json?raw";
import type { ChangeItemView } from "./api/writes";
import { applicationOf, assess, assessUndo, changeKinds, type ApplyReceipt, type ChangeApply, type TombstoneRead, type UndoApply } from "./changeList";
import { shiftBeatRangesAtEdits } from "./manuscript";
import { chapterPositionAfter, chapterSiblings, moveTimeNode, positionAfter, positionAfterByPosition } from "./model";
import { backendRecordOf } from "./test-fixtures/backendRecord";
import type { Work } from "./types";
import { undoWorkOf, workTextOf } from "./variants/VariantAWrite";

/**
 * 采纳搬到后端（设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1）——前端这一侧的对拍：判定（`assess`）、撤回判定（`assessUndo`）各拿
 * `contracts/adopt-cases.json` 逐条比。~~采纳记录（`applicationOf`）~~：这几类的记录改由后端拼（第三步删掉了前端那几支），`records` 那一段是冻住的
 * 真相，只有后端照它比；这里只核它在、每一类都有。期望值是生成脚本（`adoptCases.generate.test.ts`）拿前端的判定跑出来冻住的，
 * 后端那一份照它移植、照它对拍；这里红了就是前端这一侧的判定动过了——两边一起改、重生成合同，不改这份测试。
 *
 * 只比 `outcome` + `apply`（卡面上摆的字不进合同）。每条用例单独一个 it，一次改动踩中几条时看得出是哪几条。章节正文那一种的 `apply` 连 `edits` 一起比
 * （~~`withoutEdits` 摘掉再比~~：第 4 批正文两类搬到后端，后端照 `edits` 挪节拍范围，单子 order-adopt-b4）；写完以后的整组范围另在 `chapterWrites` 那一段比。
 */

type Expect<T> = { outcome: string; apply: T | null };
type Case = { name: string; work: Work; item: ChangeItemView; expect: Expect<ChangeApply> };
type RecordCase = { name: string; apply: ChangeApply; before: Work; after: Work; receipt: Record<string, unknown>; expect: unknown };
type UndoCase = { name: string; item: ChangeItemView; now: Work; tombstone: TombstoneRead | null; expect: Expect<UndoApply> };
type ChapterWrite = { name: string; work: Work; apply: Extract<ChangeApply, { to: "chapter" }>; expect: { beatId: string; range: { start: number; end: number } | null }[] };
type GroupOrder = { name: string; work: Work; apply: ChangeApply | UndoApply; expect: { group: string[]; vacated?: string[] } };
type Contract = { kinds: string[]; cases: Case[]; records: RecordCase[]; undo: UndoCase[]; chapterWrites: ChapterWrite[]; groupOrders: GroupOrder[] };

const contract = JSON.parse(casesRaw) as Contract;

/** 已经搬到后端的类：两边共读的那份名单（`contracts/adopt-on-backend.json`，后端登记表的键等于它）。 */
const MOVED = (JSON.parse(movedRaw) as { kinds: string[] }).kinds;

/** 采纳不了的那几种（`ChangeVerdict` 里不给「应用」、也不给「覆盖应用」的）。 */
const REFUSED = new Set(["missing", "ambiguous", "unrecognised"]);

describe("采纳对拍的覆盖（contracts/adopt-cases.json）", () => {
  it("kinds 就是前端这张表的 69 类", () => {
    expect(new Set(contract.kinds).size).toBe(contract.kinds.length);
    expect([...contract.kinds].sort()).toEqual(changeKinds().map((one) => one.kind).sort());
  });

  it("三段写的正好是已经搬过去的那几类", () => {
    expect(new Set(contract.cases.map((one) => one.item.kind))).toEqual(new Set(MOVED));
    expect(new Set(contract.undo.map((one) => one.item.kind))).toEqual(new Set(MOVED));
    // 正文两类（第 4 批）共用一种记录（`chapter`），所以记录的写法比类少一种。
    expect(new Set(contract.records.map((one) => one.apply.to)).size).toBe(MOVED.length - 1);
  });

  for (const kind of MOVED) {
    it(`${kind}：判定至少一条能采纳、一条采纳不了；撤回撤得回、撤不回各有`, () => {
      const outcomes = contract.cases.filter((one) => one.item.kind === kind).map((one) => one.expect.outcome);
      expect(outcomes).toContain("ready");
      expect(outcomes.some((one) => REFUSED.has(one))).toBe(true);
      const undone = contract.undo.filter((one) => one.item.kind === kind).map((one) => one.expect.outcome);
      expect(undone).toContain("revertible");
      expect(undone).toContain("modified");
    });
  }
});

describe("判定（contracts/adopt-cases.json 的 cases）", () => {
  for (const one of contract.cases) {
    it(one.name, () => {
      const verdict = assess(one.item, workTextOf(one.work, {}));
      expect({ outcome: verdict.outcome, apply: "apply" in verdict ? verdict.apply : null }).toEqual(one.expect);
    });
  }
});

/*
  ~~「采纳记录（records）」逐条比 `applicationOf`~~：名单里的类前端不再拼记录（`applicationOf` 那几支删了，采纳搬到后端第 1 批）。`records` 是 5fb5022 那一次
  拿前端当时那几支跑出来冻住的，后端照它逐字对拍。
*/

/*
  第 3 批整格改字二十类 + 第 4 批正文两类 + 第 5 批挪动十一类与设置两类：前端 `applicationOf` 全部删了（记录由后端拼）。
  测试里的抄本（`test-fixtures/backendRecord.ts`）得和后端那一份逐字一样，这里拿冻住的 `records` 逐条钉住；顺手钉产品那一侧对名单里全部 65 类一份都不拼。
*/
const BACKEND_RECORDED = new Set([
  "node", "card", "timePointEdit", "cardExistence", "planNodeFields", "chapterRename", "materialEdit", "cardFields",
  "cardFieldValues", "writingRuleEdit", "workTitle", "noteEdit", "noteFolderRename", "planNodeRefUpdate", "chapterOutline", "volumeOutline",
  "storyLineRename", "volumeRename", "beatFields", "cardCategoryRename", "chapter",
  "timePointMove", "planNodeMove", "noteMove", "noteFolderMove", "beatRange", "chapterMove", "beatMove",
  "storyLineMove", "volumeMove", "materialMove", "cardCategoryMove", "storyLineSettings", "cardCategorySettings",
]);

describe("第 3–5 批的记录：测试那一份抄本 = 冻住的那一份；产品那一侧对名单里全部类一份都不拼", () => {
  const frozen = contract.records.filter((one) => BACKEND_RECORDED.has(one.apply.to));
  it("34 种非新增非墓碑写法每一种都有冻住的记录", () => {
    expect(new Set(frozen.map((one) => one.apply.to))).toEqual(BACKEND_RECORDED);
  });
  for (const one of frozen) {
    it(one.name, () => {
      const receipt = { createdId: null, ...one.receipt } as ApplyReceipt;
      expect(backendRecordOf(one.apply, undoWorkOf(one.before), undoWorkOf(one.after), receipt)).toEqual(one.expect);
      expect(applicationOf(one.apply, undoWorkOf(one.before), undoWorkOf(one.after), receipt)).toBeNull();
    });
  }
  it("名单里所有非拆合写法，产品 applicationOf 一律回 null", () => {
    for (const one of contract.records) {
      const receipt = { createdId: null, ...one.receipt } as ApplyReceipt;
      expect(applicationOf(one.apply, undoWorkOf(one.before), undoWorkOf(one.after), receipt), one.name).toBeNull();
    }
  });
});

describe("撤回判定（contracts/adopt-cases.json 的 undo）", () => {
  for (const one of contract.undo) {
    it(one.name, () => {
      const verdict = assessUndo(one.item, undoWorkOf(one.now), one.tombstone);
      expect({ outcome: verdict.outcome, apply: verdict.outcome === "revertible" ? verdict.apply : null }).toEqual(one.expect);
    });
  }
});

describe("正文写完以后的节拍范围（contracts/adopt-cases.json 的 chapterWrites）", () => {
  // 期望值是生成脚本拿 `shiftBeatRangesAtEdits` 现算冻住的（同 `session.setDraftText(…, "located")` 那一下），后端 `adopt_text.ranges_after` 照它逐条比。
  it("正文两类都有用例", () => {
    expect(contract.chapterWrites.length).toBeGreaterThan(0);
  });
  for (const one of contract.chapterWrites) {
    it(one.name, () => {
      const holder = one.work.chapters.find((chapter) => chapter.id === one.apply.chapterId);
      expect(holder).toBeDefined();
      const beats = holder?.beats ?? [];
      const offsets = beats.map((beat) => ({ id: beat.id, start: beat.range?.start ?? 0, end: beat.range?.end ?? 0 }));
      const current = Object.fromEntries(beats.map((beat) => [beat.id, beat.range]));
      const { ranges } = shiftBeatRangesAtEdits(one.apply.text, one.apply.edits ?? [], offsets, current, null);
      expect(beats.map((beat) => ({ beatId: beat.id, range: ranges[beat.id] ?? null }))).toEqual(one.expect);
    });
  }
});

/*
  挪动那几类挪完以后整组的新先后（第 5 批，单子 order-adopt-b5；contracts/adopt-cases.json 的 groupOrders）：期望值是生成脚本拿前端拼整组那几个函数现算冻住的，后端
  `adopt_moves` 写事务里现拼的那一份照它逐条比（`test_adopt_b5_moves.py`）。`VariantAWrite` 里那几个（`chapterOrderFor` / `beatOrderFor` / `orderAfter`、`slotFor` + 会话
  `planTimeMove`）是组件里的闭包、不导出，这里照它们拿同几个 `model.ts` 函数一行一行拼（同生成脚本那一份）：哪个函数的算法动了，这里红。
*/
function orderAfterLike(rows: readonly { id: string; position: number }[], id: string, afterId: string | null): string[] {
  const rest = rows.filter((one) => one.id !== id);
  const slot = rest.length === rows.length ? null : positionAfterByPosition(rest, afterId);
  if (slot === null) throw new Error(`落不下：${id} 排在 ${afterId ?? "最前"} 后面`);
  const order = [...rest].sort((a, b) => a.position - b.position).map((one) => one.id);
  order.splice(slot, 0, id);
  return order;
}

function frontendGroupOrder(work: Work, apply: ChangeApply | UndoApply): { group: string[]; vacated?: string[] } {
  switch (apply.to) {
    case "chapterMove": {
      const rest = work.chapters.filter((one) => one.id !== apply.chapterId);
      const slot = rest.length === work.chapters.length ? null : chapterPositionAfter(rest, apply.volumeId, apply.afterId);
      if (slot === null) throw new Error("chapterOrderFor 落不下");
      const order = chapterSiblings(rest, apply.volumeId).map((one) => one.id);
      order.splice(slot, 0, apply.chapterId);
      return { group: order };
    }
    case "beatMove": {
      const beats = work.chapters.find((one) => one.id === apply.chapterId)?.beats ?? [];
      const rest = beats.filter((one) => one.id !== apply.beatId);
      const slot = rest.length === beats.length ? null : positionAfterByPosition(rest, apply.afterId);
      if (slot === null) throw new Error("beatOrderFor 落不下");
      const order = [...rest].sort((a, b) => a.position - b.position).map((one) => one.id);
      order.splice(slot, 0, apply.beatId);
      return { group: order };
    }
    case "volumeMove":
      return { group: orderAfterLike(work.volumes, apply.volumeId, apply.afterId) };
    case "storyLineMove":
      return { group: orderAfterLike(work.lines, apply.id, apply.afterId) };
    case "materialMove":
      return { group: orderAfterLike(work.materials, apply.materialId, apply.afterId) };
    case "cardCategoryMove": {
      const category = work.cardCategories.find((one) => one.id === apply.id);
      if (category === undefined) throw new Error("分类不在");
      return { group: orderAfterLike(work.cardCategories.filter((one) => one.kind === category.kind), apply.id, apply.afterId) };
    }
    case "timePointMove": {
      const slot = positionAfter(work.timeNodes, apply.parentId, apply.afterId);
      if (slot === null) throw new Error("slotFor 落不下");
      const node = work.timeNodes.find((one) => one.id === apply.id);
      if (node === undefined) throw new Error("时间点不在");
      const moved = moveTimeNode(work.timeNodes, apply.id, apply.parentId, slot);
      const order = (parentId: string | null) =>
        moved.filter((one) => one.parentId === parentId).sort((a, b) => a.position - b.position).map((one) => one.id);
      return node.parentId === apply.parentId ? { group: order(apply.parentId) } : { group: order(apply.parentId), vacated: order(node.parentId) };
    }
    default:
      throw new Error(`不是整组那几类：${apply.to}`);
  }
}

describe("挪动那几类整组的新先后（contracts/adopt-cases.json 的 groupOrders）", () => {
  it("七种整组写法都有用例", () => {
    expect(new Set(contract.groupOrders.map((one) => one.apply.to))).toEqual(
      new Set(["chapterMove", "beatMove", "volumeMove", "storyLineMove", "materialMove", "cardCategoryMove", "timePointMove"]),
    );
  });
  for (const one of contract.groupOrders) {
    it(one.name, () => {
      expect(frontendGroupOrder(one.work, one.apply)).toEqual(one.expect);
    });
  }
});
