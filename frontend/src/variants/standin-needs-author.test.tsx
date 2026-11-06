import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { assess, PARAGRAPH_TEXTS_KEY } from "../changeList";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { Work } from "../types";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * 全自动替身问下一步时带上「要作者自己定」的那几条（H1 跟进单 order-fe-standin-needs-author，合同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor`）：
 * 这条对话待处理的提议里，替作者按的那只手会挡下、报 `needs_author` 的——原文已变（H1）、挪时间点会颠倒（单 10）、会清掉作者填的值（单 11）——跟着那一次
 * `POST …/auto-step` 发出去，`why` 是卡上那一句；一条都没有就不带这一格。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板），网络换成桩（同 `auto-mode-decide.test.tsx`）：下拉选「全自动模式」、写目标、按发送，第 0 步那一轮回完，
 * 问替身那一下的体就是要看的。替身回「停」，跑一步就收。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.unstubAllGlobals();
});

const THREAD = "chapter:c3";

const chapterText = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();
const P = chapterText.split("\n");

function item(over: Partial<ChangeItemView> & Pick<ChangeItemView, "id" | "setId" | "kind" | "target" | "payload" | "base">): ChangeItemView {
  return {
    versionRootId: over.id,
    versionNumber: 1,
    position: 0,
    rationale: "",
    variantGroup: `g-${over.id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...over,
  };
}

/** 说段号、记了原文的改写：第 2 段提议之后被作者改过 → 原文已变。 */
const drifted = (): ChangeItemView =>
  item({
    id: "h1",
    setId: "s1",
    kind: "text.replace",
    target: { chapter_id: "c3", replace_from: 1, replace_to: 2, head: P[0], [PARAGRAPH_TEXTS_KEY]: [P[0], "作者改之前的第二段。"] },
    payload: { text: "改写。" },
    base: { exists: true, chapter_id: "c3", text: chapterText },
  });
/** 照原样能替换的那一条。 */
const ready = (): ChangeItemView =>
  item({
    id: "r1",
    setId: "s1",
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: "雨落到第三更才停" },
    payload: { text: "雨下到三更才歇" },
    base: { exists: true, chapter_id: "c3", text: chapterText },
  });
/** 「南市火后」（t4）挪到「青绫案发」最前面。 */
const move = (): ChangeItemView =>
  item({
    id: "m1",
    setId: "s1",
    kind: "time.point.move",
    target: { id: "t4" },
    payload: { parent_id: "sf3", after_id: null },
    base: { exists: true, parent_id: "sf3", after_id: "t3" },
  });
const REALM = { id: "fld-realm", name: "境界", type: "text" as const, options: [] };
/** 「人物」的字段表换成空的。 */
const dropFields = (): ChangeItemView =>
  item({
    id: "f1",
    setId: "s1",
    kind: "card_category.settings",
    target: { id: "cat-person" },
    payload: { fields: [] },
    base: { exists: true, fields: [REALM] },
  });

/** 程录事（k5）在场「青绫抵司」→「南市火后」。 */
const ranged: Work = { ...work, concepts: work.concepts.map((card) => (card.id === "k5" ? { ...card, existsUntil: "t4" } : card)) };
/** 「人物」有一格「境界」。 */
const realm: Work = {
  ...work,
  cardCategories: work.cardCategories.map((one) => (one.id === "cat-person" ? { ...one, fields: [REALM] } : one)),
};

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const frame = (events: Record<string, unknown>[]) =>
  new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));

/** `impact`：问「换成这份字段表会清掉多少值」（`POST /card-categories/…/fields-impact`）回什么。 */
function stub(items: ChangeItemView[], impact: unknown = { cards: 0, fields: [], options: [] }): Call[] {
  const sets: ChangeSetView[] = [{ id: "s1", threadId: THREAD, roundId: "r1", createdAt: "2026-10-01T00:00:00Z", status: "pending" }];
  const calls: Call[] = [];
  let rounds = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ method, url, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/fields-impact")) return json(impact);
      if (url.endsWith("/auto-step")) {
        const asked = JSON.parse(raw ?? "{}") as { runId: string; step: number };
        return json({ runId: asked.runId, step: asked.step, decisions: [], dropped: [], next: { kind: "stop", reason: "看过了" } });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        const threadId = (init?.headers as Record<string, string>)["x-agent-thread-id"];
        rounds += 1;
        const message = `m-auto-${rounds}`;
        return new Response(
          frame([
            { type: "RUN_STARTED", threadId, runId: `r-auto-${rounds}` },
            { type: "TEXT_MESSAGE_START", messageId: message, role: "assistant" },
            { type: "TEXT_MESSAGE_CONTENT", messageId: message, delta: "好。" },
            { type: "TEXT_MESSAGE_END", messageId: message },
            { type: "RUN_FINISHED", threadId, runId: `r-auto-${rounds}` },
          ]),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/history")) {
        const source = (JSON.parse(raw ?? "{}") as { source?: string }).source ?? "before-apply";
        return json({ id: `h-${source}`, createdAt: "2026-10-22T00:00:00Z", label: "全自动模式开始前", packageTitle: "巡夜录", source });
      }
      if (url.includes("/change-items/")) return json(items.find((entry) => url.includes(`/change-items/${entry.id}`)) ?? {});
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
    }),
  );
  return calls;
}

