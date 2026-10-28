import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { assess, failedProposals } from "./changeList";
import { work } from "./fixture";
import { planChains, type PlanChain } from "./planChain";
import { workTextOf } from "./variants/VariantAWrite";

/**
 * 一轮里搭起来的多层计划节点（C1 1.2，共用接口 `spec-c1b-pending-plan.md`）：依赖判定、拓扑序、放弃上级之后失效。
 *
 * 场景照 spec 判据那一个：一轮里提「新故事线 L + L 上依次排列的顶层节点 A、B、C + A 底下的 a1、a2」。作品是样例书（`l1`、`l2` 两条线），
 * 走产品自己的 `workTextOf`，不另造一份查表。
 *
 * 三把刀（派单判据）：依赖只找一层、拓扑序反了、放弃上级后依赖它的照样给应用——各红在下面的断言上。
 */

const book = workTextOf(work, {});

const L = "01J9PENDINGLINE00000000000L";
const A = "01J9PENDINGNODE0000000000AA";
const B = "01J9PENDINGNODE0000000000BB";
const C = "01J9PENDINGNODE0000000000CC";
const A1 = "01J9PENDINGNODE00000000A1A1";
const A2 = "01J9PENDINGNODE00000000A2A2";

type Status = ChangeItemView["status"];

function item(
  id: string,
  position: number,
  kind: "story_line.add" | "plan.node.add",
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  status: Status = "pending",
): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
    kind,
    target,
    payload,
    rationale: "搭第一卷",
    base: {},
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status,
  };
}

/** 条目 id 和它铸的那个 id 分开写：卡、清单认的是条目 id，三格里写的是铸好的那个。 */
const line = (status: Status = "pending") =>
  item("i-L", 0, "story_line.add", { after_id: "l2" }, { id: L, title: "第一卷感情线", color: "#d9822b" }, status);
const node = (
  itemId: string,
  position: number,
  id: string,
  title: string,
  parent: string | null,
  after: string | null,
  status: Status = "pending",
) => item(itemId, position, "plan.node.add", { line_id: L, parent_id: parent, after_id: after }, { id, title, body: "" }, status);

/** 一轮七条（照 AI 提的次序）。`overrides` 换掉某几条的状态。 */
function round(overrides: Partial<Record<string, Status>> = {}): ChangeItemView[] {
  return [
    line(overrides["i-L"]),
    node("i-A", 1, A, "初遇", null, null, overrides["i-A"]),
    node("i-B", 2, B, "误会", null, A, overrides["i-B"]),
    node("i-C", 3, C, "和解", null, B, overrides["i-C"]),
    node("i-a1", 4, A1, "雨夜", A, null, overrides["i-a1"]),
    node("i-a2", 5, A2, "借伞", A, A1, overrides["i-a2"]),
  ];
}

function needs(chain: PlanChain | undefined): readonly string[] | string {
  if (chain === undefined) return "（不在表里）";
  return chain.of === "needs" ? chain.itemIds : `blocked: ${chain.why}`;
}

