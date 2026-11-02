import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端采纳那几个模块的测试读的是同一个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule（同 lockTouches.golden.test.ts）。
import casesRaw from "../../contracts/adopt-cases.json?raw";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf,
  assess,
  assessUndo,
  changeKinds,
  type Application,
  type ApplyReceipt,
  type ChangeApply,
  type TombstoneRead,
  type UndoApply,
} from "./changeList";
import type { Work } from "./types";
import { undoWorkOf, workTextOf } from "./variants/VariantAWrite";

/**
 * 采纳搬到后端（设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1）——前端这一侧的对拍：判定（`assess`）、采纳记录（`applicationOf`）、
 * 撤回判定（`assessUndo`）各拿 `contracts/adopt-cases.json` 逐条比。期望值是生成脚本（`adoptCases.generate.test.ts`）拿前端的判定跑出来冻住的，
 * 后端那一份照它移植、照它对拍；这里红了就是前端这一侧的判定动过了——两边一起改、重生成合同，不改这份测试。
 *
 * 只比 `outcome` + `apply`（卡面上摆的字不进合同）。每条用例单独一个 it，一次改动踩中几条时看得出是哪几条。
 */

type Expect<T> = { outcome: string; apply: T | null };
type Case = { name: string; work: Work; item: ChangeItemView; expect: Expect<ChangeApply> };
type RecordCase = { name: string; apply: ChangeApply; before: Work; after: Work; receipt: ApplyReceipt; expect: Application | null };
type UndoCase = { name: string; item: ChangeItemView; now: Work; tombstone: TombstoneRead | null; expect: Expect<UndoApply> };
type Contract = { kinds: string[]; cases: Case[]; records: RecordCase[]; undo: UndoCase[] };

const contract = JSON.parse(casesRaw) as Contract;

/** 已经搬到后端的类（第 1 批：七类带墓碑的删除）。后端那份名单（`contracts/adopt-on-backend.json`）接进来以后改成读它。 */
const MOVED = [
  "chapter.remove",
  "beat.remove",
  "plan.node.remove",
  "card.remove",
  "relation.remove",
  "time.point.remove",
  "plan.node.ref.remove",
];

/** 采纳不了的那几种（`ChangeVerdict` 里不给「应用」、也不给「仍然应用」的）。 */
const REFUSED = new Set(["missing", "ambiguous", "unrecognised"]);

describe("采纳对拍的覆盖（contracts/adopt-cases.json）", () => {
  it("kinds 就是前端这张表的 69 类", () => {
    expect(new Set(contract.kinds).size).toBe(contract.kinds.length);
    expect([...contract.kinds].sort()).toEqual(changeKinds().map((one) => one.kind).sort());
  });

  it("三段写的正好是已经搬过去的那几类", () => {
    expect(new Set(contract.cases.map((one) => one.item.kind))).toEqual(new Set(MOVED));
    expect(new Set(contract.undo.map((one) => one.item.kind))).toEqual(new Set(MOVED));
    expect(new Set(contract.records.map((one) => one.apply.to)).size).toBe(MOVED.length);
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

describe("采纳记录（contracts/adopt-cases.json 的 records）", () => {
  for (const one of contract.records) {
    it(one.name, () => {
      expect(applicationOf(one.apply, undoWorkOf(one.before), undoWorkOf(one.after), one.receipt)).toEqual(one.expect);
    });
  }
});

describe("撤回判定（contracts/adopt-cases.json 的 undo）", () => {
  for (const one of contract.undo) {
    it(one.name, () => {
      const verdict = assessUndo(one.item, undoWorkOf(one.now), one.tombstone);
      expect({ outcome: verdict.outcome, apply: verdict.outcome === "revertible" ? verdict.apply : null }).toEqual(one.expect);
    });
  }
});
