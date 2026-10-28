import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveChainTargetOf, liveTargetOf } from "../liveTarget";
import { planChains } from "../planChain";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { VariantA } from "../variants/VariantA";
import { workTextOf } from "../variants/VariantAWrite";

/**
 * live 在故事线大纲上画一轮里搭起来的那棵树（C1 1.2）：新节点挂在待定的新线 / 新节点上，对着作者的作品定位不住，照链叠出来的那一份
 * 定得住，链上那几条一起画（`liveChainTargetOf` → `LiveTarget.chain` → `liveShadowOf`）。
 *
 * 判据（派单）：A 底下 a1、a2 的绿影缩进照目标层级；L 那一块是新故事线的绿影。从真会话、真 `VariantA` 进去（同 `OutlineLive.test.tsx`）。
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

function open(book: Work = work) {
  current = null;
  render(
    <SessionProvider work={book} initialSurface="plan">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const L = "01J9PENDINGLINE00000000000L";
const A = "01J9PENDINGNODE0000000000AA";
const B = "01J9PENDINGNODE0000000000BB";
const A1 = "01J9PENDINGNODE00000000A1A1";
const A2 = "01J9PENDINGNODE00000000A2A2";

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

function round(lineAfter: string | null): ChangeItemView[] {
  const node = (itemId: string, position: number, id: string, title: string, parent: string | null, after: string | null) =>
    item(itemId, position, "plan.node.add", { line_id: L, parent_id: parent, after_id: after }, { id, title, body: "" });
  return [
    item("i-L", 0, "story_line.add", { after_id: lineAfter }, { id: L, title: "第一卷感情线", color: "#d9822b" }),
    node("i-A", 1, A, "初遇", null, null),
    node("i-B", 2, B, "误会", null, A),
    node("i-a1", 4, A1, "雨夜", A, null),
    node("i-a2", 5, A2, "借伞", A, A1),
  ];
}

/** 正看着某一条（live 走到它）：照面板报给会话的那一份算目标。 */
function look(items: readonly ChangeItemView[], itemId: string) {
  const book = workTextOf(session().planWork, session().drafts);
  const chain = planChains(items, book).get(itemId);
  if (chain?.of !== "needs") throw new Error(`夹具坏了：${itemId} 没有链`);
  const one = items.find((entry) => entry.id === itemId) as ChangeItemView;
  const target = liveChainTargetOf(one, chain, (id) => items.find((entry) => entry.id === id), book);
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  // 对着作者的作品它自己定位不住——不走链就没有这一行绿影。
  expect(isUnlocatable(liveTargetOf(one, book))).toBe(true);
  act(() => session().toggleChangePreview(target));
  return target;
}

const tree = () => screen.getByRole("tree", { name: "故事线大纲" });
const ghostOf = (title: string) => tree().querySelector<HTMLElement>(`[data-live-ghost="${title}"]`);
const depthOf = (title: string) => ghostOf(title)?.querySelector<HTMLElement>("[data-depth]")?.dataset.depth ?? null;
const newLine = () => tree().querySelector<HTMLElement>(`[data-ghost-line="${L}"]`);

