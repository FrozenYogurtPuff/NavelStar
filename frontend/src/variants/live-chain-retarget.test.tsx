import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import type { PlanNodeNow, StoryLineNow, TimePointNow, WorkText } from "../changeList";
import { work } from "../fixture";
import { isUnlocatable, liveChainTargetOf, liveTargetOf, type LiveTarget } from "../liveTarget";
import { planChains } from "../planChain";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * live 队列里挂着链的那几条（C1 1.2 / fe-tp-chain），前面那条应用之后要换成新链（作者 10-11：「即使前面已经应用了，后面显示的时候还是
 * 不会接着已经显示的内容只显示新增的节点，大概率会从建线开始重新再显示一遍新增+现在已有的，导致重复两次」）。
 *
 * 从会话那两个口子进去（同 `live-stream.test.tsx`）：面板每次重读把整批报一遍（`noteProposalLocated` / `noteProposalSettled`），目标照面板
 * 那一份算（`planChains` → `liveChainTargetOf`）。三条都是库里读回来的（不是这一轮流过来的），作者点「进入 live mode」进的队——同作者那一次。
 * 前面那条应用之后，面板对着书里有了它的那一份作品重报：后面那几条的链短一截、自己的画法不变。判据问的是**队列里那一条此刻拿什么画**
 * （`liveTarget` 的 `chain`、`liveLayers`），不是面板报了什么。
 */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = (): Session => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function open() {
  current = null;
  render(
    <SessionProvider work={work} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  enterLiveThread();
}

function item(id: string, position: number, kind: string, target: Record<string, unknown>, payload: Record<string, unknown>): ChangeItemView {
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
    status: "pending",
  };
}

const adopted = (items: readonly ChangeItemView[], ...ids: string[]): ChangeItemView[] =>
  items.map((one) => (ids.includes(one.id) ? { ...one, status: "adopted" } : one));

/** 面板算给会话的那一份：有链走链（`liveChainTargetOf`），没有就照常（`liveTargetOf`）。同 `ChangeListPanel` 报落点那一段。 */
function located(items: readonly ChangeItemView[], book: WorkText, itemId: string): LiveTarget {
  const one = items.find((entry) => entry.id === itemId) as ChangeItemView;
  const chain = planChains(items, book).get(itemId);
  const target =
    chain?.of === "needs" ? liveChainTargetOf(one, chain, (id) => items.find((entry) => entry.id === id), book) : liveTargetOf(one, book);
  if (isUnlocatable(target)) throw new Error(`夹具坏了：${itemId} 定位不住（${target.unlocatable}）`);
  return target;
}

/** 面板重读一遍、整批报上来（`readAt` 是这一次读的序号）：待定的报落点，有结论的报结论。 */
function report(items: readonly ChangeItemView[], book: WorkText, readAt: number) {
  act(() => {
    items.forEach((one, rank) => {
      if (one.status === "pending") session().noteProposalLocated(one.id, located(items, book, one.id), null, rank, readAt);
      else session().noteProposalSettled(one.id, one.status, null, rank, readAt);
    });
  });
}

/** 光标挪到第 `index` 处（从 0 数），交回那一条此刻画的链上有哪几条。 */
function chainAt(index: number): readonly string[] {
  act(() => session().liveJump(index));
  const target = session().liveTarget;
  if (target === null) throw new Error(`第 ${index + 1} 处没在画`);
  return (target.chain ?? []).map((step) => step.itemId);
}

/** 屏幕上同时画着的那几层（连同各自的链）里，一共画了哪几条——链上的、层自己的都算。 */
function drawn(): string[] {
  return session().liveLayers.flatMap((layer) => [...(layer.target.chain ?? []).map((step) => step.itemId), layer.target.itemId]);
}

const book = () => workTextOf(session().planWork, session().drafts);

