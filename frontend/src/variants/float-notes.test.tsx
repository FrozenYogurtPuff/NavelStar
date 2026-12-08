import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { refKey, type CardRef } from "../cardTemplates";
import { cardsBook } from "../cardTemplates.testkit";
import { FULLTEXT_KINDS } from "../cardDirectory";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 笔记卡（N2，设计 `docs/float-cards-design.md` §12.1；作者 09-29：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，
 * 参考 Apple Notes，目前只显示在浮窗里」）。从真的 session、真的 `VariantA` 进来，每一条都写成「让 X 坏掉这里红」：
 *
 * - 新建（组头「＋ 新建」下拉里的「新建笔记」）：目录「笔记」那一组最上面多一行、**在当前标签页打开**、**光标在正文里**；打第一行，目录那一行、
 *   标签名跟着变（标题是**首行**）；
 * - 改正文走和别的条目同一条写入队列（`POST /notes`、合并成一次 `PATCH /notes/{id}`）；改过的那一张挪到最前；
 * - 删：先在页面上的框里确认（同删文件夹那一个，不是 `window.confirm`），目录少一行、标签页变占位（不关）；
 * - 笔记没有 ↗、没有「去完整页面改」那一句；别的类照旧有；
 * - 按标题搜得到，「连正文一起搜」不搜笔记。
 *
 * 进上下文那一条在 `float-context.test.tsx`（`note:<id>`、参考资料那一段、整段正文），真浏览器（刷新之后还在）在
 * `e2e/float-notes.spec.ts`。
 */

let captured: Session | null = null;
function Probe() {
  captured = useSession();
  return null;
}
const session = () => captured!;

function mount(book: Work = cardsBook) {
  captured = null;
  return render(
    <SessionProvider work={book} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];
const shownCard = (frame: HTMLElement) =>
  frame.querySelector<HTMLElement>("[data-float-body] [data-card]")?.dataset.card ?? null;
const tabTitles = (frame: HTMLElement) => within(frame).getAllByRole("tab").map((tab) => tab.textContent);
const sidebar = (frame: HTMLElement) => frame.querySelector<HTMLElement>("[data-float-sidebar]");
const noteBody = (frame: HTMLElement) =>
  frame.querySelector<HTMLTextAreaElement>('[data-float-body] [data-card] [data-field="body"] textarea');

function newWindow(): HTMLElement {
  if (list() === null) fireEvent.click(launcher());
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  return frames().at(-1)!;
}

function ensureSidebar(frame: HTMLElement): HTMLElement {
  if (sidebar(frame) === null) fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
  return sidebar(frame)!;
}

/** 目录「笔记」那一组里的几行（卡的 id，按目录里的先后）；那一组折着就先摊开。 */
function noteRows(frame: HTMLElement): string[] {
  const panel = ensureSidebar(frame);
  const rows = () => [...panel.querySelectorAll<HTMLElement>('button[data-row-id^="note:"]')];
  if (rows().length === 0) fireEvent.click(panel.querySelector<HTMLElement>('[data-row-id="group:note"]')!);
  return rows().map((row) => row.dataset.rowId!);
}

const rowLabel = (frame: HTMLElement, ref: CardRef) =>
  ensureSidebar(frame).querySelector<HTMLElement>(`button[data-row-id="${refKey(ref)}"]`)?.getAttribute("aria-label") ?? null;

function openFromIndex(frame: HTMLElement, ref: CardRef) {
  noteRows(frame);
  fireEvent.click(ensureSidebar(frame).querySelector<HTMLElement>(`button[data-row-id="${refKey(ref)}"]`)!);
}

function createNote(frame: HTMLElement): string {
  const before = new Set(session().planWork.notes.map((note) => note.id));
  // 组头那颗「＋ 新建」→ 下拉里「新建笔记」（笔记文件夹那一单起是一个下拉，另一项是新建文件夹）。
  fireEvent.click(within(ensureSidebar(frame)).getByRole("button", { name: "新建" }));
  fireEvent.click(within(ensureSidebar(frame)).getByRole("menuitem", { name: "新建笔记" }));
  const made = session().planWork.notes.find((note) => !before.has(note.id));
  if (made === undefined) throw new Error("点了「新建笔记」没有多出一张");
  return made.id;
}

/** 桩里记下的、发往 `/api/notes` 的写请求。开页时探模型那一笔（`POST /agent/chat`，空请求体，会晚到）不算。 */
function writes(): { method: string; url: string; body: unknown }[] {
  return vi.mocked(globalThis.fetch).mock.calls.flatMap(([input, init]) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const url = String(input instanceof Request ? input.url : input);
    if (method === "GET" || !url.startsWith("/api/notes")) return [];
    return [{ method, url, body: typeof init?.body === "string" ? (withoutBase(JSON.parse(init.body)) as unknown) : null }];
  });
}

