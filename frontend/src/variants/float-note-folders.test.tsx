import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { folderRowId, groupRowId } from "../cardDirectory";
import { cardsBook } from "../cardTemplates.testkit";
import { isUnlocatable, liveTargetOf } from "../liveTarget";
import { orderNoteFolders } from "../noteFolders";
import { SessionProvider, useSession, type Session } from "../session";
import type { Note, NoteFolder, Work } from "../types";
import { HOVER_EXPAND_MS } from "./FloatSidebar";
import { VariantA } from "./VariantA";
import { COMPOSING } from "../ime.testkit";
import { workTextOf } from "./VariantAWrite";
import { withoutBase } from "../test-fixtures/withoutBase";

/**
 * 笔记文件夹的界面（作者 09-29：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次嵌套，可以拖动文件进行
 * 组织」；CONTROL 定：同一层文件夹在前按名字、笔记在后按修改时间，拖动只改「在哪」；删文件夹连里面一起删，先确认、说清数目）。从真的
 * session、真的 `VariantA` 进来，每一条都写成「让 X 坏掉这里红」：
 *
 * - 「＋ 新建」下拉只有两项；文件夹行上那颗「＋」建在那个文件夹里；新建文件夹那一行**直接进改名**（「新建文件夹」全选），回车定名、Esc 不改；
 * - 拖笔记进文件夹：`PUT /notes/{id}/location` 发了、目录里挪进去、它在那一层**照修改时间**落位（没跳到最前）；
 * - **挪过 4px 才算拖**：不到就是点（打开 / 折展）；拖过的那一下松手不算点；Esc 取消；
 * - 文件夹拖不进它自己、也拖不进它下面的：那几行不亮、松手不发请求；拖到「笔记」组头 / 最外层那几张笔记上 = 挪回最外层；
 * - 删非空文件夹：先确认、数目对、`DELETE` 发了、子树从目录没了、开着的那张变占位；取消就什么都不发；
 * - 「移到…」（笔记行、文件夹行的「···」里；不用拖的挪法）：选择框是一棵文件夹树、最上面「笔记（最外层）」；挪文件夹时它自己和它里面的
 *   灰掉；现在那一层标「现在在这里」、选了一个请求都不发；选中走和拖动同一条写入路（本地当场挪、`PUT …/location`）；键盘走得完；
 * - 笔记行「···」→ 删除：同卡上那一颗，页面上的框，不是 `window.confirm`；
 * - live 锁着时新建、改名、删、拖、移到…一律灰掉 / 不起；
 * - 挪失败：回滚。
 *
 * 目录的行本身（挂法、先后、坏数据）在 `cardDirectory.test.ts`，同一层按名字的排法在 `noteFolders.test.ts`，真浏览器走一遍在
 * `e2e/float-note-folders.spec.ts`。
 */

let captured: Session | null = null;
function Probe() {
  captured = useSession();
  return null;
}
const session = () => captured!;

const note = (id: string, body: string, updatedAt: string, folderId: string | null): Note => ({
  id,
  body,
  createdAt: "2026-09-01T08:00:00Z",
  updatedAt,
  folderId,
});

/**
 * 样例书补两层文件夹：「人物」（里面一层「配角」）、「灵感」（空的）。笔记：最外层两张（cardsBook 的 nt1 09-28、nt2 09-21），「人物」里
 * 两张（np1 09-29、np2 09-24），「配角」里一张（np3 09-26）。
 */
const folderBook: Work = {
  ...cardsBook,
  noteFolders: orderNoteFolders([
    { id: "fa", title: "人物", parentId: null },
    { id: "fb", title: "配角", parentId: "fa" },
    { id: "fc", title: "灵感", parentId: null },
  ]),
  notes: [
    note("np1", "沈砚\n巡夜司的夜官", "2026-09-29T08:00:00Z", "fa"),
    ...cardsBook.notes,
    note("np3", "小吏甲", "2026-09-26T08:00:00Z", "fb"),
    note("np2", "程录事", "2026-09-24T08:00:00Z", "fa"),
  ].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
};

type Sent = { method: string; url: string; body: unknown };

/**
 * 记状态的后端桩（照 `test-setup.ts` 那几条「要自己桩」的说法）：笔记、文件夹的写入它自己记着，删文件夹时按它手上那一份算两份账——
 * 默认桩按种子算，看不见测试当场建的、挪的。别的请求交给默认桩。`fail` 挑中的那一笔回 500。
 */
function stubNotesServer(book: Work, fail?: (sent: Sent) => boolean) {
  const base = globalThis.fetch;
  const folders = new Map<string, NoteFolder>(book.noteFolders.map((one) => [one.id, { ...one }]));
  const notes = new Map<string, Note>(book.notes.map((one) => [one.id, { ...one }]));
  const log: Sent[] = [];
  let revision = 500;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "GET" || !(url.startsWith("/api/notes") || url.startsWith("/api/note-folders"))) {
        return base(input, init);
      }
      const body = typeof init?.body === "string" ? (withoutBase(JSON.parse(init.body)) as Record<string, unknown>) : null;
      const sent = { method, url, body };
      log.push(sent);
      if (fail?.(sent) === true) return json({ error: "boom", detail: "测试让它失败" }, 500);
      revision += 1;
      const path = url.split("?")[0].slice("/api".length).split("/").filter((part) => part !== "").map(decodeURIComponent);
      if (path[0] === "note-folders") {
        const id = path[1];
        if (method === "POST") folders.set(String(body!.id), { id: String(body!.id), title: String(body!.title), parentId: (body!.parentId as string | null) ?? null });
        if (method === "PATCH") folders.set(id, { ...folders.get(id)!, title: String(body!.title) });
        if (method === "PUT") folders.set(id, { ...folders.get(id)!, parentId: body!.parentId as string | null });
        if (method === "DELETE") {
          const doomed = new Set<string>();
          const collect = (at: string) => {
            if (doomed.has(at)) return;
            doomed.add(at);
            for (const one of folders.values()) if (one.parentId === at) collect(one.id);
          };
          collect(id);
          const gone = [...notes.values()].filter((one) => one.folderId !== null && doomed.has(one.folderId)).map((one) => one.id);
          doomed.forEach((one) => folders.delete(one));
          gone.forEach((one) => notes.delete(one));
          return json({ revision, deleted: [...doomed], deletedNotes: gone, beforeDeleteId: doomed.size + gone.length > 1 ? "v-before" : null });
        }
        return json({ revision });
      }
      const id = path[1];
      if (method === "POST") notes.set(String(body!.id), note(String(body!.id), "", "", (body!.folderId as string | undefined) ?? null));
      if (method === "PUT") notes.set(id, { ...notes.get(id)!, folderId: body!.folderId as string | null });
      if (method === "DELETE") notes.delete(id);
      return json({ revision });
    }),
  );
  return { log: () => log };
}

