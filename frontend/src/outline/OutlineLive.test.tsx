import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { landOn } from "../landing";
import type { FieldDef, Work } from "../types";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "../variants/VariantA";
import { workTextOf } from "../variants/VariantAWrite";

/**
 * live mode 在故事线大纲上（作者 10-06 第二步：「合并前必须补齐 live mode 的对比」）。旧节点树上那几条（新添 / 挪动 / 删除 / 改摘要 /
 * 对应正文 / 写不出去）照搬在 `variants/live-structure.test.tsx`；这里是大纲才有的那几件：
 *
 * - 影子**排在哪**：绿影跟在它那一组前一个节点（连它整棵子树）后面；挪动原位压淡、挂一枚「将挪到 …」小签（作者 10-07），新位「挪到这里」，
 *   缩进照目标那一层、带着子树的说「连同 N 个子节点」；跨线时两条线一起摆出来。
 * - 删一个节点连子树：子树那几行跟着淡红。
 * - 改标题 / 改时间（`plan.node.fields`，作者 10-07）：标题那一格原地逐字；时间那枚小签旧的划掉、新的绿。行上和详情里各画一份。
 * - 只画这一行显示的格：对应正文小签关着时，这一行只说「改动」。
 * - 镜头：临时摊开、临时切线、滚到那一行——作者自己的折叠和过滤一格不改，live 一收就回去。
 *
 * 从真会话、真 `VariantA` 进去，落点是真的 `liveTargetOf`、影子是真的 `liveShadow.ts`（同 `live-structure.test.tsx`）。夹具：`l1` 主线 =
 * 1 沈砚入巡夜司（1.1 名册第三十七行、1.1.1 墨点是谁点的）、2 青绫私信（2.1 南市放火）、3 当众揭穿；`l2` 北衙旧案 = n5、n8。
 */

/*
  **模块探针**：把真 `landOn` 包成 `vi.fn`，问镜头落的是哪一行、落在哪一层（同 `live-formal.test.tsx`）。jsdom 不排版，`landOn` 在这里一像素
  都不滚（哪一层都「不会滚」），离顶 72 那一句在 `e2e/diff-landing-rails.spec.ts` 里量。
*/
vi.mock("../landing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../landing")>();
  return { ...actual, landOn: vi.fn(actual.landOn) };
});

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

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

function pick(one: ChangeItemView) {
  const target = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  act(() => session().toggleChangePreview(target));
}

const tree = () => screen.getByRole("tree", { name: "故事线大纲" });
const row = (id: string) => tree().querySelector<HTMLElement>(`[data-outline-row="${id}"]`);
/** 大纲里从上到下：真行写 id，绿影写「+名字」。 */
const order = (line = "主线") =>
  Array.from(within(tree()).getByRole("region", { name: line }).querySelectorAll<HTMLElement>("[data-outline-row], [data-live-ghost]")).map((one) =>
    one.dataset.outlineRow ?? `+${one.dataset.liveGhost}`,
  );

const moveN6 = () =>
  item({ id: "pm1", kind: "plan.node.move", target: { id: "n6" }, payload: { after_id: "n1" }, base: { exists: true, parent_id: null, after_id: "n3" } });

afterEach(() => vi.restoreAllMocks());

/** 原位那一行挂的那枚「将挪到 …」小签上的字。 */
const moveTag = (id: string) => row(id)?.querySelector<HTMLElement>("[data-live-move-tag]")?.textContent ?? null;
/** 一行绿影：按名字认。 */
const ghostOf = (title: string) => tree().querySelector<HTMLElement>(`[data-live-ghost="${title}"]`);
/** 新形状的挪动（作者 10-07）：三格总带。 */
const moveTo = (id: string, spot: { line_id: string; parent_id: string | null; after_id: string | null }, base: Record<string, unknown>) =>
  item({ id: `pm-${id}`, kind: "plan.node.move", target: { id }, payload: spot, base: { exists: true, ...base } });

