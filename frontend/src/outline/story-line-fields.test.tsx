import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WRITE_DELAY } from "../api/writeQueue";
import type { ChangeItemView } from "../api/writes";
import { FIELD_TEMPLATE_PRESETS } from "../fieldTemplates";
import { work } from "../fixture";
import { isUlid } from "../ids";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { FieldDef, Work } from "../types";
import { VariantA } from "../variants/VariantA";
import { workTextOf } from "../variants/VariantAWrite";
import { lineTemplateWords, OutlineWorkbench } from "./OutlineWorkbench";
import { stubPlanServer, type Sent } from "./planServer.testkit";

/**
 * 故事线的作用描述、节点模板（故事线设置）和节点详情里改字段值（C2 B 步，spec-c2-field-templates「三、故事线」「四、判据」）。
 *
 * 真会话 + 真大纲（`OutlineWorkbench`），写入落在 `planServer.testkit.ts` 的假后端上（照后端 `update_story_line` 的规矩：删有值的字段
 * 不带 `dropValues` 回 409、fields-impact 只算不写；`PATCH /plan-nodes` 的 `fieldValues` 按线的模板校验）。每一条都问「书里变成了什么」
 * （`server.line` / `server.node`）和「发了哪几笔」（`server.log`），不只看屏幕——乐观更新让屏幕先变。
 *
 * 种子：主线（l1）带一份节点模板——单选「方向」、单选「作用」、多选「标签」、任意值「期待卡」；1 沈砚入巡夜司（n1）方向下行、作用铺垫，
 * 2 青绫私信（n3）方向上行，3 当众揭穿（n6）一格没填。北衙旧案（l2）没有模板。
 */

const DIRECTION: FieldDef = {
  id: "fld-dir",
  name: "方向",
  type: "single",
  options: [
    { id: "opt-up", label: "↗ 上行" },
    { id: "opt-down", label: "↘ 下行" },
    { id: "opt-flat", label: "→ 平" },
  ],
};
const ROLE: FieldDef = {
  id: "fld-role",
  name: "作用",
  type: "single",
  options: [
    { id: "opt-setup", label: "铺垫" },
    { id: "opt-twist", label: "转折" },
  ],
};
const TAGS: FieldDef = {
  id: "fld-tags",
  name: "标签",
  type: "multi",
  options: [
    { id: "opt-a", label: "甲" },
    { id: "opt-b", label: "乙" },
    { id: "opt-c", label: "丙" },
  ],
};
const CARD: FieldDef = { id: "fld-card", name: "期待卡", type: "text", options: [] };

function fieldedBook(extra: Record<string, Record<string, string | string[]>> = {}): Work {
  const values: Record<string, Record<string, string | string[]>> = {
    n1: { "fld-dir": "opt-down", "fld-role": "opt-setup" },
    n3: { "fld-dir": "opt-up" },
    ...extra,
  };
  return {
    ...work,
    lines: work.lines.map((line) => (line.id === "l1" ? { ...line, fields: [DIRECTION, ROLE, TAGS, CARD] } : line)),
    nodes: work.nodes.map((node) => (values[node.id] === undefined ? node : { ...node, fieldValues: values[node.id] })),
  };
}

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = () => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

/** `whole`：挂整页（`VariantA`）——进 live 要协作格在（`toggleChangePreview` 认 `CollabDock`）。别的只挂大纲。 */
function open(book: Work = fieldedBook(), whole = false) {
  current = null;
  const server = stubPlanServer(book);
  render(
    <SessionProvider work={book} initialSurface="plan">
      <Probe />
      {whole ? <VariantA /> : <OutlineWorkbench />}
    </SessionProvider>,
  );
  return { server };
}