function mount(book: Work = folderBook) {
  captured = null;
  return render(
    <SessionProvider work={book} initialSurface="write">
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
}

const JSDOM_VIEWPORT = { width: window.innerWidth, height: window.innerHeight };

function setViewport(width: number, height: number) {
  act(() => {
    window.innerWidth = width;
    window.innerHeight = height;
    window.dispatchEvent(new Event("resize"));
  });
}

// 宽窗口（新窗口 560 宽 ≥ 520）：侧栏贴左挤内容，开了卡不收——整理的时候侧栏一直挂着，折叠、改名这些状态都在它身上。
beforeEach(() => setViewport(2800, 1500));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setViewport(JSDOM_VIEWPORT.width, JSDOM_VIEWPORT.height);
});

const launcher = () => screen.getByRole("button", { name: "浮窗" });
const list = () => document.querySelector<HTMLElement>("[data-float-list]");
const frames = () => [...document.querySelectorAll<HTMLElement>("[data-float-window]")];
const shownCard = (frame: HTMLElement) =>
  frame.querySelector<HTMLElement>("[data-float-body] [data-card]")?.dataset.card ?? null;
const noteBody = (frame: HTMLElement) =>
  frame.querySelector<HTMLTextAreaElement>('[data-float-body] [data-card] [data-field="body"] textarea');

function newWindow(): HTMLElement {
  if (list() === null) fireEvent.click(launcher());
  fireEvent.click(within(list()!).getByRole("button", { name: /新建窗口/ }));
  const frame = frames().at(-1)!;
  expect(frame.querySelector("[data-float-sidebar]")?.getAttribute("data-float-sidebar")).toBe("push");
  return frame;
}

function sidebarOf(frame: HTMLElement): HTMLElement {
  const found = () => frame.querySelector<HTMLElement>("[data-float-sidebar]");
  if (found() === null) fireEvent.click(within(frame).getByRole("button", { name: "目录" }));
  return found()!;
}

const row = (frame: HTMLElement, id: string) => sidebarOf(frame).querySelector<HTMLElement>(`[data-row-id="${id}"]`);

function mustRow(frame: HTMLElement, id: string): HTMLElement {
  const found = row(frame, id);
  if (found === null) throw new Error(`目录里此刻没画 ${id}`);
  return found;
}

/** 「笔记」那一组此刻画出来的那几行（id，从组头到下一组之前）。 */
function noteGroup(frame: HTMLElement): string[] {
  const ids = [...sidebarOf(frame).querySelectorAll<HTMLElement>("[data-row-id]")].map((one) => one.dataset.rowId!);
  const start = ids.indexOf(groupRowId("note"));
  const end = ids.findIndex((id, at) => at > start && id.startsWith("group:"));
  return ids.slice(start, end < 0 ? undefined : end);
}

const isOpen = (frame: HTMLElement, id: string) =>
  mustRow(frame, id).querySelector("[data-caret]")?.getAttribute("data-caret") === "open";

/** 摊开这几行（组头、文件夹；已经摊开的不动）。 */
function expand(frame: HTMLElement, ...ids: string[]) {
  for (const id of ids) if (!isOpen(frame, id)) fireEvent.click(mustRow(frame, id));
}

const folderRow = (id: string) => folderRowId("note", id);

/**
 * 点开一行上的按钮（「新建」「在「X」里新建」「「X」的更多操作」），再点下拉里那一项。文件夹行在「笔记」组里：先摊开那一组。**用指针点**
 * （`detail: 1`）：`detail` 是 0 的那一下是键盘按的，下拉会把焦点拿进去（`MenuButton`）——键盘那一路在底下「移到…」那几条里单走。
 */
function choose(frame: HTMLElement, button: string, item: string) {
  expand(frame, groupRowId("note"));
  fireEvent.click(within(sidebarOf(frame)).getByRole("button", { name: button }), { detail: 1 });
  fireEvent.click(within(sidebarOf(frame)).getByRole("menuitem", { name: item }), { detail: 1 });
}

/** 指针点一下（浏览器里指针的 click `detail` ≥ 1；键盘的是 0——拖完补发的那一下只吞指针的）。 */
const tap = (target: Element) => fireEvent.click(target, { detail: 1 });

/** 按下 → 依次挪到那几个元素上（每一步都比上一步远 10px）→ 在最后那个元素上松手（`null` = 松在 window 上）。 */
function drag(from: Element, over: readonly Element[], release: Element | null = over.at(-1) ?? null) {
  fireEvent.pointerDown(from, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
  over.forEach((one, at) => fireEvent.pointerMove(one, { pointerId: 1, clientX: 20, clientY: 30 + at * 10 }));
  fireEvent.pointerUp(release ?? window, { pointerId: 1, clientX: 20, clientY: 30 + over.length * 10 });
}

/** 目录里画行的那一格（`TreeList` 滚动的那一格）：「笔记」组头那一行（带着「＋ 新建」，外面包了一层）的上一层。 */
const listOf = (frame: HTMLElement) =>
  mustRow(frame, groupRowId("note")).closest<HTMLElement>("[data-row-header-with-action]")!.parentElement!;

const lit = (frame: HTMLElement) =>
  [...sidebarOf(frame).querySelectorAll<HTMLElement>("[data-drop-target]")].map((one) => one.dataset.rowId);

/** 防抖里压着的发出去，等链走完。 */
async function flushWrites() {
  act(() => session().flushMaterialWrites());
  for (let round = 0; round < 8; round += 1) await act(async () => undefined);
}

const folderOf = (id: string) => session().planWork.notes.find((one) => one.id === id)?.folderId;
const parentOf = (id: string) => session().planWork.noteFolders.find((one) => one.id === id)?.parentId;

describe("目录：文件夹是一种行，默认折着；同一层文件夹在前、笔记在后；摊开到当前那张笔记", () => {
  it("一打开：「笔记」组里文件夹在前（人物 < 灵感）、最外层的笔记在后（按修改时间）；文件夹都折着；点文件夹行 = 折 / 展，不开标签页", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    expect(noteGroup(frame)).toEqual([groupRowId("note"), folderRow("fa"), folderRow("fc"), "note:nt1", "note:nt2"]);
    expect(mustRow(frame, folderRow("fa"))).toHaveAttribute("data-row-folder");
    expect(isOpen(frame, folderRow("fa"))).toBe(false);

    const before = shownCard(frame);
    fireEvent.click(mustRow(frame, folderRow("fa")));
    expect(shownCard(frame)).toBe(before);
    expect(noteGroup(frame)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      folderRow("fb"),
      "note:np1",
      "note:np2",
      folderRow("fc"),
      "note:nt1",
      "note:nt2",
    ]);
    fireEvent.click(mustRow(frame, folderRow("fa")));
    expect(noteGroup(frame)).toEqual([groupRowId("note"), folderRow("fa"), folderRow("fc"), "note:nt1", "note:nt2"]);
  });

  it("后来才有的文件夹也默认折着：新建一个「甲」，把一张没开着的笔记拖进去——「甲」折着，那张要摊开才看得见", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "新建", "新建文件夹");
    const box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    fireEvent.change(box, { target: { value: "甲" } });
    fireEvent.keyDown(box, { key: "Enter" });
    const made = session().planWork.noteFolders.find((one) => one.title === "甲")!;
    drag(mustRow(frame, "note:nt2"), [mustRow(frame, folderRow(made.id))]);
    expect(folderOf("nt2")).toBe(made.id);
    expect(isOpen(frame, folderRow(made.id))).toBe(false);
    expect(noteGroup(frame)).not.toContain("note:nt2");
    fireEvent.click(mustRow(frame, folderRow(made.id)));
    expect(noteGroup(frame)).toContain("note:nt2");
  });

  it("当前开着的那张笔记在「人物 › 配角」里：搜到它、点开、清掉搜索词——那两层自己摊开了", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    const search = within(sidebarOf(frame)).getByRole("textbox", { name: "目录搜索" });
    fireEvent.change(search, { target: { value: "小吏" } });
    fireEvent.click(mustRow(frame, "note:np3"));
    expect(shownCard(frame)).toBe("note:np3");
    fireEvent.change(search, { target: { value: "" } });
    expect(isOpen(frame, folderRow("fa"))).toBe(true);
    expect(isOpen(frame, folderRow("fb"))).toBe(true);
    expect(noteGroup(frame)).toContain("note:np3");
  });
});

