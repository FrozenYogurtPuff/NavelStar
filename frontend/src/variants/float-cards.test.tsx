import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { refKey, resolveCard, type CardRef, type CardSource } from "../cardTemplates";
import { cardsBook, cardsSource, draftOfChapter3 } from "../cardTemplates.testkit";
import { floatLayoutKey, reloadFloatLayoutStore } from "../floatLayout";
import { SessionProvider, useSession, type Session } from "../session";
import type { PlanNode, Work } from "../types";
import { FloatCard, LINK_GROUP_FOLD } from "./FloatCard";
import { FloatWindows } from "./FloatWindows";

/**
 * 浮窗里的卡（F1，只读）：十一类每类一条渲染测试——**从画出来的卡上问**，不问适配器交回来的对象。某一类的适配器读错一格（设定卡
 * 描述读成初始而不是此刻、节拍那一截不读草稿、字数数的是存下的正文……），那一类这里红。
 *
 * 后半截从 session 一路走进浮窗：开卡、点链接在本标签页换卡、← 后退、卡被删了的占位、刷新之后还记得是哪张卡、全程一个请求都不发。
 * 真浏览器里那一遍在 `e2e/float-cards.spec.ts`。
 */

function renderCard(ref: CardRef, src: CardSource = cardsSource()) {
  const card = resolveCard(src, ref);
  if (card === null) throw new Error(`${refKey(ref)} 不在样例书里`);
  const onOpen = vi.fn();
  render(<FloatCard card={card} source={src} onOpen={onOpen} />);
  const root = document.querySelector<HTMLElement>(`[data-card="${refKey(ref)}"]`)!;
  return { root, onOpen };
}

/** 这一格作者读到的字（去掉这一格自己的名字）。 */
function fieldText(root: HTMLElement, key: string): string {
  const cell = root.querySelector<HTMLElement>(`[data-field="${key}"]`);
  if (cell === null) throw new Error(`卡上没有「${key}」这一格`);
  const label = cell.firstElementChild?.textContent ?? "";
  return (cell.textContent ?? "").slice(label.length).trim();
}

const linkIn = (root: HTMLElement, ref: CardRef) => root.querySelector<HTMLElement>(`[data-card-link="${refKey(ref)}"]`);
/** 链接小签上的名字（前面那个类的小图标不算）。 */
const chipText = (chip: HTMLElement | null) => chip?.querySelector("[data-card-link-label]")?.textContent ?? null;

function groupCards(root: HTMLElement, direction: "out" | "in", rel: string): string[] {
  const group = root.querySelector(`[data-card-links="${direction}"] [data-link-group="${rel}"]`);
  return [...(group?.querySelectorAll<HTMLElement>("[data-card-link]") ?? [])].map((chip) => chip.dataset.cardLink!);
}

const c3 = cardsBook.chapters.find((one) => one.id === "c3")!;
const b5 = c3.beats.find((one) => one.id === "b5")!;