/** 防抖里压着的发出去，等链走完。 */
async function flushWrites() {
  act(() => session().flushMaterialWrites());
  for (let round = 0; round < 8; round += 1) await act(async () => undefined);
}

describe("新建笔记：目录那一组最上面多一行、在当前标签页打开、光标在正文里；第一行就是标题", () => {
  it("组头「＋ 新建」→「新建笔记」→ 当前标签页换成这张空笔记、焦点在正文；目录「笔记」那一组它排第一；标签名是「新笔记」", () => {
    mount();
    const frame = newWindow();
    expect(noteRows(frame)).toEqual(["note:nt1", "note:nt2"]);
    const tabs = within(frame).getAllByRole("tab").length;

    const id = createNote(frame);

    // 当前标签页打开，不是后台新开一个。
    expect(within(frame).getAllByRole("tab")).toHaveLength(tabs);
    expect(shownCard(frame)).toBe(`note:${id}`);
    expect(tabTitles(frame)).toEqual(["新笔记"]);
    // 光标就在正文里，接着就能打字。
    expect(document.activeElement).toBe(noteBody(frame));
    expect(noteBody(frame)).toHaveAccessibleName("浮窗 · 笔记 · 正文");
    // 目录「笔记」那一组：它在最上面。
    expect(noteRows(frame)).toEqual([`note:${id}`, "note:nt1", "note:nt2"]);
    expect(rowLabel(frame, { kind: "note", id })).toBe("选择 新笔记");
  });

  it("打两行字：标签名、目录那一行是**第一行**（不是整段）；换一个第一行，跟着变", () => {
    mount();
    const frame = newWindow();
    const id = createNote(frame);
    fireEvent.change(noteBody(frame)!, { target: { value: "青绫纸的来路\n北衙库房、三年前、一批。" } });
    expect(tabTitles(frame)).toEqual(["青绫纸的来路"]);
    expect(rowLabel(frame, { kind: "note", id })).toBe("选择 青绫纸的来路");
    fireEvent.change(noteBody(frame)!, { target: { value: "\n  程录事知道多少\n北衙库房" } });
    expect(tabTitles(frame)).toEqual(["程录事知道多少"]);
    expect(rowLabel(frame, { kind: "note", id })).toBe("选择 程录事知道多少");
  });

  it("浮窗里的笔记卡：整张就是正文——不另印抬头、没有 ↗、没有链接那两段；参考资料卡照旧有 ↗ 和链接", () => {
    mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "note", id: "nt1" });
    const card = frame.querySelector<HTMLElement>('[data-float-body] [data-card="note:nt1"]')!;
    expect(within(frame).queryByRole("button", { name: "在主界面打开" })).toBeNull();
    expect(card.querySelector("[data-card-readonly-note]")).toBeNull();
    expect(card.querySelector("h2")).toBeNull();
    // 整张就是一段正文：没有「正文」小标题、没有「链到 / 被链到」那两段（对笔记永远是「没有」）。
    expect(card.querySelector("h3")).toBeNull();
    expect(card.querySelector("[data-card-links]")).toBeNull();
    expect(noteBody(frame)!.value).toBe("巡夜用鼓还是用铃？\n查过两本书，都说是鼓。");

    fireEvent.click(within(frame).getByRole("button", { name: "新标签页" }));
    fireEvent.click(ensureSidebar(frame).querySelector<HTMLElement>('[data-row-id="group:material"]')!);
    fireEvent.click(ensureSidebar(frame).querySelector<HTMLElement>('button[data-row-id="material:m1"]')!);
    expect(within(frame).getByRole("button", { name: "在主界面打开" })).toBeInTheDocument();
    // 参考资料卡也不再印「点右上角 ↗」那一句（作者 10-10）：右上角那颗自己写着「跳转 ↗」。
    expect(frame.querySelector("[data-card-readonly-note]")).toBeNull();
    expect(frame.querySelector("[data-card-links]")).not.toBeNull();
  });
});