describe("「＋ 新建」：下拉两项；文件夹行上那颗「＋」建在里面；新建文件夹直接进改名", () => {
  it("组头「＋ 新建」点开：只有「新建笔记」「新建文件夹」两项；Esc 收起", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    fireEvent.click(within(sidebarOf(frame)).getByRole("button", { name: "新建" }));
    const menu = within(sidebarOf(frame)).getByRole("menu", { name: "新建" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveAccessibleName("新建笔记");
    expect(items[1]).toHaveAccessibleName("新建文件夹");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(within(sidebarOf(frame)).queryByRole("menu")).toBeNull();
  });

  it("新建文件夹：建在最外层（POST 带 parentId null）→ 那一行直接进改名、「新建文件夹」全选、光标在里面 → 打「甲」回车 → PATCH，按名字落位", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "新建", "新建文件夹");
    const box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    expect(box).toHaveValue("新建文件夹");
    expect(document.activeElement).toBe(box);
    expect([(box as HTMLInputElement).selectionStart, (box as HTMLInputElement).selectionEnd]).toEqual([0, 5]);
    const made = session().planWork.noteFolders.find((one) => one.title === "新建文件夹")!;
    expect(made.parentId).toBeNull();

    fireEvent.change(box, { target: { value: "甲" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(within(sidebarOf(frame)).queryByRole("textbox", { name: "文件夹名" })).toBeNull();
    // 同一层按名字（码位）：人物（U+4EBA）< 灵感（U+7075）< 甲（U+7532），文件夹在前、笔记在后。
    expect(noteGroup(frame)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      folderRow("fc"),
      folderRow(made.id),
      "note:nt1",
      "note:nt2",
    ]);
    expect(mustRow(frame, folderRow(made.id)).textContent).toBe("甲");
    await flushWrites();
    expect(server.log()).toEqual([
      { method: "POST", url: "/api/note-folders", body: { id: made.id, title: "新建文件夹", parentId: null } },
      { method: "PATCH", url: `/api/note-folders/${made.id}`, body: { title: "甲" } },
    ]);
  });

  /** 输入法选字时那一下回车是在选词（`ime.ts`）：框还开着、名字没落；不带选字标记的回车照常落名。 */
  it.each(COMPOSING)("改文件夹名：输入法选字时回车（%s）不落名，不带选字标记的回车落名", async (_name, composing) => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "新建", "新建文件夹");
    const box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    fireEvent.change(box, { target: { value: "甲" } });

    fireEvent.keyDown(box, { key: "Enter", ...composing });
    expect(within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" })).toHaveValue("甲");

    fireEvent.keyDown(box, { key: "Enter" });
    expect(within(sidebarOf(frame)).queryByRole("textbox", { name: "文件夹名" })).toBeNull();
    expect(session().planWork.noteFolders.some((one) => one.title === "甲")).toBe(true);
    await flushWrites();
  });

  it("Esc 取消 = 保留默认名：不发 PATCH；清空了再回车也一样", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "新建", "新建文件夹");
    let box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    fireEvent.change(box, { target: { value: "乙" } });
    fireEvent.keyDown(box, { key: "Escape" });
    choose(frame, "新建", "新建文件夹");
    box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    fireEvent.change(box, { target: { value: "   " } });
    fireEvent.keyDown(box, { key: "Enter" });
    await flushWrites();
    expect(server.log().map((one) => one.method)).toEqual(["POST", "POST"]);
    expect(session().planWork.noteFolders.filter((one) => one.title === "新建文件夹")).toHaveLength(2);
  });

  it("文件夹行上那颗「＋」：新建文件夹建在它里面（parentId 是它）、就在它底下进改名；新建笔记建在它里面、当前标签页打开、光标在正文里", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "在「人物」里新建", "新建文件夹");
    const made = session().planWork.noteFolders.find((one) => one.title === "新建文件夹")!;
    expect(made.parentId).toBe("fa");
    const renaming = sidebarOf(frame).querySelector<HTMLElement>("[data-row-renaming]")!;
    expect(renaming.dataset.rowId).toBe(folderRow(made.id));
    // 「人物」自己摊开了，新的那一个在它里面（配角 U+914D > 新 U+65B0：新建文件夹在前）。
    expect(noteGroup(frame).slice(0, 4)).toEqual([groupRowId("note"), folderRow("fa"), folderRow(made.id), folderRow("fb")]);
    fireEvent.keyDown(within(renaming).getByRole("textbox"), { key: "Enter" });

    choose(frame, "在「灵感」里新建", "新建笔记");
    const created = session().planWork.notes.find((one) => one.folderId === "fc")!;
    expect(shownCard(frame)).toBe(`note:${created.id}`);
    expect(document.activeElement).toBe(noteBody(frame));
    expect(noteGroup(frame)).toContain(`note:${created.id}`);
    await flushWrites();
    expect(server.log()).toEqual([
      { method: "POST", url: "/api/note-folders", body: { id: made.id, title: "新建文件夹", parentId: "fa" } },
      { method: "POST", url: "/api/notes", body: { id: created.id, body: "", folderId: "fc" } },
    ]);
  });

  it("改名那一格拿焦点打字，改完焦点还给改名之前在的地方（浮窗里正写着的那张笔记）：回车、Esc、在别处按下鼠标都是", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(mustRow(frame, "note:nt1"));
    const body = noteBody(frame)!;
    body.focus();
    expect(document.activeElement).toBe(body);

    choose(frame, "「灵感」的更多操作", "改名");
    let box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    expect(document.activeElement).toBe(box);
    fireEvent.change(box, { target: { value: "三稿" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(document.activeElement).toBe(body);

    choose(frame, "新建", "新建文件夹");
    fireEvent.keyDown(within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" }), { key: "Escape" });
    expect(document.activeElement).toBe(body);

    // 在别处按下鼠标（浮窗里按下去不挪焦点，等不到 blur）：算定名，焦点照样还回去。
    choose(frame, "「人物」的更多操作", "改名");
    box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    fireEvent.change(box, { target: { value: "角色" } });
    fireEvent.pointerDown(mustRow(frame, groupRowId("chapter")), { pointerId: 1, button: 0 });
    expect(within(sidebarOf(frame)).queryByRole("textbox", { name: "文件夹名" })).toBeNull();
    expect(session().planWork.noteFolders.find((one) => one.id === "fa")!.title).toBe("角色");
    expect(document.activeElement).toBe(body);
    await flushWrites();
    expect(server.log().filter((one) => one.method === "PATCH")).toEqual([
      { method: "PATCH", url: "/api/note-folders/fc", body: { title: "三稿" } },
      { method: "PATCH", url: "/api/note-folders/fa", body: { title: "角色" } },
    ]);
  });

  it("「···」→ 改名：原来的名字在框里；回车 PATCH，按新名字换位置", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「灵感」的更多操作", "改名");
    const box = within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" });
    expect(box).toHaveValue("灵感");
    fireEvent.change(box, { target: { value: "三稿" } });
    fireEvent.keyDown(box, { key: "Enter" });
    // 三（U+4E09）< 人（U+4EBA）：改完排到「人物」前面。
    expect(noteGroup(frame).slice(0, 3)).toEqual([groupRowId("note"), folderRow("fc"), folderRow("fa")]);
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PATCH", url: "/api/note-folders/fc", body: { title: "三稿" } }]);
  });
});

