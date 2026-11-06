import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { templateProblem } from "../fieldTemplates";
import { work } from "../fixture";
import { isUlid } from "../ids";
import type { LiveTarget } from "../liveTarget";
import { SessionProvider, useSession, type Session } from "../session";
import type { CardCategory, FieldDef, Work } from "../types";
import { stubCardServer, type Sent } from "./cardServer.testkit";
import { VariantA } from "./VariantA";

/**
 * 设定卡分类的描述和字段（C2 A 步，spec-c2-field-templates「二、设定卡分类」「四、判据」）在作者界面上的判据：分类编辑页的描述、字段
 * （共用编辑组件）、删有值的字段 / 选项先确认、换分类那一句、卡片那一列每一行的字段值。
 *
 * 写入落在 `cardServer.testkit.ts` 的假后端上（照后端 `card_categories` / `cards` 的规矩：删有值的字段不带 `dropValues` 回 409、
 * fields-impact 只算不写、换分类同名同类型搬值）。问「书里变成了什么」（`server.*`）和屏幕上画了什么，两样都问。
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
  render(
    <SessionProvider work={book} initialSurface="world">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  return { server };
}

/** 写入排队发、预检是异步的、落定后读回分类清单——几轮宏任务跑完再断言（合并器那几笔先让它们出门，同失焦）。 */
async function settle() {
  await act(async () => {
    current?.flushCardWrites();
    for (let turn = 0; turn < 12; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

const worldMain = () => document.querySelector<HTMLElement>("[data-world-main]")!;
const list = () => document.querySelector<HTMLElement>("[data-world-list]")!;
const segment = (name: "分类" | "卡片") => screen.getByRole("tab", { name });
const categoryRow = (kind: "概念" | "关系", name: string) => screen.getByRole("button", { name: `${kind}分类 ${name}` });
const fieldGroup = (name: string) => within(worldMain()).getByRole("group", { name: `字段「${name}」` });
const cardRow = (id: string) => list().querySelector<HTMLElement>(`[data-setting-row="${id}"]`)!;
/** 卡片那一列那一行上摆的字段值（一行字）；没摆就是 `null`。 */
const rowValues = (id: string) => cardRow(id).querySelector("[data-card-field-values]")?.textContent ?? null;

function openCategory(name: string) {
  fireEvent.click(segment("分类"));
  fireEvent.click(categoryRow("概念", name));
}

/** 往分类那一格打一个名字、回车定下来。 */
function setCategory(name: string) {
  const field = within(worldMain()).getByLabelText("分类");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: name } });
  fireEvent.keyDown(field, { key: "Enter" });
}

/*
  jsdom 不排版：拖字段要的位置按 DOM 顺序摆出来（同 `field-template-editor.test.tsx` 的 `stubEditorLayout`）：字段那一层顶在 100、
  每个字段一块 60 高，别的元素一律 0。
*/
function stubFieldRows() {
  const box = (top: number, height: number) =>
    ({ left: 0, top, right: 400, bottom: top + height, width: 400, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches("[data-field-template-editor] > ul")) return box(100, 180);
    if (!this.hasAttribute("data-field-row")) return box(0, 0);
    return box(100 + [...document.querySelectorAll("[data-field-row]")].indexOf(this) * 60, 60);
  });
}
const fieldMid = (index: number) => 100 + index * 60 + 30;

/** 发给这个分类、带着字段表的那几笔 PATCH。 */
const fieldWrites = (server: ReturnType<typeof stubCardServer>, id: string) =>
  server.log.filter(
    (one): one is Sent & { body: { fields: FieldDef[]; dropValues?: boolean } } =>
      one.method === "PATCH" && one.path === `/card-categories/${id}` && Array.isArray((one.body as { fields?: unknown }).fields),
  );

/* ==========================================================================
 * 样例书：「人物」带三个字段，沈砚、程录事填了几格
 * ========================================================================== */

