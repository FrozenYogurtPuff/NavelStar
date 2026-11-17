import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadAppearanceStore } from "../appearance";
import { work } from "../fixture";
import type { ChangeItemView } from "../api/writes";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { CardCategory, FieldDef, Work } from "../types";
import { stubCardServer } from "./cardServer.testkit";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";
import { reorderedCategoryIds } from "./WorldSettingRail";

/**
 * 设定卡分类那一单（作者 10-06，order-fe-card-categories / spec-card-categories）的组件层判据。
 *
 * 写入落在 `cardServer.testkit.ts` 那份照 spec 写的假后端上：建卡 / 换分类 / 删卡时分类清单自动加 / 删、改名连卡一起改、删分类卡变未分类。
 * 测试问的是「书里变成了什么」（`server.*`）和屏幕上画了什么，两样都问——乐观更新让屏幕先变，书没变的那种对不上只有问书才看得出来。
 * 真后端那一份在 `e2e/card-categories.spec.ts`（be 合进来之后补的）。~~夹具阶段的判据，真后端等 be 合进来~~。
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
  const server = stubCardServer(book);
  const view = render(
    <SessionProvider work={book} initialSurface="world">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  return { server, view };
}

/**
 * 写入排队发、落定后读回分类清单——几轮宏任务跑完再断言。正文 / 模板那几笔走合并器（静止 300ms 才发），先让它们出门（同失焦）。
 */
async function settle() {
  await act(async () => {
    current?.flushCardWrites();
    for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

const list = () => document.querySelector<HTMLElement>("[data-world-list]")!;
const rowNames = () =>
  [...list().querySelectorAll("[data-setting-row]")].map((one) => one.getAttribute("aria-label") ?? "");
const row = (id: string) => {
  const found = list().querySelector<HTMLElement>(`[data-setting-row="${id}"]`);
  if (found === null) throw new Error(`卡片那一列里没有 ${id}`);
  return found;
};
const segment = (name: "分类" | "卡片") => screen.getByRole("tab", { name });
const sortTo = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const worldMain = () => document.querySelector<HTMLElement>("[data-world-main]")!;

/** 卡片编辑里的分类那一格：打一个名字，回车定下来。 */
function setCategory(name: string) {
  const field = within(worldMain()).getByLabelText("分类");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: name } });
  fireEvent.keyDown(field, { key: "Enter" });
}

const categoryRow = (kind: "概念" | "关系", name: string) => screen.getByRole("button", { name: `${kind}分类 ${name}` });
const countOf = (element: Element | null) => element?.querySelector("[data-category-count]")?.textContent ?? null;
const looseCount = (kind: "concept" | "relation") => countOf(document.querySelector(`[data-uncategorized="${kind}"]`));

/** 换几处分类：rel1 归到「人物关系」（关系那一类的分类），其余照样例书。 */
function bookWith(change: { templates?: Record<string, string>; extra?: CardCategory[]; relationType?: Record<string, string> } = {}): Work {
  return {
    ...work,
    relations: work.relations.map((one) => ({ ...one, type: change.relationType?.[one.id] ?? one.type })),
    cardCategories: [
      ...work.cardCategories.map((one) => ({ ...one, template: change.templates?.[one.name] ?? one.template })),
      ...(change.extra ?? []),
    ],
  };
}
const RELATION_PERSON: CardCategory = { id: "cat-rel-person", kind: "relation", name: "人物关系", template: "", position: 0, description: "", fields: [] };

/* ==========================================================================
 * 左栏：分类 / 卡片两段
 * ========================================================================== */

describe("设定卡分类 · 左栏两段", () => {
  it("顶上「分类 / 卡片」两段，缺省在卡片那一段；切过去、切回来", () => {
    open();
    // ~~概念 / 关系 / 此刻~~ 三格没有了。
    for (const old of ["概念", "关系", "此刻"]) expect(screen.queryByRole("button", { name: old })).toBeNull();
    expect(segment("卡片")).toHaveAttribute("aria-selected", "true");
    expect(rowNames()).toContain("沈砚");

    fireEvent.click(segment("分类"));
    expect(segment("分类")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("region", { name: "概念分类" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "关系分类" })).toBeInTheDocument();
    expect(list().querySelector("[data-setting-row]")).toBeNull();

    fireEvent.click(segment("卡片"));
    expect(rowNames()).toContain("沈砚");
  });

  /*
    ~~「卡片那一列：概念和关系合在一起，缺省按标题」~~——作者 11-14 批的左侧导航（单子 order-left-rail：「设定卡：设定卡 + 关系两组」）：分成「设定卡」
    「关系」两组，各自按标题排，设定卡那一组在前。
  */
  it("卡片那一列：设定卡、关系两组（设定卡在前），每组缺省按标题", () => {
    open();
    const names = rowNames();
    const concepts = ["沈砚", "巡夜司", "青绫纸", "北衙", "程录事"].sort((a, b) => a.localeCompare(b, "zh"));
    const relations = ["沈砚 →怀疑→ 程录事", "沈砚 →隶属→ 巡夜司"].sort((a, b) => a.localeCompare(b, "zh"));
    expect(names).toEqual([...concepts, ...relations]);
    // 分组标题：名字 + 条数（「＋」那一颗另算）。
    const sections = [...list().querySelectorAll("[data-list-section]")].map((one) => `${one.querySelector("b")?.textContent}${one.querySelector("b + span")?.textContent}`);
    expect(sections).toEqual(["设定卡5", "关系2"]);
    // 点关系那一行，中间开的是那条关系。
    fireEvent.click(row("rel1"));
    expect(session().settingView).toBe("relation");
    // 值写在抬头那张图的箭头上、点了就地改（作者 10-07；~~「值」那一格~~）。
    expect(within(worldMain()).getByRole("button", { name: "关系的值：怀疑，点击修改" })).toBeInTheDocument();
  });

  it("按登场时间：两组各按同一把尺排（设定卡那一组在前）", () => {
    open();
    sortTo("按登场时间");
    const names = rowNames();
    // 设定卡那一组：初始那四张在前，青绫抵司那一刻的程录事在最后；关系那一组：rel2（入司夜）在 rel1（青绫抵司）前面。
    // ~~两种卡排在同一列里（rel2 夹在初始那几张和程录事中间）~~：作者 11-14 批的左侧导航分成两组。
    expect(names.indexOf("程录事")).toBeGreaterThan(names.indexOf("北衙"));
    expect(names.indexOf("程录事")).toBeLessThan(names.indexOf("沈砚 →隶属→ 巡夜司"));
    expect(names.indexOf("沈砚 →隶属→ 巡夜司")).toBeLessThan(names.indexOf("沈砚 →怀疑→ 程录事"));
  });

  it("按分类：先后照分类清单，概念那几类在前、关系那几类在后；空分类那一组叫「未分类」，排最后", () => {
    open(bookWith({ relationType: { rel1: "人物关系" }, extra: [RELATION_PERSON] }));
    sortTo("按分类");
    const groups = [...list().querySelectorAll("[data-card-group]")].map((one) => one.getAttribute("data-card-group"));
    expect(groups).toEqual(["人物", "势力", "物件", "地点", "人物关系", "未分类"]);
    const loose = screen.getByRole("group", { name: "未分类 条目" });
    expect(within(loose).getByRole("button", { name: "沈砚 →隶属→ 巡夜司" })).toBeInTheDocument();
    const people = screen.getByRole("group", { name: "人物关系 条目" });
    expect(within(people).getByRole("button", { name: "沈砚 →怀疑→ 程录事" })).toBeInTheDocument();
  });

  it("每行带分类小标签，空的不挂", () => {
    open(bookWith({ relationType: { rel1: "人物关系" }, extra: [RELATION_PERSON] }));
    expect(row("k1").querySelector('[data-category-tag="concept"]')?.textContent).toBe("人物");
    expect(row("rel1").querySelector('[data-category-tag="relation"]')?.textContent).toBe("人物关系");
    expect(row("rel2").querySelector("[data-category-tag]")).toBeNull();
  });

  it("关系那一行：值写在箭头上；无向的是一根没有箭头的线", () => {
    const undirected = { ...work, relations: work.relations.map((one) => (one.id === "rel2" ? { ...one, directed: false } : one)) };
    open(undirected);
    const arrow = row("rel1").querySelector('[data-relation-arrow="right"]');
    expect(arrow, "有向那一条要画朝右的箭头").not.toBeNull();
    expect(arrow!.querySelector("[data-relation-value]")?.textContent).toBe("怀疑");
    // 两端在箭头两边：先 a 端、再箭头、再 b 端。
    const line = row("rel1").querySelector("[data-relation-line]")!;
    expect([...line.children].map((one) => (one.hasAttribute("data-relation-arrow") ? "→" : one.textContent))).toEqual(["沈砚", "→", "程录事"]);

    const plain = row("rel2").querySelector("[data-relation-arrow]");
    expect(plain?.getAttribute("data-relation-arrow")).toBe("none");
    expect(plain?.querySelector("svg")).toBeNull();
    expect(plain?.querySelector("[data-relation-value]")?.textContent).toBe("隶属");
  });

  it("关系卡那张图、概念卡上的关系那一段：值也写在箭头上", () => {
    open();
    // 沈砚那张卡上的关系那一段（从 a 端看，箭头朝外）。
    const facing = screen.getByRole("button", { name: "打开关系 怀疑 程录事" });
    expect(facing.querySelector('[data-relation-arrow="right"] [data-relation-value]')?.textContent).toBe("怀疑");
    fireEvent.click(facing);
    const heading = within(worldMain()).getByRole("heading", { level: 2 });
    expect(heading.querySelector('[data-relation-arrow="right"] [data-relation-value]')?.textContent).toBe("怀疑");
    // 从 b 端（程录事）看过去，箭头指回自己。
    fireEvent.click(within(heading).getByRole("button", { name: "程录事" }));
    expect(
      screen.getByRole("button", { name: "打开关系 怀疑 沈砚" }).querySelector('[data-relation-arrow="left"] [data-relation-value]')
        ?.textContent,
    ).toBe("怀疑");
  });
});