describe("大纲 · live 画一轮里搭起来的那棵树", () => {
  it("正看着 a2：新线 L 那一块是绿影，A 在它顶层，a1、a2 在 A 底下第二层、a1 在前；落点不选中一条书里没有的线", () => {
    open();
    const target = look(round("l2"), "i-a2");
    expect(target.place).toMatchObject({ page: "plan", planPane: "tree", lineId: null });
    expect(target.chain?.map((one) => one.itemId)).toEqual(["i-L", "i-A", "i-a1"]);

    const section = newLine();
    expect(section).not.toBeNull();
    // 线的抬头那一行：线名 + 「提议新增」。
    expect(section!.querySelector<HTMLElement>('[data-live-ghost="第一卷感情线"]')?.textContent).toBe("第一卷感情线提议新增");
    // 那一块里从上到下：线的抬头、A、a1、a2。B 不在链上、也不是正看着的这一条，不画。
    expect(Array.from(section!.querySelectorAll<HTMLElement>("[data-live-ghost]")).map((one) => one.dataset.liveGhost)).toEqual([
      "第一卷感情线",
      "初遇",
      "雨夜",
      "借伞",
    ]);
    expect(depthOf("初遇")).toBe("0");
    expect(depthOf("雨夜")).toBe("1");
    expect(depthOf("借伞")).toBe("1");
    // a1、a2 在 A 底下那一组里（缩进照目标层级，作者 10-07），不是和 A 并排。
    expect(ghostOf("雨夜")?.closest("[data-ghost-group]")?.getAttribute("data-ghost-group")).toBe(A);
    expect(ghostOf("借伞")?.closest("[data-ghost-group]")?.getAttribute("data-ghost-group")).toBe(A);
    // 正看着的是 a2（正常那一层），链上那几条画浅。
    expect(ghostOf("借伞")?.querySelector("[data-live-current]")).not.toBeNull();
    expect(ghostOf("初遇")?.querySelector("[data-live-current]")).toBeNull();
    // L 那一块排在它「排在谁后面」的那条真线（北衙旧案）后面。
    const sections = Array.from(tree().querySelectorAll<HTMLElement>("section")).map((one) => one.getAttribute("aria-label"));
    expect(sections).toEqual(["主线", "北衙旧案", "第一卷感情线"]);
    // 线那一栏也有一颗绿影胶囊。
    expect(screen.getAllByText("第一卷感情线").length).toBeGreaterThan(1);
  });

  it("正看着 B：B 排在 A 后面，同在 L 的顶层（a1、a2 不在 B 的链上，不画）", () => {
    open();
    look(round("l2"), "i-B");
    const section = newLine();
    expect(Array.from(section!.querySelectorAll<HTMLElement>("[data-live-ghost]")).map((one) => one.dataset.liveGhost)).toEqual([
      "第一卷感情线",
      "初遇",
      "误会",
    ]);
    expect(depthOf("误会")).toBe("0");
  });

  /**
   * 节点详情（作者 10-15：「故事线的节点详情仍然不会显示这个新增节点的内容」）：正看着 a2 时详情画的是 a2，不是它的上级 A、也不是作者原来选的
   * 那一个。A 和 L 都还没应用：上级那一格写「初遇（还没应用）」（`pendingNames.ts` 的说法），线写 L 的名字。
   */
  it("正看着 a2：落点选中 a2，节点详情画 a2；上级写「初遇（还没应用）」、线写新线 L 的名字；大纲上 a2 那一行绿影标成选中", () => {
    open();
    look(round("l2"), "i-a2");
    expect(session().nodeId).toBe(A2);
    const details = screen.getByRole("complementary", { name: "节点详情" });
    expect(details.dataset.liveNodeAdd).toBe(A2);
    expect(Array.from(details.querySelectorAll('[data-live-node-title] [data-diff="added"]')).map((one) => one.textContent).join("")).toBe("借伞");
    expect(details.querySelector("[data-live-node-parent]")?.textContent).toBe("上级初遇（还没应用）");
    expect(details.querySelector("header")?.textContent).toBe("第一卷感情线·提议新增");
    expect(ghostOf("借伞")?.querySelector("[data-live-selected]")).not.toBeNull();
    // 链上那几条画浅，不标成选中。
    expect(ghostOf("初遇")?.querySelector("[data-live-selected]")).toBeNull();
  });

  it("A 已经应用了（书里有）、正看着 a1：上级写书里那个名字，不带「（还没应用）」", () => {
    open({
      ...work,
      lines: [...work.lines, { ...work.lines[0], id: L, title: "第一卷感情线", position: 2 }],
      nodes: [...work.nodes, { ...work.nodes[0], id: A, lineId: L, parentId: null, position: 0, title: "初遇", body: "", textRefs: [], timePointId: null }],
    });
    const items = round("l2").map((one) => (one.id === "i-L" || one.id === "i-A" ? { ...one, status: "adopted" as const } : one));
    const book = workTextOf(session().planWork, session().drafts);
    const one = items.find((entry) => entry.id === "i-a1") as ChangeItemView;
    const target = liveTargetOf(one, book);
    if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
    act(() => session().toggleChangePreview(target));
    const details = screen.getByRole("complementary", { name: "节点详情" });
    expect(details.dataset.liveNodeAdd).toBe(A1);
    expect(details.querySelector("[data-live-node-parent]")?.textContent).toBe("上级初遇");
    expect(details.querySelector("header")?.textContent).toBe("第一卷感情线·提议新增");
  });

  it("空书（一条线都没有）：不说「还没有故事线」，摆出新线那一块和挂在它上面的节点", () => {
    open({ ...work, lines: [], nodes: [] });
    look(round(null), "i-a2");
    expect(newLine()).not.toBeNull();
    expect(depthOf("雨夜")).toBe("1");
  });
});