const SIDE: FieldDef = {
  id: "fld-side",
  name: "阵营",
  type: "single",
  options: [
    { id: "opt-good", label: "正派" },
    { id: "opt-evil", label: "反派" },
  ],
};
const REALM: FieldDef = { id: "fld-realm", name: "境界", type: "text", options: [] };
const TITLE: FieldDef = { id: "fld-title", name: "称号", type: "text", options: [] };

/**
 * - 沈砚（k1）：阵营最初就是正派；境界最初金丹、青绫抵司（t3）起元婴。
 * - 程录事（k5，青绫抵司起登场）：青绫抵司起阵营反派。
 * - 称号：谁都没填。
 * - 「势力」也有一个任意值「境界」（另一个 id）：沈砚换到势力，境界跟着搬过去，阵营留下。
 */
function fieldedBook(extra: { factionTemplate?: string; k1Description?: string } = {}): Work {
  const categories: CardCategory[] = work.cardCategories.map((one) =>
    one.name === "人物"
      ? { ...one, fields: [SIDE, REALM, TITLE] }
      : one.name === "势力"
        ? {
            ...one,
            template: extra.factionTemplate ?? one.template,
            fields: [{ id: "fld-faction-realm", name: "境界", type: "text", options: [] }],
          }
        : one,
  );
  return {
    ...work,
    cardCategories: categories,
    concepts: work.concepts.map((card) =>
      card.id === "k1"
        ? {
            ...card,
            description: extra.k1Description ?? card.description,
            fieldValues: { "fld-side": { "": "opt-good" }, "fld-realm": { "": "金丹", t3: "元婴" } },
          }
        : card.id === "k5"
          ? { ...card, fieldValues: { "fld-side": { t3: "opt-evil" } } }
          : card,
    ),
  };
}

/* ==========================================================================
 * 分类编辑页：描述、字段
 * ========================================================================== */