describe("设定卡分类 · 仅显示此刻", () => {
  it("勾上只列这一刻在场的卡（两种都算），换一刻跟着换；取消回到全部", () => {
    open();
    act(() => session().setWorldTimeId("t1"));
    const all = rowNames();
    fireEvent.click(screen.getByRole("checkbox", { name: "仅显示此刻" }));
    // 入司夜：程录事（青绫抵司起）、rel1（青绫抵司起）都还没登场；rel2（入司夜起）在。
    // 设定卡那一组在前、关系那一组在后（作者 11-14 批的左侧导航）。
    expect(rowNames()).toEqual(["北衙", "青绫纸", "沈砚", "巡夜司", "沈砚 →隶属→ 巡夜司"]);
    act(() => session().setWorldTimeId("t3"));
    expect(rowNames()).toContain("程录事");
    expect(rowNames()).toContain("沈砚 →怀疑→ 程录事");
    fireEvent.click(screen.getByRole("checkbox", { name: "仅显示此刻" }));
    act(() => session().setWorldTimeId("t1"));
    expect(rowNames()).toEqual(all);
  });

  it("记得住：勾上之后整页重开（重新读一遍存下的外观设置）还是勾着", () => {
    const first = open();
    fireEvent.click(screen.getByRole("checkbox", { name: "仅显示此刻" }));
    first.view.unmount();
    reloadAppearanceStore();
    open();
    expect(screen.getByRole("checkbox", { name: "仅显示此刻" })).toBeChecked();
    act(() => session().setWorldTimeId("t1"));
    expect(rowNames()).not.toContain("程录事");
  });
});

/* ==========================================================================
 * 分类那一段：管理
 * ========================================================================== */

describe("设定卡分类 · 分类那一段", () => {
  it("两组列全部分类、各自几张卡、没有模板的标「还没有模板」；「未分类」各几张", () => {
    open(bookWith({ templates: { 势力: "宗旨：" }, extra: [RELATION_PERSON], relationType: { rel1: "人物关系" } }));
    fireEvent.click(segment("分类"));
    const concepts = screen.getByRole("region", { name: "概念分类" });
    expect(
      [...concepts.querySelectorAll("[data-category-row]")].map((one) => one.getAttribute("aria-label")),
    ).toEqual(["概念分类 人物", "概念分类 势力", "概念分类 物件", "概念分类 地点"]);
    expect(countOf(categoryRow("概念", "人物"))).toBe("2 张");
    expect(countOf(categoryRow("概念", "势力"))).toBe("1 张");
    expect(categoryRow("概念", "人物").querySelector("[data-no-template]")?.textContent).toBe("还没有模板");
    expect(categoryRow("概念", "势力").querySelector("[data-no-template]")).toBeNull();
    expect(countOf(categoryRow("关系", "人物关系"))).toBe("1 张");
    expect(looseCount("concept")).toBe("0 张");
    expect(looseCount("relation")).toBe("1 张");
  });

  it("点一个分类，中间打开它的编辑：名字、正文模板、用它的卡、删除", () => {
    open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "势力"));
    const editor = within(worldMain());
    expect(editor.getByLabelText("分类名")).toHaveValue("势力");
    expect(editor.getByLabelText("正文模板")).toHaveValue("");
    expect(editor.getByRole("button", { name: "巡夜司" })).toBeInTheDocument();
    expect(editor.getByRole("button", { name: "删除这个分类" })).toBeInTheDocument();
  });

  it("编辑页上那两句说明删了（作者 10-07「移除文案」）：标题那一行只剩「正文模板」，框底下没有那一句；框里的淡字照旧", () => {
    open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "势力"));
    const editor = within(worldMain());
    // 先确认编辑页真画出来了（不然下面两条「没有」是空话）。
    const template = editor.getByLabelText("正文模板");
    expect(editor.getByText("正文模板")).toBeInTheDocument();
    expect(editor.queryByText(/正文先填上这一段/)).toBeNull();
    expect(editor.queryByText(/原来那个分类的模板原样/)).toBeNull();
    expect(template).toHaveAttribute("placeholder", "还没有模板。写在这里的字，会成为这个分类新卡的正文。");
    // 标题那一行不留空容器：「正文模板」那一格就是它自己，没有兄弟。
    expect(editor.getByText("正文模板").children).toHaveLength(0);
    expect(editor.getByText("正文模板").nextElementSibling).toBe(template);
  });

  it("改名：确认「N 张卡会一起改名」，N 是这一类里用它的卡；确认了卡上的名字一起改", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    const name = within(worldMain()).getByLabelText("分类名");
    fireEvent.change(name, { target: { value: "角色" } });
    fireEvent.keyDown(name, { key: "Enter" });
    fireEvent.blur(name);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toContain("2 张卡会一起改名");
    await settle();
    expect(server.concept("k1")?.type).toBe("角色");
    expect(server.concept("k5")?.type).toBe("角色");
    expect(server.names("concept")).toEqual(["角色", "势力", "物件", "地点"]);
    expect(session().planWork.concepts.find((one) => one.id === "k1")?.type).toBe("角色");
    expect(categoryRow("概念", "角色")).toBeInTheDocument();
  });

  it("改名：N 只数这一类——关系那一类同名的分类不算；没有卡用它就不问", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    // 关系那一类也有一个「人物」分类、一条关系用它：改概念那一类的「人物」，问的是 2 张，不是 3 张。
    open(bookWith({ extra: [{ ...RELATION_PERSON, name: "人物" }], relationType: { rel1: "人物" } }));
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    const name = within(worldMain()).getByLabelText("分类名");
    fireEvent.change(name, { target: { value: "角色" } });
    fireEvent.blur(name);
    expect(confirm.mock.calls[0][0]).toContain("2 张卡会一起改名");
    await settle();
    // 关系那一类那个「人物」和用它的那条关系不动。
    expect(session().planWork.relations.find((one) => one.id === "rel1")?.type).toBe("人物");

    confirm.mockClear();
    fireEvent.click(categoryRow("概念", "物件"));
    const other = within(worldMain()).getByLabelText("分类名");
    // 物件只有青绫纸一张。
    fireEvent.change(other, { target: { value: "器物" } });
    fireEvent.blur(other);
    expect(confirm.mock.calls[0][0]).toContain("1 张卡会一起改名");
  });

  it("改名：取消就回到原来的名字，一笔不发；撞名说一句、不发", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    const name = within(worldMain()).getByLabelText("分类名");
    fireEvent.change(name, { target: { value: "角色" } });
    fireEvent.blur(name);
    await settle();
    expect(name).toHaveValue("人物");
    expect(server.log.filter((one) => one.path.startsWith("/card-categories"))).toEqual([]);

    confirm.mockReturnValue(true);
    fireEvent.change(name, { target: { value: "势力" } });
    fireEvent.blur(name);
    await settle();
    expect(screen.getByRole("alert")).toHaveTextContent("已经有叫「势力」的概念分类了");
    expect(server.log.filter((one) => one.path.startsWith("/card-categories"))).toEqual([]);
  });

  /**
   * 删分类（EXP-BATCH3 单 11 · T9）：~~`window.confirm` 只说「N 张卡会变成未分类」~~——先问后端删了会怎样（`GET …/delete-impact`），再弹应用里那个框
   * （同删有值的字段那一个），话照合同 `categoryDelete.confirm`；这两张人物卡上没填字段值，照旧那一句。取消一笔不发。有值的那一句在 e2e `field-drop.spec.ts`
   * 和 `fieldDrop.contract.test.ts`。
   */
  it("删除：先问 delete-impact，框里说「N 张卡会变成未分类」；取消一笔不发；确认了分类没了、那几张卡变成未分类", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删除这个分类" }));
    const asked = await screen.findByRole("alertdialog", { name: "删除分类" });
    expect(asked).toHaveTextContent("删除分类「人物」？2 张卡会变成未分类。");
    fireEvent.click(within(asked).getByRole("button", { name: "取消" }));
    await settle();
    // 假后端只记写：问 delete-impact 是读，取消以后一笔写都没发。
    expect(server.log.filter((one) => one.path.startsWith("/card-categories"))).toEqual([]);
    expect(server.names("concept")).toEqual(["人物", "势力", "物件", "地点"]);
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删除这个分类" }));
    fireEvent.click(within(await screen.findByRole("alertdialog", { name: "删除分类" })).getByRole("button", { name: "删除" }));
    expect(confirm).not.toHaveBeenCalled();
    await settle();
    expect(server.names("concept")).toEqual(["势力", "物件", "地点"]);
    expect(server.concept("k1")?.type).toBe("");
    expect(screen.queryByRole("button", { name: "概念分类 人物" })).toBeNull();
    expect(looseCount("concept")).toBe("2 张");
  });

  it("新建分类：在这一类最后多一个、建完就打开它；同一类重名不建", async () => {
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(screen.getByRole("button", { name: "新建关系分类" }));
    const input = screen.getByLabelText("新关系分类的名字");
    fireEvent.change(input, { target: { value: "师徒" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(server.names("relation")).toEqual(["师徒"]);
    expect(categoryRow("关系", "师徒")).toBeInTheDocument();
    expect(within(worldMain()).getByLabelText("分类名")).toHaveValue("师徒");
    // 手动建的分类没卡没模板，照样留着（spec：自动删只在删卡 / 换分类那一刻判）。
    expect(countOf(categoryRow("关系", "师徒"))).toBe("0 张");

    fireEvent.click(screen.getByRole("button", { name: "新建概念分类" }));
    const again = screen.getByLabelText("新概念分类的名字");
    fireEvent.change(again, { target: { value: "人物" } });
    fireEvent.keyDown(again, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("已经有叫「人物」的概念分类了");
  });

  it("写模板：多行，和正文同一个编辑框；写了就不再标「还没有模板」", async () => {
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "地点"));
    const template = within(worldMain()).getByLabelText("正文模板");
    expect(template.tagName).toBe("TEXTAREA");
    expect(template.className).toContain("font-serif");
    fireEvent.change(template, { target: { value: "方位：\n气味：" } });
    fireEvent.blur(template);
    await settle();
    expect(server.category("concept", "地点")?.template).toBe("方位：\n气味：");
    expect(categoryRow("概念", "地点").querySelector("[data-no-template]")).toBeNull();
  });
});