describe("故事线：新线 L、L 上的 A、排在 A 后面的 B", () => {
  const L = "01J9PENDINGLINE00000000000L";
  const A = "01J9PENDINGNODE0000000000AA";
  const B = "01J9PENDINGNODE0000000000BB";
  const items = [
    item("i-L", 0, "story_line.add", { after_id: "l2" }, { id: L, title: "第一卷感情线", color: "#d9822b" }),
    item("i-A", 1, "plan.node.add", { line_id: L, parent_id: null, after_id: null }, { id: A, title: "初遇", body: "" }),
    item("i-B", 2, "plan.node.add", { line_id: L, parent_id: null, after_id: A }, { id: B, title: "误会", body: "" }),
  ];
  /** L 落下之后的书：线那一张表里多了 L。 */
  const withLine = (base: WorkText): WorkText => {
    const line: StoryLineNow = { id: L, title: "第一卷感情线", color: "#d9822b", afterId: "l2", siblings: [], nodeCount: 0 };
    return { ...base, storyLine: (id) => (id === L ? line : base.storyLine(id)) };
  };
  /** 再落下 A：节点那一张表里多了 A。 */
  const withNode = (base: WorkText): WorkText => {
    const node: PlanNodeNow = { id: A, lineId: L, title: "初遇", body: "", parentId: null, afterId: null, textRefs: [], timePointId: null };
    return { ...base, planNode: (id) => (id === A ? node : base.planNode(id)) };
  };

  it("三条都待定：B 照旧带着整串（L、A）——不许回退", () => {
    open();
    report(items, book(), 1);
    act(() => session().liveEnter());
    expect(chainAt(2)).toEqual(["i-L", "i-A"]);
    expect(chainAt(1)).toEqual(["i-L"]);
  });

  it("✓ L 之后面板重报：队里 A 的链里不再有 L、B 的链只剩 A；✓ A 之后 B 不再挂链；画着的那几层里每一条只出现一次", () => {
    open();
    report(items, book(), 1);
    act(() => session().liveEnter());
    expect(chainAt(2)).toEqual(["i-L", "i-A"]);

    report(adopted(items, "i-L"), withLine(book()), 2);
    expect(chainAt(1)).toEqual([]);
    expect(chainAt(2)).toEqual(["i-A"]);
    expect(drawn().filter((id) => id === "i-L")).toEqual([]);

    report(adopted(items, "i-L", "i-A"), withNode(withLine(book())), 3);
    expect(chainAt(2)).toEqual([]);
    expect(drawn()).toEqual(["i-B"]);
  });
});

describe("时间点：T 排在 sf4 后面、t1 排在 T 后面、t2 排在 t1 后面", () => {
  const T = "01J9PENDINGTIME00000000000T";
  const T1 = "01J9PENDINGTIME0000000000T1";
  const T2 = "01J9PENDINGTIME0000000000T2";
  const point = (itemId: string, position: number, id: string, title: string, after: string) =>
    item(itemId, position, "time.point.add", { parent_id: null, after_id: after }, { id, title, description: `${title}那一天` });
  const items = [point("i-T", 0, T, "北上", "sf4"), point("i-t1", 1, T1, "渡河", T), point("i-t2", 2, T2, "入京", T1)];
  const withPoints = (base: WorkText, ...points: TimePointNow[]): WorkText => ({
    ...base,
    timePoint: (id) => points.find((one) => one.id === id) ?? base.timePoint(id),
  });
  const landedT: TimePointNow = { id: T, kind: "point", title: "北上", description: "北上那一天", parentId: null, afterId: "sf4" };
  const landedT1: TimePointNow = { id: T1, kind: "point", title: "渡河", description: "渡河那一天", parentId: null, afterId: T };

  it("✓ T 之后：t1 不再挂链、t2 的链只剩 t1；✓ t1 之后 t2 不再挂链；三条都待定时 t2 照旧带着 T、t1", () => {
    open();
    report(items, book(), 1);
    act(() => session().liveEnter());
    expect(chainAt(2)).toEqual(["i-T", "i-t1"]);

    report(adopted(items, "i-T"), withPoints(book(), landedT), 2);
    expect(chainAt(1)).toEqual([]);
    expect(chainAt(2)).toEqual(["i-t1"]);

    report(adopted(items, "i-T", "i-t1"), withPoints(book(), landedT, landedT1), 3);
    expect(chainAt(2)).toEqual([]);
    expect(drawn()).toEqual(["i-t2"]);
  });
});
