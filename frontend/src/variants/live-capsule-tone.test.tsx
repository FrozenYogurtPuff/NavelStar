import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider, useSession, type Session } from "../session";
import {
  EXIT_BUTTON_CLASS,
  EXIT_BUTTON_DONE_CLASS,
  EXIT_INK_SHADE,
  headTone,
  headToneInk,
  LIVE_BAR_LIVE_CLASS,
  LIVE_BAR_WASH,
} from "./LiveHead";
import { inkShade, inkWash, STATUS_INK, type CardStatus } from "../statusWords";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 胶囊按光标停着的那一条的状态整枚换色，不摆状态小签（作者 2026-09-27：「已拒绝的也是显示成淡红色的，失效显示成淡灰色的，不再显示
 * 状态小签」；已采纳用完成那一套绿，同日上午那一单）。~~已采纳绿、已拒绝淡红、失败淡灰~~——09-29 起跟着墨点色走（作者：「跟，但是待处理的
 * 是现在默认颜色，不跟着换；其他的都跟着变」）：已采纳、全部处理完是已采纳墨点色的淡底，已拒绝、失败各是自己那一档墨点色的淡底，都从
 * `STATUS_INK` 取（和合成卡那几行、live 面板那几颗墨点同一张表）；~~待处理平常白~~——CONTROL 2026-10-15 定：在 live 里待处理那一条也上一档
 * 「在 live 里」的金色，刚进 live 时整段不是白的；**类名和那一档金色写死在这里**（`PLAIN_BEFORE` / `PLAIN_LIVE`），不借常量。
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
    versionRootId: id,
    versionNumber: 1,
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
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method === "PUT") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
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
      return json({ revision: backend.bump() });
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

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const statusOf = (items: readonly ChangeItemView[]) => items.map((item) => `${item.id}:${item.status}`);

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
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
  // 点一下就放弃（作者 2026-10-11）。~~胶囊底下开理由框，框里那颗「放弃」才是确认~~。
  if (document.querySelector("[data-live-deck-dialog]") !== null) throw new Error("胶囊上 ✕ 开出了框：放弃应该点一下就生效");
}

async function adopt() {
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
  fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
}

async function back(to: string) {
  fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
  await waitFor(() => expect(position()).toBe(to));
}

const exitButton = () => within(capsule()).getByRole("button", { name: "退出审阅" });
/** 读屏那一段（看不见的文字）说的状态；没有是 `null`。 */
const spoken = () => capsule().querySelector("[data-live-status]")?.textContent ?? null;

/**
 * 待处理那一段的类名和底色，**写死在这里**，不借 `LIVE_BAR_LIVE_CLASS` / `LIVE_ON_COLOR`：借了的话那个常量自己跟着变了，这一条跟着一起变、
 * 照样绿。~~作者 09-29：「待处理的是现在默认颜色，不跟着换」~~——CONTROL 10-15 定：在 live 里时待处理那一条也上一档「在 live 里」的颜色（金色），
 * 刚进 live 时整段不是白的。~~胶囊改之前那一串（白底、描边、投影）~~ / ~~2026-10-05 卡的抬头那一行（没有自己的底色）~~——10-14 挪到页面顶上的
 * 胶囊条：这一串是那一段的形。
 */
// ~~`border-l border-[#ece5db]`~~ → `flex-1`：作者 11-14 批的左侧导航，这一条挪进协作栏最上面那一行，左边那条线是协作栏自己的边（`LiveHead.tsx` 的 `LIVE_BAR_CLASS`）。
const PLAIN_BEFORE =
  "flex h-full min-w-0 flex-1 items-center transition-colors duration-300 motion-reduce:transition-none gap-1 pl-3 pr-2";
const PLAIN_LIVE = "rgb(243, 230, 207)";

/**
 * 胶囊条那一段的配色：`null` = 平常那一段（形是上面那一串、行内只有金色那一档底，~~没有行内颜色~~）；否则是那一档墨点色（`STATUS_INK`）混进白底的淡底——和墨点同一个
 * 来源。~~还有描边、投影~~：那是胶囊浮在正文上要的，卡里这一行和卡同一层，只换底色。
 */
function expectInk(ink: CardStatus | null) {
  if (ink === null) {
    expect(capsule().className).toBe(PLAIN_BEFORE);
    // ~~一条行内样式都没有~~：只有那一档金色的底（CONTROL 10-15）。
    expect(capsule().style.cssText).toBe(`background-color: ${PLAIN_LIVE};`);
    return;
  }
  expect(capsule().className).toBe(LIVE_BAR_LIVE_CLASS);
  expect(capsule().style.backgroundColor).toBe(inkWash(ink, LIVE_BAR_WASH));
}