describe("大纲 · live 新线带节点模板和作用描述（C2 B 步）", () => {
  /** 「情绪折线」照样铸的一份（名字、类型、选项文字和预设逐字一样，id 随便）。 */
  const DIR = {
    id: "01J9FIELD00000000000000DIR",
    name: "方向",
    type: "single" as const,
    options: [
      { id: "01J9OPTION0000000000000UP", label: "↗ 上行" },
      { id: "01J9OPTION000000000000DOWN", label: "↘ 下行" },
      { id: "01J9OPTION000000000000FLAT", label: "→ 平" },
    ],
  };
  const ROLE = {
    id: "01J9FIELD0000000000000ROLE",
    name: "作用",
    type: "single" as const,
    options: ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"].map((label, at) => ({
      id: `01J9OPTION00000000000ROLE${at.toString(16).toUpperCase()}`,
      label,
    })),
  };
  const fieldRound = (fields: unknown[], description: string): ChangeItemView[] => [
    item("i-L", 0, "story_line.add", { after_id: "l2" }, { id: L, title: "第一卷感情线", color: "#d9822b", description, fields }),
    item("i-A", 1, "plan.node.add", { line_id: L, parent_id: null, after_id: null }, {
      id: A,
      title: "初遇",
      body: "",
      values: { [DIR.id]: DIR.options[1].id, [ROLE.id]: ROLE.options[0].id },
    }),
    item("i-a1", 2, "plan.node.add", { line_id: L, parent_id: A, after_id: null }, { id: A1, title: "雨夜", body: "", values: { [DIR.id]: DIR.options[0].id } }),
  ];
  const tagsOf = (title: string) =>
    Array.from(ghostOf(title)?.querySelectorAll<HTMLElement>("[data-node-field-tag]") ?? []).map((one) => one.textContent);

  it("和预设逐字一样：新线那一块写预设名「情绪折线」和作用描述；挂在它上面的新节点按这份模板画字段小标签", () => {
    open();
    look(fieldRound([DIR, ROLE], "记每一章读者的情绪起落"), "i-a1");
    const section = newLine()!;
    expect(section.querySelector("[data-ghost-line-template]")?.textContent).toBe("情绪折线");
    expect(section.querySelector("[data-ghost-line-description]")?.textContent).toBe("记每一章读者的情绪起落");
    expect(tagsOf("初遇")).toEqual(["↘ 下行", "铺垫"]);
    expect(tagsOf("雨夜")).toEqual(["↗ 上行"]);
  });

  it("节点详情的字段那一块照新线那条提议里的模板摆：a1 填了的「方向」一枚绿的「↗ 上行」，没填的「作用」说「未填」", () => {
    open();
    look(fieldRound([DIR, ROLE], "记每一章读者的情绪起落"), "i-a1");
    const details = screen.getByRole("complementary", { name: "节点详情" });
    expect(details.dataset.liveNodeAdd).toBe(A1);
    const field = (id: string) => details.querySelector(`[data-node-field="${id}"]`);
    expect(Array.from(field(DIR.id)?.querySelectorAll('[data-node-field-tag][data-diff="added"]') ?? []).map((one) => one.textContent)).toEqual(["↗ 上行"]);
    expect(field(ROLE.id)?.textContent).toBe("作用未填");
  });

  it("和哪个预设都不一样：写「自定义模板」+ 字段名；没写作用描述就不摆那一行", () => {
    open();
    look(fieldRound([{ ...DIR, name: "走向" }, ROLE], ""), "i-a1");
    const section = newLine()!;
    expect(section.querySelector("[data-ghost-line-template]")?.textContent).toBe("自定义模板：走向、作用");
    expect(section.querySelector("[data-ghost-line-description]")).toBeNull();
    expect(tagsOf("雨夜")).toEqual(["↗ 上行"]);
  });
});
