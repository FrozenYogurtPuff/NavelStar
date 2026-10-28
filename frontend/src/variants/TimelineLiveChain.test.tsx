import { act, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveChainTargetOf, liveTargetOf } from "../liveTarget";
import { planChains } from "../planChain";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * live 在时间轴上画一轮里排起来的那一串新时间点（单子 fe-tp-chain）：t1 排在待定的 T 后面，对着作者的作品定位不住，照链叠出来的那一份
 * 定得住，链上那几条一起画（`liveChainTargetOf` → `LiveTarget.chain` → `liveShadowOf`）。
 *
 * ~~只在真行后面问绿影~~：T 那一行绿影排在 sf4 后面画得出来，t1 排在 T（一行绿影）后面，按真行问永远问不到，链上第二个起不画。
 * 从真会话、真 `VariantA` 进去（同 `outline/OutlineLiveChain.test.tsx`）。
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
}

const T = "01J9PENDINGTIME00000000000T";
const T1 = "01J9PENDINGTIME0000000000T1";
const T2 = "01J9PENDINGTIME0000000000T2";
const U = "01J9PENDINGTIME00000000000U";

function point(itemId: string, position: number, id: string, title: string, after: string): ChangeItemView {
  return {
    id: itemId,
    versionRootId: itemId,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: "time.point.add",
    target: { parent_id: null, after_id: after },
    payload: { id, title, description: "" },
    rationale: "排第二卷开头那几天",
    base: {},
    variantGroup: `g-${itemId}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const ROUND: readonly ChangeItemView[] = [
  point("i-T", 0, T, "北上", "sf4"),
  point("i-t1", 1, T1, "渡河", T),
  point("i-t2", 2, T2, "入京", T1),
  point("i-U", 3, U, "折返", T),
];

/** 正看着某一条（live 走到它）：照面板报给会话的那一份算目标。 */
function look(itemId: string) {
  const book = workTextOf(session().planWork, session().drafts);
  const chain = planChains(ROUND, book).get(itemId);
  if (chain?.of !== "needs") throw new Error(`夹具坏了：${itemId} 没有链`);
  const one = ROUND.find((entry) => entry.id === itemId) as ChangeItemView;
  const target = liveChainTargetOf(one, chain, (id) => ROUND.find((entry) => entry.id === id), book);
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  // 对着作者的作品它自己定位不住——不走链就没有这一行绿影。
  expect(isUnlocatable(liveTargetOf(one, book))).toBe(true);
  act(() => session().toggleChangePreview(target));
  return target;
}

const ghosts = () => Array.from(document.querySelectorAll<HTMLElement>("[data-live-ghost]")).map((one) => one.dataset.liveGhost);
const ghostOf = (title: string) => document.querySelector<HTMLElement>(`[data-live-ghost="${title}"]`);

describe("时间轴 · live 画一轮里排起来的那一串新时间点", () => {
  it("正看着 t2：T、t1、t2 三行绿影依次接在 sf4 后面（U 不在 t2 的链上，不画）；正看着的是 t2，链上那两行画浅", () => {
    open();
    const target = look("i-t2");
    expect(target.place).toMatchObject({ page: "plan", planPane: "timeline" });
    expect(target.chain?.map((one) => one.itemId)).toEqual(["i-T", "i-t1"]);

    expect(ghosts()).toEqual(["北上", "渡河", "入京"]);
    expect(ghostOf("入京")?.className).not.toContain("/35");
    expect(ghostOf("北上")?.className).toContain("/35");
    expect(ghostOf("渡河")?.className).toContain("/35");
    // 三行绿影接在最上层最后一个真行（sf4「卷二 · 未名」）后面：整列行里 sf4 之后紧接着就是它们。
    const order = Array.from(document.querySelectorAll<HTMLElement>("[data-row-id], [data-live-ghost]")).map(
      (one) => one.dataset.rowId ?? `ghost:${one.dataset.liveGhost}`,
    );
    expect(order.slice(order.indexOf("sf4"))).toEqual(["sf4", "ghost:北上", "ghost:渡河", "ghost:入京"]);
  });

  it("正看着 U：T 一行浅的、U 一行正常的，U 紧接着 T", () => {
    open();
    look("i-U");
    expect(ghosts()).toEqual(["北上", "折返"]);
  });
});
