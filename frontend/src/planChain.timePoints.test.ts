import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { assess, failedProposals } from "./changeList";
import { work } from "./fixture";
import { planChains, type PlanChain } from "./planChain";
import { workTextOf } from "./variants/VariantAWrite";

/**
 * 一轮里排起来的一串新时间点（单子 fe-tp-chain：C1 1.2 那一套套到时间点上；CONTROL 10-10 更正定 A）：依赖只沿 `after_id`，拓扑序，
 * 拒绝只往下游传。
 *
 * 场景照更正那一节：T 排在书里最后一个顶层节点（sf4「卷二 · 未名」）后面；t1 排在 T 后、t2 排在 t1 后；U 也排在 T 后（和 t1 同落点、
 * 不同标题）。作品是样例书，走产品自己的 `workTextOf`。
 */

const book = workTextOf(work, {});

const T = "01J9PENDINGTIME00000000000T";
const T1 = "01J9PENDINGTIME0000000000T1";
const T2 = "01J9PENDINGTIME0000000000T2";
const U = "01J9PENDINGTIME00000000000U";

type Status = ChangeItemView["status"];

function point(
  itemId: string,
  position: number,
  id: string,
  title: string,
  target: Record<string, unknown>,
  status: Status = "pending",
): ChangeItemView {
  return {
    id: itemId,
    versionRootId: itemId,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: "time.point.add",
    target,
    payload: { id, title, description: `${title}那一天` },
    rationale: "排第二卷开头那几天",
    base: {},
    variantGroup: `g-${itemId}`,
    variantIndex: 1,
    editedByAuthor: false,
    status,
  };
}

/** 一轮四条（照 AI 提的次序）。`overrides` 换掉某几条的状态。 */
function round(overrides: Partial<Record<string, Status>> = {}): ChangeItemView[] {
  return [
    point("i-T", 0, T, "北上", { parent_id: null, after_id: "sf4" }, overrides["i-T"]),
    point("i-t1", 1, T1, "渡河", { parent_id: null, after_id: T }, overrides["i-t1"]),
    point("i-t2", 2, T2, "入京", { parent_id: null, after_id: T1 }, overrides["i-t2"]),
    point("i-U", 3, U, "折返", { parent_id: null, after_id: T }, overrides["i-U"]),
  ];
}

function needs(chain: PlanChain | undefined): readonly string[] | string {
  if (chain === undefined) return "（不在表里）";
  return chain.of === "needs" ? chain.itemIds : `blocked: ${chain.why}`;
}

describe("一轮里排一串新时间点：依赖沿 after_id 往上找全，按先后排", () => {
  it("t2 → [T, t1]；t1 → [T]；U → [T]；T 落点在书里、不在表里（t2 只直接指着 t1——往上找一层就漏掉 T）", () => {
    const chains = planChains(round(), book);
    expect(needs(chains.get("i-t2"))).toEqual(["i-T", "i-t1"]);
    expect(needs(chains.get("i-t1"))).toEqual(["i-T"]);
    expect(needs(chains.get("i-U"))).toEqual(["i-T"]);
    expect(chains.has("i-T")).toBe(false);
  });

  it("不顺带别的：在 t2 上要的那一串里没有 U（同排在 T 后面，但不在 t2 的 after_id 那条路上）", () => {
    expect(needs(planChains(round(), book).get("i-t2"))).not.toContain("i-U");
  });

  it("对着作者的作品它们自己判「找不到」（判定层一个字没改），叠出来的那一份上判得成「能照原样应用」", () => {
    const chains = planChains(round(), book);
    for (const one of round().slice(1)) {
      expect(assess(one, book).outcome).toBe("missing");
      const chain = chains.get(one.id);
      if (chain?.of !== "needs") throw new Error(`${one.id} 没有链`);
      expect(assess(one, chain.work).outcome).toBe("ready");
    }
    // T 落点全在书里：对着作者的作品就能应用，一颗普通的「应用」。
    expect(assess(round()[0], book).outcome).toBe("ready");
  });

  it("链上每一步落下之前的那一份：t2 那一串第二步（t1）落下之前 T 已经在", () => {
    const chain = planChains(round(), book).get("i-t2");
    if (chain?.of !== "needs") throw new Error("t2 没有链");
    expect(chain.steps.map((step) => step.itemId)).toEqual(["i-T", "i-t1"]);
    expect(chain.steps[0].work.timePoint(T)).toBeUndefined();
    expect(chain.steps[1].work.timePoint(T)?.title).toBe("北上");
  });

  it("卡上那句：t2 排在待定的「渡河」后面，t1、U 排在待定的「北上」后面", () => {
    const chains = planChains(round(), book);
    const hint = (id: string) => {
      const chain = chains.get(id);
      return chain?.of === "needs" ? chain.hint : null;
    };
    expect(hint("i-t2")).toBe("排在待定的「渡河」后面");
    expect(hint("i-t1")).toBe("排在待定的「北上」后面");
    expect(hint("i-U")).toBe("排在待定的「北上」后面");
  });

  it("这几条都不是「失败」：它们在等链上那几条", () => {
    expect([...failedProposals(round(), book)]).toEqual([]);
  });

  it("parent_id 指到待定的新时间点（旧清单里的形状，后端已不放行）：不进链，照旧判「找不到」", () => {
    const under = point("i-x", 4, "01J9PENDINGTIME0000000000XX", "坏的", { parent_id: T, after_id: null });
    expect(planChains([...round(), under], book).has("i-x")).toBe(false);
    expect(assess(under, book).outcome).toBe("missing");
  });

  it("排在书里的时间点后面的新时间点不进表（落点全在书里，照旧一条一条应用）", () => {
    const plain = point("i-p", 0, "01J9PLAINTIME0000000000000", "入司次日", { parent_id: "sf2", after_id: "t1" });
    expect(planChains([plain], book).size).toBe(0);
  });
});

describe("拒绝只往下游传（作者 10-10「共进退」）", () => {
  it("拒绝 T：t1、U 各一句「排在已拒绝的「北上」后面」，t2 照 1.2 的说法（排在「渡河」后面，「渡河」排在已拒绝的……）", () => {
    const chains = planChains(round({ "i-T": "rejected" }), book);
    expect(needs(chains.get("i-t1"))).toBe("blocked: 排在已拒绝的「北上」后面");
    expect(needs(chains.get("i-U"))).toBe("blocked: 排在已拒绝的「北上」后面");
    expect(needs(chains.get("i-t2"))).toBe("blocked: 排在「渡河」后面，「渡河」排在已拒绝的「北上」后面");
  });

  it("拒绝 t2：T、t1 照常（T 照旧一颗普通的「应用」，t1 照旧连 T 一起落）——不往上游传", () => {
    const chains = planChains(round({ "i-t2": "rejected" }), book);
    expect(chains.has("i-T")).toBe(false);
    expect(assess(round()[0], book).outcome).toBe("ready");
    expect(needs(chains.get("i-t1"))).toEqual(["i-T"]);
    expect(needs(chains.get("i-U"))).toEqual(["i-T"]);
  });

  it("被替代、过期：照卡上那一格说", () => {
    expect(needs(planChains(round({ "i-T": "superseded" }), book).get("i-t1"))).toBe("blocked: 排在已被替代的「北上」后面");
    expect(needs(planChains(round({ "i-T": "stale" }), book).get("i-t1"))).toBe("blocked: 排在已过期的「北上」后面");
  });

  it("失效的那几条不算「失败」：采纳不了的理由在卡上那一句里", () => {
    expect([...failedProposals(round({ "i-T": "rejected" }), book)]).toEqual([]);
  });
});