describe("分类的描述和字段 · 编辑页", () => {
  it("描述：打字走合并器，失焦发出去；书里的就是打的那一段", async () => {
    const { server } = open();
    openCategory("人物");
    const description = within(worldMain()).getByLabelText("分类描述");
    expect(description).toHaveValue("");
    fireEvent.change(description, { target: { value: "这一类记人：身份、立场、境界。" } });
    fireEvent.blur(description);
    await settle();
    expect(server.category("concept", "人物")?.description).toBe("这一类记人：身份、立场、境界。");
    expect(description).toHaveValue("这一类记人：身份、立场、境界。");
  });

  it("加两个字段（单选「阵营」两个选项、任意值「境界」）：存进去的就是那一份；不合规矩的草稿一笔都不发", async () => {
    const { server } = open();
    openCategory("人物");
    const main = within(worldMain());
    const add = () => fireEvent.click(main.getByRole("button", { name: "＋ 加字段" }));

    add();
    // 刚加出来、还没名字：组件里就地说那一句，编辑页不另报「挡下来了」（那一份根本没往会话里送）。
    expect(worldMain().querySelector("[data-template-problem]")?.textContent).toBe("第 1 个字段还没有名字。");
    expect(main.queryByRole("alert")).toBeNull();
    const name = main.getByLabelText("字段名");
    fireEvent.change(name, { target: { value: "阵营" } });
    fireEvent.change(main.getByRole("combobox", { name: "字段「阵营」的类型" }), { target: { value: "single" } });
    for (const label of ["正派", "反派"]) {
      fireEvent.click(within(fieldGroup("阵营")).getByRole("button", { name: "给字段「阵营」加选项" }));
      const options = within(fieldGroup("阵营")).getAllByLabelText("选项文字");
      const option = options[options.length - 1];
      fireEvent.change(option, { target: { value: label } });
      fireEvent.blur(option);
    }
    add();
    const realm = main.getAllByLabelText("字段名")[1];
    fireEvent.change(realm, { target: { value: "境界" } });
    fireEvent.blur(realm);
    await settle();

    const saved = server.category("concept", "人物")!.fields;
    expect(saved.map((field) => ({ name: field.name, type: field.type, options: field.options.map((option) => option.label) }))).toEqual([
      { name: "阵营", type: "single", options: ["正派", "反派"] },
      { name: "境界", type: "text", options: [] },
    ]);
    // id 都是铸的 ULID（后端只认 ULID）；会话里的那一份和书里一样。
    expect(saved.flatMap((field) => [field.id, ...field.options.map((option) => option.id)]).every(isUlid)).toBe(true);
    expect(session().planWork.cardCategories.find((one) => one.id === "cat-person")?.fields).toEqual(saved);
    // 草稿里有过空名字、空选项（刚加出来那一下）：那几份没发。发出去的每一份都合规矩。
    const writes = fieldWrites(server, "cat-person");
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) expect(templateProblem(write.body.fields)).toBeNull();
    // 存下之后「阵营」的类型锁了。
    expect(within(fieldGroup("阵营")).queryByRole("combobox")).toBeNull();
    expect(within(fieldGroup("阵营")).getByText("单选")).toBeInTheDocument();
  });

  it("换到别的分类再回来：手上没存的草稿（还没名字的新字段）扔掉，摆的是存着的那一份", async () => {
    const { server } = open(fieldedBook());
    openCategory("人物");
    fireEvent.click(within(worldMain()).getByRole("button", { name: "＋ 加字段" }));
    expect(within(worldMain()).queryByRole("group", { name: "第 4 个字段" })).not.toBeNull();
    fireEvent.click(categoryRow("概念", "势力"));
    expect(within(worldMain()).getAllByRole("group").map((one) => one.getAttribute("aria-label"))).toEqual(["字段「境界」"]);
    fireEvent.click(categoryRow("概念", "人物"));
    await settle();
    expect(within(worldMain()).getAllByRole("group").map((one) => one.getAttribute("aria-label"))).toEqual([
      "字段「阵营」",
      "字段「境界」",
      "字段「称号」",
    ]);
    expect(fieldWrites(server, "cat-person")).toEqual([]);
  });

  it("改字段名、改选项文字：值不丢（按 id 存）——书里卡上的值一格不动，卡片那一列那一行跟着显示新文字", async () => {
    const book = fieldedBook();
    const { server } = open(book);
    act(() => session().setWorldTimeId("t1"));
    const before = book.concepts.find((card) => card.id === "k1")!.fieldValues;
    openCategory("人物");
    const name = within(fieldGroup("阵营")).getByLabelText("字段名");
    fireEvent.change(name, { target: { value: "立场" } });
    fireEvent.blur(name);
    const good = within(fieldGroup("立场")).getAllByLabelText("选项文字")[0];
    fireEvent.change(good, { target: { value: "正道" } });
    fireEvent.blur(good);
    await settle();

    const saved = server.category("concept", "人物")!.fields;
    expect(saved.find((field) => field.id === "fld-side")).toEqual({
      id: "fld-side",
      name: "立场",
      type: "single",
      options: [
        { id: "opt-good", label: "正道" },
        { id: "opt-evil", label: "反派" },
      ],
    });
    expect(server.concept("k1")?.fieldValues).toEqual(before);
    expect(fieldWrites(server, "cat-person").every((write) => write.body.dropValues === undefined)).toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    fireEvent.click(segment("卡片"));
    expect(rowValues("k1")).toBe("正道·金丹");
  });
});

/* ==========================================================================
 * 删有值的字段 / 选项：先确认
 * ========================================================================== */

