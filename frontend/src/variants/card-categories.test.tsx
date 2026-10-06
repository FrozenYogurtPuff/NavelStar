import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { reloadAppearanceStore } from "../appearance";
import { work } from "../fixture";
import type { LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { CardCategory, Work } from "../types";
import { stubCardServer } from "./cardServer.testkit";
import { VariantA } from "./VariantA";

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
const RELATION_PERSON: CardCategory = { id: "cat-rel-person", kind: "relation", name: "人物关系", template: "", position: 0 };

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

  it("卡片那一列：概念和关系合在一起，缺省按标题", () => {
    open();
    const names = rowNames();
    expect(names).toEqual(expect.arrayContaining(["沈砚", "巡夜司", "青绫纸", "北衙", "程录事", "沈砚 →怀疑→ 程录事", "沈砚 →隶属→ 巡夜司"]));
    expect(names).toHaveLength(7);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "zh")));
    // 点关系那一行，中间开的是那条关系。
    fireEvent.click(row("rel1"));
    expect(session().settingView).toBe("relation");
    expect(within(worldMain()).getByLabelText("值")).toHaveValue("怀疑");
  });

  it("按登场时间：两种卡按同一把尺排", () => {
    open();
    sortTo("按登场时间");
    const names = rowNames();
    // 初始那几张（四张概念）在前，rel2（入司夜）其次，青绫抵司那一刻的程录事、rel1 在最后。
    expect(names.indexOf("沈砚 →隶属→ 巡夜司")).toBeGreaterThan(names.indexOf("北衙"));
    expect(names.indexOf("沈砚 →隶属→ 巡夜司")).toBeLessThan(names.indexOf("程录事"));
    expect(names.indexOf("沈砚 →怀疑→ 程录事")).toBeGreaterThan(names.indexOf("程录事"));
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
    expect(rowNames()).toEqual(["北衙", "青绫纸", "沈砚", "沈砚 →隶属→ 巡夜司", "巡夜司"]);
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

  it("删除：确认「N 张卡会变成未分类」；确认了分类没了、那几张卡变成未分类", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删除这个分类" }));
    expect(confirm.mock.calls[0][0]).toContain("2 张卡会变成未分类");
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

  it("调先后：下移 / 上移一格，发的是这一类整份新次序", async () => {
    const { server } = open();
    fireEvent.click(segment("分类"));
    fireEvent.click(screen.getByRole("button", { name: "下移 人物" }));
    await settle();
    expect(server.names("concept")).toEqual(["势力", "人物", "物件", "地点"]);
    const order = server.log.find((one) => one.path === "/card-categories/order");
    expect(order?.body).toEqual({ kind: "concept", ids: ["cat-faction", "cat-person", "cat-object", "cat-place"] });
    const concepts = screen.getByRole("region", { name: "概念分类" });
    expect(
      [...concepts.querySelectorAll("[data-category-row]")].map((one) => one.getAttribute("aria-label")),
    ).toEqual(["概念分类 势力", "概念分类 人物", "概念分类 物件", "概念分类 地点"]);
    // 头一个上不去、最后一个下不去。
    expect(screen.getByRole("button", { name: "上移 势力" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下移 地点" })).toBeDisabled();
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

  it("关系卡也一样：分类、值、方向三格分开；换分类按同一条规矩套模板", async () => {
    const book = bookWith({ extra: [{ ...RELATION_PERSON, template: "起因：\n走向：" }] });
    book.relations = book.relations.map((one) => (one.id === "rel2" ? { ...one, description: "" } : one));
    const { server } = open(book);
    act(() => {
      session().setRelationId("rel2");
      session().setSettingView("relation");
    });
    const main = within(worldMain());
    expect(main.getByLabelText("分类")).toHaveValue("");
    expect(main.getByLabelText("值")).toHaveValue("隶属");
    expect(main.getByLabelText("关系方向")).toHaveTextContent("有向");
    setCategory("人物关系");
    fireEvent.change(main.getByLabelText("值"), { target: { value: "受制于" } });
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
  it("改分类：卡片那一列里那颗小标签逐字画；卡上分类那一格底下另起一行画，真实那一格不动", () => {
    open();
    act(() => session().toggleChangePreview(inPlace("k1", "concept", { cardType: "人物" }, { cardType: "人物关系" })));
    const tag = row("k1").querySelector("[data-category-tag]");
    expect(marked(tag, "added")).toBe("关系");
    expect(row("k1").textContent).not.toContain("改动");
    const shown = worldMain().querySelector("[data-live-category]");
    expect(marked(shown, "added")).toBe("关系");
    expect(within(worldMain()).getByLabelText("分类")).toHaveValue("人物");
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
    expect(within(worldMain()).getByLabelText("值")).toHaveValue("怀疑");

    act(() => {
      session().setConceptId("k1");
      session().setSettingView("concept");
    });
    const facing = screen.getByRole("button", { name: "打开关系 怀疑 程录事" });
    expect(marked(facing.querySelector("[data-relation-value]"), "added")).toBe("猜忌");
  });

  it("套模板带出来的正文（同一条 `card.fields` 里）：照正文的规矩按段画（改得碎的那一段原文在上、改后在下）；分类那颗标签照样逐字", () => {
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
    // 列表那一行不画正文（「列表只画它显示的字段」）：只有分类那颗标签逐字。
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
    expect(within(worldMain()).getByLabelText("值")).toHaveAttribute("readonly");
    fireEvent.click(segment("分类"));
    fireEvent.click(categoryRow("概念", "人物"));
    expect(within(worldMain()).getByLabelText("分类名")).toHaveAttribute("readonly");
    expect(within(worldMain()).getByLabelText("正文模板")).toHaveAttribute("readonly");
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删除这个分类" }));
    expect(screen.getByRole("button", { name: "下移 人物" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "新建概念分类" }));
    expect(screen.queryByLabelText("新概念分类的名字")).toBeNull();
    await settle();
    expect(confirm).not.toHaveBeenCalled();
    // 协作那一格进 live 时自己会往 `/agent/` 发，跟这里无关；问的是卡和分类那几条路一笔都没有。
    expect(server.log.filter((one) => !one.path.startsWith("/agent/"))).toEqual([]);
  });
});

it("夹具：写入都落到了假后端上（防这一组测试其实在问默认桩）", async () => {
  const { server } = open();
  act(() => session().setConceptId("k3"));
  setCategory("法器");
  await waitFor(() => expect(server.log.some((one) => one.path === "/concepts/k3")).toBe(true));
});