describe("十一类，每类一条：画出来的就是这一类该读的那几格", () => {
  it("章：章名、位置（卷 · 全书第几章）、字数和正文**读草稿**、故事时间是一条链接", () => {
    const draft = draftOfChapter3();
    const { root } = renderCard({ kind: "chapter", id: "c3" });
    expect(fieldText(root, "title")).toBe("青绫纸");
    expect(fieldText(root, "where")).toBe("卷一 · 青绫 · 第 3 章");
    expect(chipText(linkIn(root.querySelector('[data-field="time"]')!, { kind: "timeNode", id: "t3" }))).toBe("青绫抵司");
    const body = root.querySelector('[data-field="text"] [data-card-manuscript]')!.textContent!;
    expect(body).toContain(draft.slice(b5.range!.start, b5.range!.end).trim().slice(0, 12));
    expect(body).not.toContain(c3.text.slice(b5.range!.start, b5.range!.end).trim().slice(0, 12));
  });

  it("章：字数数的是草稿，不是存下的那一份（草稿短得多时一眼看得出）", () => {
    const { root } = renderCard({ kind: "chapter", id: "c3" }, cardsSource({ drafts: { c3: "一二三\n四五" } }));
    expect(fieldText(root, "count")).toBe("5 字");
    const paragraphs = [...root.querySelectorAll('[data-card-manuscript] p')].map((p) => p.textContent);
    expect(paragraphs).toEqual(["一二三", "四五"]);
  });

  it("章纲：抬头是「第 N 章 章名」，正文是这一章的章纲（不是卷纲、不是正文）", () => {
    const { root } = renderCard({ kind: "chapterOutline", id: "c1" });
    expect(within(root).getByRole("heading", { level: 2 }).textContent).toBe("第1章 入司");
    expect(fieldText(root, "outline")).toBe("沈砚入巡夜司，第一次摸到青绫纸。");
  });

  it("卷：卷名、卷纲（两行都在）", () => {
    const { root } = renderCard({ kind: "volume", id: "v1" });
    expect(fieldText(root, "title")).toBe("卷一 · 青绫");
    expect(fieldText(root, "outline")).toBe("青绫纸这条线从入司铺到认纸，收在南衙认账。\n沈砚从查案的人变成被查的人。");
  });

  it("节拍：名、所在章、颜色、这一拍的正文**读草稿**那一截、篇幅按那一截数", () => {
    const draft = draftOfChapter3();
    const excerpt = draft.slice(b5.range!.start, b5.range!.end);
    const { root } = renderCard({ kind: "beat", id: "b5" });
    expect(fieldText(root, "title")).toBe("未拆的信");
    expect(fieldText(root, "chapter")).toBe("第3章 青绫纸");
    expect(fieldText(root, "color")).toBe(b5.color);
    const shown = root.querySelector('[data-field="excerpt"] [data-card-manuscript]')!.textContent!;
    expect(shown.replace(/\s/g, "")).toBe(excerpt.replace(/\s/g, ""));
    expect(shown).toContain("笺");
    const paragraphs = excerpt.split(/\n(?:[\t ]*\n)*/).filter((one) => one !== "").length;
    expect(fieldText(root, "size")).toBe(`${paragraphs} 段 · ${excerpt.replace(/\s/g, "").length} 字`);
  });

  it("节拍还没落在正文里（范围是空的）：说一声，不拿别处的字充数", () => {
    const unplaced: Work = {
      ...cardsBook,
      chapters: cardsBook.chapters.map((one) =>
        one.id === "c3" ? { ...one, beats: one.beats.map((beat) => (beat.id === "b5" ? { ...beat, range: null } : beat)) } : one,
      ),
    };
    const { root } = renderCard({ kind: "beat", id: "b5" }, cardsSource({ work: unplaced }));
    expect(fieldText(root, "excerpt")).toContain("这一拍还没落在正文里。");
    expect(fieldText(root, "size")).toBe("还没落在正文里");
  });

  it("故事线：线名、颜色、这条线上有几个节点", () => {
    const { root } = renderCard({ kind: "line", id: "l1" });
    expect(fieldText(root, "title")).toBe("主线");
    expect(fieldText(root, "color")).toBe("#b45309");
    expect(fieldText(root, "count")).toBe("6 个");
  });

  it("计划节点：标题、时间（链接）、正文、对应正文（每一处一条，按先后）", () => {
    const { root } = renderCard({ kind: "planNode", id: "n8" });
    expect(fieldText(root, "title")).toBe("核心诡计 · 青绫辨伪");
    expect(fieldText(root, "body")).toBe("同一手法要用五次，读者第五次才该看懂。");
    expect(chipText(linkIn(root.querySelector('[data-field="time"]')!, { kind: "timeNode", id: "t5" }))).toBe("结案前夜");
    const refs = [...root.querySelectorAll<HTMLElement>('[data-field="textRefs"] [data-card-link]')];
    expect(refs.map(chipText)).toEqual([
      "第1章 入司 · 名册",
      "第2章 名册 · 旧档",
      "第3章 青绫纸 – 第4章 南市",
      "第6章 对质",
      "第8章 认纸",
    ]);
    expect(refs.map((chip) => chip.dataset.cardLink)).toEqual(["beat:b2", "beat:b3", "chapter:c3", "chapter:c6", "chapter:c8"]);
  });

  it("时间轴：时间点的标题、种类、说明；文件夹说自己是一段时间", () => {
    const { root } = renderCard({ kind: "timeNode", id: "t3" });
    expect(fieldText(root, "title")).toBe("青绫抵司");
    expect(fieldText(root, "kind")).toBe("时间点");
    expect(fieldText(root, "description")).toBe("北衙旧纸出现在他手里。界限被第一次试探。");
    const folder = renderCard({ kind: "timeNode", id: "sf3" }).root;
    expect(fieldText(folder, "kind")).toBe("文件夹（一段时间）");
  });

  // ~~「类型、别名、称谓」~~：作者 10-06 那一格叫「分类」，称谓删了。
  it("设定卡：描述读的是**此刻**那一版（不是初始）；分类、别名、登场 / 退场，没有称谓", () => {
    const k1 = cardsBook.concepts.find((one) => one.id === "k1")!;
    const { root } = renderCard({ kind: "concept", id: "k1" });
    expect(fieldText(root, "title")).toBe("沈砚");
    expect(fieldText(root, "type")).toBe("人物");
    expect(fieldText(root, "aliases")).toBe("沈夜官");
    const text = root.querySelector("[data-card-tensed-text]")!.textContent;
    expect(text).toBe(k1.snapshots.t3);
    expect(text).not.toBe(k1.description);
    expect(root.querySelector("[data-card-moment]")!.getAttribute("data-card-moment")).toBe("t3");
    // ~~称谓那一格（「程录事 叫 沈砚：沈夜官」）~~：作者 10-06「彻底删除称谓字段」。
    expect(root.querySelector('[data-field="addressForms"]')).toBeNull();
    expect(root.textContent).not.toContain("称谓");
    expect(fieldText(root, "existsFrom")).toContain("一开始就在");
    const k5 = renderCard({ kind: "concept", id: "k5" }).root;
    expect(linkIn(k5.querySelector('[data-field="existsFrom"]')!, { kind: "timeNode", id: "t3" })).not.toBeNull();
    expect(linkIn(k5.querySelector('[data-field="existsUntil"]')!, { kind: "timeNode", id: "t5" })).not.toBeNull();
  });

  it("设定卡：此刻是初始（光标还在最前面）时读初始；在卡自己的版本轴上点另一刻，只换这张卡的字", () => {
    const k1 = cardsBook.concepts.find((one) => one.id === "k1")!;
    const { root } = renderCard({ kind: "concept", id: "k1" }, cardsSource({ nowTimeId: null }));
    expect(root.querySelector("[data-card-tensed-text]")!.textContent).toBe(k1.description);
    // 站在初始时，时间轴上的文件夹都折着；一层层展开到「青绫抵司」。
    fireEvent.click(within(root).getByRole("button", { name: "展开 卷一 · 青绫" }));
    fireEvent.click(within(root).getByRole("button", { name: "展开 青绫案发" }));
    fireEvent.click(within(root).getByRole("button", { name: "查看 青绫抵司 · 更新" }));
    expect(root.querySelector("[data-card-tensed-text]")!.textContent).toBe(k1.snapshots.t3);
  });

  // 作者 10-06：分类（卡上的小标签）和值（线上的字）两格分开。~~「A →类型→ B」、类型~~。
  it("关系卡：抬头「A →值→ B」、两端是链接、分类、值、方向、描述读此刻、登场 / 退场", () => {
    const rel1 = cardsBook.relations.find((one) => one.id === "rel1")!;
    const { root } = renderCard({ kind: "relation", id: "rel1" });
    expect(within(root).getByRole("heading", { level: 2 }).textContent).toBe("沈砚 →怀疑→ 程录事");
    const ends = [...root.querySelectorAll<HTMLElement>('[data-field="ends"] [data-card-link]')];
    expect(ends.map((chip) => [chip.dataset.cardLink, chipText(chip)])).toEqual([
      ["concept:k1", "沈砚"],
      ["concept:k5", "程录事"],
    ]);
    expect(fieldText(root, "type")).toBe("未分类");
    expect(fieldText(root, "value")).toBe("怀疑");
    expect(fieldText(root, "directed")).toBe("有向 →");
    expect(root.querySelector("[data-card-tensed-text]")!.textContent).toBe(rel1.snapshots.t3);
    expect(linkIn(root.querySelector('[data-field="existsFrom"]')!, { kind: "timeNode", id: "t3" })).not.toBeNull();
    expect(linkIn(root.querySelector('[data-field="existsUntil"]')!, { kind: "timeNode", id: "t5" })).not.toBeNull();
  });

  it("参考资料：标题、用于…、正文", () => {
    const { root } = renderCard({ kind: "material", id: "m1" });
    expect(fieldText(root, "title")).toBe("唐代巡夜职掌摘录");
    expect(fieldText(root, "useWhen")).toBe("写值夜程序、报火旧例");
    expect(fieldText(root, "body")).toBe("夜漏尽，街使巡行。火起则先告左右巡，再告金吾。文官私第，非诏不得入。");
  });

  it("写作守则：抬头「守则 · 首行」、正文、启用；空的那一条叫「第 2 条写作守则」、停用", () => {
    const { root } = renderCard({ kind: "writingRule", id: "r1" });
    expect(within(root).getByRole("heading", { level: 2 }).textContent).toBe("守则 · 不写心理独白。");
    expect(fieldText(root, "text")).toBe("不写心理独白。\n动作和对白替人物说话。");
    expect(fieldText(root, "enabled")).toBe("启用中");
    const r2 = renderCard({ kind: "writingRule", id: "r2" }).root;
    expect(within(r2).getByRole("heading", { level: 2 }).textContent).toBe("第 2 条写作守则");
    expect(fieldText(r2, "enabled")).toBe("停用了");
  });
});