describe("分类的字段 · 删有值的格子先确认", () => {
  it("删「阵营」（两张卡填过）：确认框说「2 张卡上有这一格的值，删掉会一起清掉」；取消一笔不发、字段回来、值还在", async () => {
    const book = fieldedBook();
    const { server } = open(book);
    openCategory("人物");
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删掉字段「阵营」" }));
    await settle();
    // 问过后端（只算不写），字段表一笔没发。
    expect(server.log.filter((one) => one.path === "/card-categories/cat-person/fields-impact")).toHaveLength(1);
    expect(fieldWrites(server, "cat-person")).toEqual([]);
    const dialog = screen.queryByRole("alertdialog", { name: "删掉有值的字段" });
    expect(dialog).toHaveTextContent("2 张卡上有这一格的值，删掉会一起清掉：「阵营」2 张。");

    fireEvent.click(within(dialog!).getByRole("button", { name: "取消" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(worldMain()).queryByRole("group", { name: "字段「阵营」" })).not.toBeNull();
    expect(fieldWrites(server, "cat-person")).toEqual([]);
    expect(server.category("concept", "人物")?.fields.map((field) => field.id)).toEqual(["fld-side", "fld-realm", "fld-title"]);
    expect(server.concept("k1")?.fieldValues["fld-side"]).toEqual({ "": "opt-good" });
    expect(server.concept("k5")?.fieldValues["fld-side"]).toEqual({ t3: "opt-evil" });
  });

  it("删「阵营」点了「删除」：才发 `dropValues: true`；书里、会话里两张卡上的这一格都没了，别的格不动", async () => {
    const { server } = open(fieldedBook());
    openCategory("人物");
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删掉字段「阵营」" }));
    await settle();
    // 点「删除」之前一笔都没发。
    expect(fieldWrites(server, "cat-person")).toEqual([]);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删掉" }));
    await settle();
    const writes = fieldWrites(server, "cat-person");
    expect(writes).toHaveLength(1);
    expect(writes[0].body.dropValues).toBe(true);
    expect(writes[0].body.fields.map((field) => field.id)).toEqual(["fld-realm", "fld-title"]);
    expect(server.category("concept", "人物")?.fields.map((field) => field.id)).toEqual(["fld-realm", "fld-title"]);
    expect(server.concept("k1")?.fieldValues).toEqual({ "fld-realm": { "": "金丹", t3: "元婴" } });
    expect(server.concept("k5")?.fieldValues).toEqual({});
    expect(session().planWork.concepts.find((card) => card.id === "k1")?.fieldValues).toEqual({ "fld-realm": { "": "金丹", t3: "元婴" } });
    expect(within(worldMain()).queryByRole("group", { name: "字段「阵营」" })).toBeNull();
  });

  it("删一个有值的选项「反派」（一张卡填过）：同样先确认、数对；取消值还在；确认之后那一格清掉，「正派」那张不动", async () => {
    const { server } = open(fieldedBook());
    openCategory("人物");
    fireEvent.click(within(fieldGroup("阵营")).getByRole("button", { name: "删掉选项「反派」" }));
    await settle();
    expect(fieldWrites(server, "cat-person")).toEqual([]);
    expect(screen.queryByRole("alertdialog")).toHaveTextContent("1 张卡上有这一格的值，删掉会一起清掉：「阵营」的选项「反派」1 张。");
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "取消" }));
    await settle();
    expect(within(fieldGroup("阵营")).getAllByLabelText("选项文字").map((input) => (input as HTMLInputElement).value)).toEqual(["正派", "反派"]);
    expect(fieldWrites(server, "cat-person")).toEqual([]);
    expect(server.concept("k5")?.fieldValues["fld-side"]).toEqual({ t3: "opt-evil" });

    fireEvent.click(within(fieldGroup("阵营")).getByRole("button", { name: "删掉选项「反派」" }));
    await settle();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "删掉" }));
    await settle();
    const writes = fieldWrites(server, "cat-person");
    expect(writes.map((write) => write.body.dropValues)).toEqual([true]);
    // k5 只在时间点 t3 填过「反派」：那一行写成这一格的空值（单选 null），从 t3 起读到的是空（EXP-BATCH3 单 11 · T8，合同 `optionDrop`）。
    // ~~`{}`（那一行删掉）~~：删掉以后 t3 起读回更早的值。
    expect(server.concept("k5")?.fieldValues).toEqual({ "fld-side": { t3: null } });
    expect(server.concept("k1")?.fieldValues["fld-side"]).toEqual({ "": "opt-good" });
  });

  it("删没人填的字段「称号」：不弹框，直接存（不带 dropValues）", async () => {
    const { server } = open(fieldedBook());
    openCategory("人物");
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删掉字段「称号」" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    const writes = fieldWrites(server, "cat-person");
    expect(writes).toHaveLength(1);
    expect(writes[0].body.dropValues).toBeUndefined();
    expect(server.category("concept", "人物")?.fields.map((field) => field.id)).toEqual(["fld-side", "fld-realm"]);
  });

  it("拖「称号」的六点手柄到最上面：存下去的字段表就是新次序（一笔，书里跟着变；单子 fe-deferred-batch 第 5 条）", async () => {
    const { server } = open(fieldedBook());
    openCategory("人物");
    stubFieldRows();
    const grip = within(worldMain()).getByRole("button", { name: "拖动调整字段「称号」的位置" });
    fireEvent.pointerDown(grip, { button: 0, clientX: 10, clientY: fieldMid(2) });
    fireEvent.pointerMove(window, { clientX: 10, clientY: fieldMid(0) - 10 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: fieldMid(0) - 10 });
    await settle();
    expect(fieldWrites(server, "cat-person").map((one) => one.body.fields.map((field) => field.id))).toEqual([
      ["fld-title", "fld-side", "fld-realm"],
    ]);
    expect(server.category("concept", "人物")?.fields.map((field) => field.id)).toEqual(["fld-title", "fld-side", "fld-realm"]);
    expect(within(worldMain()).getAllByRole("group").map((one) => one.getAttribute("aria-label"))).toEqual([
      "字段「称号」", "字段「阵营」", "字段「境界」",
    ]);
  });

  it("预检没问到（网络）：说一句、草稿留着、一笔不发；「再试一次」问到了照常弹框", async () => {
    const { server } = open(fieldedBook());
    openCategory("人物");
    server.fail((sent) => sent.path.endsWith("/fields-impact"));
    fireEvent.click(within(worldMain()).getByRole("button", { name: "删掉字段「阵营」" }));
    await settle();
    expect(within(worldMain()).getByRole("alert")).toHaveTextContent("没问到有几张卡填了要删的这几格，先没存。");
    expect(within(worldMain()).queryByRole("group", { name: "字段「阵营」" })).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(fieldWrites(server, "cat-person")).toEqual([]);

    server.heal();
    const retry = within(worldMain()).queryByRole("button", { name: "再试一次" });
    expect(retry).not.toBeNull();
    fireEvent.click(retry!);
    await settle();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("2 张卡上有这一格的值");
  });
});