describe("大纲 · live 影子排在哪", () => {
  it("挪动（老提议，同一层换先后）：原位那一行压淡、挂「将挪到 1 后面」；新位一行绿影「挪到这里」，排在 1 那一整棵后面、2 前面", () => {
    open();
    pick(moveN6());
    expect(order()).toEqual(["n1", "n2", "n7", "+当众揭穿", "n3", "n4", "n6"]);
    // ~~罩红、说「挪走」~~：作者 10-07 起挪走的那一行压淡，不是删除的样子。
    expect(row("n6")?.dataset.liveMark).toBe("moved");
    expect(row("n6")?.className).not.toContain("bg-(color:--c-f6e0e0)");
    expect(within(row("n6")!).queryByText("挪走")).toBeNull();
    expect(within(row("n6")!).getByRole("textbox", { name: "3 标题" }).className).toContain("opacity-45");
    expect(moveTag("n6")).toBe("将挪到 沈砚入巡夜司 后面");
    const ghost = ghostOf("当众揭穿")!;
    expect(within(ghost).getByText("挪到这里")).toBeInTheDocument();
  });

  it("挪走一个有子节点的：子树跟着压淡、不淡红（它跟着一起挪过去，不是删）；新位绿影说「连同 1 个子节点」", () => {
    open();
    pick(item({ id: "pm2", kind: "plan.node.move", target: { id: "n3" }, payload: { after_id: "n6" }, base: { exists: true, parent_id: null, after_id: "n1" } }));
    expect(moveTag("n3")).toBe("将挪到 当众揭穿 后面");
    expect(row("n4")?.className).not.toContain("bg-(color:--c-f6e0e0)");
    expect(row("n4")?.closest('[role="group"]')?.className).toContain("opacity-45");
    expect(within(ghostOf("青绫私信")!).getByText("连同 1 个子节点")).toBeInTheDocument();
  });

  /**
   * 证伪（单子变异「live 绿影缩进照原层级」）：绿影要画在**目标那一层**——挂在 2 底下、和 2.1 一样深。照原来那一层画，它会落在顶层那一组
   * 里（`data-depth` 是 0、外面那一层不是 2 那一行）。
   */
  it("缩进（跨层，挂到 2 底下、排在 2.1 后面）：绿影在 2 那一组里，缩进是第二层；原位小签「将挪到 青绫私信 下」", () => {
    open();
    pick(moveTo("n6", { line_id: "l1", parent_id: "n3", after_id: "n4" }, { line_id: "l1", parent_id: null, after_id: "n3" }));
    expect(order()).toEqual(["n1", "n2", "n7", "n3", "n4", "+当众揭穿", "n6"]);
    const ghost = ghostOf("当众揭穿")!;
    expect(ghost.querySelector<HTMLElement>("[data-depth]")?.dataset.depth).toBe("1");
    // 排在 2.1 后面（挂在 2.1 那一项里），而 2.1 所在的那一组是 2 底下那一组。
    expect(ghost.closest('[role="treeitem"]')?.getAttribute("data-node-id")).toBe("n4");
    expect(ghost.closest('[role="group"]')?.closest('[role="treeitem"]')?.getAttribute("data-node-id")).toBe("n3");
    expect(moveTag("n6")).toBe("将挪到 青绫私信 下");
  });

  it("提级（2.1 提到顶层、排在 2 后面）：绿影在顶层那一组、缩进第一层；原位小签「将挪到顶层」", () => {
    open();
    pick(moveTo("n4", { line_id: "l1", parent_id: null, after_id: "n3" }, { line_id: "l1", parent_id: "n3", after_id: null }));
    expect(order()).toEqual(["n1", "n2", "n7", "n3", "n4", "+南市放火", "n6"]);
    const ghost = ghostOf("南市放火")!;
    expect(ghost.querySelector<HTMLElement>("[data-depth]")?.dataset.depth).toBe("0");
    expect(ghost.closest('[role="treeitem"]')?.getAttribute("data-node-id")).toBe("n3");
    expect(ghost.parentElement?.getAttribute("role")).toBe("treeitem");
    expect(moveTag("n4")).toBe("将挪到顶层");
  });

  it("跨线（1 连同子树挪到「北衙旧案」顶层、排在 n5 后面）：原位小签说线名和「顶层」；绿影在北衙旧案那一块、连同 2 个子节点", () => {
    open();
    pick(moveTo("n1", { line_id: "l2", parent_id: null, after_id: "n5" }, { line_id: "l1", parent_id: null, after_id: null }));
    expect(moveTag("n1")).toBe("将挪到 北衙旧案 · 顶层");
    expect(order()).not.toContain("+沈砚入巡夜司");
    expect(order("北衙旧案")).toEqual(["n5", "+沈砚入巡夜司", "n8"]);
    expect(within(ghostOf("沈砚入巡夜司")!).getByText("连同 2 个子节点")).toBeInTheDocument();
    // 跨线挪到别的线的某个节点底下：小签说「线名 · 上级 下」。
    act(() => session().liveExit());
    pick(moveTo("n6", { line_id: "l2", parent_id: "n8", after_id: null }, { line_id: "l1", parent_id: null, after_id: "n3" }));
    expect(moveTag("n6")).toBe("将挪到 北衙旧案 · 核心诡计 · 青绫辨伪 下");
  });

  it("新添在一个节点底下当第一个：绿影排在那一组最前（它上级那一行底下），不排到别的组", () => {
    open();
    pick(
      item({
        id: "pa2",
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: "n3", after_id: null },
        payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FB1", title: "火班先到", body: "" },
        base: { siblings: [{ id: "n4", title: "南市放火" }] },
      }),
    );
    expect(order()).toEqual(["n1", "n2", "n7", "n3", "+火班先到", "n4", "n6"]);
    expect(order("北衙旧案")).toEqual(["n5", "n8"]);
  });

  it("删除：那一行罩红、标题划线、说「要删掉」；它整棵子树淡红（连子树删）", () => {
    open();
    pick(
      item({ id: "pr1", kind: "plan.node.remove", target: { id: "n1" }, payload: {}, base: { exists: true, id: "n1", title: "沈砚入巡夜司", descendants: 2, text_ref_count: 1 } }),
    );
    expect(row("n1")?.dataset.liveMark).toBe("removed");
    expect(within(row("n1")!).getByText("要删掉")).toBeInTheDocument();
    // 标题那一格换成划了线的字（不是框：输入框里的字划不了线）。
    const title = row("n1")!.querySelector<HTMLElement>("[data-live-title]");
    expect(title?.textContent).toBe("沈砚入巡夜司");
    expect(title?.querySelector(".line-through")).not.toBeNull();
    expect(within(row("n1")!).queryByRole("textbox", { name: "1 标题" })).toBeNull();
    for (const id of ["n2", "n7"]) expect(row(id)?.className).toContain("bg-(color:--c-f6e0e0)/45");
    expect(row("n3")?.className).not.toContain("bg-(color:--c-f6e0e0)");
  });
});