/* ==========================================================================
 * 分类那一段：六点手柄拖动调先后（作者 10-07「上下按钮改为item左侧有六点拖拽手柄可挪动的」）
 * ========================================================================== */

/*
  jsdom 不排版：拖动要的位置在这里按 DOM 顺序摆出来（同 `OutlineWorkbench.test.tsx` 的 `stubLayout`）。概念那一组顶在 100、关系那一组顶在 500；
  每组抬头占 24，往下每个分类一行 44 高。别的元素一律 0。
*/
const GROUP_TOP = { concept: 100, relation: 500 } as const;
const ITEM = 44;
const HANDLE_X = 14;
function stubCategoryLayout() {
  const box = (top: number, height: number) =>
    ({ left: 0, top, right: 300, bottom: top + height, width: 300, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const group = this.closest<HTMLElement>("[data-category-group]");
    if (group === null) return box(0, 0);
    const top = GROUP_TOP[group.dataset.categoryGroup as "concept" | "relation"];
    if (this === group) return box(top, 300);
    if (this.hasAttribute("data-category-item")) {
      const items = [...group.querySelectorAll("[data-category-item]")];
      return box(top + 24 + items.indexOf(this) * ITEM, ITEM);
    }
    return box(0, 0);
  });
}
/** 第 `index` 个分类那一行的中线（y）。 */
const itemMid = (kind: "concept" | "relation", index: number) => GROUP_TOP[kind] + 24 + index * ITEM + ITEM / 2;
const handle = (name: string) => screen.getByRole("button", { name: `拖动调整「${name}」的位置` });
const conceptOrder = () =>
  [...screen.getByRole("region", { name: "概念分类" }).querySelectorAll("[data-category-row]")].map((one) =>
    (one.getAttribute("aria-label") ?? "").replace("概念分类 ", ""),
  );
const orderWrites = (server: ReturnType<typeof stubCardServer>) => server.log.filter((one) => one.path === "/card-categories/order");

function hold(name: string, fromY: number, toY: number) {
  fireEvent.pointerDown(handle(name), { button: 0, clientX: HANDLE_X, clientY: fromY });
  fireEvent.pointerMove(window, { clientX: HANDLE_X, clientY: toY });
}
function dragTo(name: string, fromY: number, toY: number) {
  hold(name, fromY, toY);
  fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: toY });
}