describe("改正文：同一条写入队列；改过的挪到最前", () => {
  it("新建发一次 `POST /notes`（前端铸的 id、空正文）；连着打几个字，合成一次 `PATCH /notes/{id}`，带最后那一份", async () => {
    mount();
    const frame = newWindow();
    const fetchSpy = vi.mocked(globalThis.fetch);
    fetchSpy.mockClear();
    const id = createNote(frame);
    fireEvent.change(noteBody(frame)!, { target: { value: "第" } });
    fireEvent.change(noteBody(frame)!, { target: { value: "第一" } });
    fireEvent.change(noteBody(frame)!, { target: { value: "第一行" } });
    await flushWrites();
    expect(writes()).toEqual([
      { method: "POST", url: "/api/notes", body: { id, body: "" } },
      { method: "PATCH", url: `/api/notes/${id}`, body: { body: "第一行" } },
    ]);
    expect(session().saveStatus).not.toBe("error");
  });

  it("改一张早些的笔记：它当场挪到这一组最上面（不等回包），`planWork.notes` 也是这个先后", () => {
    mount();
    const frame = newWindow();
    expect(noteRows(frame)).toEqual(["note:nt1", "note:nt2"]);
    openFromIndex(frame, { kind: "note", id: "nt2" });
    fireEvent.change(noteBody(frame)!, { target: { value: "空的那张，写上一句。" } });
    expect(noteRows(frame)).toEqual(["note:nt2", "note:nt1"]);
    expect(session().planWork.notes.map((note) => note.id)).toEqual(["nt2", "nt1"]);
  });
});

describe("删笔记：先在页面上的框里确认（不是浏览器自带的 confirm）；目录少一行，标签页变占位（不关）", () => {
  it("点「删除这张笔记」→ 页面上的框（话是模板那一句、焦点在「取消」）→ Esc 一个请求都不发 → 再点、确认 → `DELETE /notes/{id}`；标签页还在，说「这张卡已经不在了（原来是「…」）」；目录少那一行；`window.confirm` 一次都没调", async () => {
    mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "note", id: "nt1" });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const body = noteBody(frame)!;
    body.focus();
    vi.mocked(globalThis.fetch).mockClear();

    fireEvent.click(within(frame).getByRole("button", { name: "删除这张笔记" }));
    const dialog = screen.getByRole("alertdialog", { name: "删除笔记" });
    expect(dialog.querySelector("p")!.textContent).toBe("删除笔记「巡夜用鼓还是用铃？」？");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
    // Esc = 取消：框收起、焦点回到正文、卡还在、一个请求都不发。
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(body);
    expect(shownCard(frame)).toBe("note:nt1");
    await flushWrites();
    expect(writes()).toEqual([]);

    fireEvent.click(within(frame).getByRole("button", { name: "删除这张笔记" }));
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除笔记" })).getByRole("button", { name: "删除" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(within(frame).getAllByRole("tab")).toHaveLength(1);
    const gone = frame.querySelector<HTMLElement>("[data-card-gone]");
    expect(gone?.textContent).toContain("这张卡已经不在了（原来是「巡夜用鼓还是用铃？」）");
    expect(frame.querySelector("[data-float-tab][data-gone]")).not.toBeNull();
    expect(noteRows(frame)).toEqual(["note:nt2"]);
    await flushWrites();
    expect(writes()).toEqual([{ method: "DELETE", url: "/api/notes/nt1?tombstone=1", body: null }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("框开着时 Tab 圈在框里：「删除」上 Tab 绕回「取消」，「取消」上 Shift+Tab 绕到「删除」；焦点跑到框外（正文）再 Tab 拉回「取消」；一个请求都不发", async () => {
    mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "note", id: "nt1" });
    vi.mocked(globalThis.fetch).mockClear();
    fireEvent.click(within(frame).getByRole("button", { name: "删除这张笔记" }));
    const dialog = screen.getByRole("alertdialog", { name: "删除笔记" });
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    const remove = within(dialog).getByRole("button", { name: "删除" });
    expect(document.activeElement).toBe(cancel);

    // jsdom 不走原生 Tab：只有框自己接管的那几下（走到头、在框外）看得见，正好是要守的那几下。
    const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document, { key: "Tab", shiftKey });
    tab(true);
    expect(document.activeElement).toBe(remove);
    tab();
    expect(document.activeElement).toBe(cancel);
    remove.focus();
    tab();
    expect(document.activeElement).toBe(cancel);

    noteBody(frame)!.focus();
    expect(dialog).not.toContainElement(document.activeElement as HTMLElement);
    tab();
    expect(document.activeElement).toBe(cancel);

    expect(screen.getByRole("alertdialog", { name: "删除笔记" })).toBe(dialog);
    await flushWrites();
    expect(writes()).toEqual([]);
  });
});