/* ==========================================================================
 * 换分类那一句
 * ========================================================================== */

describe("分类的字段 · 换分类那一句", () => {
  it("沈砚 人物 → 势力：只列填过、新分类里又没有同名同类型的格子（阵营）；境界搬过去不列，称号没填不列；值都留着", async () => {
    const { server } = open(fieldedBook());
    act(() => session().setConceptId("k1"));
    setCategory("势力");
    expect(screen.queryByRole("status")).toHaveTextContent("换成「势力」后，这几格不在新分类里：阵营（值留着，换回来还在）");
    const note = screen.getByRole("status");
    expect(note.querySelector("[data-fields-left-behind]")?.textContent).not.toMatch(/境界|称号/);
    // 新分类没有模板：模板那一句不说，也没有「撤回」。
    expect(note).not.toHaveTextContent("正文换成了");
    expect(within(note).queryByRole("button", { name: "撤回" })).toBeNull();
    // ⌘Z 只跟着模板那一句（那是换掉了作者的正文）：只留下格子时不抢 ⌘Z。
    fireEvent.keyDown(document.body, { key: "z", metaKey: true });
    await settle();
    expect(server.concept("k1")?.type).toBe("势力");
    expect(server.concept("k1")?.fieldValues["fld-side"]).toEqual({ "": "opt-good" });
    expect(server.concept("k1")?.fieldValues["fld-faction-realm"]).toEqual({ "": "金丹", t3: "元婴" });

    // 换回人物：势力的「境界」人物里有同名同类型的，不列；那一句收起来。阵营回来了。
    setCategory("人物");
    expect(screen.queryByRole("status")).toBeNull();
    act(() => session().setWorldTimeId("t1"));
    expect(rowValues("k1")).toBe("正派·金丹");
  });

  it("和模板那一句同时出现在同一处；接着在正文里打字，两句一起收起来", async () => {
    open(fieldedBook({ factionTemplate: "宗旨：\n人手：", k1Description: "" }));
    act(() => {
      session().setConceptId("k1");
      session().setWorldTimeId(null);
    });
    setCategory("势力");
    const note = screen.getByRole("status");
    expect(note).toHaveTextContent("正文换成了『势力』的模板");
    expect(note).toHaveTextContent("换成「势力」后，这几格不在新分类里：阵营（值留着，换回来还在）");
    fireEvent.change(within(worldMain()).getByLabelText("描述"), { target: { value: "宗旨：\n人手：\n北衙的人。" } });
    expect(screen.queryByRole("status")).toBeNull();
  });
});

