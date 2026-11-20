import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";
import { railButton } from "./railTestKit";

/**
 * 侧栏收起后那一条竖条（作者 11-21，单子 order-sidebar-strip 第 4 步）：设定卡、参考资料交的那一份条目清单（`VariantA.tsx` 的 `WorldWorkbench`、
 * `WorldSettingRail.tsx` 的 `cardStripItems` / `categoryStripItems`）。这里问：
 * - 卡片那一段：竖条从上到下就是展开时那一列从上到下（同一份 `groupCardRows`），三种排法各对一遍；组和组之间一道线；概念绿点、关系琥珀点；名字头一个字（关系是
 *   前一端的）、悬停整句；中间开着的那一张亮；点一条同点那一行。搜索框里的字不照，「仅显示此刻」照着筛。
 * - 分类那一段：概念、关系两组分类，两组之间一道线；「未分类」不进（点不了）；点一个中间开它的编辑。
 * - 参考资料：一份一颗、悬停带「何时参考」，开着的那一份亮，点了换那一份。
 */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

function open(book: Work = work) {
  current = null;
  window.localStorage.clear();
  render(
    <SessionProvider work={book}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const strip = () => document.querySelector<HTMLElement>("[data-list-strip]")!;
const stripItems = () => [...document.querySelectorAll<HTMLButtonElement>("[data-strip-item]")];
/** 竖条从上到下：一颗写它的 key，细线写「—」。 */
const stripOrder = () => [...strip().querySelectorAll<HTMLElement>("[data-strip-item], [data-strip-break]")].map((one) => (one.hasAttribute("data-strip-break") ? "—" : one.dataset.stripItem));
const collapse = () => fireEvent.click(screen.getByRole("button", { name: "收起侧栏" }));
const expand = () => fireEvent.click(within(strip()).getByRole("button", { name: "展开侧栏" }));
const column = () => document.querySelector<HTMLElement>("[data-list-column]")!;

/**
 * 展开时那一列从上到下（同 `stripOrder` 的写法）：卡一行写「concept:<id>」/「relation:<id>」，组和组之间写「—」。按分类排时组是 `[data-card-group]`；按标题 /
 * 按登场时间时两组是「设定卡」「关系」（概念卡在前、关系卡在后，换种类那一下就是换组）。
 */
function expandedOrder(): string[] {
  const groups = [...column().querySelectorAll<HTMLElement>("[data-card-group]")];
  const rowsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>("[data-setting-row]")].map((row) => `${row.dataset.cardKind}:${row.dataset.settingRow}`);
  if (groups.length > 0) return groups.flatMap((group, at) => [...(at > 0 ? ["—"] : []), ...rowsOf(group)]);
  const rows = rowsOf(column());
  return rows.flatMap((key, at) => (at > 0 && key.split(":")[0] !== rows[at - 1].split(":")[0] ? ["—", key] : [key]));
}

function toSettings() {
  fireEvent.click(railButton("设定卡"));
  expect(document.querySelector('[data-tab-kind="setting"][aria-selected="true"]')).not.toBeNull();
}

describe("设定卡「卡片」那一段", () => {
  it("三种排法：竖条从上到下就是展开时那一列从上到下（组和组之间一道线）；概念绿点、关系琥珀点，悬停整句", () => {
    open();
    toSettings();
    for (const sort of ["按标题", "按分类", "按登场时间"] as const) {
      fireEvent.click(within(column()).getByRole("button", { name: sort }));
      const wanted = expandedOrder();
      expect(wanted.length, sort).toBeGreaterThan(4);
      collapse();
      expect(stripOrder(), sort).toEqual(wanted);
      expect(strip()).toHaveAttribute("aria-label", "侧栏：设定卡");
      expand();
    }
    collapse();
    const relation = work.relations[0];
    const chip = stripItems().find((one) => one.dataset.stripItem === `relation:${relation.id}`)!;
    expect(chip.querySelector<HTMLElement>("[data-strip-dot]")!.style.backgroundColor).toBe("var(--c-c59a62)");
    const aEnd = work.concepts.find((one) => one.id === relation.aId)!.title;
    expect(chip.textContent).toBe(Array.from(aEnd)[0]);
    expect(chip.getAttribute("title")).toContain(aEnd);
    const concept = work.concepts[0];
    const conceptChip = stripItems().find((one) => one.dataset.stripItem === `concept:${concept.id}`)!;
    expect(conceptChip.querySelector<HTMLElement>("[data-strip-dot]")!.style.backgroundColor).toBe("var(--c-7aa28f)");
    expect(conceptChip.textContent).toBe(Array.from(concept.title)[0]);
  });

  it("中间开着的那一张亮（同展开时那一列：还没点过哪一张时一颗都不亮）；点一张概念卡、一张关系卡同点那一行：中间换成它、竖条上它亮", () => {
    open();
    toSettings();
    collapse();
    const lit = () => stripItems().filter((one) => one.getAttribute("aria-current") === "true").map((one) => one.dataset.stripItem);
    expect(lit()).toEqual(session().conceptId === null ? [] : [`concept:${session().conceptId}`]);
    const concept = work.concepts[1];
    fireEvent.click(stripItems().find((one) => one.dataset.stripItem === `concept:${concept.id}`)!);
    expect(session().settingView).toBe("concept");
    expect(session().conceptId).toBe(concept.id);
    expect(lit()).toEqual([`concept:${concept.id}`]);
    const relation = work.relations[1] ?? work.relations[0];
    fireEvent.click(stripItems().find((one) => one.dataset.stripItem === `relation:${relation.id}`)!);
    expect(session().settingView).toBe("relation");
    expect(session().relationId).toBe(relation.id);
    expect(lit()).toEqual([`relation:${relation.id}`]);
  });

  it("搜索框里留着字收起，竖条照样全量；「仅显示此刻」照着筛", () => {
    open();
    toSettings();
    const all = expandedOrder().filter((key) => key !== "—").length;
    fireEvent.change(within(column()).getByRole("textbox", { name: "搜索设定与参考资料" }), { target: { value: "没有这一张" } });
    expect(column().querySelectorAll("[data-setting-row]")).toHaveLength(0);
    collapse();
    expect(stripItems()).toHaveLength(all);
    expand();
    fireEvent.change(within(column()).getByRole("textbox", { name: "搜索设定与参考资料" }), { target: { value: "" } });
    fireEvent.click(within(column()).getByRole("checkbox", { name: "仅显示此刻" }));
    const onStage = expandedOrder();
    collapse();
    expect(stripOrder()).toEqual(onStage);
    fireEvent.click(within(strip()).getByRole("button", { name: "展开侧栏" }));
    fireEvent.click(within(column()).getByRole("checkbox", { name: "仅显示此刻" }));
  });
});

describe("设定卡「分类」那一段", () => {
  it("概念、关系两组分类、两组之间一道线，「未分类」不进；中间开着的那个亮，点一个中间换成它", () => {
    // 样书只有概念分类：补一个关系分类，两组都有。
    const book: Work = { ...work, cardCategories: [...work.cardCategories, { id: "cat-feud", kind: "relation", name: "恩怨", template: "", position: 0, description: "", fields: [] }] };
    open(book);
    toSettings();
    fireEvent.click(within(column()).getByRole("tab", { name: "分类" }));
    const concept = book.cardCategories.filter((one) => one.kind === "concept").sort((a, b) => a.position - b.position);
    const relation = book.cardCategories.filter((one) => one.kind === "relation").sort((a, b) => a.position - b.position);
    expect(concept.length).toBeGreaterThan(0);
    expect(relation.length).toBeGreaterThan(0);
    collapse();
    expect(stripOrder()).toEqual([...concept.map((one) => one.id), "—", ...relation.map((one) => one.id)]);
    expect(stripItems()[0].getAttribute("title")).toBe(`${concept[0].name}（概念分类）`);
    expect(stripItems().filter((one) => one.getAttribute("aria-current") === "true").map((one) => one.dataset.stripItem)).toEqual([concept[0].id]);
    fireEvent.click(stripItems().find((one) => one.dataset.stripItem === relation[0].id)!);
    expect(session().cardCategoryId).toBe(relation[0].id);
    expect(session().settingView).toBe("category");
    expect(stripItems().find((one) => one.dataset.stripItem === relation[0].id)).toHaveAttribute("aria-current", "true");
  });
});

describe("参考资料", () => {
  it("一份一颗（琥珀点 + 名字头一个字、悬停带「何时参考」），开着的那一份亮；点了换那一份", () => {
    open();
    fireEvent.click(railButton("参考资料"));
    collapse();
    expect(strip()).toHaveAttribute("aria-label", "侧栏：参考资料");
    expect(stripOrder()).toEqual(work.materials.map((one) => one.id));
    const withWhen = work.materials.find((one) => one.useWhen.trim() !== "");
    if (withWhen !== undefined) {
      expect(stripItems().find((one) => one.dataset.stripItem === withWhen.id)!.getAttribute("title")).toBe(`${withWhen.title} · 何时参考：${withWhen.useWhen}`);
    }
    expect(stripItems()[0].textContent).toBe(Array.from(work.materials[0].title)[0]);
    expect(stripItems()[0]).toHaveAttribute("aria-current", "true");
    const second = work.materials[1];
    fireEvent.click(stripItems()[1]);
    expect(session().materialId).toBe(second.id);
    expect(stripItems()[1]).toHaveAttribute("aria-current", "true");
  });
});