describe("卡片底部：「链到」「被链到」", () => {
  it("章卡：链到按说法分组；被链到里是指着它的计划节点；点一条交出那张卡", () => {
    const { root, onOpen } = renderCard({ kind: "chapter", id: "c3" });
    expect(groupCards(root, "out", "在卷")).toEqual(["volume:v1"]);
    expect(groupCards(root, "out", "节拍")).toEqual(["beat:b4", "beat:b5", "beat:b6"]);
    expect(groupCards(root, "in", "对应正文")).toEqual(["planNode:n3", "planNode:n8"]);
    fireEvent.click(root.querySelector('[data-card-links="out"] [data-card-link="beat:b5"]')!);
    expect(onOpen.mock.calls.at(-1)?.[0]).toEqual({ kind: "beat", id: "b5" });
  });

  it(`一组超过 ${LINK_GROUP_FOLD} 条先收起，点开看全部，再点收起`, () => {
    const extra: PlanNode[] = Array.from({ length: 9 }, (_, index) => ({
      id: `extra-${index}`,
      lineId: "l2",
      parentId: null,
      position: 10 + index,
      title: `同一夜 ${index + 1}`,
      body: "",
      textRefs: [],
      timePointId: "t1",
      fieldValues: {},
    }));
    const crowded: Work = { ...cardsBook, nodes: [...cardsBook.nodes, ...extra] };
    const { root } = renderCard({ kind: "timeNode", id: "t1" }, cardsSource({ work: crowded }));
    const group = () => root.querySelector<HTMLElement>('[data-card-links="in"] [data-link-group="时间"]')!;
    // n1、n8 那一处、再加九个 = 11。
    expect(group().querySelector("div")!.textContent).toContain("11");
    expect(groupCards(root, "in", "时间")).toHaveLength(LINK_GROUP_FOLD);
    fireEvent.click(within(group()).getByRole("button", { name: "再显示 3 条" }));
    expect(groupCards(root, "in", "时间")).toHaveLength(11);
    fireEvent.click(within(group()).getByRole("button", { name: "收起" }));
    expect(groupCards(root, "in", "时间")).toHaveLength(LINK_GROUP_FOLD);
  });
});