/* ==========================================================================
 * 卡片那一列每一行的字段值
 * ========================================================================== */

/**
 * live：原地改沈砚的「境界」（`field:<id>` 那一格）。只问画面：`kind` 这一层不按它分岔，用早就在注册表里的 `card.fields`，不等判定层
 * 那一份（`card.field_values` 到这一份的那一段由判定层自己的测试钉着）。
 */
function realmLive(before: string, after: string): LiveTarget {
  return {
    itemId: "live-realm",
    kind: "card.fields",
    place: { page: "world", worldPane: "setting", settingView: "concept", conceptId: "k1", relationId: null },
    paint: {
      of: "fields",
      subject: "k1",
      before: { "field:fld-realm": { label: "境界", value: before } },
      after: { "field:fld-realm": { label: "境界", value: after } },
      from: null,
      to: null,
    },
    drifted: false,
  };
}

describe("分类的字段 · 卡片那一列的行", () => {
  it("每一行摆这张卡在作者正看着的那一刻的值：入司夜 金丹，青绫抵司 元婴；程录事青绫抵司起才有「反派」；没字段的行不摆", () => {
    open(fieldedBook());
    act(() => session().setWorldTimeId("t1"));
    expect(rowValues("k1")).toBe("正派·金丹");
    expect(rowValues("k5")).toBeNull();
    expect(rowValues("k2")).toBeNull();
    act(() => session().setWorldTimeId("t3"));
    expect(rowValues("k1")).toBe("正派·元婴");
    expect(rowValues("k5")).toBe("反派");
    // 行高不变：那一格截断、不折行；字段名在悬停里。
    const shown = cardRow("k1").querySelector<HTMLElement>("[data-row-field-values]")!;
    expect(shown.className).toContain("truncate");
    expect(shown.className).toContain("min-w-0");
    expect(cardRow("k1").querySelector('[data-field-name="境界"]')?.getAttribute("title")).toBe("境界：元婴");
  });

  it("live 原地改这一格：行上那一格旧的划掉、新的绿；画在行上了就不再另说「改动」", () => {
    open(fieldedBook());
    act(() => session().setWorldTimeId("t1"));
    act(() => session().toggleChangePreview(realmLive("金丹", "化神")));
    const shown = cardRow("k1").querySelector("[data-card-field-values]");
    expect(shown).not.toBeNull();
    expect([...shown!.querySelectorAll('[data-diff="removed"]')].map((one) => one.textContent)).toEqual(["金丹"]);
    expect([...shown!.querySelectorAll('[data-diff="added"]')].map((one) => one.textContent)).toEqual(["化神"]);
    expect(cardRow("k1").textContent).not.toContain("改动");
  });

  it("画着影子的时候：描述、字段都只读，按钮按不动，一笔不发", async () => {
    const { server } = open(fieldedBook());
    act(() => session().toggleChangePreview(realmLive("金丹", "化神")));
    openCategory("人物");
    const main = within(worldMain());
    expect(main.getByLabelText("分类描述")).toHaveAttribute("readonly");
    expect(within(fieldGroup("阵营")).getByLabelText("字段名")).toHaveAttribute("readonly");
    expect(main.getByRole("button", { name: "＋ 加字段" })).toBeDisabled();
    fireEvent.click(main.getByRole("button", { name: "删掉字段「阵营」" }));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(server.log.filter((one) => one.path.startsWith("/card-categories"))).toEqual([]);
  });
});
