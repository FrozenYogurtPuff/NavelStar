import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { VariantA } from "../variants/VariantA";
import { TABS_STORAGE_PREFIX } from "./tabModel";

/**
 * 标签页那一层接在整台工作台上（作者 11-15 批，单子 order-tabs 第 1–4 节）。模型本身在 `tabModel.test.ts`、和会话导航的翻译在 `tabPlaces.test.ts`，
 * 真浏览器那几条（滚动、宽度、拖、糊不糊）在 e2e `tabs.spec.ts`。这里问的是接起来以后：
 * - 点章树里另一章开一个新标签，同一章再点只是切过去（「同一章两个标签」那把刀打这一条）；
 * - 切标签回来，那一页照旧（章树里收起的节拍、卷）；
 * - 每本书各记一份：A 书开的标签，换到 B 书是新书的样子，换回 A 照记录摆（「重开不恢复」那把刀打这一条）；
 * - 书里删掉的章，存着的那个标签读回来时跳过。
 */
const SAVE_WAIT = 450;

const tree = () => screen.getAllByRole("complementary")[0];
const groupTabs = (side: "left" | "right") =>
  [...document.querySelectorAll(`[data-tab-group="${side}"] [role="tab"][data-tab-id]`)].map((one) => one.getAttribute("aria-label"));
const selected = (side: "left" | "right") => document.querySelector(`[data-tab-group="${side}"] [role="tab"][aria-selected="true"]`)?.getAttribute("aria-label");
const clickChapter = (title: string) => fireEvent.click(within(tree()).getByText(title).closest("button")!);
const clickTab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const waitForSave = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, SAVE_WAIT));
  });

function open(book: Work = work) {
  return render(
    <SessionProvider work={book}>
      <VariantA />
    </SessionProvider>,
  );
}

describe("标签页接在工作台上", () => {
  it("新书：左组一个正文（第一章）、右组一个协作", () => {
    open();
    expect(groupTabs("left")).toEqual(["1 入司"]);
    expect(groupTabs("right")).toEqual(["协作"]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("入司");
  });

  it("点章树里另一章：开一个新标签、切过去；同一章再点一次只是切过去，不开第二份；点标签切回来，正文是那一章", () => {
    open();
    clickChapter("青绫纸");
    clickChapter("青绫纸");
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("3 青绫纸");
    clickChapter("入司");
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("1 入司");
    clickTab("3 青绫纸");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    expect(screen.getAllByRole("tab", { name: "3 青绫纸" })).toHaveLength(1);
  });

  it("切走再切回来：这个标签里章树上收起的节拍还收着（每个标签记着自己的样子）", () => {
    open();
    clickChapter("青绫纸");
    expect(tree().querySelectorAll("[data-beat-row]").length).toBeGreaterThan(0);
    // 点当前章那一行：收起它的节拍。
    clickChapter("青绫纸");
    expect(tree().querySelectorAll("[data-beat-row]")).toHaveLength(0);
    clickTab("1 入司");
    clickTab("3 青绫纸");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    expect(tree().querySelectorAll("[data-beat-row]")).toHaveLength(0);
  });

  it("「本章历史」开「历史 · 3 青绫纸」、是单项那一章；图标栏「历史」开全书那一份、是全书（不被上一笔带成单项）；点回单项那个标签还是那一章", () => {
    open();
    clickChapter("青绫纸");
    fireEvent.click(screen.getByRole("button", { name: "本章历史" }));
    const mode = (name: "全书" | "单项") => within(screen.getByRole("tablist", { name: "全书或单项" })).getByRole("tab", { name });
    expect(selected("left")).toBe("历史 · 3 青绫纸");
    expect(mode("单项")).toHaveAttribute("aria-selected", "true");
    fireEvent.click(within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", { name: "历史" }));
    expect(selected("left")).toBe("历史");
    expect(mode("全书")).toHaveAttribute("aria-selected", "true");
    clickTab("历史 · 3 青绫纸");
    expect(mode("单项")).toHaveAttribute("aria-selected", "true");
  });

  it("每本书各记一份：A 书开的标签，换到 B 书是新书的样子，再换回 A 照记录摆（先后、当前那个）", async () => {
    const a: Work = { ...work, packageName: "甲.navelstar" };
    const b: Work = { ...work, packageName: "乙.navelstar" };
    const first = open(a);
    clickChapter("青绫纸");
    clickChapter("火班");
    clickTab("3 青绫纸");
    await waitForSave();
    first.unmount();
    expect(window.localStorage.getItem(`${TABS_STORAGE_PREFIX}甲.navelstar`)).not.toBeNull();

    const second = open(b);
    expect(groupTabs("left")).toEqual(["1 入司"]);
    second.unmount();

    open(a);
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "5 火班"]);
    expect(selected("left")).toBe("3 青绫纸");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
  });

  it("切完标签马上卸掉（回书架、换书；不等那 400ms）：记录是切过以后的那一份", () => {
    const first = open();
    clickChapter("青绫纸");
    first.unmount();
    open();
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("3 青绫纸");
  });

  it("书里删掉的章：存着的那个标签读回来时跳过，别的照旧", async () => {
    const first = open();
    clickChapter("青绫纸");
    clickChapter("火班");
    await waitForSave();
    first.unmount();
    open({ ...work, chapters: work.chapters.filter((chapter) => chapter.title !== "火班") });
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
  });
});