describe("大纲 · live 只画这一行显示的格", () => {
  const details = () => screen.getByRole("complementary", { name: "节点详情" });
  const marks = (root: Element | null | undefined, kind: "removed" | "added") =>
    Array.from(root?.querySelectorAll(`[data-diff="${kind}"]`) ?? []).map((one) => one.textContent).join("");
  const fields = (payload: Record<string, unknown>) =>
    item({ id: "pf1", kind: "plan.node.fields", target: { id: "n6" }, payload, base: { exists: true, title: "当众揭穿", timePointId: "t5" } });

  /*
    ~~AI 今天没有「改计划节点标题」这一类……这一条手搭一个落点~~：作者 10-07 起有了（`plan.node.fields`，`set_title`），走真的判定和落点。
  */
  it("改标题：标题那一格原地逐字（红删绿增），那一格不再是能打字的框；详情里的标题同样逐字", () => {
    open();
    pick(fields({ title: "当众拆穿" }));
    const title = row("n6")!.querySelector<HTMLElement>("[data-live-title]");
    expect(title).not.toBeNull();
    expect(Array.from(title!.querySelectorAll('[data-diff="removed"]')).map((one) => one.textContent).join("")).toBe("揭");
    expect(Array.from(title!.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent).join("")).toBe("拆");
    expect(within(row("n6")!).queryByRole("textbox", { name: "3 标题" })).toBeNull();
    // 名字那一格就在这一行上，红绿自己就是那句话。
    expect(row("n6")!.querySelector("[data-live-label]")).toBeNull();
    // 详情：标题那一格同样整格换成逐字，打不进字。
    const inDetails = details().querySelector("[data-live-node-title]");
    expect(marks(inDetails, "removed")).toBe("揭");
    expect(marks(inDetails, "added")).toBe("拆");
    expect(within(details()).queryByRole("textbox", { name: "节点标题" })).toBeNull();
  });

  it("改时间：时间那枚小签旧的划掉（红）、新的绿；行上、详情里各一份", () => {
    open();
    pick(fields({ timePointId: "t4" }));
    const tag = row("n6")!.querySelector("[data-live-time]");
    expect(marks(tag, "removed")).toBe("结案前夜");
    expect(marks(tag, "added")).toBe("南市火后");
    expect(row("n6")!.querySelector("[data-live-label]")).toBeNull();
    const inDetails = details().querySelector("[data-live-time]");
    expect(marks(inDetails, "removed")).toBe("结案前夜");
    expect(marks(inDetails, "added")).toBe("南市火后");
  });

  it("清掉时间：只有旧的划掉，没有绿的；时间小签关着（显示里没勾「时间点」）时这一行只说「改动」", () => {
    open();
    pick(fields({ timePointId: null }));
    const tag = row("n6")!.querySelector("[data-live-time]");
    expect(marks(tag, "removed")).toBe("结案前夜");
    expect(tag?.querySelector('[data-diff="added"]')).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: "显示" })).getByRole("button", { name: "时间点" }));
    expect(row("n6")!.querySelector("[data-live-time]")).toBeNull();
    expect(within(row("n6")!).getByText("改动")).toBeInTheDocument();
  });

  it("对应正文小签关着（显示里没勾「对应正文」）：改对应正文的那一行不画小签，只靠底色和「改动」", () => {
    open();
    fireEvent.click(within(screen.getByRole("group", { name: "显示" })).getByRole("button", { name: "对应正文" }));
    pick(
      item({
        id: "ra1",
        kind: "plan.node.ref.add",
        target: { node_id: "n6" },
        payload: { id: "ref-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: null },
        base: { exists: true },
      }),
    );
    expect(tree().querySelector("[data-live-refs-line]")).toBeNull();
    expect(row("n6")?.dataset.liveMark).toBe("changed");
    expect(within(row("n6")!).getByText("改动")).toBeInTheDocument();
  });
});