/* ———————————————————————————— 从 session 一路走进浮窗 ———————————————————————————— */

function mount(book: Work = cardsBook) {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  const view = render(
    <SessionProvider work={book}>
      <Probe />
      <FloatWindows />
    </SessionProvider>,
  );
  return { view, session: () => captured! };
}

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];
const body = (frame: HTMLElement) => frame.querySelector<HTMLElement>("[data-float-body]")!;
const shownCard = (frame: HTMLElement) => body(frame).querySelector<HTMLElement>("[data-card]")?.dataset.card ?? null;
const tabTitles = (frame: HTMLElement) => within(frame).getAllByRole("tab").map((tab) => tab.textContent);

function newWindow(): HTMLElement {
  if (list() === null) fireEvent.click(launcher());
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  return frames().at(-1)!;
}

/**
 * 从目录侧栏开一张卡（F2 起；F1 那一版是空白标签页里的临时清单）：侧栏收着先点 ☰，那一组折着先摊开组头，再点那一行。
 * 普通的一下 = 在当前标签页打开。
 */
function openFromIndex(frame: HTMLElement, ref: CardRef) {
  if (frame.querySelector("[data-float-sidebar]") === null) {
    fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
  }
  const sidebar = () => frame.querySelector<HTMLElement>("[data-float-sidebar]")!;
  const row = () => sidebar().querySelector<HTMLElement>(`button[data-row-id="${refKey(ref)}"]`);
  if (row() === null) fireEvent.click(sidebar().querySelector<HTMLElement>(`[data-row-id="group:${ref.kind}"]`)!);
  if (row() === null) throw new Error(`目录里没有 ${refKey(ref)}`);
  fireEvent.click(row()!);
}

