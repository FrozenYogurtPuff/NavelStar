import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textHash } from "../adoptRemote";
import { LOCKED_PROPOSAL_TITLE } from "../lockView";
import { SessionProvider } from "../session";
import { textBackend, type TextBackend } from "../test-fixtures/textBackend";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { Beat, LockRef, Work } from "../types";
import { restoreScrollProbe } from "../variants/scrollProbe";
import { VariantA } from "../variants/VariantA";

/**
 * EXP-BATCH4 P4：锚点原文在章里不止一处时，锁按作者指的那一处量（exp 复现 `exp-batch4-evidence/f/vt/ambig_lock.probe.test.ts`，场景照抄）。
 *
 * 第 3 章换成「甲说：走。\n乙在门外等了很久。\n甲说：走。\n丙到了。」，节拍「定版的开头」[0, 5) 锁着（章没锁）。AI 把「甲说：走。」改成「甲说：今晚就走。」，
 * 锚点两处。~~两颗「就用这一处」都能按、`adopt()` 兜底也按章末量 → 选第一处就改了锁着的那一拍~~。现在：第一处那颗灰、悬停说锚点唯一时锁着那一句；
 * 第二处照样能用、写对地方；绕过按钮直接调第一处那颗的 `onClick`（灰着的按钮 React 不派点击，这是「按钮没挡住」时 `adopt()` 那一道兜底）→ 不写，卡上说为什么；
 * 两处都锁着 → 整张卡照锚点唯一时锁着那样（标题旁那颗小锁、两颗都灰）。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板），网络换成桩（同 `variants/lock-title-order.test.tsx`）。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.unstubAllGlobals();
});

const TEXT = "甲说：走。\n乙在门外等了很久。\n甲说：走。\n丙到了。";
const BEAT_LOCK: LockRef = { kind: "beat", id: "bx1", versionKey: null };
const CHAPTER_LOCK: LockRef = { kind: "chapter", id: "c3", versionKey: null };

function book(locks: LockRef[]): Work {
  const beats: Beat[] = [
    { id: "bx1", position: 0, title: "定版的开头", range: { start: 0, end: 5 }, color: "", tailFollowing: false },
    { id: "bx2", position: 1, title: "后面那一拍", range: { start: 6, end: 30 }, color: "", tailFollowing: false },
  ];
  return {
    ...work,
    chapters: work.chapters.map((one) => (one.id === "c3" ? { ...one, text: TEXT, wordCount: TEXT.length, beats } : one)),
    nodes: work.nodes.map((node) => ({
      ...node,
      textRefs: node.textRefs.filter((ref) => ref.from.chapterId !== "c3" && ref.to.chapterId !== "c3"),
    })),
    locks,
  };
}

const proposal = (): ChangeItemView => ({
  id: "a",
  versionRootId: "a",
  versionNumber: 1,
  setId: "s1",
  position: 0,
  kind: "text.replace",
  target: { chapter_id: "c3", anchor: "甲说：走。" },
  payload: { text: "甲说：今晚就走。" },
  rationale: "",
  base: { exists: true, chapter_id: "c3", text: TEXT },
  variantGroup: "g-a",
  variantIndex: 1,
  editedByAuthor: false,
  status: "pending",
});

type Call = { method: string; url: string; body: Record<string, unknown> | null };

/** `locks`：后端那一本书和页面开的是同一本（`book(locks)`）。 */
function stub(items: ChangeItemView[], locks: LockRef[]): { calls: Call[]; backend: TextBackend } {
  const sets: ChangeSetView[] = [{ id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-10-01T00:00:00Z", status: "pending" }];
  const calls: Call[] = [];
  // 正文两类采纳 / 撤回搬到了后端（第 4 批，单子 order-adopt-b4）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, book(locks));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-10-01T00:00:00Z", label: "应用变更前", packageTitle: "某本书", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items[0];
        if (method === "PATCH" && raw !== null) {
          const patch = JSON.parse(raw) as { status?: string; application?: unknown };
          if (patch.status !== undefined) target.status = patch.status as ChangeItemView["status"];
          if (patch.application !== undefined) target.application = patch.application as ChangeItemView["application"];
        }
        return json(target);
      }
      return json({ revision: backend.bump() });
    }),
  );
  return { calls, backend };
}