describe("大纲 · live 字段值与线的设置（C2 B 步）", () => {
  const DIR: FieldDef = {
    id: "f-dir",
    name: "方向",
    type: "single",
    options: [
      { id: "o-up", label: "↗ 上行" },
      { id: "o-down", label: "↘ 下行" },
    ],
  };
  /** 主线套着「方向」那一份模板，3「当众揭穿」方向 ↗ 上行。 */
  const book: Work = {
    ...work,
    lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [DIR] } : line)),
    nodes: work.nodes.map((node) => (node.id === "n6" ? { ...node, fieldValues: { "f-dir": "o-up" } } : node)),
  };
  const openBook = () => {
    current = null;
    render(
      <SessionProvider work={book} initialSurface="plan">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
  };
  const tagsIn = (root: Element | null | undefined, diff?: "removed" | "added") =>
    Array.from(root?.querySelectorAll<HTMLElement>("[data-node-field-tag]") ?? [])
      .filter((one) => (diff === undefined ? one.dataset.diff === undefined : one.dataset.diff === diff))
      .map((one) => one.textContent);

  it("改字段值：那一行小标签旧的划掉、新的绿，一枚一枚；这一行显示了这一处改动，不说「改动」", () => {
    openBook();
    expect(tagsIn(row("n6"))).toEqual(["↗ 上行"]);
    pick(
      item({
        id: "pv1",
        kind: "plan.node.fields",
        target: { id: "n6" },
        payload: { values: { "f-dir": "o-down" } },
        base: { exists: true, title: "当众揭穿", timePointId: "t5", values: { "f-dir": "o-up" } },
      }),
    );
    expect(tagsIn(row("n6"), "removed")).toEqual(["↗ 上行"]);
    expect(tagsIn(row("n6"), "added")).toEqual(["↘ 下行"]);
    expect(row("n6")?.dataset.liveMark).toBe("changed");
    expect(row("n6")!.querySelector("[data-live-label]")).toBeNull();
  });

  it("新添节点带字段值：那一行绿影照真行的样子带字段小标签（模板是它那条线的）", () => {
    openBook();
    pick(
      item({
        id: "pa1",
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: null, after_id: "n1" },
        payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "北衙抄档旧事", body: "", values: { "f-dir": "o-down" } },
        base: {},
      }),
    );
    expect(tagsIn(ghostOf("北衙抄档旧事"))).toEqual(["↘ 下行"]);
  });

  it("改故事线的设置：那条线的抬头底下一块，说清节点模板旧 → 新、字段旧 → 新，换模板会清掉值时那一句；别的线没有这一块", () => {
    openBook();
    pick(
      item({
        id: "sls1",
        kind: "story_line.settings",
        target: { id: "l1" },
        payload: { fields: [] },
        base: {
          exists: true,
          title: "主线",
          description: "",
          fields: [DIR],
          impact: { nodes: 1, fields: [{ id: "f-dir", name: "方向", nodes: 1 }], options: [] },
        },
      }),
    );
    const section = within(tree()).getByRole("region", { name: "主线" });
    const block = section.querySelector<HTMLElement>("[data-live-line-settings]");
    expect(block).not.toBeNull();
    const rowOf = (key: string) => block!.querySelector<HTMLElement>(`[data-live-line-setting="${key}"]`);
    expect(rowOf("template")?.querySelector('[data-diff="removed"]')?.textContent).toBe("自定义模板");
    expect(rowOf("template")?.querySelector('[data-diff="added"]')).toBeNull();
    expect(rowOf("templateFields")?.querySelector('[data-diff="removed"]')?.textContent).toBe("方向（单选：↗ 上行、↘ 下行）");
    expect(block!.querySelector("[data-live-line-settings-note]")?.textContent).toBe("采纳后会清掉 1 个节点上的值：「方向」1 个节点");
    expect(within(tree()).getByRole("region", { name: "北衙旧案" }).querySelector("[data-live-line-settings]")).toBeNull();
  });
});