/** 胶囊的样子：配色、有没有状态小签（`data-live-note`，不许有）、读屏说什么、退出钮。 */
function expectTone(ink: CardStatus | null, said: string | null, exitClass = EXIT_BUTTON_CLASS) {
  expectInk(ink);
  expect(capsule().querySelector("[data-live-note]")).toBeNull();
  for (const word of ["已采纳", "已拒绝", "失败"]) {
    // 屏幕上看得见的那几格里没有这几个词：只在读屏那一段里。
    const visible = [...capsule().querySelectorAll<HTMLElement>(":scope > *:not([data-live-status])")].map((one) => one.textContent ?? "");
    expect(visible.join("")).not.toContain(word);
  }
  expect(spoken()).toBe(said);
  expect(exitButton().className).toBe(exitClass);
  // 实心退出钮（全部处理完）跟着「完成」走：已采纳墨点色压深四成；平常那一颗没有行内颜色。
  if (exitClass === EXIT_BUTTON_DONE_CLASS) {
    expect(exitButton().style.getPropertyValue("--exit-ink")).toBe(inkShade("adopted", EXIT_INK_SHADE));
  } else {
    expect(exitButton().style.cssText).toBe("");
  }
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
  it("已拒绝深灰、失败偏红、已采纳灰绿（各自墨点色的淡底）、待处理是金色那一档、类名一个字节不变，都没有小签、读屏说得出状态；全部处理完时停在已拒绝的那一条也是完成那一套（= 已采纳那一档）", async () => {
    const items = four();
    stub(items);
    open();
    await enter(4);
    expectTone(null, null);

    // 第 3 处放弃（跳到第 4 处），退回去看：淡红，读屏说「已拒绝」，还有待处理的——不是完成那一套。
    await step("2/4");
    await step("3/4");
    await reject();
    await waitFor(() => expect(position()).toBe("4/4"));
    await back("3/4");
    expect(capsule()).toHaveAttribute("data-live-tone", "rejected");
    expectTone("rejected", "已拒绝");

    // 第 1 处（待处理）：平常。应用它：第 2 处跟着变成失败（找不到了），跳到下一条待处理的第 4 处。
    await back("2/4");
    await back("1/4");
    expectTone(null, null);
    await adopt();
    await waitFor(() => expect(position()).toBe("4/4"));
    await waitFor(() => expect(statusOf(items)[0]).toBe("a:adopted"));

    // 第 2 处（失败）：淡灰，读屏说「失败」。
    await back("3/4");
    await back("2/4");
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-tone", "failed"));
    expectTone("failed", "失败");

    // 第 1 处（已采纳）：完成那一套绿，退出钮照旧。
    await back("1/4");
    expectTone("adopted", "已采纳");

    // 第 4 处（最后一条待处理的）放弃：全部处理完，停在它身上——完成那一套（退出钮实心），不是淡红。
    await step("2/4");
    await step("3/4");
    await step("4/4");
    expectTone(null, null);
    await reject();
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-done", ""));
    expect(position()).toBe("4/4");
    expect(capsule()).toHaveAttribute("data-live-tone", "done");
    expectTone("adopted", "已拒绝", EXIT_BUTTON_DONE_CLASS);
  });

  it("几档各取哪一档墨点色：全部处理完 = 已采纳；已撤回 / 已作废 / 已过期跟同名那一档（~~一律淡灰~~）；待处理和没有光标是平常那一枚", () => {
    expect(headToneInk(headTone(true, "rejected"))).toBe("adopted");
    expect(headToneInk(headTone(true, null))).toBe("adopted");
    for (const status of ["adopted", "rejected", "failed", "superseded", "stale", "reverted"] as const) {
      expect(headToneInk(headTone(false, status))).toBe(status);
    }
    expect(headToneInk(headTone(false, "pending"))).toBeNull();
    expect(headToneInk(headTone(false, null))).toBeNull();
  });

  it("各档底色、描边就是那一档墨点色混进白底（同一个来源）：已采纳灰绿、已拒绝深灰、失败偏红各不相同，也都不是平常的白", () => {
    const wash = (ink: CardStatus) => inkWash(ink, LIVE_BAR_WASH);
    const channels = (color: string) => (color.match(/\d+/g) ?? []).map(Number);
    for (const ink of ["adopted", "rejected", "failed"] as const) {
      // 淡底 = 白底往墨点色挪 0.16：每个通道都落在白和墨点色之间，离白更近。
      const hex = STATUS_INK[ink];
      const dot = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
      channels(wash(ink)).forEach((one, at) => expect(Math.abs(one - Math.round(255 * 0.84 + dot[at] * 0.16))).toBeLessThanOrEqual(0));
      expect(wash(ink)).not.toBe("rgb(255, 255, 255)");
    }
    expect(new Set([wash("adopted"), wash("rejected"), wash("failed")]).size).toBe(3);
    // 待处理那一档的金色（CONTROL 10-15）和这三档都不撞。
    expect(new Set([wash("adopted"), wash("rejected"), wash("failed"), PLAIN_LIVE]).size).toBe(4);
  });
});
