import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import {
  CAPSULE_BODY_CLASS,
  CAPSULE_DONE_BODY_CLASS,
  CAPSULE_FAILED_BODY_CLASS,
  CAPSULE_REJECTED_BODY_CLASS,
  EXIT_BUTTON_CLASS,
  EXIT_BUTTON_DONE_CLASS,
} from "./liveCapsuleLayout";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 胶囊按光标停着的那一条的状态整枚换色，不摆状态小签（作者 2026-09-27：「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示
 * 状态小签」；已采纳用完成那一套绿，同日上午那一单）：已采纳绿、已拒绝淡红、失败淡灰、待处理平常白；全部处理完时一律完成那一套。
 * 读屏照样知道是什么状态（胶囊里一段看不见的文字）。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩（同 `live-check-all.test.tsx`）。
 */

afterEach(restoreScrollProbe);

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    setId,
    position: 0,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: "",
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

const setsOf = (items: readonly ChangeItemView[]): ChangeSetView[] =>
  items.map((item, index) => ({
    id: item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));

type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stub(items: ChangeItemView[]): Call[] {
  const calls: Call[] = [];
  const sets = setsOf(items);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals(items.map((entry) => entry.id)));
      // 空体那一趟是探测模型配没配：回 400 = 配了。
      if (url.includes("/agent/chat")) return json({ detail: "request body must be non-empty JSON" }, 400);
      if (url.includes("/history")) {
        return json({ id: `h${calls.length}`, createdAt: "2026-09-27T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          if (patch["application"] !== undefined) {
            target.application = patch["application"] as ChangeItemView["application"];
          }
          if (typeof patch["outcomeNote"] === "string") target.outcomeNote = patch["outcomeNote"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
    }),
  );
  return calls;
}

function open(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

const panel = () => screen.getByRole("region", { name: "live mode 进度" });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);

async function enter(n: number) {
  await waitFor(() => expect(within(panel()).getByText(`待处理 ${n} 条`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(within(panel()).getByRole("button", { name: "进入 live mode" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
}

async function step(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

async function reject() {
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
  fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
  const dialog = document.querySelector<HTMLElement>("[data-live-deck-dialog]");
  if (dialog === null) throw new Error("胶囊底下没开放弃的理由框");
  fireEvent.click(within(dialog).getByRole("button", { name: "放弃" }));
}

async function adopt() {
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
  fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
}

async function back(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

const exitButton = () => within(capsule()).getByRole("button", { name: "退出 live mode" });
/** 读屏那一段（看不见的文字）说的状态；没有是 `null`。 */
const spoken = () => capsule().querySelector("[data-live-status]")?.textContent ?? null;

/** 胶囊的样子：配色、有没有状态小签（`data-live-note`，不许有）、读屏说什么、退出钮。 */
function expectTone(bodyClass: string, said: string | null, exitClass = EXIT_BUTTON_CLASS) {
  expect(capsule().className).toBe(bodyClass);
  expect(capsule().querySelector("[data-live-note]")).toBeNull();
  for (const word of ["已应用", "已拒绝", "失败"]) {
    // 屏幕上看得见的那几格里没有这几个词：只在读屏那一段里。
    const visible = [...capsule().querySelectorAll<HTMLElement>(":scope > *:not([data-live-status])")].map((one) => one.textContent ?? "");
    expect(visible.join("")).not.toContain(word);
  }
  expect(spoken()).toBe(said);
  expect(exitButton().className).toBe(exitClass);
}

/** 四条：a、x、c、d。`x` 要改的「浸透一角」就在 `a` 要换掉的那一截里——`a` 一写，`x` 就找不到了（失败）。 */
function four(): ChangeItemView[] {
  return [
    rewrite("a", "s1", "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("x", "s2", "浸透一角", "浸透了一角"),
    rewrite("c", "s3", "南市方向有火光", "南边坊里有火光"),
    rewrite("d", "s4", "远处隐约的铜铃声", "远处隐隐的铜铃"),
  ];
}

describe("胶囊按条目状态整枚换色、不摆状态小签（作者 09-27）", () => {
  it("已拒绝淡红、失败淡灰、待处理平常、已采纳完成绿，都没有小签、读屏说得出状态；全部处理完时停在已拒绝的那一条也是完成那一套", async () => {
    const items = four();
    stub(items);
    open();
    await enter(4);
    expectTone(CAPSULE_BODY_CLASS, null);

    // 第 3 处放弃（跳到第 4 处），退回去看：淡红，读屏说「已拒绝」，还有待处理的——不是完成那一套。
    await step("2/4");
    await step("3/4");
    await reject();
    await waitFor(() => expect(position()).toBe("4/4"));
    await back("3/4");
    expect(capsule()).toHaveAttribute("data-live-tone", "rejected");
    expectTone(CAPSULE_REJECTED_BODY_CLASS, "已拒绝");

    // 第 1 处（待处理）：平常。应用它：第 2 处跟着变成失败（找不到了），跳到下一条待处理的第 4 处。
    await back("2/4");
    await back("1/4");
    expectTone(CAPSULE_BODY_CLASS, null);
    await adopt();
    await waitFor(() => expect(position()).toBe("4/4"));
    await waitFor(() => expect(statusOf(items)[0]).toBe("a:adopted"));

    // 第 2 处（失败）：淡灰，读屏说「失败」。
    await back("3/4");
    await back("2/4");
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-tone", "failed"));
    expectTone(CAPSULE_FAILED_BODY_CLASS, "失败");

    // 第 1 处（已采纳）：完成那一套绿，退出钮照旧。
    await back("1/4");
    expectTone(CAPSULE_DONE_BODY_CLASS, "已应用");

    // 第 4 处（最后一条待处理的）放弃：全部处理完，停在它身上——完成那一套（退出钮实心），不是淡红。
    await step("2/4");
    await step("3/4");
    await step("4/4");
    expectTone(CAPSULE_BODY_CLASS, null);
    await reject();
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-done", ""));
    expect(position()).toBe("4/4");
    expect(capsule()).toHaveAttribute("data-live-tone", "done");
    expectTone(CAPSULE_DONE_BODY_CLASS, "已拒绝", EXIT_BUTTON_DONE_CLASS);
  });
});