/** 写入链跑完：合并器攒字那一拍过去，排着的请求（连预检）都发出去、回来。 */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, WRITE_DELAY + 50)));
  await act(async () => {
    for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  current = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settingsDialog = () => screen.getByRole("dialog", { name: "故事线设置" });
const openSettings = (line = "主线") => fireEvent.click(screen.getByRole("button", { name: `设置故事线「${line}」` }));
const fieldGroup = (name: string) => within(settingsDialog()).getByRole("group", { name: `字段「${name}」` });
const details = () => screen.getByRole("complementary", { name: "节点详情" });
const row = (id: string) => document.querySelector<HTMLElement>(`[data-outline-row="${id}"]`)!;
/** 大纲那一行上的字段小标签，从左到右：[种类, 文字]。 */
const rowTags = (id: string) =>
  [...row(id).querySelectorAll<HTMLElement>("[data-node-field-tag]")].map((tag) => [tag.dataset.nodeFieldTag, tag.textContent]);

/*
  jsdom 不排版：拖手柄要的位置按 DOM 顺序摆出来（同 `field-template-editor.test.tsx` 的 `stubEditorLayout`）。字段那一层顶在 100、每个
  字段一块 60 高；一个字段的选项那一层顶在那一块顶上往下 36，每个选项一行 24 高。别的元素一律 0。
*/
function stubFieldLayout() {
  const box = (top: number, height: number) =>
    ({ left: 0, top, right: 400, bottom: top + height, width: 400, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const fieldTop = (field: Element) => 100 + [...document.querySelectorAll("[data-field-row]")].indexOf(field) * 60;
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches("[data-field-template-editor] > ul")) return box(100, 240);
    if (this.hasAttribute("data-field-row")) return box(fieldTop(this), 60);
    const field = this.closest("[data-field-row]");
    if (field === null) return box(0, 0);
    if (this.matches("ul")) return box(fieldTop(field) + 36, 72);
    if (!this.hasAttribute("data-option-row")) return box(0, 0);
    return box(fieldTop(field) + 36 + [...field.querySelectorAll("[data-option-row]")].indexOf(this) * 24, 24);
  });
}
const fieldMid = (index: number) => 100 + index * 60 + 30;
const optionMid = (fieldIndex: number, index: number) => 100 + fieldIndex * 60 + 36 + index * 24 + 12;

/** 发给这条线、带着模板的那几笔 PATCH。 */
const templateWrites = (server: ReturnType<typeof stubPlanServer>, lineId = "l1") =>
  server.log.filter(
    (one): one is Sent & { body: { fields: FieldDef[]; dropValues?: boolean } } =>
      one.method === "PATCH" && one.path === `/story-lines/${lineId}` && Array.isArray((one.body as { fields?: unknown }).fields),
  );
const nodeWrites = (server: ReturnType<typeof stubPlanServer>, id: string) =>
  server.log.filter((one) => one.method === "PATCH" && one.path === `/plan-nodes/${id}`);

function selectNode(id: string) {
  act(() => session().setNodeId(id));
}

/** live 正看着一条「挪节点」（大纲上画影子，会话的 live 锁上了）。 */
function pickLive() {
  const one: ChangeItemView = {
    id: "pm1",
    versionRootId: "pm1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "plan.node.move",
    target: { id: "n6" },
    payload: { after_id: "n1" },
    rationale: "因为",
    base: { exists: true, parent_id: null, after_id: "n3" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
  const target = liveTargetOf(one, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error(`夹具坏了：定位不住（${target.unlocatable}）`);
  act(() => session().toggleChangePreview(target));
  expect(session().liveLocked).toBe(true);
}

/* ==========================================================================
 * 故事线设置：作用描述、节点模板
 * ========================================================================== */

describe("故事线设置 · 作用描述、节点模板", () => {
  it("线抬头上那颗「设置」打开框：线名只读摆着；写作用描述走合并器，书里的线有了", async () => {
    const { server } = open(work);
    openSettings();
    const dialog = within(settingsDialog());
    // 线名只是摆着（改名不在这里）：不是输入框。
    expect(settingsDialog().querySelector("[data-story-line-name]")?.textContent).toBe("主线");
    expect(dialog.queryByRole("textbox", { name: "线名" })).toBeNull();

    const description = dialog.getByRole("textbox", { name: "作用描述" });
    expect(description).toHaveAttribute("placeholder", expect.stringContaining("期待账：记每个期待的埋和兑现"));
    fireEvent.change(description, { target: { value: "期" } });
    fireEvent.change(description, { target: { value: "期待账：记每个期待的埋和兑现" } });
    fireEvent.blur(description);
    await settle();

    expect(server.line("l1")?.description).toBe("期待账：记每个期待的埋和兑现");
    expect(session().planWork.lines.find((line) => line.id === "l1")?.description).toBe("期待账：记每个期待的埋和兑现");
    // 连着打的两下合成一笔。
    expect(server.log.filter((one) => one.method === "PATCH" && one.path === "/story-lines/l1")).toEqual([
      { method: "PATCH", path: "/story-lines/l1", body: { description: "期待账：记每个期待的埋和兑现" } },
    ]);
    expect(server.line("l2")?.description).toBe("");
  });

  it("套用预设「情绪折线」：书里的模板是两格单选，选项文字逐字是派单那几个；id 都是新铸的 ULID", async () => {
    const { server } = open(work);
    openSettings();
    fireEvent.change(within(settingsDialog()).getByRole("combobox", { name: "套用预设" }), { target: { value: "情绪折线" } });
    await settle();

    const saved = server.line("l1")!.fields;
    // 派单第二版「故事线」一节，逐字（不从 `FIELD_TEMPLATE_PRESETS` 取：那一份写岔了这里要红）。
    expect(saved.map((field) => ({ name: field.name, type: field.type, options: field.options.map((option) => option.label) }))).toEqual([
      { name: "方向", type: "single", options: ["↗ 上行", "↘ 下行", "→ 平"] },
      { name: "作用", type: "single", options: ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"] },
    ]);
    expect(saved.flatMap((field) => [field.id, ...field.options.map((option) => option.id)]).every(isUlid)).toBe(true);
    expect(templateWrites(server)).toHaveLength(1);
    expect(templateWrites(server)[0].body.dropValues).toBeUndefined();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 存下之后编辑器里摆的就是书里那一份（类型锁了）。
    expect(within(fieldGroup("方向")).getByText("单选")).toBeInTheDocument();
  });

  it("删一个有值的字段「方向」：先弹确认框、数对（两个节点）；取消一笔不发、值还在；再删、确认：书里模板少一格，那两个节点的值没了", async () => {
    const { server } = open();
    openSettings();
    fireEvent.click(within(settingsDialog()).getByRole("button", { name: "删掉字段「方向」" }));
    await settle();
    // 问过后端（只算不写）；模板一笔没发。
    expect(server.log.filter((one) => one.path === "/story-lines/l1/fields-impact")).toHaveLength(1);
    expect(templateWrites(server)).toEqual([]);
    const dialog = screen.getByRole("alertdialog", { name: "删掉有值的字段" });
    expect(dialog).toHaveTextContent("2 个节点上有这一格的值，删掉会一起清掉：「方向」2 个节点。");

    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // 设置框还开着，编辑器回到存着的那一份。
    expect(within(settingsDialog()).queryByRole("group", { name: "字段「方向」" })).not.toBeNull();
    expect(templateWrites(server)).toEqual([]);
    expect(server.line("l1")?.fields.map((field) => field.id)).toEqual(["fld-dir", "fld-role", "fld-tags", "fld-card"]);
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-down", "fld-role": "opt-setup" });
    expect(server.node("n3")?.fieldValues).toEqual({ "fld-dir": "opt-up" });

    fireEvent.click(within(settingsDialog()).getByRole("button", { name: "删掉字段「方向」" }));
    await settle();
    // 点「删掉」之前一笔都没发。
    expect(templateWrites(server)).toEqual([]);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删掉" }));
    await settle();

    const writes = templateWrites(server);
    expect(writes).toHaveLength(1);
    expect(writes[0].body.dropValues).toBe(true);
    expect(server.line("l1")?.fields.map((field) => field.id)).toEqual(["fld-role", "fld-tags", "fld-card"]);
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-role": "opt-setup" });
    expect(server.node("n3")?.fieldValues).toEqual({});
    // 会话里、大纲那一行上跟着清。
    expect(session().planWork.nodes.find((node) => node.id === "n3")?.fieldValues).toEqual({});
    expect(rowTags("n1")).toEqual([["option", "铺垫"]]);
    expect(rowTags("n3")).toEqual([]);
  });

  it("确认框里的数是后端算的：挪到别的线上、留着不显示的那一格也算（北衙旧案的一个节点还留着「方向」）", async () => {
    const { server } = open(fieldedBook({ n5: { "fld-dir": "opt-flat" } }));
    openSettings();
    fireEvent.click(within(settingsDialog()).getByRole("button", { name: "删掉字段「方向」" }));
    await settle();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("3 个节点上有这一格的值，删掉会一起清掉：「方向」3 个节点。");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删掉" }));
    await settle();
    expect(server.node("n5")?.fieldValues).toEqual({});
  });

  it("删一个有值的选项「铺垫」：同样先确认、说是哪个选项；没人填的字段「期待卡」直接存、不带 dropValues", async () => {
    const { server } = open();
    openSettings();
    fireEvent.click(within(fieldGroup("作用")).getByRole("button", { name: "删掉选项「铺垫」" }));
    await settle();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("1 个节点上有这一格的值，删掉会一起清掉：「作用」的选项「铺垫」1 个节点。");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "取消" }));
    await settle();
    expect(within(fieldGroup("作用")).getAllByLabelText("选项文字").map((input) => (input as HTMLInputElement).value)).toEqual(["铺垫", "转折"]);

    fireEvent.click(within(settingsDialog()).getByRole("button", { name: "删掉字段「期待卡」" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(templateWrites(server).map((write) => [write.body.fields.map((field) => field.id), write.body.dropValues])).toEqual([
      [["fld-dir", "fld-role", "fld-tags"], undefined],
    ]);
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-down", "fld-role": "opt-setup" });
  });

  it("拖六点手柄调先后：「期待卡」拖到最上面、「方向」的「→ 平」拖到第一个——存下去的模板就是新次序，值不动（单子 fe-deferred-batch 第 5 条）", async () => {
    const { server } = open();
    openSettings();
    stubFieldLayout();
    const drag = (name: string, fromY: number, toY: number) => {
      const grip = within(settingsDialog()).getByRole("button", { name: `拖动调整${name}的位置` });
      fireEvent.pointerDown(grip, { button: 0, clientX: 10, clientY: fromY });
      fireEvent.pointerMove(window, { clientX: 10, clientY: toY });
      fireEvent.pointerUp(window, { clientX: 10, clientY: toY });
    };
    drag("字段「期待卡」", fieldMid(3), fieldMid(0) - 10);
    await settle();
    // 「方向」现在是第 2 块；「→ 平」是它的第 3 个选项，拖到第一个上半截。
    drag("选项「→ 平」", optionMid(1, 2), optionMid(1, 0) - 6);
    await settle();
    expect(templateWrites(server).map((write) => write.body.fields.map((field) => field.id))).toEqual([
      ["fld-card", "fld-dir", "fld-role", "fld-tags"],
      ["fld-card", "fld-dir", "fld-role", "fld-tags"],
    ]);
    const saved = server.line("l1")?.fields ?? [];
    expect(saved.map((field) => field.id)).toEqual(["fld-card", "fld-dir", "fld-role", "fld-tags"]);
    expect(saved.find((field) => field.id === "fld-dir")?.options.map((option) => option.id)).toEqual(["opt-flat", "opt-up", "opt-down"]);
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-down", "fld-role": "opt-setup" });
  });

  it("改字段名、改选项文字：值不丢（按 id 存）——书里节点上的值一格不动，大纲那一行显示新文字", async () => {
    const { server } = open();
    openSettings();
    const name = within(fieldGroup("方向")).getByLabelText("字段名");
    fireEvent.change(name, { target: { value: "走向" } });
    fireEvent.blur(name);
    const down = within(fieldGroup("走向")).getAllByLabelText("选项文字")[1];
    fireEvent.change(down, { target: { value: "↘ 下坠" } });
    fireEvent.blur(down);
    await settle();

    expect(server.line("l1")?.fields.find((field) => field.id === "fld-dir")).toEqual({
      ...DIRECTION,
      name: "走向",
      options: [DIRECTION.options[0], { id: "opt-down", label: "↘ 下坠" }, DIRECTION.options[2]],
    });
    expect(templateWrites(server).every((write) => write.body.dropValues === undefined)).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-down", "fld-role": "opt-setup" });
    expect(server.node("n3")?.fieldValues).toEqual({ "fld-dir": "opt-up" });
    expect(rowTags("n1")).toEqual([
      ["option", "↘ 下坠"],
      ["option", "铺垫"],
    ]);
  });

  it("框里按 ⌘Z 是输入框自己的事：不冒到大纲去撤节点（大纲那一叠里有一步，也一笔不发）", async () => {
    const { server } = open();
    const title = screen.getByRole("textbox", { name: "3 标题" });
    fireEvent.change(title, { target: { value: "当众揭穿，夜" } });
    await settle();
    const before = server.log.length;
    openSettings();
    fireEvent.keyDown(within(settingsDialog()).getByRole("textbox", { name: "作用描述" }), { key: "z", metaKey: true });
    await settle();
    expect(server.log.slice(before)).toEqual([]);
    expect(server.node("n6")?.title).toBe("当众揭穿，夜");
  });

  it("Esc / 「完成」关框；关之前打着的字段名也存下（离开那一块才交的那一笔不丢）", async () => {
    const { server } = open();
    openSettings();
    const name = within(fieldGroup("期待卡")).getByLabelText("字段名");
    act(() => name.focus());
    fireEvent.change(name, { target: { value: "期待" } });
    fireEvent.keyDown(document, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog", { name: "故事线设置" })).toBeNull();
    expect(server.line("l1")?.fields.find((field) => field.id === "fld-card")?.name).toBe("期待");

    openSettings();
    fireEvent.click(within(settingsDialog()).getByRole("button", { name: "完成" }));
    expect(screen.queryByRole("dialog", { name: "故事线设置" })).toBeNull();
  });

  it("画着影子的时候：作用描述、模板都只读，按钮按不动，一笔不发", async () => {
    const { server } = open(fieldedBook(), true);
    pickLive();
    openSettings();
    const dialog = within(settingsDialog());
    expect(dialog.getByRole("textbox", { name: "作用描述" })).toHaveAttribute("readonly");
    expect(within(fieldGroup("方向")).getByLabelText("字段名")).toHaveAttribute("readonly");
    expect(dialog.getByRole("button", { name: "＋ 加字段" })).toBeDisabled();
    expect(dialog.getByRole("combobox", { name: "套用预设" })).toBeDisabled();
    fireEvent.change(dialog.getByRole("textbox", { name: "作用描述" }), { target: { value: "偷偷改" } });
    fireEvent.click(dialog.getByRole("button", { name: "删掉字段「方向」" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(server.log.filter((one) => one.path.startsWith("/story-lines"))).toEqual([]);
  });

  it("画着影子的时候打开：框顶上说一句为什么改不了（正在看提议、退出 live mode 再改）", () => {
    open(fieldedBook(), true);
    openSettings();
    expect(within(settingsDialog()).queryByText(/live mode 正在看提议/)).toBeNull();
    fireEvent.click(within(settingsDialog()).getByRole("button", { name: "完成" }));
    pickLive();
    openSettings();
    expect(within(settingsDialog()).getByText("live mode 正在看提议，这里先只能看；退出 live mode 再改。")).toBeInTheDocument();
  });

  it("入口一直看得见（作者 10-21「模板还有字段在前端无法修改」）：线名后面那枚小签写这条线的模板、点它打开设置框；齿轮不跟着「＋ 在末尾添节点」透明", () => {
    open();
    const chip = (lineId: string) => document.querySelector<HTMLElement>(`[data-line-template="${lineId}"]`)!;
    // 主线四格（方向、作用、标签、期待卡）不是哪个预设：自定义模板 · 4 个字段；北衙旧案没模板：「＋ 节点模板」。
    expect(chip("l1")).toHaveTextContent("自定义模板 · 4 个字段");
    expect(chip("l2")).toHaveTextContent("＋ 节点模板");
    // 平时就在（不靠悬停）：它和它外面那几层都不带透明。
    const faded = (element: HTMLElement | null) => {
      for (let at = element; at !== null; at = at.parentElement) if (at.className.toString().split(/\s+/).includes("opacity-0")) return true;
      return false;
    };
    expect(faded(chip("l1"))).toBe(false);
    expect(faded(screen.getByRole("button", { name: "设置故事线「主线」" }))).toBe(false);
    expect(faded(screen.getAllByRole("button", { name: "＋ 在末尾添节点" })[0])).toBe(true);
    fireEvent.click(chip("l2"));
    expect(settingsDialog().querySelector("[data-story-line-name]")?.textContent).toBe("北衙旧案");
  });

  it("小签上的字：同某个预设一样写预设名，别的「自定义模板 · N 个字段」，没模板「＋ 节点模板」", () => {
    const preset = FIELD_TEMPLATE_PRESETS[0];
    const fields: FieldDef[] = preset.fields.map((field, at) => ({
      id: `p${at}`,
      name: field.name,
      type: field.type,
      options: field.options.map((label, index) => ({ id: `p${at}-${index}`, label })),
    }));
    expect(lineTemplateWords(fields)).toBe(preset.name);
    expect(lineTemplateWords(fields.slice(1))).toBe(`自定义模板 · ${fields.length - 1} 个字段`);
    expect(lineTemplateWords([])).toBe("＋ 节点模板");
  });
});

/* ==========================================================================
 * 节点详情：改字段值
 * ========================================================================== */

describe("节点详情 · 字段值", () => {
  it("线没有模板：说一句「这条线还没有节点模板」，旁边那颗打开这条线的设置", () => {
    open(work);
    selectNode("n6");
    expect(within(details()).getByText("这条线还没有节点模板")).toBeInTheDocument();
    expect(within(details()).queryByRole("group")).toBeNull();
    fireEvent.click(within(details()).getByRole("button", { name: "设置节点模板" }));
    expect(settingsDialog().querySelector("[data-story-line-name]")?.textContent).toBe("主线");
  });

  it("线有模板：「字段」抬头右边一颗「编辑模板」，打开这条线的设置（作者 10-21：入口找不到）", () => {
    open();
    selectNode("n6");
    expect(within(details()).queryByRole("button", { name: "设置节点模板" })).toBeNull();
    fireEvent.click(within(details()).getByRole("button", { name: "编辑模板" }));
    expect(settingsDialog().querySelector("[data-story-line-name]")?.textContent).toBe("主线");
  });

  it("单选：选一个，书里那个节点的值是那个选项 id，大纲那一行的小标签跟着变；点「未填」那一格没了", async () => {
    const { server } = open();
    selectNode("n6");
    const direction = within(details()).getByRole("group", { name: "字段 方向" });
    expect(within(direction).getByRole("radio", { name: "未填" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(direction).getByRole("radio", { name: "↘ 下行" }));
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({ "fld-dir": "opt-down" });
    expect(within(direction).getByRole("radio", { name: "↘ 下行" })).toHaveAttribute("aria-checked", "true");
    expect(rowTags("n6")).toEqual([["option", "↘ 下行"]]);

    fireEvent.click(within(direction).getByRole("radio", { name: "未填" }));
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({});
    expect(rowTags("n6")).toEqual([]);
  });

  it("多选：勾两个（后勾的排在选项表前面），书里的顺序按选项表；取消一个发整格新数组", async () => {
    const { server } = open();
    selectNode("n6");
    const tags = within(details()).getByRole("group", { name: "字段 标签" });
    fireEvent.click(within(tags).getByRole("checkbox", { name: "丙" }));
    fireEvent.click(within(tags).getByRole("checkbox", { name: "甲" }));
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({ "fld-tags": ["opt-a", "opt-c"] });
    expect(rowTags("n6")).toEqual([
      ["option", "甲"],
      ["option", "丙"],
    ]);

    fireEvent.click(within(tags).getByRole("checkbox", { name: "甲" }));
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({ "fld-tags": ["opt-c"] });
    expect(within(tags).getByRole("checkbox", { name: "甲" })).toHaveAttribute("aria-checked", "false");
  });

  it("任意值：打字（连着几下合成一笔）书里有，小标签是那一段字；清空那一格没了", async () => {
    const { server } = open();
    selectNode("n6");
    const card = within(details()).getByRole("textbox", { name: "期待卡" });
    fireEvent.change(card, { target: { value: "3.10" } });
    fireEvent.change(card, { target: { value: "3.10 对症之药" } });
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({ "fld-card": "3.10 对症之药" });
    expect(nodeWrites(server, "n6")).toHaveLength(1);
    expect(rowTags("n6")).toEqual([["text", "3.10 对症之药"]]);

    fireEvent.change(card, { target: { value: "" } });
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({});
    expect(rowTags("n6")).toEqual([]);
  });

  it("只摆模板里的格子：挪过线留下的值（不在这条线的模板里）不显示，也不会被改掉", async () => {
    const { server } = open(fieldedBook({ n6: { "fld-elsewhere": "别的线上留下的值" } }));
    selectNode("n6");
    const shown = [...details().querySelectorAll<HTMLElement>("[data-node-field]")].map((one) => one.dataset.nodeField);
    expect(shown).toEqual(["fld-dir", "fld-role", "fld-tags", "fld-card"]);
    expect(details()).not.toHaveTextContent("别的线上留下的值");
    fireEvent.click(within(within(details()).getByRole("group", { name: "字段 作用" })).getByRole("radio", { name: "转折" }));
    await settle();
    expect(server.node("n6")?.fieldValues).toEqual({ "fld-elsewhere": "别的线上留下的值", "fld-role": "opt-twist" });
  });

  it("⌘Z 撤回改字段值（书里也回去）、⇧⌘Z 重做；原来没填的任意值撤回就是清掉", async () => {
    const { server } = open();
    selectNode("n1");
    fireEvent.click(within(within(details()).getByRole("group", { name: "字段 方向" })).getByRole("radio", { name: "→ 平" }));
    await settle();
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-flat", "fld-role": "opt-setup" });

    fireEvent.keyDown(details(), { key: "z", metaKey: true });
    await settle();
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-down", "fld-role": "opt-setup" });
    expect(rowTags("n1")).toEqual([
      ["option", "↘ 下行"],
      ["option", "铺垫"],
    ]);
    fireEvent.keyDown(details(), { key: "z", metaKey: true, shiftKey: true });
    await settle();
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-flat", "fld-role": "opt-setup" });

    // 任意值连着打的一段算一步：一下撤回到打字之前（原来没填 → 那一格没了）。
    const card = within(details()).getByRole("textbox", { name: "期待卡" });
    fireEvent.change(card, { target: { value: "期" } });
    fireEvent.change(card, { target: { value: "期待" } });
    await settle();
    fireEvent.keyDown(details(), { key: "z", metaKey: true });
    await settle();
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-flat", "fld-role": "opt-setup" });
    expect(card).toHaveValue("");
  });

  it("画着影子的时候：字段那一块点不动、打不进，一笔不发", async () => {
    const { server } = open(fieldedBook(), true);
    pickLive();
    // live 的镜头会选中它看着的那个节点：先进 live，再选 n1。
    selectNode("n1");
    expect(within(details()).getByRole("textbox", { name: "节点标题" })).toHaveValue("沈砚入巡夜司");
    const direction = within(details()).getByRole("group", { name: "字段 方向" });
    expect(within(direction).getByRole("radio", { name: "↗ 上行" })).toBeDisabled();
    fireEvent.click(within(direction).getByRole("radio", { name: "↗ 上行" }));
    const card = within(details()).getByRole("textbox", { name: "期待卡" });
    expect(card).toHaveAttribute("readonly");
    fireEvent.change(card, { target: { value: "偷偷改" } });
    await settle();
    expect(server.log.filter((one) => one.path.startsWith("/plan-nodes"))).toEqual([]);
    expect(server.node("n1")?.fieldValues).toEqual({ "fld-dir": "opt-down", "fld-role": "opt-setup" });
  });
});