describe("设定卡分类 · 分类那一段：六点手柄拖动调先后", () => {
  it("没有 ▲▼ 了；每个分类一行左边一个六点手柄（悬停这一行 / 键盘焦点在这一行才实），「未分类」「＋ 新建分类」没有", () => {
    open();
    fireEvent.click(segment("分类"));
    for (const name of ["上移 人物", "下移 人物"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(list().textContent).not.toMatch(/[▲▼]/);
    const grip = handle("人物");
    // 六个点：2 列 × 3 行。
    expect(grip.querySelectorAll("svg circle")).toHaveLength(6);
    expect(new Set([...grip.querySelectorAll("circle")].map((one) => one.getAttribute("cx")))).toEqual(new Set(["1.5", "6.5"]));
    // 平时不实、位置留着（`opacity-0`，不是不画）；指到这一行、或者这一行里有键盘焦点才实；光标是抓手。
    expect(grip.className).toMatch(/(^| )opacity-0( |$)/);
    expect(grip.className).toContain("group-hover:opacity-100");
    expect(grip.className).toContain("group-has-[:focus-visible]:opacity-100");
    expect(grip.className).toContain("!cursor-grab");
    expect(grip.className).toContain("active:!cursor-grabbing");
    // 每个分类一颗，别的行没有。
    const concepts = screen.getByRole("region", { name: "概念分类" });
    expect(concepts.querySelectorAll("[data-category-handle]")).toHaveLength(4);
    expect(document.querySelector('[data-uncategorized="concept"] [data-category-handle]')).toBeNull();
    expect(screen.getByRole("button", { name: "新建概念分类" }).querySelector("[data-category-handle]")).toBeNull();
  });

  it("按住手柄把「物件」拖到「人物」前面：拖着的时候那一行压淡、一条插入线；松手发一次这一组整份新次序，清单跟着变，不打开那个分类", async () => {
    const { server } = open();
    fireEvent.click(segment("分类"));
    stubCategoryLayout();
    const opened = session().cardCategoryId;
    hold("物件", itemMid("concept", 2), itemMid("concept", 0) - 10);
    const line = document.querySelector<HTMLElement>('[data-category-group="concept"] [data-drop-line]');
    expect(line).not.toBeNull();
    // 插入线落在第一行的上沿（离这一组顶上 24）。
    expect(line?.style.top).toBe(`${24 - 1}px`);
    expect(document.querySelector("[data-dragging]")?.getAttribute("data-category-item")).toBe("cat-object");
    expect(document.querySelector("[data-dragging]")?.className).toContain("opacity-40");
    expect(orderWrites(server)).toEqual([]);

    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: itemMid("concept", 0) - 10 });
    // 松手那一拍 Chrome 会跟一下 click：吞掉，落到哪一行上都不打开。
    fireEvent.click(categoryRow("概念", "人物"));
    await settle();
    expect(orderWrites(server)).toEqual([
      { method: "PUT", path: "/card-categories/order", body: { kind: "concept", ids: ["cat-object", "cat-person", "cat-faction", "cat-place"] } },
    ]);
    expect(server.names("concept")).toEqual(["物件", "人物", "势力", "地点"]);
    expect(conceptOrder()).toEqual(["物件", "人物", "势力", "地点"]);
    expect(session().cardCategoryId).toBe(opened);
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    expect(document.querySelector("[data-dragging]")).toBeNull();
    // 吞的只是松手那一下：之后真点一行照样打开。
    fireEvent.click(categoryRow("概念", "地点"));
    expect(session().cardCategoryId).toBe("cat-place");
  });

  it("只在同一组里挪：拖到关系那一组，插入线停在概念这一组的尾（「未分类」之上），松手落在组尾；拖出组的上面落在组头", async () => {
    const { server } = open(bookWith({ extra: [RELATION_PERSON] }));
    fireEvent.click(segment("分类"));
    stubCategoryLayout();
    hold("人物", itemMid("concept", 0), itemMid("relation", 0));
    // 尾：最后一行（地点）的下沿。拖着的那一行压淡了还占着原位，地点照旧是第 4 行，所以离这一组顶上 24 + 4 × 44。
    expect(document.querySelector<HTMLElement>('[data-category-group="concept"] [data-drop-line]')?.style.top).toBe(`${24 + 4 * ITEM - 1}px`);
    expect(document.querySelector('[data-category-group="relation"] [data-drop-line]')).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: itemMid("relation", 0) });
    await settle();
    expect(orderWrites(server).map((one) => one.body)).toEqual([{ kind: "concept", ids: ["cat-faction", "cat-object", "cat-place", "cat-person"] }]);
    expect(server.names("relation")).toEqual(["人物关系"]);

    dragTo("物件", itemMid("concept", 1), 10);
    await settle();
    expect(orderWrites(server).at(-1)?.body).toEqual({ kind: "concept", ids: ["cat-object", "cat-faction", "cat-place", "cat-person"] });
  });

  it("Esc：取消，一笔不发；落回原位：不发；单点手柄（没过起步那几像素）：不打开、不发", async () => {
    const { server } = open();
    fireEvent.click(segment("分类"));
    stubCategoryLayout();
    const opened = session().cardCategoryId;

    hold("势力", itemMid("concept", 1), itemMid("concept", 3));
    expect(document.querySelector("[data-drop-line]")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X, clientY: itemMid("concept", 3) });
    await settle();
    expect(orderWrites(server)).toEqual([]);

    // 过了起步那几像素、但还在自己那道缝里（上一行中线和下一行中线之间）。
    dragTo("势力", itemMid("concept", 1), itemMid("concept", 1) + 8);
    await settle();
    expect(orderWrites(server)).toEqual([]);

    fireEvent.pointerDown(handle("势力"), { button: 0, clientX: HANDLE_X, clientY: itemMid("concept", 1) });
    fireEvent.pointerMove(window, { clientX: HANDLE_X + 1, clientY: itemMid("concept", 1) + 2 });
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    fireEvent.pointerUp(window, { clientX: HANDLE_X + 1, clientY: itemMid("concept", 1) + 2 });
    fireEvent.click(handle("势力"));
    await settle();
    expect(orderWrites(server)).toEqual([]);
    expect(session().cardCategoryId).toBe(opened);
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
  });

  it("Esc 取消之后紧跟着的一下真点照样打开：吞 click 只在松手落下那一路装，取消那一路不装", () => {
    open();
    fireEvent.click(segment("分类"));
    stubCategoryLayout();
    hold("势力", itemMid("concept", 1), itemMid("concept", 3));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(categoryRow("概念", "物件"));
    expect(session().cardCategoryId).toBe("cat-object");
  });

  it("搜索框滤掉中间两个之后拖：发的是这一类**全部** id，被拖的落在看得见的那一行后面，滤掉的两个相对先后不变", async () => {
    // 「人物」「地点」的模板里有「【籍贯】」，搜它只剩这两行；「势力」「物件」被滤掉、夹在它们中间。
    const { server } = open(bookWith({ templates: { 人物: "【籍贯】", 地点: "【籍贯】方位" } }));
    fireEvent.click(segment("分类"));
    fireEvent.change(screen.getByPlaceholderText("搜索设定与参考资料"), { target: { value: "【籍贯】" } });
    expect(conceptOrder()).toEqual(["人物", "地点"]);
    stubCategoryLayout();
    // 看得见的第 0 行（人物）拖到第 1 行（地点）底下：在整份里落在地点后面，不是「第 1 个」。
    dragTo("人物", itemMid("concept", 0), itemMid("concept", 1) + ITEM / 2 + 4);
    await settle();
    expect(orderWrites(server).map((one) => one.body)).toEqual([
      { kind: "concept", ids: ["cat-faction", "cat-object", "cat-place", "cat-person"] },
    ]);
    expect(server.names("concept")).toEqual(["势力", "物件", "地点", "人物"]);
  });

  it("`reorderedCategoryIds`：搜索框滤掉的几个在头 / 中 / 尾，插在看得见的那两行之间，整份照发、滤掉的相对先后不变", () => {
    const all = ["a", "b", "c", "d"];
    // 滤掉中间（b、c）：
    expect(reorderedCategoryIds(all, ["a", "d"], "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(reorderedCategoryIds(all, ["a", "d"], "a", 1)).toEqual(["b", "c", "d", "a"]);
    // 滤掉头上（a、b）：插在 c 前面，不是整份的第 0 个。
    expect(reorderedCategoryIds(all, ["c", "d"], "d", 0)).toEqual(["a", "b", "d", "c"]);
    expect(reorderedCategoryIds(all, ["c", "d"], "c", 1)).toEqual(["a", "b", "d", "c"]);
    // 滤掉尾巴（c、d）：
    expect(reorderedCategoryIds(all, ["a", "b"], "b", 0)).toEqual(["b", "a", "c", "d"]);
    expect(reorderedCategoryIds(all, ["a", "b"], "a", 1)).toEqual(["b", "a", "c", "d"]);
    // 不滤：同「看得见的就是全部」。
    expect(reorderedCategoryIds(all, all, "a", 3)).toEqual(["b", "c", "d", "a"]);
    expect(reorderedCategoryIds(all, all, "d", 1)).toEqual(["a", "d", "b", "c"]);
  });

  it("键盘挪两下：第一次之后那一下读回来晚到（第二次的 PUT 还没回来）——屏幕上的先后不翻回去，再按 ↑ 到头不发", async () => {
    /*
      10-07 门槛里 `e2e/category-drag.spec` 满负载偶发红（多发了一笔挪动）：上一次 PUT 之后那一下读回来，赶在这一次 PUT 回来之前到，
      拿的是这一次之前的清单，屏幕翻回挪之前；作者这时再按 ↑，算的是翻回去的那一份。这里照那一下排时间：读回来照原来的时刻问假后端，
      扣着晚交；第二次 PUT 的回包也扣着。变异：乐观改清单时不作废在路上的读回来（`setCardCategoriesAhead` 退回 `setCardCategories`）→ 红。
    */
    const { server } = open();
    fireEvent.click(segment("分类"));
    const answer = globalThis.fetch;
    let readGate: Promise<void> | null = null;
    let putGate: Promise<void> | null = null;
    let deliverRead = () => {};
    let deliverPut = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        const gate = method === "GET" && url.endsWith("/card-categories") ? readGate : method === "PUT" && url.endsWith("/card-categories/order") ? putGate : null;
        const response = await answer(input, init);
        if (gate !== null) await gate;
        return response;
      }),
    );
    readGate = new Promise<void>((resolve) => {
      deliverRead = resolve;
    });
    const grip = handle("人物");
    act(() => grip.focus());
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    await settle();
    expect(server.names("concept")).toEqual(["势力", "人物", "物件", "地点"]);
    // 第一次的读回来问过了、扣着没交；第二次挪，PUT 的回包扣着。
    putGate = new Promise<void>((resolve) => {
      deliverPut = resolve;
    });
    fireEvent.keyDown(handle("人物"), { key: "ArrowUp" });
    await settle();
    expect(server.names("concept")).toEqual(["人物", "势力", "物件", "地点"]);
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
    // 那一下晚到的读回来交了：屏幕上不许翻回挪之前。
    readGate = null;
    deliverRead();
    await settle();
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
    // 作者这时再按 ↑：已经在头上，不动、不发。
    fireEvent.keyDown(handle("人物"), { key: "ArrowUp" });
    putGate = null;
    deliverPut();
    await settle();
    expect(orderWrites(server)).toHaveLength(2);
    expect(server.names("concept")).toEqual(["人物", "势力", "物件", "地点"]);
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
  });

  it("键盘挪两下：第一次 PUT 的回包晚过第二次 ↑，它落定时才发的那一下读回来赶在第二次 PUT 落库前——屏幕不翻回去，再按 ↑ 到头不发", async () => {
    /*
      10-10 门槛里 `e2e/category-drag.spec` 又多发了一笔挪动，上面那一条守不住的另一种时间：第一次 PUT 的回包晚到（书已经改了），
      作者已经按了 ↑；回包这时才到，它落定时**才发**读回来——号是新的，乐观改作废不到它——读在第二次 PUT 落库之前，拿到的是 ↓ 之后
      那一份。照那一下排：两次 PUT 都照原时刻问假后端、扣着回包晚交；读回来不扣（照它被问的时刻答）。
      变异：读回来不看「还有几笔没落定」（`categoryUnsettledRef`）→ 红在屏幕翻回去那一句。
    */
    const { server } = open();
    fireEvent.click(segment("分类"));
    const answer = globalThis.fetch;
    const held: (() => void)[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        const response = await answer(input, init);
        if (method === "PUT" && url.endsWith("/card-categories/order")) await new Promise<void>((resolve) => held.push(resolve));
        return response;
      }),
    );
    const grip = handle("人物");
    act(() => grip.focus());
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    await settle();
    expect(server.names("concept")).toEqual(["势力", "人物", "物件", "地点"]);
    expect(held).toHaveLength(1);
    // 第一次的回包还扣着，作者按 ↑：屏幕跟手，第二次 PUT 排在链上（第一次落定之前不发）。
    fireEvent.keyDown(handle("人物"), { key: "ArrowUp" });
    await settle();
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
    expect(orderWrites(server)).toHaveLength(1);
    // 第一次的回包交了：它落定时那一下读回来先问（读到 ↓ 之后那一份），第二次 PUT 接着落库、回包扣着。
    held.shift()!();
    await settle();
    expect(orderWrites(server)).toHaveLength(2);
    expect(server.names("concept")).toEqual(["人物", "势力", "物件", "地点"]);
    // 那一下读回来答了：屏幕上不许翻回 ↓ 之后那一份。
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
    // 作者这时再按 ↑：已经在头上，不动、不发。
    fireEvent.keyDown(handle("人物"), { key: "ArrowUp" });
    await settle();
    held.shift()!();
    await settle();
    expect(held).toHaveLength(0);
    expect(orderWrites(server)).toHaveLength(2);
    expect(server.names("concept")).toEqual(["人物", "势力", "物件", "地点"]);
    expect(conceptOrder()).toEqual(["人物", "势力", "物件", "地点"]);
  });

  it("键盘：手柄是一个能聚焦的按钮，↑ / ↓ 挪一格（同一条 PUT），焦点留在它上面；到头不动、不发", async () => {
    const { server } = open();
    fireEvent.click(segment("分类"));
    const grip = handle("势力");
    act(() => grip.focus());
    fireEvent.keyDown(grip, { key: "ArrowUp" });
    await settle();
    expect(orderWrites(server).map((one) => one.body)).toEqual([{ kind: "concept", ids: ["cat-faction", "cat-person", "cat-object", "cat-place"] }]);
    expect(conceptOrder()).toEqual(["势力", "人物", "物件", "地点"]);
    expect(document.activeElement).toBe(handle("势力"));
    // 已经在头上：再 ↑ 不动、不发。
    fireEvent.keyDown(handle("势力"), { key: "ArrowUp" });
    await settle();
    expect(orderWrites(server)).toHaveLength(1);
    fireEvent.keyDown(handle("势力"), { key: "ArrowDown" });
    await settle();
    expect(orderWrites(server).at(-1)?.body).toEqual({ kind: "concept", ids: ["cat-person", "cat-faction", "cat-object", "cat-place"] });
    expect(document.activeElement).toBe(handle("势力"));
    fireEvent.keyDown(handle("地点"), { key: "ArrowDown" });
    await settle();
    expect(orderWrites(server)).toHaveLength(2);
  });
});

/* ==========================================================================
 * 卡片那一段：排法和「仅显示此刻」一行；每一行右边 ↗ × 并排
 * ========================================================================== */