describe("大纲 · live 的镜头", () => {
  const addUnderN3 = () =>
    item({
      id: "pa3",
      kind: "plan.node.add",
      target: { line_id: "l1", parent_id: "n3", after_id: "n4" },
      payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FB2", title: "火后清点", body: "" },
      base: { siblings: [{ id: "n4", title: "南市放火" }] },
    });

  /**
   * 证伪：镜头不展开（摊开那一份不叠到作者的折叠上，10-06 变异 M5）——红在挑了那一条之后的第一句（绿影落在收着的「青绫私信」底下，
   * 画不出来）。
   */
  it("落点在作者收着的节点底下：临时摊开，绿影看得见；live 一收，那个节点还是作者收着的样子", async () => {
    open();
    fireEvent.click(within(tree()).getByRole("button", { name: "收起「青绫私信」" }));
    expect(row("n4")).toBeNull();

    pick(addUnderN3());
    expect(tree().querySelector('[data-live-ghost="火后清点"]')).not.toBeNull();
    expect(order()).toEqual(["n1", "n2", "n7", "n3", "n4", "+火后清点", "n6"]);

    act(() => session().liveExit());
    await waitFor(() => expect(tree().querySelector('[data-live-ghost="火后清点"]')).toBeNull());
    expect(row("n4")).toBeNull();
    expect(within(tree()).getByRole("button", { name: "展开「青绫私信」" })).toBeInTheDocument();
  });

  it("只看「北衙旧案」时落点在主线：临时看主线；live 一收，回到作者选的「北衙旧案」", async () => {
    open();
    const rail = screen.getByRole("complementary", { name: "故事线" });
    fireEvent.click(within(rail).getByRole("button", { name: /^北衙旧案\s*\d*( 个节点)?$/ }));
    expect(within(tree()).queryByRole("region", { name: "主线" })).toBeNull();

    pick(moveN6());
    expect(within(tree()).getByRole("region", { name: "主线" })).toBeInTheDocument();
    expect(within(tree()).queryByRole("region", { name: "北衙旧案" })).toBeNull();

    act(() => session().liveExit());
    await waitFor(() => expect(within(tree()).queryByRole("region", { name: "主线" })).toBeNull());
    expect(within(tree()).getByRole("region", { name: "北衙旧案" })).toBeInTheDocument();
  });

  /**
   * 跨线挪动、只看一条线（作者 10-07，单子「目标线在当前胶囊筛选下看不见」那一种，fe 定）：原来那条线和目标那条线**两条一起临时摆出来**
   * （照「全部」那样分组），原位小签和新位绿影都看得见；live 一收回到作者选的那一条。
   */
  it("只看「主线」时跨线挪到「北衙旧案」：两条线临时一起摆；目标线收着也临时摊开；live 一收回到只看主线", async () => {
    open();
    const rail = screen.getByRole("complementary", { name: "故事线" });
    fireEvent.click(within(rail).getByRole("button", { name: /^主线\s*\d*( 个节点)?$/ }));
    expect(within(tree()).queryByRole("region", { name: "北衙旧案" })).toBeNull();

    pick(moveTo("n6", { line_id: "l2", parent_id: null, after_id: "n5" }, { line_id: "l1", parent_id: null, after_id: "n3" }));
    expect(within(tree()).getByRole("region", { name: "主线" })).toBeInTheDocument();
    expect(within(tree()).getByRole("region", { name: "北衙旧案" })).toBeInTheDocument();
    expect(moveTag("n6")).toBe("将挪到 北衙旧案 · 顶层");
    expect(order("北衙旧案")).toEqual(["n5", "+当众揭穿", "n8"]);
    // 胶囊上两条都按下（屏幕上摆着的就是这两条），「全部」没按下。
    expect(within(rail).getByRole("button", { name: /^主线\s*\d*( 个节点)?$/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(rail).getByRole("button", { name: /^北衙旧案\s*\d*( 个节点)?$/ })).toHaveAttribute("aria-pressed", "true");

    act(() => session().liveExit());
    await waitFor(() => expect(within(tree()).queryByRole("region", { name: "北衙旧案" })).toBeNull());
    expect(within(tree()).getByRole("region", { name: "主线" })).toBeInTheDocument();
  });

  it("看全部、目标那条线作者收着：临时摊开那条线；live 一收那条线还是收着", async () => {
    open();
    fireEvent.click(within(tree()).getByRole("button", { name: "收起故事线「北衙旧案」" }));
    expect(row("n5")).toBeNull();
    pick(moveTo("n6", { line_id: "l2", parent_id: null, after_id: "n5" }, { line_id: "l1", parent_id: null, after_id: "n3" }));
    expect(order("北衙旧案")).toEqual(["n5", "+当众揭穿", "n8"]);
    act(() => session().liveExit());
    await waitFor(() => expect(ghostOf("当众揭穿")).toBeNull());
    expect(row("n5")).toBeNull();
  });

  it("滚到那一行：往下挪落到它原位那一行、往上挪落到新位置那一行绿影（排在前面的那一处）；新添（不在书里）落到正看着的那一行绿影——走 landOn、只落大纲这一层，不调 scrollIntoView", async () => {
    const scrolled: Element[] = [];
    /*
      ~~装一个 `scrollIntoView` 记下「滚到了谁」、问滚到的是不是那一行~~：镜头 10-13 起走 `landOn`（离顶 72、只写大纲这一层的 `scrollTop`，
      CONTROL 定）。桩照旧装（jsdom 没有它），问的反过来——那一行上**一次都没调过**它：调了就是连带滚外面每一层可滚的祖先。
    */
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value(this: Element) {
        scrolled.push(this);
      },
    });
    onTestFinished(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });
    open();
    // 往下挪：青绫私信（2）挪到当众揭穿（3）后面——原位那一行排在前面。
    vi.mocked(landOn).mockClear();
    pick(moveTo("n3", { line_id: "l1", parent_id: null, after_id: "n6" }, { line_id: "l1", parent_id: null, after_id: "n1" }));
    await waitFor(() => expect(vi.mocked(landOn)).toHaveBeenCalledWith(row("n3"), tree()));
    expect(scrolled).not.toContain(row("n3"));

    // 往上挪：当众揭穿（3）挪到 1 后面——新位置那一行绿影排在原位那一行前面，落到它（~~原位那一行~~：摆到离顶 72 之后绿影滚出视野）。
    act(() => session().liveExit());
    vi.mocked(landOn).mockClear();
    pick(moveN6());
    const movedHere = () => ghostOf("当众揭穿")?.querySelector("[data-live-current]");
    await waitFor(() => expect(vi.mocked(landOn)).toHaveBeenCalledWith(movedHere(), tree()));
    expect(vi.mocked(landOn)).not.toHaveBeenCalledWith(row("n6"), tree());

    act(() => session().liveExit());
    vi.mocked(landOn).mockClear();
    pick(addUnderN3());
    const ghost = () => tree().querySelector('[data-live-ghost="火后清点"] [data-live-current]');
    await waitFor(() => expect(vi.mocked(landOn)).toHaveBeenCalledWith(ghost(), tree()));
    expect(scrolled).not.toContain(ghost());
  });
});

