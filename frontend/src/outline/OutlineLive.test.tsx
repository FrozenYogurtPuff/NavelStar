import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { isUnlocatable, liveTargetOf, type LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import { VariantA } from "../variants/VariantA";
import { workTextOf } from "../variants/VariantAWrite";

/**
 * live mode 在故事线大纲上（作者 10-06 第二步：「合并前必须补齐 live mode 的对比」）。旧节点树上那几条（新添 / 挪动 / 删除 / 改摘要 /
 * 对应正文 / 写不出去）照搬在 `variants/live-structure.test.tsx`；这里是大纲才有的那几件：
 *
 * - 影子**排在哪**：绿影跟在它那一组前一个节点（连它整棵子树）后面；挪动原位「挪走」、新位「挪到这里」。
 * - 删一个节点连子树：子树那几行跟着淡红。
 * - 改标题：标题那一格原地逐字。
 * - 只画这一行显示的格：对应正文小签关着时，这一行只说「改动」。
 * - 镜头：临时摊开、临时切线、滚到那一行——作者自己的折叠和过滤一格不改，live 一收就回去。
 *
 * 从真会话、真 `VariantA` 进去，落点是真的 `liveTargetOf`、影子是真的 `liveShadow.ts`（同 `live-structure.test.tsx`）。夹具：`l1` 主线 =
 * 1 沈砚入巡夜司（1.1 名册第三十七行、1.1.1 墨点是谁点的）、2 青绫私信（2.1 南市放火）、3 当众揭穿；`l2` 北衙旧案 = n5、n8。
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

function item(overrides: Partial<ChangeItemView>): ChangeItemView {
  return {
    id: "i1",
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

describe("大纲 · live 影子排在哪", () => {
  it("挪动：原位那一行说「挪走」（罩红），新位一行绿影「挪到这里」，排在 1 那一整棵后面、2 前面", () => {
    open();
    pick(moveN6());
    expect(order()).toEqual(["n1", "n2", "n7", "+当众揭穿", "n3", "n4", "n6"]);
    expect(row("n6")?.dataset.liveMark).toBe("removed");
    expect(within(row("n6")!).getByText("挪走")).toBeInTheDocument();
    const ghost = tree().querySelector<HTMLElement>('[data-live-ghost="当众揭穿"]')!;
    expect(within(ghost).getByText("挪到这里")).toBeInTheDocument();
  });

  it("挪走一个有子节点的：子树不淡红（它跟着一起挪过去，不是删）", () => {
    open();
    pick(item({ id: "pm2", kind: "plan.node.move", target: { id: "n3" }, payload: { after_id: "n6" }, base: { exists: true, parent_id: null, after_id: "n1" } }));
    expect(within(row("n3")!).getByText("挪走")).toBeInTheDocument();
    expect(row("n4")?.className).not.toContain("bg-[#f6e0e0]");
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
    for (const id of ["n2", "n7"]) expect(row(id)?.className).toContain("bg-[#f6e0e0]/45");
    expect(row("n3")?.className).not.toContain("bg-[#f6e0e0]");
  });
});

describe("大纲 · live 只画这一行显示的格", () => {
  /*
    AI 今天没有「改计划节点标题」这一类（`propose_plan_node` 只有 add / edit_body / move / remove），所以这一条手搭一个落点：同
    `liveShadow.ts` 对「原地改了名字那一格」交出来的那一份（`fields`，两头 `null`）。问的是大纲那一行画不画名字那一格的逐字 diff。
  */
  it("改标题：标题那一格原地逐字（红删绿增），那一格不再是能打字的框", () => {
    open();
    const target: LiveTarget = {
      itemId: "rename-n6",
      kind: "plan.node.rename",
      place: { page: "plan", planPane: "tree", lineId: "l1", nodeId: "n6" },
      paint: {
        of: "fields",
        subject: "n6",
        before: { title: { label: "标题", value: "当众揭穿" } },
        after: { title: { label: "标题", value: "当众拆穿" } },
        from: null,
        to: null,
      },
      drifted: false,
    };
    act(() => session().toggleChangePreview(target));
    const title = row("n6")!.querySelector<HTMLElement>("[data-live-title]");
    expect(title).not.toBeNull();
    expect(Array.from(title!.querySelectorAll('[data-diff="removed"]')).map((one) => one.textContent).join("")).toBe("揭");
    expect(Array.from(title!.querySelectorAll('[data-diff="added"]')).map((one) => one.textContent).join("")).toBe("拆");
    expect(within(row("n6")!).queryByRole("textbox", { name: "3 标题" })).toBeNull();
    // 名字那一格就在这一行上，红绿自己就是那句话。
    expect(row("n6")!.querySelector("[data-live-label]")).toBeNull();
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
    fireEvent.click(within(rail).getByRole("button", { name: /^北衙旧案\s*\d*$/ }));
    expect(within(tree()).queryByRole("region", { name: "主线" })).toBeNull();

    pick(moveN6());
    expect(within(tree()).getByRole("region", { name: "主线" })).toBeInTheDocument();
    expect(within(tree()).queryByRole("region", { name: "北衙旧案" })).toBeNull();

    act(() => session().liveExit());
    await waitFor(() => expect(within(tree()).queryByRole("region", { name: "主线" })).toBeNull());
    expect(within(tree()).getByRole("region", { name: "北衙旧案" })).toBeInTheDocument();
  });

  it("滚到那一行：挪动滚到它原位那一行；新添（不在书里）滚到正看着的那一行绿影", async () => {
    const scrolled: Element[] = [];
    // jsdom 不排版，没有 `scrollIntoView`：装一个记下「滚到了谁」，测完拿掉。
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
    pick(moveN6());
    await waitFor(() => expect(scrolled).toContain(row("n6")));

    act(() => session().liveExit());
    scrolled.length = 0;
    pick(addUnderN3());
    const ghost = () => tree().querySelector('[data-live-ghost="火后清点"] [data-live-current]');
    await waitFor(() => expect(scrolled).toContain(ghost()));
  });
});