describe("一轮里搭多层：依赖沿 line_id / parent_id / after_id 往上找全，按拓扑序排", () => {
  it("a2 → [L, A, a1]；A → [L]；C → [L, A, B]（C 只直接指着 B，A 是 B 的前一个兄弟——往上找一层就漏掉）", () => {
    const chains = planChains(round(), book);
    expect(needs(chains.get("i-a2"))).toEqual(["i-L", "i-A", "i-a1"]);
    expect(needs(chains.get("i-A"))).toEqual(["i-L"]);
    expect(needs(chains.get("i-a1"))).toEqual(["i-L", "i-A"]);
    expect(needs(chains.get("i-B"))).toEqual(["i-L", "i-A"]);
    expect(needs(chains.get("i-C"))).toEqual(["i-L", "i-A", "i-B"]);
    // 新故事线自己不依赖谁，不在表里：卡上照旧是一颗「应用」。
    expect(chains.has("i-L")).toBe(false);
  });

  it("不顺带别的：在 a2 上要的那一串里没有 B、C（落点同一条线，但不在 a2 的三格上）", () => {
    const chain = planChains(round(), book).get("i-a2");
    expect(chain?.of).toBe("needs");
    expect(needs(chain)).not.toContain("i-B");
    expect(needs(chain)).not.toContain("i-C");
  });

  it("对着作者的作品它们自己都判「找不到」（判定层一个字没改），叠出来的那一份上判得成「能照原样应用」", () => {
    const chains = planChains(round(), book);
    for (const one of round().slice(1)) {
      expect(assess(one, book).outcome).toBe("missing");
      const chain = chains.get(one.id);
      if (chain?.of !== "needs") throw new Error(`${one.id} 没有链`);
      const shown = assess(one, chain.work);
      expect(shown.outcome).toBe("ready");
      // 所属脉络照新线的名字说，不是一串 id。
      if (shown.outcome === "ready" && shown.detail.of === "structural") {
        expect(JSON.stringify(shown.detail.after)).toContain("第一卷感情线");
      }
    }
  });

  it("卡上那句：挑最近的一格说——a2 排在 a1 后面，a1 挂在 A 底下，A 在新线 L 上", () => {
    const chains = planChains(round(), book);
    const hint = (id: string) => {
      const chain = chains.get(id);
      return chain?.of === "needs" ? chain.hint : null;
    };
    expect(hint("i-a2")).toBe("排在待定的「雨夜」后面");
    expect(hint("i-a1")).toBe("挂在待定的「初遇」底下");
    expect(hint("i-A")).toBe("所在的新故事线「第一卷感情线」还没采纳");
  });

  it("这几条都不是「失败」：它们在等链上那几条", () => {
    expect([...failedProposals(round(), book)]).toEqual([]);
  });

  it("挂到书里已有的线和节点上的新节点不进表（落点全在书里，照旧一条一条应用）", () => {
    const plain = item("i-x", 0, "plan.node.add", { line_id: "l1", parent_id: null, after_id: null }, { id: "01J9X", title: "旧线新节点", body: "" });
    expect(planChains([plain], book).size).toBe(0);
  });

  it("链上一步落不下去（a1 的前一个兄弟写成了别的线上的 B）：不给这条链，照旧判失败", () => {
    const items = round();
    items[4] = item("i-a1", 4, "plan.node.add", { line_id: L, parent_id: A, after_id: B }, { id: A1, title: "雨夜", body: "" });
    const chains = planChains(items, book);
    expect(chains.has("i-a1")).toBe(false);
    expect(chains.has("i-a2")).toBe(false);
    expect(failedProposals(items, book).has("i-a1")).toBe(true);
  });
});