function open(locks: LockRef[]) {
  render(
    <SessionProvider work={book(locks)} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

const card = () => {
  const found = document.querySelector<HTMLElement>('[data-proposed-item-id="a"] li[data-fold-block]');
  if (found === null) throw new Error("对话里没有那张卡");
  return found;
};
const useHere = (index: number) => {
  const li = card().querySelector<HTMLElement>(`[data-occurrence="${index}"]`);
  if (li === null) throw new Error(`第 ${index + 1} 处不在卡上`);
  return within(li).getByRole("button", { name: "就用这一处" });
};
/** 写第 3 章正文的那几笔（PATCH / PUT 到这一章上）。 */
const chapterWrites = (calls: Call[]) => calls.filter((call) => call.method !== "GET" && /\/chapters\/c3(\/|$)/.test(new URL(call.url, "http://x").pathname));
/** 交给后端采纳的那几趟（`POST /change-items/adopt`，正文两类第 4 批搬过去以后写正文走的是它）。 */
const adopts = (calls: Call[]) => calls.filter((call) => call.method === "POST" && call.url.endsWith("/change-items/adopt"));
const textOf = (backend: TextBackend) => backend.book.chapters.find((one) => one.id === "c3")?.text;

/** 灰着的按钮 React 不派点击：直接调它的 `onClick`，就是「按钮没挡住」那一下（同一拍刚点上的锁、别的入口）。 */
function bypass(button: HTMLElement) {
  const key = Object.keys(button).find((one) => one.startsWith("__reactProps$"));
  if (key === undefined) throw new Error("拿不到这颗按钮的 props");
  const props = (button as unknown as Record<string, { onClick: (event: unknown) => void }>)[key];
  props.onClick({ stopPropagation: () => {}, preventDefault: () => {} });
}

describe("锚点不止一处：锁按作者指的那一处量（EXP-BATCH4 P4）", () => {
  it("只锁了「定版的开头」：第一处那颗灰、悬停说锁着那一句；第二处能用、写对地方；整张卡不挂小锁", async () => {
    const { calls, backend } = stub([proposal()], [BEAT_LOCK]);
    open([BEAT_LOCK]);
    await waitFor(() => expect(useHere(1)).toBeInTheDocument());
    expect(useHere(0)).toBeDisabled();
    expect(useHere(0)).toHaveAttribute("title", LOCKED_PROPOSAL_TITLE);
    expect(useHere(1)).toBeEnabled();
    expect(card().querySelector("[data-card-locked]")).toBeNull();

    fireEvent.click(useHere(1));
    /*
      ~~页面自己写第 3 章正文（PUT …/text）~~：正文第 4 批搬到了后端（单子 order-adopt-b4）。交给后端那一趟带上作者指的第几处（从 0 数）和按下那一刻那一章
      正文的指纹，后端照那一处写；页面一笔正文都不写。
    */
    await waitFor(() => expect(adopts(calls)).toHaveLength(1));
    expect(adopts(calls)[0].body).toEqual({
      itemIds: ["a"],
      seen: { a: { outcome: "ambiguous", occurrence: 1, textHash: await textHash(TEXT) } },
      batch: ["a"],
    });
    // 写的是第二处：第一处（锁着那一拍里）原样。
    await waitFor(() => expect(textOf(backend)).toBe("甲说：走。\n乙在门外等了很久。\n甲说：今晚就走。\n丙到了。"));
    expect(chapterWrites(calls)).toEqual([]);
  });

  it("绕过按钮直接走 `adopt()` 指着锁着的第一处：一笔不写，卡上说为什么", async () => {
    const { calls, backend } = stub([proposal()], [BEAT_LOCK]);
    open([BEAT_LOCK]);
    await waitFor(() => expect(useHere(0)).toBeInTheDocument());
    bypass(useHere(0));
    await waitFor(() => expect(card()).toHaveTextContent(`${LOCKED_PROPOSAL_TITLE}。`));
    await new Promise((done) => setTimeout(done, 200));
    expect(chapterWrites(calls)).toEqual([]);
    // 正文第 4 批搬到了后端（单子 order-adopt-b4）：写正文走的是交给后端那一趟，~~只看页面写第 3 章那几笔~~ 现在是空对空——一趟都没交、书没动。
    expect(adopts(calls)).toEqual([]);
    expect(textOf(backend)).toBe(TEXT);
  });

  it("两处都锁着（整章锁着）：整张卡照锚点唯一时锁着那样——标题旁那颗小锁，两颗都灰", async () => {
    stub([proposal()], [CHAPTER_LOCK]);
    open([CHAPTER_LOCK]);
    await waitFor(() => expect(useHere(0)).toBeInTheDocument());
    expect(card().querySelector("[data-card-locked]")).not.toBeNull();
    expect(useHere(0)).toBeDisabled();
    expect(useHere(1)).toBeDisabled();
  });
});
