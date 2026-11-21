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
/** 那一组标签栏最后那颗 [+]（单子 D 第 5 条）。 */
const newTabButton = (side: "left" | "right") => document.querySelector<HTMLElement>(`[data-tab-new="${side}"]`)!;
/** [+] 下拉里一段一段的项（分隔线隔开的那几段）。 */
const sections = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[data-tab-new-section]")].map((section) => [...section.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent));
/**
 * 屏幕上开着的那几行（`CopiesRows`，只该出在图标栏悬停那张里）。~~点到已经开着的那一页时弹的小列表（`OpenCopiesMenu`）~~：作者 11-21 拆了（单子 order-copies-active「补 2」），
 * 点到已经开着的不该冒出这几行。
 */
const copiesRows = () => [...document.querySelectorAll("[data-open-copy]")];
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

  it("点章树里另一章（没开着）：开一个新标签、切过去；眼前这一章再点一次不开第二份、不弹列表；点标签切回来，正文是那一章", () => {
    open();
    clickChapter("青绫纸");
    clickChapter("青绫纸");
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("3 青绫纸");
    expect(copiesRows()).toHaveLength(0);
    clickTab("1 入司");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("入司");
    clickTab("3 青绫纸");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    expect(screen.getAllByRole("tab", { name: "3 青绫纸" })).toHaveLength(1);
  });

  /*
    ~~点章树里已经开着的那一章：弹小列表「1 入司 [左]」+「新建页面」……；小列表 × / Esc~~（作者 11-19 单子 D 第 2 条）——作者 11-21「已经打开过的页面再点击的时候，应该直接切换到
    那个页面最前；否则新建页面。现在竟然是弹出一个tooltip让选择」（单子 order-copies-active「补 2」）：不弹，直接切过去；开着好几份切到最近用过的那一份。
  */
  it("点章树里已经开着的那一章：不弹小列表，直接切过去（不挪、不另开），正文是那一章", () => {
    open();
    clickChapter("青绫纸");
    clickChapter("入司");
    expect(copiesRows()).toHaveLength(0);
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("1 入司");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("入司");
    clickChapter("青绫纸");
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("3 青绫纸");
    expect(screen.getAllByRole("tab", { name: "3 青绫纸" })).toHaveLength(1);
  });

  it("开着两份同一章：章树点它，切到最近用过的那一份（不是排在前面的那一份）", () => {
    open();
    clickChapter("青绫纸");
    // [+]「正文」再开一份第 3 章（开这一组正在看的那一章），排在第一份右边、当前。
    fireEvent.click(newTabButton("left"));
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-new-menu="left"] [data-tab-new-kind="write"]')!);
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "3 青绫纸"]);
    const ids = [...document.querySelectorAll('[data-tab-group="left"] [role="tab"][data-tab-id]')].map((chip) => chip.getAttribute("data-tab-id"));
    const current = () => document.querySelector('[data-tab-group="left"] [role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id");
    // 刚用的是第二份：回第 1 章，再点青绫纸 → 第二份。
    clickTab("1 入司");
    clickChapter("青绫纸");
    expect(current()).toBe(ids[2]);
    // 点一下第一份（它成了最近用过的），回第 1 章，再点青绫纸 → 第一份。
    fireEvent.click(document.querySelector<HTMLElement>(`[data-tab-group="left"] [role="tab"][data-tab-id="${ids[1]}"]`)!);
    clickTab("1 入司");
    clickChapter("青绫纸");
    expect(current()).toBe(ids[1]);
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "3 青绫纸"]);
    expect(copiesRows()).toHaveLength(0);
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

  it("标签栏 [+]（作者 11-19 单子 D 第 5 条）：下拉按图标栏的分段、段和段之间一条分隔线（开发者模式没开不列调试）；点一项在这一组新开那一页，开着也照开", () => {
    open();
    fireEvent.click(newTabButton("left"));
    const menu = screen.getByRole("menu", { name: "新建标签页" });
    expect(sections(menu)).toEqual([["正文"], ["故事线", "大纲", "时间轴", "时序图"], ["设定卡", "参考资料"], ["协作"], ["历史", "设置"]]);
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(4);
    // 正文：这一组正在看的那一章（入司），开着也照开第二份。
    fireEvent.click(within(menu).getByRole("menuitem", { name: "正文" }));
    expect(screen.queryByRole("menu", { name: "新建标签页" })).toBeNull();
    expect(groupTabs("left")).toEqual(["1 入司", "1 入司"]);
    expect(selected("left")).toBe("1 入司");
    expect(document.querySelectorAll('[data-tab-group="left"] [role="tab"]')[1]).toHaveAttribute("aria-selected", "true");
    // 设定卡：列表页（没选中哪一张）；协作：一个新的协作主页（右组那一个不动）。
    fireEvent.click(newTabButton("left"));
    fireEvent.click(within(screen.getByRole("menu", { name: "新建标签页" })).getByRole("menuitem", { name: "设定卡" }));
    expect(selected("left")).toBe("设定卡");
    fireEvent.click(newTabButton("left"));
    fireEvent.click(within(screen.getByRole("menu", { name: "新建标签页" })).getByRole("menuitem", { name: "协作" }));
    expect(groupTabs("left")).toEqual(["1 入司", "1 入司", "设定卡", "协作"]);
    expect(groupTabs("right")).toEqual(["协作"]);
  });

  it("[+]「正文」开哪一章：这一组正在看的那一章；这一组不是正文就最近看过的那一章（右组是协作，最近看的是青绫纸）", () => {
    open();
    clickChapter("青绫纸");
    fireEvent.click(newTabButton("right"));
    fireEvent.click(within(screen.getByRole("menu", { name: "新建标签页" })).getByRole("menuitem", { name: "正文" }));
    expect(groupTabs("right")).toEqual(["协作", "3 青绫纸"]);
    expect(selected("right")).toBe("3 青绫纸");
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
  });

  /*
    全书那一份用标签栏 [+]「历史」开（~~图标栏「历史」开全书那一份~~：作者 11-21 起点图标栏按钮、这一种开着就切到最近用过的那一份——单项那个「历史 · 3 青绫纸」也是历史，
    单子 order-copies-active「补」；这一条先认这一下）。守的还是那一件：全书那一份不被上一笔带成单项。
  */
  it("「本章历史」开「历史 · 3 青绫纸」、是单项那一章；图标栏「历史」切回它（开着就切）；[+]「历史」开全书那一份、是全书（不被上一笔带成单项）；点回单项那个标签还是那一章", () => {
    open();
    clickChapter("青绫纸");
    fireEvent.click(screen.getByRole("button", { name: "本章历史" }));
    const mode = (name: "全书" | "单项") => within(screen.getByRole("tablist", { name: "全书或单项" })).getByRole("tab", { name });
    expect(selected("left")).toBe("历史 · 3 青绫纸");
    expect(mode("单项")).toHaveAttribute("aria-selected", "true");
    clickTab("3 青绫纸");
    fireEvent.click(within(screen.getByRole("navigation", { name: "页面" })).getByRole("button", { name: "历史" }));
    expect(selected("left")).toBe("历史 · 3 青绫纸");
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "历史 · 3 青绫纸"]);
    fireEvent.click(newTabButton("left"));
    fireEvent.click(document.querySelector<HTMLElement>('[data-tab-new-menu="left"] [data-tab-new-kind="history"]')!);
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