describe("设定卡分类 · 卡片那一段的排法行、行右边的两颗", () => {
  /*
    ~~「排法和「仅显示此刻」在同一个行容器里，排法在前、勾选框在后」（作者 10-07：放在同一行，前者左对齐、后者右对齐）~~——作者 11-14 批的左侧导航：
    「按标题 / 按分类 / 按登场时间做成分段选择器」，分段占满那一栏的宽，勾选框放不进同一行，挪到它底下一行、照旧靠右。这一处改了作者 10-07 定的摆法，
    RAIL 报告里列着。
  */
  it("排法是一条分段（按标题 / 按分类 / 按登场时间，选中那段按下着），「仅显示此刻」在它底下一行、靠右", () => {
    open();
    const controls = list().querySelector<HTMLElement>("[data-card-controls]")!;
    const kids = [...controls.children];
    expect(kids).toHaveLength(2);
    expect(kids[0].matches("[data-list-segments]")).toBe(true);
    expect(kids[1].matches("[data-now-only]")).toBe(true);
    const sorts = within(kids[0] as HTMLElement).getAllByRole("button");
    expect(sorts.map((one) => one.textContent)).toEqual(["按标题", "按分类", "按登场时间"]);
    expect(sorts.map((one) => one.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(within(kids[1] as HTMLElement).getByRole("checkbox", { name: "仅显示此刻" })).toBeInTheDocument();
    expect(kids[1].className).toContain("ml-auto");
  });

  /*
    ~~每一行右边 ↗ 和 × 摆在同一个容器里并排（↗ 在左）~~、~~锁画在最左边色点那一格~~——作者 11-15「统一成× 🔒↗ 吧」：右边同一个容器里从左到右 ×、锁、↗。
  */
  it("每一行右边 ×、锁、↗ 摆在同一个容器里并排（从左到右），上下居中，不是一个钉右上、一个钉右下", () => {
    open();
    const actions = row("k4").parentElement!.querySelector<HTMLElement>("[data-row-actions]")!;
    expect(actions.className).toContain("top-1/2");
    expect(actions.className).toContain("-translate-y-1/2");
    expect(actions.className).toContain("items-center");
    const [remove, lock, arrow] = [...actions.children];
    expect(remove).toBe(screen.getByRole("button", { name: "删除 北衙" }));
    expect(lock).toHaveAttribute("data-lock-target", "card:k4");
    expect(arrow.tagName.toLowerCase()).not.toBe("button");
    expect(actions.children).toHaveLength(3);
  });
});

describe("设定卡分类 · 清单自动跟着卡走（夹具照 spec 回）", () => {
  it("换一个清单里没有的名字：清单多一个；旧分类最后一张卡没了、模板空，清单少一个", async () => {
    const { server } = open();
    act(() => session().setConceptId("k3"));
    setCategory("法器");
    await settle();
    expect(server.concept("k3")?.type).toBe("法器");
    expect(server.names("concept")).toEqual(["人物", "势力", "地点", "法器"]);
    fireEvent.click(segment("分类"));
    expect(categoryRow("概念", "法器")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "概念分类 物件" })).toBeNull();
  });

  it("连着两笔动分类的写入：第一次读回清单晚回来（先回第二次的），屏幕上留的是第二次那一份，晚到的旧结果扔掉", async () => {
    const { server } = open();
    // 第一次 `GET /card-categories` 照常在请求那一刻算好回包（那时的清单），只是压着不交；第二次照常交。
    const real = globalThis.fetch;
    const held: (() => void)[] = [];
    let reads = 0;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await real(input, init);
      const url = String(input instanceof Request ? input.url : input);
      if ((init?.method ?? "GET").toUpperCase() === "GET" && url.endsWith("/card-categories")) {
        reads += 1;
        if (reads === 1) await new Promise<void>((release) => held.push(release));
      }
      return response;
    });
    // 第一笔：青绫纸 物件 → 法器（清单多法器、少物件）；第二笔：北衙 地点 → 法阵（再多法阵、少地点）。
    act(() => session().setConceptId("k3"));
    setCategory("法器");
    await settle();
    act(() => session().setConceptId("k4"));
    setCategory("法阵");
    await settle();
    expect(reads).toBe(2);
    expect(held).toHaveLength(1);
    const fresh = ["人物", "势力", "法器", "法阵"];
    expect(server.names("concept")).toEqual(fresh);
    expect(session().planWork.cardCategories.filter((one) => one.kind === "concept").map((one) => one.name)).toEqual(fresh);

    // 第一次那一份（还有地点、没有法阵）这时才回来：扔掉，不盖住第二次的。
    await act(async () => {
      held[0]();
    });
    await settle();
    expect(session().planWork.cardCategories.filter((one) => one.kind === "concept").map((one) => one.name)).toEqual(fresh);
    fireEvent.click(segment("分类"));
    expect(
      [...screen.getByRole("region", { name: "概念分类" }).querySelectorAll("[data-category-row]")].map((one) => one.getAttribute("aria-label")),
    ).toEqual(fresh.map((name) => `概念分类 ${name}`));
  });

  it("同一个分类第二张卡不重复；删最后一张：模板空的分类跟着没了，有模板的留着", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open(bookWith({ templates: { 势力: "宗旨：" } }));
    act(() => session().setConceptId("k4"));
    setCategory("人物");
    await settle();
    expect(server.names("concept")).toEqual(["人物", "势力", "物件"]);
    fireEvent.click(screen.getByRole("button", { name: "删除 青绫纸" }));
    fireEvent.click(screen.getByRole("button", { name: "删除 巡夜司" }));
    await settle();
    expect(server.names("concept")).toEqual(["人物", "势力"]);
    fireEvent.click(segment("分类"));
    expect(countOf(categoryRow("概念", "势力"))).toBe("0 张");
    expect(screen.queryByRole("button", { name: "概念分类 物件" })).toBeNull();
  });
});

/* ==========================================================================
 * 套模板
 * ========================================================================== */

const PERSON = "外貌：\n性格：\n来历：";
const FACTION = "宗旨：\n人手：";