function follow(frame: HTMLElement, direction: "out" | "in", rel: string, ref: CardRef) {
  const chip = body(frame).querySelector<HTMLElement>(
    `[data-card-links="${direction}"] [data-link-group="${rel}"] [data-card-link="${refKey(ref)}"]`,
  );
  if (chip === null) throw new Error(`「${direction === "out" ? "链到" : "被链到"} · ${rel}」里没有 ${refKey(ref)}`);
  fireEvent.click(chip);
}

const back = (frame: HTMLElement) => within(body(frame)).getByRole("button", { name: "后退" });

describe("浮窗里开卡（从 session 走一遍）", () => {
  it("空白标签页 → 开章卡 → 点两次链接 → 后退两次回到章卡；再退回到空白标签页，← 变灰；标签名一路是卡名", () => {
    mount();
    const frame = newWindow();
    expect(body(frame).querySelector("[data-float-blank]")).not.toBeNull();
    expect(back(frame)).toBeDisabled();

    openFromIndex(frame, { kind: "chapter", id: "c3" });
    expect(shownCard(frame)).toBe("chapter:c3");
    expect(tabTitles(frame)).toEqual(["第3章 青绫纸"]);

    follow(frame, "out", "节拍", { kind: "beat", id: "b5" });
    expect(shownCard(frame)).toBe("beat:b5");
    expect(tabTitles(frame)).toEqual(["未拆的信"]);
    // 被链到里有那一章（它的「节拍」指着这一拍），还有落在这一拍上的计划节点。
    expect(groupCards(body(frame), "in", "节拍")).toEqual(["chapter:c3"]);
    expect(groupCards(body(frame), "in", "对应正文")).toEqual(["planNode:n5"]);

    follow(frame, "in", "对应正文", { kind: "planNode", id: "n5" });
    expect(shownCard(frame)).toBe("planNode:n5");
    // 同一个标签页里换卡，不多开一个。
    expect(within(frame).getAllByRole("tab")).toHaveLength(1);

    fireEvent.click(back(frame));
    expect(shownCard(frame)).toBe("beat:b5");
    fireEvent.click(back(frame));
    expect(shownCard(frame)).toBe("chapter:c3");
    expect(tabTitles(frame)).toEqual(["第3章 青绫纸"]);
    fireEvent.click(back(frame));
    expect(body(frame).querySelector("[data-float-blank]")).not.toBeNull();
    expect(back(frame)).toBeDisabled();
  });

  it("「←」一个标签页一摞：另一个标签页里的跳转不进这一摞", () => {
    mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "chapter", id: "c1" });
    fireEvent.click(within(frame).getByRole("button", { name: "新标签页" }));
    openFromIndex(frame, { kind: "material", id: "m1" });
    fireEvent.click(within(frame).getAllByRole("tab")[0]);
    expect(shownCard(frame)).toBe("chapter:c1");
    fireEvent.click(back(frame));
    expect(body(frame).querySelector("[data-float-blank]")).not.toBeNull();
    fireEvent.click(within(frame).getAllByRole("tab")[1]);
    expect(shownCard(frame)).toBe("material:m1");
  });

  it("全程零写入：开卡、点链接、后退、在卡的版本轴上换一刻——一个请求都不发；世界观页那一条时刻不动", () => {
    const fetchSpy = vi.mocked(globalThis.fetch);
    const { session } = mount();
    fetchSpy.mockClear();
    const worldBefore = session().worldTimeId;
    const frame = newWindow();
    openFromIndex(frame, { kind: "concept", id: "k1" });
    fireEvent.click(within(body(frame)).getByRole("button", { name: "查看 初始 · 更新" }));
    expect(body(frame).querySelector("[data-card-moment]")!.getAttribute("data-card-moment")).toBe("");
    expect(session().worldTimeId).toBe(worldBefore);
    // ~~先顺着「称谓涉及」到 k5~~（称谓 10-06 删了）：改走关系那一条——k1 被 rel1「连着」，rel1 再连到 k5。
    follow(frame, "in", "连着", { kind: "relation", id: "rel1" });
    follow(frame, "out", "连着", { kind: "concept", id: "k5" });
    fireEvent.click(back(frame));
    fireEvent.click(back(frame));
    expect(shownCard(frame)).toBe("concept:k1");
    expect(fetchSpy).not.toHaveBeenCalled();
    // 写入队列一次都没排过（排过就不是 idle：saving / saved / error）。
    expect(session().saveStatus).toBe("idle");
  });

  it("卡被删了：标签页不关、窗口不关，就地说「已经不在了（原来是……）」；标签名划掉；可以关掉它，也可以另挑一张", () => {
    const { session } = mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "material", id: "m1" });
    fireEvent.click(within(frame).getByRole("button", { name: "新标签页" }));
    fireEvent.click(within(frame).getAllByRole("tab")[0]);
    act(() => session().deleteMaterial("m1"));

    expect(frames()).toHaveLength(1);
    expect(within(frame).getAllByRole("tab")).toHaveLength(2);
    const gone = body(frame).querySelector<HTMLElement>("[data-card-gone]")!;
    expect(gone.textContent).toContain("这张卡已经不在了（原来是「唐代巡夜职掌摘录」）");
    expect(frame.querySelector("[data-float-tab][data-gone]")).not.toBeNull();
    expect(tabTitles(frame)[0]).toBe("唐代巡夜职掌摘录");

    fireEvent.click(within(gone).getByRole("button", { name: "从目录另挑一张" }));
    expect(body(frame).querySelector("[data-float-blank]")).not.toBeNull();
    fireEvent.click(back(frame));
    expect(body(frame).querySelector("[data-card-gone]")).not.toBeNull();
    fireEvent.click(within(body(frame)).getByRole("button", { name: "关掉这个标签页" }));
    expect(within(frame).getAllByRole("tab")).toHaveLength(1);
  });

  it("刷新之后：窗口在列表里（最小化），点开，标签页还是那张卡；列表那一行印的是卡名", () => {
    const { view } = mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "chapter", id: "c3" });
    follow(frame, "out", "故事时间", { kind: "timeNode", id: "t3" });
    const id = frame.dataset.floatWindow!;
    const saved = JSON.parse(window.localStorage.getItem(floatLayoutKey(cardsBook.packageName)) ?? "null");
    expect(saved.windows[0].tabs[0]).toMatchObject({ card: { kind: "timeNode", id: "t3" }, title: "青绫抵司" });

    view.unmount();
    reloadFloatLayoutStore();
    mount();
    fireEvent.click(launcher());
    const row = list()!.querySelector<HTMLElement>(`[data-float-row="${id}"]`)!;
    expect(row.querySelector("[data-float-row-title]")!.textContent).toBe("青绫抵司");
    fireEvent.click(row.querySelector("[data-float-row-main]")!);
    const again = frames().find((one) => one.dataset.floatWindow === id)!;
    expect(shownCard(again)).toBe("timeNode:t3");
    // ← 不存盘：刷新之后是空的。
    expect(back(again)).toBeDisabled();
  });

  it("换书各是各的：另一本书（包名不同）打开时看不到这一本的窗口，回来这一本的还在", () => {
    const first = mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "chapter", id: "c3" });
    first.view.unmount();

    const other: Work = { ...cardsBook, packageName: "另一本.navelstar" };
    const second = mount(other);
    expect(frames()).toEqual([]);
    fireEvent.click(launcher());
    expect(list()!.querySelectorAll("[data-float-row]")).toHaveLength(0);
    second.view.unmount();

    mount();
    expect(frames()).toHaveLength(1);
    fireEvent.click(launcher());
    expect(list()!.querySelector("[data-float-row-title]")!.textContent).toBe("第3章 青绫纸");
  });
});