describe("放弃上级之后：依赖它的失效、不改挂，链上再往下的同理（口径第 5 条）", () => {
  it("放弃 B → C 采纳不了，说「排在已拒绝的「误会」后面」；A、a1、a2 不受影响", () => {
    const chains = planChains(round({ "i-B": "rejected" }), book);
    expect(needs(chains.get("i-C"))).toBe("blocked: 排在已拒绝的「误会」后面");
    expect(needs(chains.get("i-a2"))).toEqual(["i-L", "i-A", "i-a1"]);
    expect(needs(chains.get("i-A"))).toEqual(["i-L"]);
  });

  it("再往下：挂在 C 底下的 c1 跟着失效，说清是哪一层断的", () => {
    const items = [...round({ "i-B": "rejected" }), node("i-c1", 6, "01J9PENDINGNODE00000000C1C1", "回信", C, null)];
    expect(needs(planChains(items, book).get("i-c1"))).toBe("blocked: 挂在「和解」底下，「和解」排在已拒绝的「误会」后面");
  });

  it("放弃 A → B、C（排在 A 后面）、a1、a2（挂在 A 底下）都失效、各自一句；a2 报最根上那一格（上级 A），不是前一个兄弟；L 照常", () => {
    const chains = planChains(round({ "i-A": "rejected" }), book);
    expect(needs(chains.get("i-a1"))).toBe("blocked: 挂在已拒绝的「初遇」底下");
    expect(needs(chains.get("i-a2"))).toBe("blocked: 挂在已拒绝的「初遇」底下");
    expect(needs(chains.get("i-B"))).toBe("blocked: 排在已拒绝的「初遇」后面");
    expect(needs(chains.get("i-C"))).toBe("blocked: 排在「误会」后面，「误会」排在已拒绝的「初遇」后面");
    // 新线 L 不依赖 A：不在表里，照常一颗「应用」，也不是失败。
    expect(chains.has("i-L")).toBe(false);
    expect(failedProposals(round({ "i-A": "rejected" }), book).has("i-L")).toBe(false);
  });

  it("只往下游传、不往上游传（作者 10-10「共进退」）：放弃 a2 → a1、A 照常待定、照常连同上游一起采纳，L 照常", () => {
    const items = round({ "i-a2": "rejected" });
    const chains = planChains(items, book);
    expect(needs(chains.get("i-a1"))).toEqual(["i-L", "i-A"]);
    expect(needs(chains.get("i-A"))).toEqual(["i-L"]);
    expect(needs(chains.get("i-B"))).toEqual(["i-L", "i-A"]);
    expect(needs(chains.get("i-C"))).toEqual(["i-L", "i-A", "i-B"]);
    expect(chains.has("i-L")).toBe(false);
    expect([...failedProposals(items, book)]).toEqual([]);
    // 放弃 C 也一样：A、B 照常。
    const withoutC = planChains(round({ "i-C": "rejected" }), book);
    expect(needs(withoutC.get("i-B"))).toEqual(["i-L", "i-A"]);
    expect(needs(withoutC.get("i-a2"))).toEqual(["i-L", "i-A", "i-a1"]);
  });

  it("放弃新线 L → 线上每一个都说「所在的新故事线「第一卷感情线」已拒绝」", () => {
    const chains = planChains(round({ "i-L": "rejected" }), book);
    for (const id of ["i-A", "i-B", "i-C", "i-a1", "i-a2"]) {
      expect(needs(chains.get(id))).toBe("blocked: 所在的新故事线「第一卷感情线」已拒绝");
    }
  });

  it("被同组另一条替代（superseded）也算：说「已被替代」", () => {
    expect(needs(planChains(round({ "i-B": "superseded" }), book).get("i-C"))).toBe("blocked: 排在已被替代的「误会」后面");
  });

  it("撤回是放回待定（CONTROL 10-10 更正）：L 采纳后又撤回、书里没了这条线 → L 又是待定的，A 照常依赖它、连 L 一起落", () => {
    // 后端 `revert_status`：撤回把那一条放回 `pending`。~~撤回 → 判成落点没了~~。
    const chains = planChains(round(), book);
    expect(needs(chains.get("i-A"))).toEqual(["i-L"]);
    expect(needs(chains.get("i-a2"))).toEqual(["i-L", "i-A", "i-a1"]);
    expect(failedProposals(round(), book).size).toBe(0);
  });

  it("09-23 之前写下的旧 reverted 行（后端当终态、不重开）：挂在它上面的说「所在的故事线「第一卷感情线」已撤回」", () => {
    const chains = planChains(round({ "i-L": "reverted" }), book);
    for (const id of ["i-A", "i-B", "i-C", "i-a1", "i-a2"]) {
      expect(needs(chains.get(id))).toBe("blocked: 所在的故事线「第一卷感情线」已撤回");
    }
  });

  it("新线 L 记着已采纳、书里却没有了（采纳后被删）→ 说「不在了」；上级 A 同理说「挂在「初遇」底下，「初遇」不在了」", () => {
    expect(needs(planChains(round({ "i-L": "adopted" }), book).get("i-A"))).toBe("blocked: 所在的故事线「第一卷感情线」不在了");
    // L 还在书里（真采纳了）：A 的线就是书里那一条，不进表、照常一条一条应用。
    const landed = { ...book, storyLine: (id: string) => (id === L ? { id: L, title: "第一卷感情线", color: "#d9822b", afterId: "l2", siblings: [], nodeCount: 0 } : book.storyLine(id)) };
    expect(planChains(round({ "i-L": "adopted" }), landed).has("i-A")).toBe(false);
    expect(needs(planChains(round({ "i-L": "adopted" }), landed).get("i-a1"))).toEqual(["i-A"]);
    expect(needs(planChains(round({ "i-L": "adopted", "i-A": "adopted" }), landed).get("i-a1"))).toBe(
      "blocked: 挂在「初遇」底下，「初遇」不在了",
    );
  });

  it("过期了（stale）也算：「排在已过期的「误会」后面」", () => {
    expect(needs(planChains(round({ "i-B": "stale" }), book).get("i-C"))).toBe("blocked: 排在已过期的「误会」后面");
  });

  it("失效的那几条不判「失败」：状态不自动改，作者还要拿主意（放弃它）", () => {
    expect(failedProposals(round({ "i-B": "rejected" }), book).has("i-C")).toBe(false);
  });
});