describe("设定卡分类 · 套模板", () => {
  it("新建：分类有模板、正文空 → 正文就是模板（发出去的也是）", async () => {
    const { server } = open(bookWith({ templates: { 人物: PERSON } }));
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    fireEvent.click(within(worldMain()).getByRole("button", { name: "＋ 新建一张「人物」卡" }));
    await settle();
    expect(session().settingView).toBe("concept");
    expect(within(worldMain()).getByLabelText("描述")).toHaveValue(PERSON);
    const created = server.log.find((one) => one.method === "POST" && one.path === "/concepts");
    expect(created?.body).toMatchObject({ type: "人物", description: PERSON });
  });

  it("换分类：正文空着 → 换成新分类的模板，说一句「正文换成了『xx』的模板」", async () => {
    const blank = { ...bookWith({ templates: { 势力: FACTION } }) };
    blank.concepts = blank.concepts.map((one) => (one.id === "k4" ? { ...one, description: "" } : one));
    const { server } = open(blank);
    act(() => {
      session().setConceptId("k4");
      // 停在初始：描述那一框写的就是「最初那一份」（套模板只动这一份，spec）；停在别的时刻那一框是沿用、只读。
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    expect(within(worldMain()).getByLabelText("描述")).toHaveValue(FACTION);
    expect(screen.getByRole("status")).toHaveTextContent("正文换成了『势力』的模板");
    await settle();
    expect(server.concept("k4")).toMatchObject({ type: "势力", description: FACTION });
  });

  it("换分类：正文还是旧分类的模板原样 → 换成新分类的模板", async () => {
    const book = bookWith({ templates: { 人物: PERSON, 势力: FACTION } });
    book.concepts = book.concepts.map((one) => (one.id === "k5" ? { ...one, description: PERSON } : one));
    const { server } = open(book);
    act(() => {
      session().setConceptId("k5");
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    await settle();
    expect(server.concept("k5")).toMatchObject({ type: "势力", description: FACTION });
    expect(screen.getByRole("status")).toHaveTextContent("正文换成了『势力』的模板");
  });

  it("换分类：正文改过（不空、也不是旧模板原样）→ 正文一个字不动，不说那一句", async () => {
    const { server } = open(bookWith({ templates: { 人物: PERSON, 势力: FACTION } }));
    act(() => session().setConceptId("k1"));
    const before = session().planWork.concepts.find((one) => one.id === "k1")!.description;
    setCategory("势力");
    await settle();
    expect(server.concept("k1")).toMatchObject({ type: "势力", description: before });
    expect(screen.queryByRole("status")).toBeNull();
    expect(server.log.some((one) => one.path === "/cards/concept/k1/text")).toBe(false);
  });

  it("换分类：新分类没有模板 → 正文不动", async () => {
    const blank = bookWith({ templates: { 人物: PERSON } });
    blank.concepts = blank.concepts.map((one) => (one.id === "k5" ? { ...one, description: PERSON } : one));
    const { server } = open(blank);
    act(() => session().setConceptId("k5"));
    setCategory("物件");
    await settle();
    expect(server.concept("k5")).toMatchObject({ type: "物件", description: PERSON });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("撤回：点那一句旁边的「撤回」，分类和正文都回到换之前（书里也是）", async () => {
    const book = bookWith({ templates: { 势力: FACTION } });
    book.concepts = book.concepts.map((one) => (one.id === "k4" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setConceptId("k4");
      // 停在初始：描述那一框写的就是「最初那一份」（套模板只动这一份，spec）；停在别的时刻那一框是沿用、只读。
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    await settle();
    fireEvent.click(within(screen.getByRole("status")).getByRole("button", { name: "撤回" }));
    await settle();
    expect(within(worldMain()).getByLabelText("分类")).toHaveValue("地点");
    expect(within(worldMain()).getByLabelText("描述")).toHaveValue("");
    expect(server.concept("k4")).toMatchObject({ type: "地点", description: "" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("撤回：焦点不在打字的框里时 ⌘Z 也是它；在正文框里按 ⌘Z 不抢", async () => {
    const book = bookWith({ templates: { 势力: FACTION } });
    book.concepts = book.concepts.map((one) => (one.id === "k4" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setConceptId("k4");
      // 停在初始：描述那一框写的就是「最初那一份」（套模板只动这一份，spec）；停在别的时刻那一框是沿用、只读。
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    await settle();
    // 正文框里按：那是框自己的撤回，这一句照旧挂着。
    const body = within(worldMain()).getByLabelText("描述");
    body.focus();
    fireEvent.keyDown(body, { key: "z", metaKey: true });
    expect(screen.getByRole("status")).toBeInTheDocument();
    body.blur();
    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    await settle();
    expect(server.concept("k4")).toMatchObject({ type: "地点", description: "" });
    expect(within(worldMain()).getByLabelText("描述")).toHaveValue("");
  });

  it("换完接着在模板上写了字：那一句收起来，再也撤不掉作者后来的字", async () => {
    const book = bookWith({ templates: { 势力: FACTION } });
    book.concepts = book.concepts.map((one) => (one.id === "k4" ? { ...one, description: "" } : one));
    open(book);
    act(() => {
      session().setConceptId("k4");
      // 停在初始：描述那一框写的就是「最初那一份」（套模板只动这一份，spec）；停在别的时刻那一框是沿用、只读。
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    fireEvent.change(within(worldMain()).getByLabelText("描述"), { target: { value: `${FACTION}\n北衙的人。` } });
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    expect(within(worldMain()).getByLabelText("描述")).toHaveValue(`${FACTION}\n北衙的人。`);
  });

  it("模板按「这一类 + 名字」找：概念、关系各有一个「人物」、模板不一样——关系卡换成「人物」，套上的是关系那一份", async () => {
    // 概念那一类的「人物」在清单前面（概念在前、关系在后）：只按名字找的话先撞上的是概念那一份。
    const book = bookWith({ templates: { 人物: PERSON }, extra: [{ ...RELATION_PERSON, name: "人物", template: "起因：\n走向：" }] });
    book.relations = book.relations.map((one) => (one.id === "rel2" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setRelationId("rel2");
      session().setSettingView("relation");
      session().setWorldTimeId(null);
    });
    setCategory("人物");
    await settle();
    expect(server.relation("rel2")).toMatchObject({ type: "人物", description: "起因：\n走向：" });
    expect(screen.getByRole("status")).toHaveTextContent("正文换成了『人物』的模板");
    // 概念那一侧照旧拿概念那一份（新建一张「人物」卡）。
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    fireEvent.click(within(worldMain()).getByRole("button", { name: "＋ 新建一张「人物」卡" }));
    await settle();
    const created = server.log.find((one) => one.method === "POST" && one.path === "/concepts");
    expect(created?.body).toMatchObject({ type: "人物", description: PERSON });
  });

  it("关系卡也一样：分类、值、方向分开（值在箭头上就地改）；换分类按同一条规矩套模板", async () => {
    const book = bookWith({ extra: [{ ...RELATION_PERSON, template: "起因：\n走向：" }] });
    book.relations = book.relations.map((one) => (one.id === "rel2" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setRelationId("rel2");
      session().setSettingView("relation");
    });
    const main = within(worldMain());
    expect(main.getByLabelText("分类")).toHaveValue("");
    expect(main.getByRole("button", { name: "关系的值：隶属，点击修改" })).toBeInTheDocument();
    expect(main.getByLabelText("关系方向")).toHaveTextContent("有向");
    setCategory("人物关系");
    fireEvent.click(main.getByRole("button", { name: "关系的值：隶属，点击修改" }));
    fireEvent.change(main.getByRole("textbox", { name: "关系的值" }), { target: { value: "受制于" } });
    fireEvent.keyDown(main.getByRole("textbox", { name: "关系的值" }), { key: "Enter" });
    await settle();
    expect(server.relation("rel2")).toMatchObject({ type: "人物关系", value: "受制于", description: "起因：\n走向：" });
    expect(row("rel2").querySelector("[data-relation-value]")?.textContent).toBe("受制于");
  });
});

/* ==========================================================================
 * 称谓：一处都没有
 * ========================================================================== */

describe("设定卡分类 · 称谓删干净", () => {
  it("世界观页（概念卡、关系卡、卡片那一列、分类那一段）上一处「称谓」都没有", () => {
    open();
    expect(document.body.textContent).not.toContain("称谓");
    expect(screen.queryByRole("button", { name: /称谓/ })).toBeNull();
    fireEvent.click(row("rel1"));
    expect(document.body.textContent).not.toContain("称谓");
    fireEvent.click(segment("分类"));
    expect(document.body.textContent).not.toContain("称谓");
  });

  it("创作页上下文清单里那一块叫「此刻在场」，送出去的抬头不提称谓", () => {
    render(
      <SessionProvider work={work}>
        <VariantA />
      </SessionProvider>,
    );
    expect(document.body.textContent).not.toContain("称谓");
  });
});

/* ==========================================================================
 * live：分类、值、模板正文
 * ========================================================================== */

/**
 * 「改分类 / 改值」（`card.fields`，be 定的第 44 类）在画面上的落点（`LiveTarget`）：原地改几格字段（`from` / `to` 都是 `null`），键是
 * `cardType`（分类，同「新建设定卡」那一类早就用的键）、`value`（关系线上的字）；换分类带出来的模板正文另成 `text`（`withoutText`）。
 * 判定层到这一份的那一段（`liveTargetOf`）由 `liveTarget.test.ts` 的 `card.fields` 那一行钉着，这里只问画面。
 */
function inPlace(
  subject: string,
  kind: "concept" | "relation",
  before: Record<string, string>,
  after: Record<string, string>,
  text?: { before: string; after: string },
): LiveTarget {
  const fields = (values: Record<string, string>) =>
    Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { label: key === "value" ? "值" : "分类", value }]));
  return {
    itemId: `live-${subject}`,
    kind: "card.fields",
    place: {
      page: "world",
      worldPane: "setting",
      settingView: kind,
      conceptId: kind === "concept" ? subject : null,
      relationId: kind === "relation" ? subject : null,
    },
    paint: { of: "fields", subject, before: fields(before), after: fields(after), from: null, to: null, ...(text === undefined ? {} : { text }) },
    drifted: false,
  };
}

const marked = (root: Element | null, kind: "added" | "removed") =>
  [...(root?.querySelectorAll(`[data-diff="${kind}"]`) ?? [])].map((one) => one.textContent).join("");

describe("设定卡分类 · live", () => {
  /*
    ~~「卡上分类那一格底下另起一行画，真实那一格不动」~~——作者 10-15：「对应原始控件在diff界面中直接不显示」。卡上分类那一格只画前后（整格「旧的
    划掉、新的绿」，同字段值），那颗控件不画；卡片那一列的小标签~~照旧逐字~~也整格画（fe 留下的尾巴，D 收：「人物」划掉、「人物关系」绿）。
  */
  it("改分类：卡片那一列里那颗小标签整格画（旧的划掉、新的绿）；卡上分类那一格只画前后（整格换），分类那颗控件不画", () => {
    open();
    act(() => session().toggleChangePreview(inPlace("k1", "concept", { cardType: "人物" }, { cardType: "人物关系" })));
    const tag = row("k1").querySelector("[data-category-tag]");
    // ~~逐字：只有「关系」两个字是绿的~~——读成「人物」后面添了两个字。
    expect(marked(tag, "removed")).toBe("人物");
    expect(marked(tag, "added")).toBe("人物关系");
    expect(row("k1").textContent).not.toContain("改动");
    const shown = worldMain().querySelector("[data-live-category]");
    expect(marked(shown, "removed")).toBe("人物");
    expect(marked(shown, "added")).toBe("人物关系");
    expect(within(worldMain()).queryByLabelText("分类")).toBeNull();
    // 没改的照常：标题那一格还在。
    expect(within(worldMain()).getByLabelText("设定标题")).toHaveValue("沈砚");
    // 登场退场那一行不画分类（各画在平时显示它的地方）。
    expect(worldMain().querySelector("[data-live-existence]")).toBeNull();
  });

  it("改分类：从未分类改成有，标签整颗是绿的（空的那一行也挂上标签）", () => {
    open();
    act(() => session().toggleChangePreview(inPlace("rel1", "relation", { cardType: "" }, { cardType: "人物关系" })));
    const tag = row("rel1").querySelector("[data-category-tag]");
    expect(tag).not.toBeNull();
    expect(marked(tag, "added")).toBe("人物关系");
  });

  it("改关系的值：箭头上的字逐字画——卡片那一行、关系卡那张图、概念卡上的关系那一段", () => {
    open();
    act(() => session().toggleChangePreview(inPlace("rel1", "relation", { value: "怀疑" }, { value: "猜忌" })));
    const onRow = row("rel1").querySelector("[data-relation-arrow] [data-relation-value]");
    expect(marked(onRow, "removed")).toBe("怀疑");
    expect(marked(onRow, "added")).toBe("猜忌");
    const onCard = worldMain().querySelector("h2 [data-relation-arrow] [data-relation-value]");
    expect(marked(onCard, "added")).toBe("猜忌");
    // 画着 diff 的时候那一格不是按钮，点不进编辑（作者 10-07 改成就地改之后；~~「值」那一格照旧是真值~~）。
    expect(within(worldMain()).queryByRole("button", { name: /^关系的值/ })).toBeNull();

    act(() => {
      session().setConceptId("k1");
      session().setSettingView("concept");
    });
    const facing = screen.getByRole("button", { name: "打开关系 怀疑 程录事" });
    expect(marked(facing.querySelector("[data-relation-value]"), "added")).toBe("猜忌");
  });

  it("套模板带出来的正文（同一条 `card.fields` 里）：照正文的规矩按段画（改得碎的那一段原文在上、改后在下）；分类那颗标签整格画（~~照样逐字~~，D 收的尾巴）", () => {
    open();
    act(() => session().setWorldTimeId(null));
    act(() =>
      session().toggleChangePreview(
        inPlace("k1", "concept", { cardType: "人物" }, { cardType: "势力" }, { before: "外貌：\n性格：", after: "宗旨：\n人手：" }),
      ),
    );
    const block = document.querySelector("[data-live-card-text]") as HTMLElement;
    expect(block).not.toBeNull();
    expect(within(block).getAllByRole("group", { name: "原文" }).length).toBeGreaterThan(0);
    expect(within(block).getAllByRole("group", { name: "改后" }).length).toBeGreaterThan(0);
    // 列表那一行不画正文（「列表只画它显示的字段」）：只有分类那颗标签整格画（~~逐字~~：D 收 fe 留下的尾巴，「地点」划掉、「势力」绿）。
    expect(row("k1").textContent).not.toContain("宗旨");
    expect(marked(row("k1").querySelector("[data-category-tag]"), "added")).toBe("势力");
    // 登场退场那一行既不画分类，也不画正文。
    expect(worldMain().querySelector("[data-live-existence]")).toBeNull();
  });

  it("画着影子的时候分类、值、分类那一段的写入口都锁着", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    act(() => session().toggleChangePreview(inPlace("rel1", "relation", { value: "怀疑" }, { value: "猜忌" })));
    expect(within(worldMain()).getByLabelText("分类")).toHaveAttribute("readonly");
    // 值那一格在箭头上（作者 10-07）：锁着时只是一行字，没有按钮可点。
    expect(within(worldMain()).queryByRole("button", { name: /^关系的值/ })).toBeNull();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    expect(within(worldMain()).getByLabelText("分类名")).toHaveAttribute("readonly");
    expect(within(worldMain()).getByLabelText("正文模板")).toHaveAttribute("readonly");
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删除这个分类" }));
    // 手柄锁着：拖不起来、↑ / ↓ 不挪（~~下移按钮灰掉~~，作者 10-07 换成了手柄）。
    const grip = screen.getByRole("button", { name: "拖动调整「人物」的位置" });
    expect(grip).toHaveAttribute("aria-disabled", "true");
    fireEvent.pointerDown(grip, { button: 0, clientX: 14, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 14, clientY: 300 });
    expect(document.querySelector("[data-drop-line]")).toBeNull();
    fireEvent.pointerUp(window, { clientX: 14, clientY: 300 });
    fireEvent.keyDown(grip, { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("button", { name: "新建概念分类" }));
    expect(screen.queryByLabelText("新概念分类的名字")).toBeNull();
    await settle();
    expect(confirm).not.toHaveBeenCalled();
    // 协作那一格进 live 时自己会往 `/agent/` 发，跟这里无关；问的是卡和分类那几条路一笔都没有。
    expect(server.log.filter((one) => !one.path.startsWith("/agent/"))).toEqual([]);
  });
});

/* ==========================================================================
 * 换分类那一句：live 里控件卸掉再挂上，那一句还在（fe 留下的尾巴，D 收）
 * ========================================================================== */

describe("设定卡分类 · 换完分类那一句挂在会话上", () => {
  it("进 live 看一条改这张卡分类的提议（控件不挂），退出 live 后「正文换成了『…』的模板 · 撤回」还在、还撤得动", async () => {
    const book = bookWith({ templates: { 势力: FACTION } });
    book.concepts = book.concepts.map((one) => (one.id === "k4" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setConceptId("k4");
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent("正文换成了『势力』的模板");
    // live 画着改这张卡的分类：那颗控件不挂（`CardCategorySlot`），那一句跟着不在屏幕上。
    act(() => session().toggleChangePreview(inPlace("k4", "concept", { cardType: "势力" }, { cardType: "人物" })));
    expect(within(worldMain()).queryByLabelText("分类")).toBeNull();
    expect(document.querySelector("[data-template-hint]")).toBeNull();
    act(() => session().clearChangePreview());
    const hint = document.querySelector<HTMLElement>("[data-template-hint]");
    expect(hint?.textContent).toContain("正文换成了『势力』的模板");
    fireEvent.click(within(hint!).getByRole("button", { name: "撤回" }));
    await settle();
    expect(server.concept("k4")).toMatchObject({ type: "地点", description: "" });
  });
});

/* ==========================================================================
 * live：设定卡分类那五类提议落在左栏「分类」那一段（D，作者 10-14）
 * ========================================================================== */

const REALM: FieldDef = {
  id: "f-realm",
  name: "境界",
  type: "single",
  options: [
    { id: "o-lian", label: "练气" },
    { id: "o-jin", label: "金丹" },
  ],
};
const SIDE: FieldDef = { id: "f-side", name: "阵营", type: "text", options: [] };

/** 一条分类提议（形状照后端约定）。 */
function categoryProposal(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "cc-live",
    versionRootId: "cc-live",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "card_category.rename",
    target: {},
    payload: {},
    rationale: "分类这么分更顺。",
    base: {},
    variantGroup: "g-cc-live",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

/** 照判定层那一条路算出它的落点和画法（`liveTargetOf`，对着屏幕上那一份作品），交给会话去亮——同协作栏点开那一张卡。 */
function preview(item: ChangeItemView) {
  const got = liveTargetOf(item, workTextOf(session().planWork, {}));
  if (isUnlocatable(got)) throw new Error(`定位不住：${got.unlocatable}`);
  act(() => session().toggleChangePreview(got));
}

/** 样例书上「人物」带两格字段、沈砚两格都填了，另加一个一张卡都没用的「空分类」。 */
function liveBook(): Work {
  return {
    ...work,
    cardCategories: [
      ...work.cardCategories.map((one) =>
        one.id === "cat-person" ? { ...one, template: PERSON, description: "人物卡", fields: [REALM, SIDE] } : one,
      ),
      { id: "cat-empty", kind: "concept", name: "空分类", template: "", position: 4, description: "", fields: [] },
    ],
    concepts: work.concepts.map((card) =>
      card.id === "k1" ? { ...card, fieldValues: { "f-realm": { "": "o-jin" }, "f-side": { "": "正派" } } } : card,
    ),
  };
}

describe("设定卡分类 · live（分类提议）", () => {
  it("落到分类那一段、打开那个分类", () => {
    open(liveBook());
    preview(categoryProposal({ target: { id: "cat-place", card_kind: "concept" }, payload: { name: "场所" }, base: { exists: true, name: "地点", cards: 1 } }));
    expect(session().settingView).toBe("category");
    expect(session().cardCategoryId).toBe("cat-place");
    expect(worldMain().querySelector("[data-category-editor]")?.getAttribute("data-category-editor")).toBe("cat-place");
  });

  it("改名：左栏那一行名字逐字画；中间分类名那一格只画前后，输入框不画", () => {
    open(liveBook());
    preview(categoryProposal({ target: { id: "cat-place", card_kind: "concept" }, payload: { name: "北地" }, base: { exists: true, name: "地点", cards: 1 } }));
    expect(marked(categoryRow("概念", "地点"), "added")).toBe("北");
    const name = worldMain().querySelector("[data-live-category-name]");
    expect(marked(name, "removed")).toBe("点");
    expect(marked(name, "added")).toBe("北");
    expect(within(worldMain()).queryByLabelText("分类名")).toBeNull();
  });

  it("删：那一行罩红写「要删掉」，中间名字底下说一句", () => {
    open(liveBook());
    preview(
      categoryProposal({
        kind: "card_category.remove",
        target: { id: "cat-empty", card_kind: "concept" },
        base: { exists: true, name: "空分类", description: "", template: "", fields: [], position: 4 },
      }),
    );
    const gone = categoryRow("概念", "空分类");
    expect(gone).toHaveAttribute("data-live-mark", "removed");
    expect(gone.textContent).toContain("要删掉");
    expect(worldMain().querySelector("[data-live-category-remove]")?.textContent).toContain("提议删掉这个分类");
  });

  it("新建：左栏绿影插在「人物」后面；中间照提议画一份绿的（名字、描述、正文模板、字段），真实那几行不标选中；退出回到点卡之前那一格", () => {
    open(liveBook());
    preview(
      categoryProposal({
        kind: "card_category.add",
        target: { card_kind: "concept", after_id: "cat-person" },
        payload: { id: "cat-new", name: "法器", description: "拿在手里用的", template: "来历：", fields: [{ id: "f-grade", name: "品阶", type: "text", options: [] }] },
        base: { siblings: [] },
      }),
    );
    const ghost = document.querySelector<HTMLElement>('[data-live-ghost="法器"]');
    expect(ghost).not.toBeNull();
    const concepts = document.querySelector('[data-category-group="concept"]')!;
    const order = [...concepts.querySelectorAll("[data-category-item], [data-live-ghost]")].map(
      (one) => one.getAttribute("data-category-item") ?? `ghost:${one.getAttribute("data-live-ghost")}`,
    );
    expect(order.slice(0, 3)).toEqual(["cat-person", "ghost:法器", "cat-faction"]);
    const proposed = worldMain().querySelector("[data-category-proposed]");
    expect(proposed?.getAttribute("data-category-proposed")).toBe("cat-new");
    expect(marked(proposed, "added")).toBe("法器拿在手里用的来历：品阶（任意值）");
    expect(categoryRow("概念", "人物").className).not.toContain("ring-(color:--c-ded4c9)");
    // ~~影子一收，中间退回作者原来那一个（书里没有这个 id）~~——作者 10-29 起退出预览回到点卡之前那一处（「这样退出之后又回到正常正文或者之前的界面」）：
    // 点之前看的是概念卡那一格，回到那一格；再走到分类那一格，中间是作者原来那一个分类、不画提议那一份（书里没有这个 id）。
    const during = session().settingView;
    act(() => session().clearChangePreview());
    expect(session().settingView).toBe("concept");
    expect(during).toBe("category");
    expect(worldMain().querySelector("[data-category-proposed]")).toBeNull();
    act(() => session().setSettingView("category"));
    expect(worldMain().querySelector("[data-category-proposed]")).toBeNull();
    expect(worldMain().querySelector("[data-category-editor]")).not.toBeNull();
  });

  it("挪：原位置那一行罩红「挪走」，新位置一行绿影「挪到这里」", () => {
    open(liveBook());
    preview(
      categoryProposal({
        kind: "card_category.move",
        target: { id: "cat-place", card_kind: "concept" },
        payload: { after_id: null },
        base: { siblings: [] },
      }),
    );
    expect(categoryRow("概念", "地点").textContent).toContain("挪走");
    const concepts = document.querySelector('[data-category-group="concept"]')!;
    const first = concepts.querySelector("[data-category-item], [data-live-ghost]");
    expect(first?.getAttribute("data-live-ghost")).toBe("地点");
    expect(first?.textContent).toContain("挪到这里");
  });

  it("改正文模板：中间那一框换成逐字的前后（框不画）；左栏那一行只罩「改动」", () => {
    open(liveBook());
    preview(
      categoryProposal({
        kind: "card_category.settings",
        target: { id: "cat-person", card_kind: "concept" },
        payload: { template: `${PERSON}
师承：` },
        base: { exists: true, name: "人物", description: "人物卡", template: PERSON, fields: [REALM, SIDE] },
      }),
    );
    const block = worldMain().querySelector("[data-live-category-text='template']");
    expect(block).not.toBeNull();
    expect(marked(block, "added")).toContain("师承：");
    expect(within(worldMain()).queryByLabelText("正文模板")).toBeNull();
    // 描述那一框没在改，照旧是框。
    expect(within(worldMain()).getByLabelText("分类描述")).toHaveValue("人物卡");
    expect(categoryRow("概念", "人物").textContent).toContain("改动");
  });

  it("改字段表：字段那一块一个字段一行（改了选项的旧 → 新、删的写「删掉」），会清掉值时说一句；字段编辑那一块不画", () => {
    open(liveBook());
    preview(
      categoryProposal({
        kind: "card_category.settings",
        target: { id: "cat-person", card_kind: "concept" },
        payload: { fields: [{ ...REALM, options: [{ id: "o-lian", label: "练气" }] }] },
        base: {
          exists: true,
          name: "人物",
          description: "人物卡",
          template: PERSON,
          fields: [REALM, SIDE],
          impact: { cards: 1, fields: [{ id: "f-side", name: "阵营", cards: 1 }], options: [] },
        },
      }),
    );
    const block = worldMain().querySelector<HTMLElement>("[data-live-category-fields]");
    expect(block).not.toBeNull();
    const realm = block!.querySelector("[data-live-category-field='categoryField:f-realm']");
    expect(marked(realm, "removed")).toBe("境界（单选：练气、金丹）");
    expect(marked(realm, "added")).toBe("境界（单选：练气）");
    const side = block!.querySelector("[data-live-category-field='categoryField:f-side']");
    expect(marked(side, "removed")).toBe("阵营（任意值）");
    expect(side?.textContent).toContain("删掉");
    expect(block!.querySelector("[data-live-category-fields-note]")?.textContent).toBe("采纳后会清掉 1 张卡上的值：「阵营」1 张卡");
    expect(worldMain().querySelector("[data-category-fields] [data-field-template-editor]")).toBeNull();
    expect(categoryRow("概念", "人物").textContent).toContain("改动");
  });
});

it("夹具：写入都落到了假后端上（防这一组测试其实在问默认桩）", async () => {
  const { server } = open();
  act(() => session().setConceptId("k3"));
  setCategory("法器");
  await waitFor(() => expect(server.log.some((one) => one.path === "/concepts/k3")).toBe(true));
});

/* ==========================================================================
 * 卡片那一列删掉的概念卡 ⌘Z 拿回来（EXP-BATCH4 单 20 · B7 后半）
 * ========================================================================== */

/**
 * 照大纲 `deleteNode`：删的时候带墓碑（`?tombstone=1`），⌘Z / 「撤回删除」交这一笔墓碑复原（`POST /tombstones/{id}/restore`）——卡、描述、快照、
 * 字段值、连带删掉的关系卡一起回来，放回原处。复原不了说后端那句人话、一张不放、不算写失败。这一页还有一处能 ⌘Z（换分类套模板那一句）：两样都挂着时
 * 只撤最近那一下（`worldUndo.ts`）。真后端那一头在 `e2e/workbench-lows.spec.ts`（读盘）。
 */
describe("卡片那一列删掉的概念卡 ⌘Z 拿回来（EXP-BATCH4 单 20 · B7）", () => {
  const undoKey = () => fireEvent.keyDown(document.body, { key: "z", metaKey: true });
  const undoLine = () => document.querySelector<HTMLElement>("[data-card-undo]");
  const deleteFromList = (title: string) => fireEvent.click(screen.getByRole("button", { name: `删除 ${title}` }));
  const snapshot = () => JSON.parse(JSON.stringify({ concepts: session().bookWork.concepts, relations: session().bookWork.relations })) as unknown;
  const sentUrls = () => vi.mocked(globalThis.fetch).mock.calls.map(([input, init]) => `${(init?.method ?? "GET").toUpperCase()} ${String(input)}`);
  const restores = (server: ReturnType<typeof stubCardServer>) =>
    server.log.filter((one) => one.method === "POST" && /^\/tombstones\/[^/]+\/restore$/.test(one.path));

  it("删一张带 2 条关系的卡 → ⌘Z（删除那一笔还没落定就按）：卡、描述、快照、字段值、2 张关系卡都回来，书里也是、放回原处", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    await settle();
    const before = snapshot();
    const card = JSON.parse(JSON.stringify(server.concept("k1"))) as unknown;
    const related = session().bookWork.relations.filter((one) => one.aId === "k1" || one.bId === "k1").map((one) => one.id);
    expect(related).toHaveLength(2);
    const relationsBefore = related.map((id) => JSON.parse(JSON.stringify(server.relation(id))) as unknown);

    deleteFromList("沈砚");
    expect(rowNames()).not.toContain("沈砚");
    expect(undoLine()).toHaveTextContent("已删除「沈砚」（连同 2 张关系卡）。");
    expect(within(undoLine()!).getByRole("button", { name: "撤回删除「沈砚」" })).toBeTruthy();
    // 撤回那一笔排在删除后面：轮到它时墓碑 id 已经交回来了（`onTombstone`）。
    undoKey();
    await settle();

    expect(sentUrls()).toContain("DELETE /api/concepts/k1?tombstone=1");
    expect(restores(server)).toHaveLength(1);
    expect(server.concept("k1")).toEqual(card);
    expect(related.map((id) => server.relation(id))).toEqual(relationsBefore);
    expect(snapshot()).toEqual(before);
    expect(rowNames()).toContain("沈砚");
    expect(undoLine()).toHaveTextContent("已撤回删除「沈砚」（连同 2 张关系卡）。");
    expect(session().writeError).toBeNull();
  });

  it("撤回删除失败（删掉之后这张卡的 id 又被占了）：说「撤回删除失败：{后端那句原因}」，一张不放、书不变，不算写失败", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    deleteFromList("沈砚");
    await settle();
    // 书在别处被改了：同一个 id 又建了一张（另一个窗口、别的什么）。
    await act(async () => {
      await fetch("/api/concepts", { method: "POST", body: JSON.stringify({ id: "k1", title: "占位", type: "" }) });
    });
    const after = snapshot();
    undoKey();
    await settle();
    expect(restores(server)).toHaveLength(1);
    expect(undoLine()).toHaveTextContent("撤回删除失败：这张设定卡的 id 已被其他设定卡占用。");
    expect(snapshot()).toEqual(after);
    expect(server.concept("k1")?.title).toBe("占位");
    expect(server.relation("rel1")).toBeUndefined();
    expect(session().writeError).toBeNull();
    // 那一步用掉了：再按一下没有东西可撤，不再发复原。
    undoKey();
    await settle();
    expect(restores(server)).toHaveLength(1);
  });

  it("删除那一笔没存上（回滚了）：⌘Z 说「删除未保存，卡仍在。」、不发复原", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    server.fail((one) => one.method === "DELETE" && one.path === "/concepts/k1");
    deleteFromList("沈砚");
    await settle();
    expect(rowNames()).toContain("沈砚");
    undoKey();
    await settle();
    expect(restores(server)).toHaveLength(0);
    expect(undoLine()).toHaveTextContent("删除未保存，卡仍在。");
  });

  it("一叠：先删程录事、再删北衙 → ⌘Z 先拿回北衙，再按一下拿回程录事；焦点在打字的框里按 ⌘Z 不撤", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    deleteFromList("程录事");
    deleteFromList("北衙");
    await settle();
    const search = screen.getByPlaceholderText("搜索设定与参考资料");
    search.focus();
    fireEvent.keyDown(search, { key: "z", metaKey: true });
    await settle();
    expect(restores(server)).toHaveLength(0);
    search.blur();
    undoKey();
    await settle();
    expect(server.concept("k4")).toBeDefined();
    expect(server.concept("k5")).toBeUndefined();
    expect(within(undoLine()!).getByRole("button", { name: "撤回删除「程录事」" })).toBeTruthy();
    undoKey();
    await settle();
    expect(server.concept("k5")).toBeDefined();
    expect(restores(server)).toHaveLength(2);
  });

  it("这一页两样都能撤（换分类套模板那一句、删掉的卡）：⌘Z 只撤最近那一下，再按一下撤前一下", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const book = bookWith({ templates: { 势力: FACTION } });
    book.concepts = book.concepts.map((one) => (one.id === "k4" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setConceptId("k4");
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    await settle();
    expect(document.querySelector("[data-template-hint]")).toHaveTextContent("正文换成了『势力』的模板");
    deleteFromList("程录事");
    await settle();

    undoKey();
    await settle();
    // 最近那一下是删卡：卡回来了，分类那一句照旧挂着、这张卡还是「势力」。
    expect(server.concept("k5")).toBeDefined();
    expect(server.concept("k4")).toMatchObject({ type: "势力", description: FACTION });
    expect(document.querySelector("[data-template-hint]")).not.toBeNull();

    undoKey();
    await settle();
    expect(server.concept("k4")).toMatchObject({ type: "地点", description: "" });
    expect(restores(server)).toHaveLength(1);
  });
});
