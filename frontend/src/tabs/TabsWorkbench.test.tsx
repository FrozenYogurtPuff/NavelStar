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
/** 点到已经开着的那一页时弹的小列表（单子 D 第 2 条，`OpenCopiesMenu`）；没弹是 `null`。 */
const copiesMenu = () => document.querySelector<HTMLElement>("[data-open-copies]");
/** 小列表里一行行写的（「名字 [左]」）。 */
const rows = (menu: HTMLElement) =>
  [...menu.querySelectorAll("[data-open-copy]")].map((row) => `${row.querySelector("[data-open-copy-name]")?.textContent} ${row.querySelector("[data-open-copy-tag]")?.textContent}`);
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
    expect(copiesMenu()).toBeNull();
    clickTab("1 入司");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("入司");
    clickTab("3 青绫纸");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    expect(screen.getAllByRole("tab", { name: "3 青绫纸" })).toHaveLength(1);
  });

  it("点章树里已经开着的那一章（作者 11-19 单子 D 第 2 条）：弹小列表「1 入司 [左]」+「新建页面」，标签、正文都不变；点那一行切过去（不挪）；再点一次选「新建页面」开第二份", () => {
    open();
    clickChapter("青绫纸");
    clickChapter("入司");
    const menu = copiesMenu()!;
    expect(menu).not.toBeNull();
    expect(rows(menu)).toEqual(["1 入司 [左]"]);
    expect(within(menu).getByRole("button", { name: "新建页面" })).toBeInTheDocument();
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("3 青绫纸");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    fireEvent.click(within(menu).getByRole("button", { name: "切到左边的「1 入司」" }));
    expect(copiesMenu()).toBeNull();
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸"]);
    expect(selected("left")).toBe("1 入司");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("入司");
    const first = screen.getByRole("tab", { name: "3 青绫纸" }).getAttribute("data-tab-id");
    clickChapter("青绫纸");
    fireEvent.click(within(copiesMenu()!).getByRole("button", { name: "新建页面" }));
    // 新开的那一个插在当前那个（入司）右边、切过去；原来那个青绫纸还在。
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "3 青绫纸"]);
    const chips = [...document.querySelectorAll('[data-tab-group="left"] [role="tab"][data-tab-id]')].map((chip) => chip.getAttribute("data-tab-id"));
    expect(chips[2]).toBe(first);
    expect(document.querySelector('[data-tab-group="left"] [role="tab"][aria-selected="true"]')?.getAttribute("data-tab-id")).toBe(chips[1]);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
  });

  it("小列表：× 关掉那个标签、那一行跟着少（列表不收）；Esc 收起什么都不变", () => {
    open();
    clickChapter("青绫纸");
    clickChapter("入司");
    fireEvent.click(within(copiesMenu()!).getByRole("button", { name: "新建页面" }));
    expect(groupTabs("left")).toEqual(["1 入司", "3 青绫纸", "1 入司"]);
    clickTab("3 青绫纸");
    // 入司开着两个：从青绫纸点入司，列两行（同一侧两个同名的就列两行，作者原话）。
    clickChapter("入司");
    expect(rows(copiesMenu()!)).toEqual(["1 入司 [左]", "1 入司 [左]"]);
    fireEvent.click(within(copiesMenu()!).getAllByRole("button", { name: "关闭左边的「1 入司」" })[0]);
    expect(rows(copiesMenu()!)).toEqual(["1 入司 [左]"]);
    expect(groupTabs("left")).toEqual(["3 青绫纸", "1 入司"]);
    expect(selected("left")).toBe("3 青绫纸");
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(copiesMenu()).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("青绫纸");
    expect(groupTabs("left")).toEqual(["3 青绫纸", "1 入司"]);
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
