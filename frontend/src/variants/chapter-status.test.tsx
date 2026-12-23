import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHAPTER_STATUS_LABEL, rememberedStatus, rememberStatuses } from "../chapterStatus";
import { DeleteUndoBar } from "../history/DeleteUndoBar";
import { resetDeleteUndo } from "../history/deleteUndo";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { resetSharedSelections } from "./listSelection";
import { VariantA } from "./VariantA";

/**
 * 章节状态（CHAPTERSTATE 第 1 节）：草稿 / 定稿 / 已发布，缺省草稿，只是一个标记。
 *
 * - 章树右键一章：「标为草稿」「标为定稿」「标为已发布」，现在那一档打勾、灰着；多选着、右键的那一章勾着时一次改勾着的全部（一笔写）。
 * - 章树上只有不是草稿的才露一个记号，指上去说是哪一档；记号在名字那一格里，不挤字数、不盖锁。
 * - 正文抬头「卷 · 第X章」那一行末尾一颗，点开同一张菜单。
 * - 做完底下那一行「撤销」/ ⌘Z 各回各原来那一档。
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

type Sent = { url: string; method: string; body: unknown };
let sent: Sent[] = [];
function backend() {
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = (init?.method ?? "GET").toUpperCase();
      sent.push({ url: String(input), method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ revision: 1 }), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
}
const statusWrites = () => sent.filter((one) => one.method === "PUT" && one.url.includes("/chapters/status"));

afterEach(() => {
  current = null;
  resetDeleteUndo();
  // 章树的勾选按页共用一份（`listSelection.tsx`）：上一条开着的「多选」不带到下一条。
  resetSharedSelections();
  vi.unstubAllGlobals();
});

function withStatuses(statuses: Record<string, "final" | "published">): Work {
  return { ...work, chapters: work.chapters.map((one) => (one.id in statuses ? { ...one, status: statuses[one.id] } : one)) };
}

function open(source: Work = work) {
  backend();
  render(
    <SessionProvider work={source} initialSurface="write">
      <Probe />
      <VariantA />
      <DeleteUndoBar />
    </SessionProvider>,
  );
}

const structure = () => screen.getAllByRole("complementary")[0];
const chapterRow = (id: string) => {
  const row = structure().querySelector<HTMLElement>(`[data-tree-row="${id}"] [data-chapter-row]`);
  if (row === null) throw new Error(`章 ${id} 那一行不在树上`);
  return row;
};
const menu = () => screen.getByRole("menu");
const item = (label: string) => within(menu()).getByRole("menuitemradio", { name: label });
const statuses = () => Object.fromEntries(session().planWork.chapters.map((one) => [one.id, one.status]));
const undoBar = () => document.querySelector<HTMLElement>("[data-delete-undo]");

async function settle() {
  await act(async () => {
    for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
  });
}

describe("章树上的记号", () => {
  it("只有不是草稿的才画；指上去说是哪一档", () => {
    open(withStatuses({ c2: "final", c3: "published" }));
    expect(chapterRow("c1").querySelector("[data-chapter-status]")).toBeNull();
    const final = within(chapterRow("c2")).getByRole("img", { name: "状态：定稿" });
    expect(final).toHaveAttribute("title", "定稿");
    expect(within(chapterRow("c3")).getByRole("img", { name: "状态：已发布" })).toHaveAttribute("title", "已发布");
    expect(structure().querySelectorAll("[data-chapter-status]")).toHaveLength(2);
  });

  it("记号在名字那一格里（跟着名字收窄），不在字数、锁那一头", () => {
    open(withStatuses({ c3: "final" }));
    const mark = chapterRow("c3").querySelector("[data-chapter-status]");
    const name = within(chapterRow("c3")).getByText("青绫纸");
    // 同一个父格：名字那一格的那一层包着名字和记号；字数不在里面。
    expect(mark?.parentElement).toBe(name.closest("span.truncate")?.parentElement);
    expect(mark?.parentElement?.textContent).not.toMatch(/\d/);
  });
});

describe("章树右键改状态", () => {
  it("菜单是三档，现在那一档打勾、灰着", () => {
    open(withStatuses({ c2: "final" }));
    fireEvent.contextMenu(chapterRow("c2"));
    expect(within(menu()).getAllByRole("menuitemradio").map((one) => one.textContent)).toEqual(["标为草稿", "✓标为定稿", "标为已发布"]);
    expect(item("标为定稿")).toBeDisabled();
    expect(item("标为定稿")).toHaveAttribute("title", "已经是定稿");
    expect(item("标为定稿")).toHaveAttribute("aria-checked", "true");
    expect(item("标为草稿")).toBeEnabled();
  });

  it("点一档：书里改了、发一笔 PUT /chapters/status、树上露出记号；撤销回到原来那一档", async () => {
    open();
    fireEvent.contextMenu(chapterRow("c1"));
    fireEvent.click(item("标为已发布"));
    await settle();
    expect(statuses().c1).toBe("published");
    expect(within(chapterRow("c1")).getByRole("img", { name: "状态：已发布" })).toBeInTheDocument();
    await waitFor(() => expect(statusWrites()).toHaveLength(1));
    expect(statusWrites()[0].body).toEqual({ statuses: [{ chapterId: "c1", status: "published" }] });
    expect(undoBar()).toHaveTextContent("已将「第1章 入司」标为已发布");
    fireEvent.click(within(undoBar()!).getByRole("button", { name: "撤销" }));
    await settle();
    expect(statuses().c1).toBe("draft");
    expect(chapterRow("c1").querySelector("[data-chapter-status]")).toBeNull();
    await waitFor(() => expect(statusWrites()).toHaveLength(2));
    expect(statusWrites()[1].body).toEqual({ statuses: [{ chapterId: "c1", status: "draft" }] });
    expect(undoBar()).toHaveTextContent("已撤销，「第1章 入司」回到草稿。");
  });

  it("⌘Z 一次只撤最近那一步", async () => {
    open();
    fireEvent.contextMenu(chapterRow("c1"));
    fireEvent.click(item("标为定稿"));
    await settle();
    fireEvent.contextMenu(chapterRow("c2"));
    fireEvent.click(item("标为已发布"));
    await settle();
    expect([statuses().c1, statuses().c2]).toEqual(["final", "published"]);
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await settle();
    expect([statuses().c1, statuses().c2]).toEqual(["final", "draft"]);
  });

  it("多选着、右键勾着的那一章：一次改勾着的几章，一笔写；撤销各回各的", async () => {
    open(withStatuses({ c2: "published" }));
    fireEvent.click(within(structure()).getByRole("button", { name: "多选" }));
    for (const label of ["第1章 入司", "第2章 名册", "第3章 青绫纸"]) {
      fireEvent.click(within(structure()).getByRole("checkbox", { name: `选中「${label}」` }));
    }
    fireEvent.contextMenu(chapterRow("c3"));
    expect(screen.getByRole("menu", { name: "已选 3 章的菜单" })).toBeInTheDocument();
    // 三章不是同一档：哪一项都不打勾、都按得下去。
    expect(within(menu()).getAllByRole("menuitemradio").every((one) => one.getAttribute("aria-checked") === "false")).toBe(true);
    fireEvent.click(item("标为定稿"));
    await settle();
    expect([statuses().c1, statuses().c2, statuses().c3, statuses().c4]).toEqual(["final", "final", "final", "draft"]);
    await waitFor(() => expect(statusWrites()).toHaveLength(1));
    expect(statusWrites()[0].body).toEqual({
      statuses: ["c1", "c2", "c3"].map((chapterId) => ({ chapterId, status: "final" })),
    });
    expect(undoBar()).toHaveTextContent("已将 3 章标为定稿");
    fireEvent.click(within(undoBar()!).getByRole("button", { name: "撤销" }));
    await settle();
    expect([statuses().c1, statuses().c2, statuses().c3]).toEqual(["draft", "published", "draft"]);
    expect(undoBar()).toHaveTextContent("已撤销，3 章回到原来的状态。");
  });

  it("多选着、右键一章没勾着的：只改它自己", async () => {
    open();
    fireEvent.click(within(structure()).getByRole("button", { name: "多选" }));
    fireEvent.click(within(structure()).getByRole("checkbox", { name: "选中「第1章 入司」" }));
    fireEvent.contextMenu(chapterRow("c4"));
    expect(screen.getByRole("menu", { name: "「第4章 南市」的菜单" })).toBeInTheDocument();
    fireEvent.click(item("标为定稿"));
    await settle();
    expect([statuses().c1, statuses().c4]).toEqual(["draft", "final"]);
  });
});

describe("正文抬头那一颗", () => {
  it("写着现在那一档，点开同一张菜单，改了抬头和章树一起变", async () => {
    open(withStatuses({ c1: "final" }));
    const picker = screen.getByRole("button", { name: "章节状态：定稿" });
    expect(picker).toHaveTextContent("定稿");
    fireEvent.click(picker);
    expect(screen.getByRole("menu", { name: "章节状态" })).toBeInTheDocument();
    fireEvent.click(item("标为已发布"));
    await settle();
    expect(statuses().c1).toBe("published");
    expect(screen.getByRole("button", { name: "章节状态：已发布" })).toBeInTheDocument();
    expect(within(chapterRow("c1")).getByRole("img", { name: "状态：已发布" })).toBeInTheDocument();
  });

  it("草稿那一档也写出来（缺省那一档，字淡）", () => {
    open();
    expect(screen.getByRole("button", { name: "章节状态：草稿" })).toHaveTextContent(CHAPTER_STATUS_LABEL.draft);
  });
});

describe("按原 id 插回来的章照它最后一次见到的那一档", () => {
  it("记过的章不在了照样记得；草稿那一档不留", () => {
    rememberStatuses([{ id: "x1", status: "final" }, { id: "x2", status: "published" }]);
    rememberStatuses([{ id: "x2", status: "draft" }]);
    expect(rememberedStatus("x1")).toBe("final");
    expect(rememberedStatus("x2")).toBe("draft");
    expect(rememberedStatus("没见过")).toBe("draft");
  });
});