/**
 * live 停在「计划节点新增」那一条时，右边节点详情画**这个新节点**（作者 10-15：「这种节点的 diff 界面，故事线的节点详情仍然不会显示这个新增
 * 节点的内容」）。落点选中提议铸好的那个 id（`liveTarget.ts` 的 `placeOf`），详情认出它书里没有、正看着的那一条就是新添它，照提议画一份只读的绿的
 * （`liveNodeAddOf` → `ProposedNodeDetails`）；大纲那一行绿影标成选中。链上那一种（挂在待定的上级 / 新线上）在 `OutlineLiveChain.test.tsx`。
 */
describe("大纲 · live 停在新添的节点上：节点详情画它", () => {
  const DIR: FieldDef = {
    id: "f-dir",
    name: "方向",
    type: "single",
    options: [
      { id: "o-up", label: "↗ 上行" },
      { id: "o-down", label: "↘ 下行" },
    ],
  };
  const NOTE: FieldDef = { id: "f-note", name: "备注", type: "text", options: [] };
  /** 主线套着「方向」「备注」两格模板。 */
  const book: Work = { ...work, lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [DIR, NOTE] } : line)) };
  const openBook = () => {
    current = null;
    render(
      <SessionProvider work={book} initialSurface="plan">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
  };
  const MINTED = "01ARZ3NDEKTSV4RRFFQ69G5FC1";
  const BODY = "火起之前，巡夜司的火班已经在南市候着。\n沈砚认出了领头那个人。";
  const add = (payload: Record<string, unknown>, target: Record<string, unknown> = { line_id: "l1", parent_id: "n3", after_id: "n4" }) =>
    item({ id: "pa9", kind: "plan.node.add", target, payload: { id: MINTED, title: "火班先到", body: BODY, ...payload }, base: {} });
  const details = () => screen.getByRole("complementary", { name: "节点详情" });
  const marks = (root: Element | null | undefined, kind: "removed" | "added") =>
    Array.from(root?.querySelectorAll(`[data-diff="${kind}"]`) ?? []).map((one) => one.textContent).join("");

  it("落点选中提议铸好的 id；详情照提议画标题、摘要（从空到有，整格绿）、上级、字段值；没给的对应时间、对应正文空着；整份只读；绿影标成选中", () => {
    openBook();
    pick(add({ values: { "f-dir": "o-down", "f-note": "火班是北衙的人" } }));
    expect(session().nodeId).toBe(MINTED);
    expect(details().dataset.liveNodeAdd).toBe(MINTED);
    // 抬头：线名 · 提议新增（不印编号，没有删除）。
    expect(details().querySelector("header")?.textContent).toBe("主线·提议新增");
    // 标题、摘要：整格绿，没有红。
    const title = details().querySelector("[data-live-node-title]");
    expect(marks(title, "added")).toBe("火班先到");
    expect(marks(title, "removed")).toBe("");
    const body = details().querySelector("[data-live-node-body]");
    expect(body, "摘要那一格没画").not.toBeNull();
    expect(marks(body, "added")).toContain("火起之前，巡夜司的火班已经在南市候着。");
    expect(marks(body, "added")).toContain("沈砚认出了领头那个人。");
    expect(marks(body, "removed")).toBe("");
    expect(details().querySelector("[data-live-node-parent]")?.textContent).toBe("上级青绫私信");
    // 字段：单选那一格一枚绿的小标签；任意值那一格整段绿字。
    const dir = details().querySelector('[data-node-field="f-dir"]');
    expect(Array.from(dir?.querySelectorAll<HTMLElement>('[data-node-field-tag][data-diff="added"]') ?? []).map((one) => one.textContent)).toEqual(["↘ 下行"]);
    expect(marks(details().querySelector('[data-node-field="f-note"]'), "added")).toBe("火班是北衙的人");
    // 提议里没有的两格照新节点的样子空着。
    // 前面那个是时钟图标（`Glyph`，12-23 起是画的、不占字：UIPOLISH 2）。
    expect(within(details()).getByLabelText("对应时间").textContent).toBe("未指定");
    expect(within(details()).getByLabelText("对应时间").querySelector('[data-icon="clock"]')).not.toBeNull();
    expect(within(details()).getByText("还没有对应正文")).toBeInTheDocument();
    // 只读：没有能打字的框、没有能写的按钮（删除、＋ 添加、选时间）。点 diff 那几格是「在协作栏里看提议」（`LiveHit`），同别处的 diff。
    expect(within(details()).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(details()).queryAllByRole("button").filter((one) => one.getAttribute("aria-label") !== "在协作栏里看提议")).toHaveLength(0);
    // 大纲那一行绿影标成选中；书里那几行一行都不选中。
    expect(ghostOf("火班先到")?.querySelector("[data-live-selected]")).not.toBeNull();
    expect(tree().querySelectorAll('[role="treeitem"][aria-selected="true"]')).toHaveLength(0);
  });

  it("提议没给的格不编：摘要空着就是一个空框（只读），字段没填的说「未填」；挂在顶层的上级说「顶层」", () => {
    openBook();
    pick(add({ body: "" }, { line_id: "l1", parent_id: null, after_id: "n1" }));
    expect(details().dataset.liveNodeAdd).toBe(MINTED);
    expect(details().querySelector("[data-live-node-body]")).toBeNull();
    const summary = within(details()).getByRole("textbox", { name: "摘要" }) as HTMLTextAreaElement;
    expect(summary.value).toBe("");
    expect(summary.readOnly).toBe(true);
    expect(details().querySelector('[data-node-field="f-dir"]')?.textContent).toBe("方向未填");
    expect(details().querySelector('[data-node-field="f-note"]')?.textContent).toBe("备注未填");
    expect(details().querySelector("[data-live-node-parent]")?.textContent).toBe("上级顶层");
  });

  it("翻走（下一条落在同一页、不选中节点）：绿影还浅浅地画着，详情不再画它、绿影不再标成选中；退出 live 回到点卡之前选中的那一个", async () => {
    openBook();
    const before = session().nodeId;
    pick(add({}));
    expect(details().dataset.liveNodeAdd).toBe(MINTED);
    // 下一条：新添一条故事线——同一页、不选中节点（会话的 `nodeId` 还指着那个新节点）。
    pick(item({ id: "sl9", kind: "story_line.add", target: { after_id: "l2" }, payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FC2", title: "南市火案", color: "#d9822b" }, base: { siblings: ["l1", "l2"] } }));
    expect(session().nodeId).toBe(MINTED);
    expect(ghostOf("火班先到"), "走过的那一条该浅浅地留着").not.toBeNull();
    expect(ghostOf("火班先到")?.querySelector("[data-live-current]")).toBeNull();
    expect(ghostOf("火班先到")?.querySelector("[data-live-selected]")).toBeNull();
    expect(screen.queryByRole("complementary", { name: "节点详情" })).toBeNull();
    expect(screen.getByText("点大纲里的一个节点，这里显示它的详情。")).toBeInTheDocument();

    act(() => session().liveExit());
    await waitFor(() => expect(ghostOf("火班先到")).toBeNull());
    // ~~退出 live 也一样：详情不画~~——作者 10-29 起退出 live 回到点 ↗ 之前那一处（「这样退出之后又回到正常正文或者之前的界面」）：选中回到点卡之前那一个，详情画的是它，不是那个新节点。
    expect(session().nodeId).toBe(before);
    expect(before).not.toBe(MINTED);
    expect(details().dataset.liveNodeAdd).toBeUndefined();
  });
});
