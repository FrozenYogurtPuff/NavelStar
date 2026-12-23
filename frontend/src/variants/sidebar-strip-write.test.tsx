import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { probeStripRows } from "../tabs/ListStrip";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 侧栏收起后那一条竖条（作者 11-21，单子 order-sidebar-strip 第 2 步）：正文页章树、大纲页卷与章交的那一份条目清单（`VariantAWrite.tsx` 的 `StructureTree`、
 * `VolumesWorkbench.tsx`）。竖条本身在 `tabs/ListStrip.test.tsx`，真浏览器（310 章滚进眼前）在 e2e `sidebar-strip.spec.ts`。这里问：
 * - 正文：一章一颗「正文图标 + 章号」、悬停「第3章 青绫纸」、当前那一章高亮、卷和卷之间一道线；点一章同点章树那一行（开到那一章）；点当前那一章不做事（节拍不收）。
 * - 大纲：一章一颗「大纲图标 + 章号」；「有章纲 / 没章纲」照着筛，「筛选章节」那一格的字不照；总览里一颗都不亮。
 * - 310 章：打一个字竖条一行都不重画；书换了一份、结构没变（改章纲）一行都不重画；换一章只画换了的那两行。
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
  return render(
    <SessionProvider work={book} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const strip = () => document.querySelector<HTMLElement>("[data-list-strip]")!;
const stripItems = () => [...document.querySelectorAll<HTMLButtonElement>("[data-strip-item]")];
/** 竖条从上到下：一颗写它下面那个字，细线写「—」。 */
const stripOrder = () => [...strip().querySelectorAll("[data-strip-item], [data-strip-break]")].map((one) => (one.hasAttribute("data-strip-break") ? "—" : one.textContent));
const collapse = () => fireEvent.click(screen.getByRole("button", { name: "收起侧栏" }));
const expand = () => fireEvent.click(within(strip()).getByRole("button", { name: "展开侧栏" }));
const heading = () => screen.getByRole("heading", { level: 1 });

afterEach(() => probeStripRows(null));

describe("正文页：章树交给竖条的那一份", () => {
  it("一章一颗「图标 + 章号」、悬停 / 读屏是「第N章 章名」、当前那一章高亮、卷和卷之间一道线；节拍不进", () => {
    open();
    collapse();
    // 样书：卷一 c1–c6、卷二 c7–c8。
    expect(stripOrder()).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
    expect(stripItems().map((one) => one.getAttribute("title"))).toEqual([
      "第1章 入司",
      "第2章 名册",
      "第3章 青绫纸",
      "第4章 南市",
      "第5章 火班",
      "第6章 对质",
      "第7章 旧档重启",
      "第8章 认纸",
    ]);
    expect(within(strip()).getByRole("button", { name: "第1章 入司" })).toHaveAttribute("aria-current", "true");
    expect(stripItems().filter((one) => one.getAttribute("aria-current") === "true")).toHaveLength(1);
    expect(strip()).toHaveAttribute("aria-label", "侧栏：作品结构");
  });

  it("点一章同点章树那一行：开到那一章、竖条上它亮；点当前那一章不做事——展开侧栏，那一章的节拍照旧开着（~~收 / 开节拍~~：竖条里看不见节拍）", () => {
    open();
    expect(screen.getAllByText("夜试").length).toBeGreaterThan(0);
    collapse();
    fireEvent.click(within(strip()).getByRole("button", { name: "第3章 青绫纸" }));
    expect(heading()).toHaveTextContent("青绫纸");
    expect(within(strip()).getByRole("button", { name: "第3章 青绫纸" })).toHaveAttribute("aria-current", "true");
    // 点一下当前那一章（只点一下：点两下的话「收 / 开」那一刀收了又开、看不出来，刀 2 打过）。
    fireEvent.click(within(strip()).getByRole("button", { name: "第3章 青绫纸" }));
    expect(heading()).toHaveTextContent("青绫纸");
    act(() => expand());
    // 第 3 章的节拍（雨停 / 未拆的信 / 南市火光）照旧摊在章树里：点当前那一章没有去收它。
    const tree = screen.getAllByRole("complementary")[0];
    expect(within(tree).getByText("未拆的信")).toBeInTheDocument();
  });
});

describe("竖条跟列表栏跟的那一组", () => {
  it("两组互换（协作到左、正文到右）：竖条画的是右组那一页的章；点一章，右组那一页切过去", () => {
    open();
    fireEvent.click(document.querySelector<HTMLElement>("[data-tab-swap]")!);
    expect(document.querySelector('[data-tab-group="left"] [data-tab-kind="collab"]')).not.toBeNull();
    expect(document.querySelector('[data-tab-group="right"] [data-tab-kind="write"]')).not.toBeNull();
    collapse();
    expect(stripOrder()).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
    fireEvent.click(within(strip()).getByRole("button", { name: "第4章 南市" }));
    expect(document.querySelector('[data-tab-group="right"] [role="tab"][aria-selected="true"]')).toHaveAttribute("aria-label", "4 南市");
  });
});

describe("大纲页：卷与章交给竖条的那一份", () => {
  function toOutline() {
    fireEvent.click(screen.getByRole("button", { name: "大纲" }));
    expect(document.querySelector('[data-tab-kind="volumes"][aria-selected="true"]')).not.toBeNull();
  }

  it("一章一颗「大纲图标 + 章号」、卷和卷之间一道线；总览里一颗都不亮；「有章纲」照着筛，「筛选章节」里的字不照", () => {
    open();
    toOutline();
    const rail = screen.getByRole("complementary", { name: "卷与章" });
    // 留一串筛不到任何章的字：展开时那一栏筛空，竖条照样全量。
    fireEvent.change(within(rail).getByRole("textbox", { name: "筛选章节" }), { target: { value: "没有这一章" } });
    collapse();
    expect(strip()).toHaveAttribute("aria-label", "侧栏：卷与章");
    expect(stripOrder()).toEqual(["1", "2", "3", "4", "5", "6", "—", "7", "8"]);
    expect(stripItems().filter((one) => one.getAttribute("aria-current") === "true")).toHaveLength(0);
    act(() => expand());
    const withOutline = work.chapters.filter((one) => one.outline.trim() !== "").map((one) => one.id);
    expect(withOutline.length).toBeGreaterThan(0);
    expect(withOutline.length).toBeLessThan(work.chapters.length);
    fireEvent.click(within(screen.getByRole("complementary", { name: "卷与章" })).getByRole("button", { name: "有章纲" }));
    collapse();
    expect(stripItems().map((one) => one.dataset.stripItem)).toEqual(withOutline);
  });
});

describe("310 章的书：竖条每打一个字不重画（PLAN 第 3.1 节）", () => {
  const big: Work = {
    ...work,
    chapters: [
      ...work.chapters,
      ...Array.from({ length: 302 }, (_, at) => ({ ...work.chapters[7], id: `big${at}`, title: `长夜${at + 1}`, position: 1000 + at, beats: [], text: "一段。", outline: "" })),
    ],
  };

  function typeOne(char: string) {
    const id = session().chapterId!;
    const text = session().drafts[id] ?? session().bookWork.chapters.find((one) => one.id === id)?.text ?? "";
    act(() => {
      session().setDraftText(id, `${text}${char}`);
    });
  }

  it("310 颗；打一个字 0 行重画；改章纲（书换了一份、结构没变）0 行；换一章只画换了的那两行", () => {
    open(big);
    collapse();
    expect(stripItems()).toHaveLength(310);
    expect(stripItems()[309].textContent).toBe("310");
    const rendered: string[] = [];
    probeStripRows((id) => rendered.push(id));
    typeOne("字");
    typeOne("又");
    expect(rendered).toEqual([]);
    const planBefore = session().planWork.chapters;
    act(() => {
      session().setOutlineText("chapter", "big5", "这一章的章纲。");
    });
    expect(session().planWork.chapters).not.toBe(planBefore);
    expect(rendered).toEqual([]);
    fireEvent.click(within(strip()).getByRole("button", { name: "第100章 长夜92" }));
    expect(rendered.sort()).toEqual(["big91", "c1"].sort());
    // 同 `timeline-scale.test.tsx`：机器满载时缺省的 30 秒不够（12-23 整门槛红过一次）。只防挂死。
  }, 120_000);
});