function open(book: Work) {
  render(
    <SessionProvider work={book} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

async function listed(n: number) {
  await waitFor(() => expect(screen.getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
}

/** 下拉选「全自动模式」、写目标、按发送；等替身那一步回完（回的是「停」），交回问替身那一下的体。 */
async function askedOnce(calls: Call[]): Promise<Record<string, unknown>> {
  fireEvent.click(screen.getByRole("button", { name: /^AI 模式：/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: /^全自动模式/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "最大步数" }), { target: { value: "1" } });
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "把这一章收一收" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(document.querySelector("[data-auto-end]")).not.toBeNull());
  const asked = calls.filter((call) => call.method === "POST" && call.url.endsWith("/auto-step"));
  expect(asked).toHaveLength(1);
  return asked[0].body ?? {};
}

describe("全自动替身问下一步：带上要作者自己定的那几条（合同 autoStep.needsAuthor）", () => {
  it("原文已变（H1）：带这一条，why 是卡上那一句（段号的 `paragraphDriftNote`）；照原样能替换的那一条不带", async () => {
    const items = [ready(), drifted()];
    const calls = stub(items);
    open(work);
    await listed(2);
    const verdict = assess(drifted(), workTextOf(work, {}));
    if (verdict.outcome !== "drifted" || verdict.note === undefined) throw new Error(`本该判成原文已变、带段号那一句：${verdict.outcome}`);
    // 卡上说的就是这一句。
    await waitFor(() => expect(document.querySelector('[data-proposed-item-id="h1"]')?.textContent ?? "").toContain(verdict.note));
    const body = await askedOnce(calls);
    expect(body.needsAuthor).toEqual([{ itemId: "h1", why: verdict.note }]);
  });

  it("挪时间点会颠倒（单 10）：带这一条，why 是「挪了以后「程录事」的在场区间会颠倒，要作者自己确认」", async () => {
    const calls = stub([move()]);
    open(ranged);
    await listed(1);
    const body = await askedOnce(calls);
    expect(body.needsAuthor).toEqual([{ itemId: "m1", why: "挪了以后「程录事」的在场区间会颠倒，要作者自己确认" }]);
  });

  it("会清掉作者填的值（单 11）：问了后端那一份数，带这一条，why 是那只手被挡时卡上那一句", async () => {
    const calls = stub([dropFields()], { cards: 1, fields: [{ id: "fld-realm", name: "境界", cards: 1 }], options: [] });
    open(realm);
    await listed(1);
    const body = await askedOnce(calls);
    expect(body.needsAuthor).toEqual([
      { itemId: "f1", why: "采纳这一条会清掉作者在 1 张卡上填过的值（「境界」1 张），要作者自己确认；这一条没有写进作品，留给作者" },
    ]);
    // 问的是这一条要换成的那一份字段表（空的）。
    const asked = calls.filter((call) => call.method === "POST" && call.url.endsWith("/card-categories/cat-person/fields-impact"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((call) => JSON.stringify(call.body) === JSON.stringify({ fields: [] }))).toBe(true);
  });

  it("一条要作者定的都没有（照原样能替换、挪了不颠倒、不清值）：不带这一格（合同：空的同不带）", async () => {
    const items = [ready(), move(), dropFields()];
    const calls = stub(items);
    open(realm);
    await listed(3);
    const body = await askedOnce(calls);
    expect(Object.keys(body)).not.toContain("needsAuthor");
    expect(body).toMatchObject({ goal: "把这一章收一收", step: 1, maxSteps: 1 });
  });
});