/*
  ~~「连正文一起搜」不搜笔记~~：那一句照的是后端当时搜得到哪几类（`FULLTEXT_KINDS` 由 `SEARCH_HIT_KINDS` 推出来）。单子 SEARCHALL（作者 12-08 批）
  后端补了笔记，全文那一路跟着搜得到。
*/
describe("搜：按标题搜得到（前端、零请求）；「连正文一起搜」也搜笔记", () => {
  it("目录搜索打「用鼓」：笔记那一行在；全文那一路的几类里有笔记", () => {
    mount();
    const frame = newWindow();
    fireEvent.change(within(ensureSidebar(frame)).getByRole("textbox", { name: "目录搜索" }), { target: { value: "用鼓" } });
    expect(ensureSidebar(frame).querySelector('button[data-row-id="note:nt1"]')).not.toBeNull();
    expect(FULLTEXT_KINDS).toContain("note");
  });
});

/*
  MDFIELDS（作者 11-22）：笔记正文认出是 Markdown 就画出来，点「编辑」换回输入框改原文，离开再画回去；存的永远是原文。
*/
describe("笔记正文认出是 Markdown（MDFIELDS）", () => {
  const MD_NOTE = ["## 巡夜用鼓还是用铃", "", "- 《北衙志》：鼓", "- 《夜禁考》：鼓，三更换铃"].join("\n");
  const book = (): Work => ({ ...cardsBook, notes: cardsBook.notes.map((note) => (note.id === "nt1" ? { ...note, body: MD_NOTE } : note)) });
  const shown = (frame: HTMLElement) => within(frame).getByRole("document", { name: "浮窗 · 笔记 · 正文" });

  it("平时画出来（标题、列表），点「编辑」是原文、拿到光标；改了离开，存的是整段原文，再画回去", () => {
    mount(book());
    const frame = newWindow();
    openFromIndex(frame, { kind: "note", id: "nt1" });
    expect(noteBody(frame)).toBeNull();
    expect(shown(frame).querySelector("h4")?.textContent).toBe("巡夜用鼓还是用铃");
    expect([...shown(frame).querySelectorAll("li")].map((one) => one.textContent)).toEqual(["《北衙志》：鼓", "《夜禁考》：鼓，三更换铃"]);

    fireEvent.click(within(frame).getByRole("button", { name: "编辑浮窗 · 笔记 · 正文" }));
    expect(noteBody(frame)).toHaveValue(MD_NOTE);
    expect(document.activeElement).toBe(noteBody(frame));
    const next = `${MD_NOTE}\n- 《坊市录》：铃`;
    fireEvent.change(noteBody(frame)!, { target: { value: next } });
    expect(session().planWork.notes.find((note) => note.id === "nt1")?.body).toBe(next);
    act(() => noteBody(frame)!.blur());
    expect(noteBody(frame)).toBeNull();
    expect(shown(frame).querySelectorAll("li")).toHaveLength(3);
  });

  it("认不出的笔记照旧是输入框", () => {
    mount();
    const frame = newWindow();
    openFromIndex(frame, { kind: "note", id: "nt1" });
    expect(noteBody(frame)).toHaveValue(cardsBook.notes[0].body);
  });
});