describe("拖：笔记拖进文件夹、照修改时间落位；挪过 4px 才算拖；Esc 取消", () => {
  it("把最外层那张最旧的笔记（nt2，09-21）拖到「人物」上：那一行亮；松手 PUT …/location；它在「人物」里排在最后（照修改时间，没跳到最前），updatedAt 没动", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    const updatedAt = session().planWork.notes.find((one) => one.id === "nt2")!.updatedAt;

    fireEvent.pointerDown(mustRow(frame, "note:nt2"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    // 按下去还不算拖：`<body>` 不动。
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerMove(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(lit(frame)).toEqual([folderRow("fa")]);
    expect(mustRow(frame, "note:nt2")).toHaveAttribute("data-drag-source");
    // 拖起来了：划过正文不刷蓝（外壳那一套）；松手就撤。
    expect(document.body.style.userSelect).toBe("none");
    fireEvent.pointerUp(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(document.body.style.userSelect).toBe("");

    expect(lit(frame)).toEqual([]);
    expect(folderOf("nt2")).toBe("fa");
    expect(noteGroup(frame)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      folderRow("fb"),
      "note:np1",
      "note:np2",
      "note:nt2",
      folderRow("fc"),
      "note:nt1",
    ]);
    expect(session().planWork.notes.find((one) => one.id === "nt2")!.updatedAt).toBe(updatedAt);
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/notes/nt2/location", body: { folderId: "fa" } }]);
  });

  it("拖过的那一下松手不算点（浏览器补发的 click 吞掉，只吞那一下）：当前标签页没换成被拖的那张、文件夹没折展", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    const before = shownCard(frame);
    drag(mustRow(frame, "note:nt1"), [mustRow(frame, folderRow("fa"))]);
    expect(folderOf("nt1")).toBe("fa");
    tap(mustRow(frame, "note:nt1"));
    expect(shownCard(frame)).toBe(before);
    // 只吞那一下：再点就开。
    tap(mustRow(frame, "note:nt1"));
    expect(shownCard(frame)).toBe("note:nt1");

    // 拖文件夹（折着的「配角」）到组头上：松手之后那一下点击不把它摊开。
    drag(mustRow(frame, folderRow("fb")), [mustRow(frame, groupRowId("note"))]);
    expect(parentOf("fb")).toBeNull();
    tap(mustRow(frame, folderRow("fb")));
    expect(isOpen(frame, folderRow("fb"))).toBe(false);
    tap(mustRow(frame, folderRow("fb")));
    expect(isOpen(frame, folderRow("fb"))).toBe(true);
  });

  it("挪不到 4px 是一次点：笔记在当前标签页打开、文件夹折 / 展，一个请求都不发", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    const nt1 = mustRow(frame, "note:nt1");
    fireEvent.pointerDown(nt1, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 22, clientY: 22 });
    expect(lit(frame)).toEqual([]);
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerUp(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 22, clientY: 22 });
    tap(nt1);
    expect(shownCard(frame)).toBe("note:nt1");

    const fa = mustRow(frame, folderRow("fa"));
    fireEvent.pointerDown(fa, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(fa, { pointerId: 1, clientX: 21, clientY: 20 });
    tap(fa);
    expect(isOpen(frame, folderRow("fa"))).toBe(true);
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("Esc 取消：那一行不亮了，松手什么都不发，接着那一下点击也不算", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    const before = shownCard(frame);
    const nt1 = mustRow(frame, "note:nt1");
    fireEvent.pointerDown(nt1, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(lit(frame)).toEqual([folderRow("fa")]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(lit(frame)).toEqual([]);
    fireEvent.pointerUp(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    tap(nt1);
    expect(shownCard(frame)).toBe(before);
    expect(folderOf("nt1")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it(`拖着停在折着的文件夹上 ${HOVER_EXPAND_MS}ms：它自己摊开；没停够不摊`, () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    vi.useFakeTimers();
    fireEvent.pointerDown(mustRow(frame, "note:nt1"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    act(() => vi.advanceTimersByTime(HOVER_EXPAND_MS - 50));
    expect(isOpen(frame, folderRow("fa"))).toBe(false);
    act(() => vi.advanceTimersByTime(60));
    expect(isOpen(frame, folderRow("fa"))).toBe(true);
    expect(noteGroup(frame)).toContain("note:np1");
    fireEvent.keyDown(window, { key: "Escape" });
  });
});

describe("拖文件夹：拖不进它自己和它下面的；拖回最外层", () => {
  it(`拖着的那个文件夹（和它里面的）停再久也不摊开：折着的「人物」拖着停在它自己那一行上 ${HOVER_EXPAND_MS}ms 以上——还折着；摊开「人物」再拖它，停在它里面折着的「配角」上——「配角」也不摊`, () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    vi.useFakeTimers();
    fireEvent.pointerDown(mustRow(frame, folderRow("fa")), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(mustRow(frame, folderRow("fa"))).toHaveAttribute("data-drag-source");
    act(() => vi.advanceTimersByTime(HOVER_EXPAND_MS + 100));
    expect(isOpen(frame, folderRow("fa"))).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });

    expand(frame, folderRow("fa"));
    expect(isOpen(frame, folderRow("fb"))).toBe(false);
    fireEvent.pointerDown(mustRow(frame, folderRow("fa")), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, folderRow("fb")), { pointerId: 1, clientX: 20, clientY: 40 });
    act(() => vi.advanceTimersByTime(HOVER_EXPAND_MS + 100));
    expect(isOpen(frame, folderRow("fb"))).toBe(false);
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("「人物」拖到它自己、它里面的「配角」、「配角」里的那张笔记上：一行都不亮；松手不发请求、树不变", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"), folderRow("fb"));
    const fa = mustRow(frame, folderRow("fa"));
    fireEvent.pointerDown(fa, { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    for (const [at, target] of [folderRow("fb"), "note:np3", "note:np1", folderRow("fa")].entries()) {
      fireEvent.pointerMove(mustRow(frame, target), { pointerId: 1, clientX: 20, clientY: 40 + at * 10 });
      expect(lit(frame), target).toEqual([]);
    }
    // 跟着它走的那几行画淡。
    for (const id of [folderRow("fa"), folderRow("fb"), "note:np1", "note:np2", "note:np3"]) {
      expect(mustRow(frame, id), id).toHaveAttribute("data-drag-source");
    }
    fireEvent.pointerUp(mustRow(frame, folderRow("fb")), { pointerId: 1, clientX: 20, clientY: 80 });
    expect(parentOf("fa")).toBeNull();
    expect(parentOf("fb")).toBe("fa");
    // session 那一道也拦着：直接叫也不动、不发。
    act(() => session().moveNoteFolder("fa", "fb"));
    expect(parentOf("fa")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("拖到别的文件夹上就行：「灵感」拖进「人物」→ PUT …/location；它在「人物」里按名字排在「配角」前面，文件夹在笔记前面", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    drag(mustRow(frame, folderRow("fc")), [mustRow(frame, folderRow("fa"))]);
    expect(parentOf("fc")).toBe("fa");
    // 灵（U+7075）< 配（U+914D）。
    expect(noteGroup(frame)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      folderRow("fc"),
      folderRow("fb"),
      "note:np1",
      "note:np2",
      "note:nt1",
      "note:nt2",
    ]);
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/note-folders/fc/location", body: { parentId: "fa" } }]);
  });

  it("挪回最外层：笔记拖到「笔记」组头上（组头亮）；子文件夹拖到最外层那几张笔记上（也是组头亮）", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    fireEvent.pointerDown(mustRow(frame, "note:np1"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, groupRowId("note")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(lit(frame)).toEqual([groupRowId("note")]);
    // 「人物」里的另一张笔记上：放进它所在的那一层——就是 np1 现在在的地方，不亮。
    fireEvent.pointerMove(mustRow(frame, "note:np2"), { pointerId: 1, clientX: 20, clientY: 50 });
    expect(lit(frame)).toEqual([]);
    fireEvent.pointerMove(mustRow(frame, groupRowId("note")), { pointerId: 1, clientX: 20, clientY: 40 });
    fireEvent.pointerUp(mustRow(frame, groupRowId("note")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(folderOf("np1")).toBeNull();

    fireEvent.pointerDown(mustRow(frame, folderRow("fb")), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, "note:nt1"), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(lit(frame)).toEqual([groupRowId("note")]);
    fireEvent.pointerUp(mustRow(frame, "note:nt1"), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(parentOf("fb")).toBeNull();
    // 最外层：文件夹按名字（人物 < 灵感 < 配角），笔记按修改时间（np1 09-29 最新，排最外层笔记第一）。
    expect(noteGroup(frame).slice(0, 7)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      "note:np2",
      folderRow("fc"),
      folderRow("fb"),
      "note:np1",
      "note:nt1",
    ]);
    await flushWrites();
    expect(server.log()).toEqual([
      { method: "PUT", url: "/api/notes/np1/location", body: { folderId: null } },
      { method: "PUT", url: "/api/note-folders/fb/location", body: { parentId: null } },
    ]);
  });

  it("挪回最外层也可以拖到「笔记」这一组底下那条分割线上：组头亮，松手 PUT …/location（folderId null），它回到最外层", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    // 那条线画在「笔记」这一组和书里第一组之间（`TreeList` 的 `data-row-divider`，挂在后一组组头上面）。
    const divider = sidebarOf(frame).querySelector<HTMLElement>(`[data-row-divider="${groupRowId("chapter")}"]`)!;
    expect(divider).not.toBeNull();
    fireEvent.pointerDown(mustRow(frame, "note:np1"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(divider, { pointerId: 1, clientX: 20, clientY: 60 });
    expect(lit(frame)).toEqual([groupRowId("note")]);
    fireEvent.pointerUp(divider, { pointerId: 1, clientX: 20, clientY: 60 });
    expect(folderOf("np1")).toBeNull();
    // 最外层：文件夹在前，笔记按修改时间（np1 09-29 最新，排最外层笔记第一）。
    expect(noteGroup(frame)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      folderRow("fb"),
      "note:np2",
      folderRow("fc"),
      "note:np1",
      "note:nt1",
      "note:nt2",
    ]);
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/notes/np1/location", body: { folderId: null } }]);
  });

  it("列表底下的空白：书里的组都在时它是最后那一组的地方——不亮、松手不发；筛选只留「笔记」，它就是这一组的最外层——组头亮、挪回最外层", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    fireEvent.pointerDown(mustRow(frame, "note:np1"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(listOf(frame), { pointerId: 1, clientX: 20, clientY: 400 });
    expect(lit(frame)).toEqual([]);
    fireEvent.pointerUp(listOf(frame), { pointerId: 1, clientX: 20, clientY: 400 });
    expect(folderOf("np1")).toBe("fa");

    fireEvent.click(within(frame.querySelector<HTMLElement>("[data-float-filter]")!).getByRole("button", { name: "笔记" }));
    expect(sidebarOf(frame).querySelector(`[data-row-id="${groupRowId("chapter")}"]`)).toBeNull();
    fireEvent.pointerDown(mustRow(frame, "note:np1"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(listOf(frame), { pointerId: 1, clientX: 20, clientY: 400 });
    expect(lit(frame)).toEqual([groupRowId("note")]);
    fireEvent.pointerUp(listOf(frame), { pointerId: 1, clientX: 20, clientY: 400 });
    expect(folderOf("np1")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/notes/np1/location", body: { folderId: null } }]);
  });

  it("拖到别的组（正文那一组的行）上：不亮，松手什么都不做", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    drag(mustRow(frame, "note:nt1"), [mustRow(frame, groupRowId("chapter"))]);
    expect(folderOf("nt1")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);
  });
});

describe("删文件夹：先确认、说清数目；连里面一起删；开着的那张变占位", () => {
  it("「人物」里 3 条笔记、1 个文件夹：确认框原话；取消什么都不发；确认 → DELETE，那一棵从目录没了，开着的那张（配角里的）变占位", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    const search = within(sidebarOf(frame)).getByRole("textbox", { name: "目录搜索" });
    fireEvent.change(search, { target: { value: "小吏" } });
    fireEvent.click(mustRow(frame, "note:np3"));
    fireEvent.change(search, { target: { value: "" } });

    choose(frame, "「人物」的更多操作", "删除");
    const dialog = screen.getByRole("alertdialog", { name: "删除文件夹" });
    expect(dialog.querySelector("p")!.textContent).toBe(
      "删除文件夹「人物」？里面的 3 条笔记、1 个文件夹会一起删掉。删之前会自动存一份，删错了可以在「历史版本」里找回。",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(noteGroup(frame)).toContain(folderRow("fa"));

    choose(frame, "「人物」的更多操作", "删除");
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除文件夹" })).getByRole("button", { name: "删除" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(noteGroup(frame)).toEqual([groupRowId("note"), folderRow("fc"), "note:nt1", "note:nt2"]);
    expect(session().planWork.noteFolders.map((one) => one.id)).toEqual(["fc"]);
    expect(session().planWork.notes.map((one) => one.id).sort()).toEqual(["nt1", "nt2"]);
    expect(frame.querySelector("[data-card-gone]")?.textContent).toContain("这张卡已经不在了（原来是「小吏甲」）");
    await flushWrites();
    expect(server.log()).toEqual([{ method: "DELETE", url: "/api/note-folders/fa?tombstone=1", body: null }]);
    expect(session().saveStatus).not.toBe("error");
  });

  it("空文件夹一句话：「删除空文件夹「灵感」？」；Esc = 取消", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「灵感」的更多操作", "删除");
    const dialog = screen.getByRole("alertdialog", { name: "删除文件夹" });
    expect(dialog.querySelector("p")!.textContent).toBe("删除空文件夹「灵感」？");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("确认框：一开焦点在「取消」上；点遮罩 = 取消；关掉之后焦点还给打开之前在的地方（浮窗里正写着的那张笔记）", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(mustRow(frame, "note:nt1"));
    const body = noteBody(frame)!;
    body.focus();
    choose(frame, "「人物」的更多操作", "删除");
    const dialog = screen.getByRole("alertdialog", { name: "删除文件夹" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
    // 点在框里不算点遮罩。
    fireEvent.click(dialog);
    expect(screen.queryByRole("alertdialog")).not.toBeNull();
    fireEvent.click(document.querySelector<HTMLElement>("[data-confirm-delete]")!);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.activeElement).toBe(body);
    expect(noteGroup(frame)).toContain(folderRow("fa"));
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("后端删掉的和这边拿掉的对不上：报错、两片一起回滚（文件夹和里面的笔记回到目录里）", async () => {
    // 桩只认「人物」自己，不认它里面的：这边拿掉的是一整棵。
    const base = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input instanceof Request ? input.url : input) === "/api/note-folders/fa"
          ? new Response(JSON.stringify({ revision: 9, deleted: ["fa"], deletedNotes: [], beforeDeleteId: null }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : base(input, init),
      ),
    );
    mount();
    const frame = newWindow();
    choose(frame, "「人物」的更多操作", "删除");
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除文件夹" })).getByRole("button", { name: "删除" }));
    expect(session().planWork.noteFolders.map((one) => one.id)).toEqual(["fc"]);
    await flushWrites();
    expect(session().saveStatus).toBe("error");
    expect(session().writeError).toContain("删掉的文件夹：服务端是 fa，这边拿掉的是 fa、fb");
    expect(session().planWork.noteFolders.map((one) => one.id)).toEqual(["fa", "fb", "fc"]);
    expect(folderOf("np3")).toBe("fb");
  });
});

/* ———————————————————————————— 移到…（不用拖的挪法） ———————————————————————————— */

/** 弹出来的「移到…」选择框（盖在整页上，`PickerHost` 那一把）。 */
const movePicker = () => screen.getByRole("dialog", { name: /移到…$/ });

/** 选择框里画出来的那几行：[名字, 缩进几层（按 `paddingLeft`）, 灰没灰, 标没标「现在在这里」]。 */
function pickerRows(dialog: HTMLElement): [string, boolean, boolean][] {
  return [...dialog.querySelectorAll<HTMLButtonElement>("button[data-row-id]")].map((one) => [
    one.querySelector("span")!.textContent!,
    one.disabled,
    one.textContent!.includes("现在在这里"),
  ]);
}

const pick = (dialog: HTMLElement, name: string) => within(dialog).getByRole("button", { name: new RegExp(`^选择 ${name}`) });

describe("「移到…」：笔记行、文件夹行的「···」里；弹选择框，选中了走和拖动同一条写入路", () => {
  it("笔记行悬停出来的「···」：两项「移到…」「删除」；文件夹行的「···」：改名、移到…、删除（「移到…」在中间）", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    const more = within(sidebarOf(frame)).getByRole("button", { name: "「巡夜用鼓还是用铃？」的更多操作" });
    // 同文件夹行那一颗：在那一行里、摆在右边，悬停才出来（`group/row`）。
    expect(more.closest("[data-row-with-action]")).toHaveAttribute("data-row-with-action", "note:nt1");
    expect(more.closest("[data-row-with-action]")!.className).toContain("group/row");
    fireEvent.click(more, { detail: 1 });
    expect(within(within(sidebarOf(frame)).getByRole("menu")).getAllByRole("menuitem").map((one) => one.textContent)).toEqual([
      "移到…",
      "删除",
    ]);
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(within(sidebarOf(frame)).getByRole("button", { name: "「人物」的更多操作" }), { detail: 1 });
    expect(within(within(sidebarOf(frame)).getByRole("menu")).getAllByRole("menuitem").map((one) => one.textContent)).toEqual([
      "改名",
      "移到…",
      "删除",
    ]);
  });

  it("笔记「移到…」→「人物」：选择框是一棵文件夹树、最上面「笔记（最外层）」标「现在在这里」；选中 → `PUT /notes/nt1/location` 带 fa；目录里挪进去、照修改时间落位；修改时间不动", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    const touched = session().planWork.notes.find((one) => one.id === "nt1")!.updatedAt;
    choose(frame, "「巡夜用鼓还是用铃？」的更多操作", "移到…");
    const dialog = movePicker();
    expect(dialog).toHaveAccessibleName("把笔记「巡夜用鼓还是用铃？」移到…");
    expect(pickerRows(dialog)).toEqual([
      ["笔记（最外层）", false, true],
      ["人物", false, false],
      ["配角", false, false],
      ["灵感", false, false],
    ]);
    // 一棵树：「配角」缩在「人物」底下一层。
    const indent = (name: string) => parseFloat(pick(dialog, name).parentElement!.firstElementChild!.getAttribute("style")!.replace(/[^0-9.]/g, ""));
    expect(indent("配角")).toBeGreaterThan(indent("人物"));
    expect(indent("人物")).toBeGreaterThan(indent("笔记（最外层）"));

    fireEvent.click(pick(dialog, "人物"));
    expect(screen.queryByRole("dialog", { name: /移到…$/ })).toBeNull();
    expect(folderOf("nt1")).toBe("fa");
    expect(session().planWork.notes.find((one) => one.id === "nt1")!.updatedAt).toBe(touched);
    expect(noteGroup(frame)).not.toContain("note:nt1");
    fireEvent.click(mustRow(frame, folderRow("fa")));
    // 「人物」里：文件夹在前；笔记照修改时间——np1（09-29）、nt1（09-28）、np2（09-24），没跳到最前。
    expect(noteGroup(frame)).toEqual([
      groupRowId("note"),
      folderRow("fa"),
      folderRow("fb"),
      "note:np1",
      "note:nt1",
      "note:np2",
      folderRow("fc"),
      "note:nt2",
    ]);
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/notes/nt1/location", body: { folderId: "fa" } }]);
  });

  it("挪的是当前开着的那张、挪进折着的「人物 › 配角」：两层自己摊开（照拖动那一套）", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(mustRow(frame, "note:nt2"));
    expect(shownCard(frame)).toBe("note:nt2");
    expect(isOpen(frame, folderRow("fa"))).toBe(false);
    choose(frame, "「新笔记」的更多操作", "移到…");
    fireEvent.click(pick(movePicker(), "配角"));
    expect(folderOf("nt2")).toBe("fb");
    expect(isOpen(frame, folderRow("fa"))).toBe(true);
    expect(isOpen(frame, folderRow("fb"))).toBe(true);
    expect(noteGroup(frame)).toContain("note:nt2");
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/notes/nt2/location", body: { folderId: "fb" } }]);
  });

  it("文件夹「人物」移到…：它自己和它里面的「配角」灰掉、点不动、说得出为什么；「笔记（最外层）」标「现在在这里」；选「灵感」→ `PUT /note-folders/fa/location`，挪进去", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「人物」的更多操作", "移到…");
    const dialog = movePicker();
    expect(dialog).toHaveAccessibleName("把文件夹「人物」移到…");
    expect(pickerRows(dialog)).toEqual([
      ["笔记（最外层）", false, true],
      ["人物", true, false],
      ["配角", true, false],
      ["灵感", false, false],
    ]);
    expect(pick(dialog, "人物")).toHaveAccessibleName("选择 人物 · 就是它");
    expect(pick(dialog, "配角")).toHaveAccessibleName("选择 配角 · 在它里面");
    fireEvent.click(pick(dialog, "配角"));
    expect(movePicker()).toBe(dialog);
    expect(parentOf("fa")).toBeNull();

    fireEvent.click(pick(dialog, "灵感"));
    expect(screen.queryByRole("dialog", { name: /移到…$/ })).toBeNull();
    expect(parentOf("fa")).toBe("fc");
    fireEvent.click(mustRow(frame, folderRow("fc")));
    expect(noteGroup(frame).slice(0, 3)).toEqual([groupRowId("note"), folderRow("fc"), folderRow("fa")]);
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/note-folders/fa/location", body: { parentId: "fc" } }]);
  });

  it("挪子文件夹「配角」：标「现在在这里」的是「人物」；灰的只有它自己；选最外层 → parentId null", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    choose(frame, "「配角」的更多操作", "移到…");
    const dialog = movePicker();
    expect(pickerRows(dialog)).toEqual([
      ["笔记（最外层）", false, false],
      ["人物", false, true],
      ["配角", true, false],
      ["灵感", false, false],
    ]);
    fireEvent.click(pick(dialog, "笔记（最外层）"));
    expect(parentOf("fb")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/note-folders/fb/location", body: { parentId: null } }]);
  });

  it("选「现在在这里」那一层 = 不动：笔记选最外层、文件夹选它现在的上一层——框收起，一个请求都不发，树不变", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「巡夜用鼓还是用铃？」的更多操作", "移到…");
    fireEvent.click(pick(movePicker(), "笔记（最外层）"));
    expect(screen.queryByRole("dialog", { name: /移到…$/ })).toBeNull();
    expect(folderOf("nt1")).toBeNull();

    expand(frame, folderRow("fa"));
    choose(frame, "「配角」的更多操作", "移到…");
    fireEvent.click(pick(movePicker(), "人物"));
    expect(screen.queryByRole("dialog", { name: /移到…$/ })).toBeNull();
    expect(parentOf("fb")).toBe("fa");

    choose(frame, "「程录事」的更多操作", "移到…");
    fireEvent.click(pick(movePicker(), "人物"));
    expect(folderOf("np2")).toBe("fa");
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("键盘走得完：焦点停在笔记行「···」上 → 回车开下拉、焦点落在第一项「移到…」→ 回车 → 选择框、焦点在搜索框 → ↓ ↓ 到「人物」→ 回车：挪进去；那一行跟着进了折着的「人物」，焦点落在「人物」那一行上（不掉到页首）", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    const more = within(sidebarOf(frame)).getByRole("button", { name: "「巡夜用鼓还是用铃？」的更多操作" });
    more.focus();
    // 回车在按钮上 = 一次 `detail` 为 0 的点。
    fireEvent.click(more, { detail: 0 });
    const menu = within(sidebarOf(frame)).getByRole("menu");
    expect(document.activeElement).toHaveAccessibleName("移到…");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toHaveAccessibleName("删除");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toHaveAccessibleName("移到…");
    expect(menu).toContainElement(document.activeElement as HTMLElement);
    fireEvent.click(document.activeElement!, { detail: 0 });

    const dialog = movePicker();
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(pick(dialog, "笔记（最外层）"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(pick(dialog, "人物"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox"));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.click(document.activeElement!, { detail: 0 });

    expect(screen.queryByRole("dialog", { name: /移到…$/ })).toBeNull();
    expect(folderOf("nt1")).toBe("fa");
    expect(more.isConnected).toBe(false);
    expect(document.activeElement).toBe(mustRow(frame, folderRow("fa")));
    await flushWrites();
    expect(server.log()).toEqual([{ method: "PUT", url: "/api/notes/nt1/location", body: { folderId: "fa" } }]);
  });

  it("键盘挪到摊开着的那一层：那一行还画着，焦点回到它那颗「···」上", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"), folderRow("fa"));
    const more = within(sidebarOf(frame)).getByRole("button", { name: "「巡夜用鼓还是用铃？」的更多操作" });
    more.focus();
    fireEvent.keyDown(more, { key: "ArrowDown" });
    fireEvent.click(document.activeElement!, { detail: 0 });
    const dialog = movePicker();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(pick(dialog, "人物"));
    fireEvent.click(document.activeElement!, { detail: 0 });
    expect(folderOf("nt1")).toBe("fa");
    expect(noteGroup(frame)).toContain("note:nt1");
    expect(document.activeElement).toBe(more);
  });

  it("键盘在文件夹的选择框里跳过灰掉的行：挪「人物」时 ↓ 从最外层直接到「灵感」", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    const more = within(sidebarOf(frame)).getByRole("button", { name: "「人物」的更多操作" });
    more.focus();
    fireEvent.keyDown(more, { key: "ArrowDown" });
    expect(document.activeElement).toHaveAccessibleName("改名");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toHaveAccessibleName("移到…");
    fireEvent.click(document.activeElement!, { detail: 0 });
    const dialog = movePicker();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(pick(dialog, "灵感"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /移到…$/ })).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("指针点开的下拉不挪焦点：光标留在正文里；选完「移到…」、框关掉，焦点还在正文", () => {
    stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(mustRow(frame, "note:nt1"));
    const body = noteBody(frame)!;
    body.focus();
    choose(frame, "「巡夜用鼓还是用铃？」的更多操作", "移到…");
    // 选择框的搜索框拿了焦点（`autoFocus`）；选完还回去。
    fireEvent.click(pick(movePicker(), "灵感"));
    expect(folderOf("nt1")).toBe("fc");
    expect(document.activeElement).toBe(body);
  });
});

describe("笔记行「···」→ 删除：同卡上那一颗——页面上的框、确认才删", () => {
  it("开着的那张：框里是模板那一句、焦点在「取消」；确认 → `DELETE /notes/nt1`、标签页变占位、目录少一行；`window.confirm` 一次都没调", async () => {
    const server = stubNotesServer(folderBook);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(mustRow(frame, "note:nt1"));
    choose(frame, "「巡夜用鼓还是用铃？」的更多操作", "删除");
    const dialog = screen.getByRole("alertdialog", { name: "删除笔记" });
    expect(dialog.querySelector("p")!.textContent).toBe("删除笔记「巡夜用鼓还是用铃？」？");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "取消" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(noteGroup(frame)).not.toContain("note:nt1");
    expect(frame.querySelector("[data-card-gone]")?.textContent).toContain("这张卡已经不在了（原来是「巡夜用鼓还是用铃？」）");
    await flushWrites();
    expect(server.log()).toEqual([{ method: "DELETE", url: "/api/notes/nt1?tombstone=1", body: null }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("没开着的那张（在「人物」里）：Esc 取消一个请求都不发；再来一次确认 → 删的是它、开着的那张不动", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(mustRow(frame, "note:nt1"));
    expand(frame, folderRow("fa"));
    choose(frame, "「程录事」的更多操作", "删除");
    expect(screen.getByRole("alertdialog", { name: "删除笔记" }).querySelector("p")!.textContent).toBe("删除笔记「程录事」？");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);

    choose(frame, "「程录事」的更多操作", "删除");
    fireEvent.click(within(screen.getByRole("alertdialog", { name: "删除笔记" })).getByRole("button", { name: "删除" }));
    expect(noteGroup(frame)).not.toContain("note:np2");
    expect(shownCard(frame)).toBe("note:nt1");
    await flushWrites();
    expect(server.log()).toEqual([{ method: "DELETE", url: "/api/notes/np2?tombstone=1", body: null }]);
  });
});

describe("挪失败：回滚", () => {
  it("PUT /notes/{id}/location 失败：那张笔记回到原来那一层，横条说新位置没存进去", async () => {
    stubNotesServer(folderBook, (sent) => sent.method === "PUT");
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    drag(mustRow(frame, "note:nt1"), [mustRow(frame, folderRow("fa"))]);
    expect(folderOf("nt1")).toBe("fa");
    await flushWrites();
    expect(folderOf("nt1")).toBeNull();
    expect(session().writeError).toContain("新位置没能存进包里");
    expect(noteGroup(frame)).toContain("note:nt1");
  });
});

/* ———————————————————————————— live 锁 ———————————————————————————— */

function renameItem(): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "chapter.rename",
    target: { chapterId: "c1" },
    payload: { chapterId: "c1", title: "夜巡" },
    rationale: "因为",
    base: { title: "入司" },
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

function lockLive() {
  const item = renameItem();
  const target = liveTargetOf(item, workTextOf(session().planWork, session().drafts));
  if (isUnlocatable(target)) throw new Error("夹具坏了：定位不住");
  act(() => {
    session().noteProposalArrived(item.id);
    session().noteProposalLocated(item.id, target, null, 0, 1);
  });
  expect(session().liveLocked).toBe(true);
}

describe("live 正画着 diff：新建、改名、删、拖、移到…一律灰掉", () => {
  it("「＋ 新建」、文件夹行上的「＋」「···」、笔记行上的「···」都灰掉；开着的下拉收起；拖不起来、不亮、不发", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    expand(frame, groupRowId("note"));
    fireEvent.click(within(sidebarOf(frame)).getByRole("button", { name: "新建" }));
    expect(within(sidebarOf(frame)).getByRole("menu")).toBeInTheDocument();

    lockLive();
    expect(within(sidebarOf(frame)).queryByRole("menu")).toBeNull();
    for (const name of [
      "新建",
      "在「人物」里新建",
      "「人物」的更多操作",
      "在「灵感」里新建",
      "「灵感」的更多操作",
      "「巡夜用鼓还是用铃？」的更多操作",
      "「新笔记」的更多操作",
    ]) {
      expect(within(sidebarOf(frame)).getByRole("button", { name }), name).toBeDisabled();
    }
    fireEvent.pointerDown(mustRow(frame, "note:nt1"), { pointerId: 1, button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerMove(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(lit(frame)).toEqual([]);
    fireEvent.pointerUp(mustRow(frame, folderRow("fa")), { pointerId: 1, clientX: 20, clientY: 40 });
    expect(folderOf("nt1")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("「移到…」的选择框开着时 live 锁上了：选了也不挪、不发", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「巡夜用鼓还是用铃？」的更多操作", "移到…");
    const dialog = movePicker();
    lockLive();
    fireEvent.click(pick(dialog, "人物"));
    expect(folderOf("nt1")).toBeNull();
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("删笔记的框开着时 live 锁上了：框收起，不删", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「巡夜用鼓还是用铃？」的更多操作", "删除");
    expect(screen.getByRole("alertdialog", { name: "删除笔记" })).toBeInTheDocument();
    lockLive();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(session().planWork.notes.map((one) => one.id)).toContain("nt1");
    await flushWrites();
    expect(server.log()).toEqual([]);
  });

  it("正在改名时 live 锁上了：改名那一格收起，名字不改、不发", async () => {
    const server = stubNotesServer(folderBook);
    mount();
    const frame = newWindow();
    choose(frame, "「灵感」的更多操作", "改名");
    fireEvent.change(within(sidebarOf(frame)).getByRole("textbox", { name: "文件夹名" }), { target: { value: "别的名字" } });
    lockLive();
    expect(within(sidebarOf(frame)).queryByRole("textbox", { name: "文件夹名" })).toBeNull();
    expect(session().planWork.noteFolders.find((one) => one.id === "fc")!.title).toBe("灵感");
    await flushWrites();
    expect(server.log()).toEqual([]);
  });
});
