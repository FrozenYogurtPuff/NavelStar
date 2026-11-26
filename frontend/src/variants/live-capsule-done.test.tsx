import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { EXIT_BUTTON_CLASS, EXIT_BUTTON_DONE_CLASS, LIVE_BAR_LIVE_CLASS, LIVE_BAR_WASH, LIVE_ON_COLOR } from "./LiveHead";
import { inkWash, type CardStatus } from "../statusWords";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 这一次 live 全部处理完，胶囊变绿（作者 2026-09-27：「live mode 全部完成后，胶囊颜色可以变绿色表示已经可以结束」）。
 *
 * 2026-10-05 起「胶囊」是协作栏那张 live 卡的抬头那一行（`LiveHead.tsx`，~~浮着的那一枚~~）：同样整行换底色、退出钮同样在全部处理完时
 * 变实心——只是从图标钮换成写着「退出」两个字的实心钮（那时它是下一步该按的，图标说不清）。
 *
 * 挂的是真组合（`VariantA` + 协作栏 + 清单面板 + 胶囊 + live 面板），网络换成桩，桩同 `live-deck.test.tsx`：状态、采纳记录、
 * 撤回都真记下来。
 */

afterEach(() => {
  restoreScrollProbe();
  vi.restoreAllMocks();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, position: number, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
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

/** 一轮三条，互不重叠：第 3 条留着待处理，好让「停在已拒绝的那一条」时还没全部处理完。 */
function three(): ChangeItemView[] {
  return [...two(), rewrite("c", 2, "远处隐约的铜铃声", "远处隐隐的铜铃")];
}

/** 一轮两条，互不重叠。 */
function two(): ChangeItemView[] {
  return [
    rewrite("a", 0, "被潮气浸透一角", "被雨气浸透了半边"),
    rewrite("b", 1, "浆色也对不上", "浆色怎么也仿不出来"),
  ];
}

const SETS: ChangeSetView[] = [
  { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-04T00:00:00Z", status: "pending" },
];

function stub(items: ChangeItemView[]) {
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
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
        return json({ id: "h1", createdAt: "2026-09-27T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}`));
        if (target !== undefined && url.endsWith("/revert")) {
          // 真后端（`revert_status`）：撤回 = 回到采纳之前，状态回 `pending`、采纳记录清掉。
          target.status = "pending";
          target.application = null;
          target.revertedAt = "2026-09-27T00:00:00Z";
        } else if (target !== undefined && raw !== null) {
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
      if (url.includes("/change-sets")) return json(SETS);
      return json({ revision: backend.bump() });
    }),
  );
}

function open() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
}

const panel = () => screen.getByRole("region", { name: "提议列表" });
const capsule = () => screen.getByRole("group", { name: "审阅提议导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const exitButton = () => within(capsule()).getByRole("button", { name: "退出审阅" });
const done = () => capsule().dataset.liveDone !== undefined;

async function enter(n: number) {
  await waitFor(() => expect(screen.getByText(`${n} 条待处理`)).toBeInTheDocument());
  await act(async () => undefined);
  fireEvent.click(screen.getByRole("button", { name: "进入审阅提议" }));
  await waitFor(() => expect(position()).toBe(`1/${n}`));
  await waitFor(() => expect(within(capsule()).getByRole("button", { name: "应用" })).toBeEnabled());
}

/**
 * 按墨点色换过色的那一行（09-29 起，作者：「跟，但是待处理的是现在默认颜色，不跟着换；其他的都跟着变」）：~~完成那一套 `CAPSULE_DONE_BODY_CLASS`
 * / 已拒绝那一套 `CAPSULE_REJECTED_BODY_CLASS`~~，形状类 + 那一档墨点色的淡底（全部处理完 = 已采纳那一档）。~~形状类换一串
 * （`CAPSULE_INK_BODY_CLASS`）~~：形不随状态变（~~`LIVE_HEAD_CLASS`，抬头那一行~~ 10-14 挪到顶上的胶囊条，`LIVE_BAR_LIVE_CLASS`），颜色全在行内的底色上。
 */
function expectInk(ink: CardStatus) {
  expect(capsule().className).toBe(LIVE_BAR_LIVE_CLASS);
  expect(capsule().style.backgroundColor).toBe(inkWash(ink, LIVE_BAR_WASH));
}

/**
 * 平常那一段（光标停在待处理的上）：没有「完成」记号，退出钮是平常那一颗图标钮（不写字）。~~没有行内底色（就是卡的底）~~——CONTROL 10-15 定：
 * 胶囊条整段上色是「在 live 里」的样子，待处理那一条也上金色那一档（`LIVE_ON_COLOR`），不然刚进 live 时整段还是白的。~~胶囊是平常那一份类
 * （`CAPSULE_BODY_CLASS`）~~：形不随状态变。
 */
function expectOrdinary() {
  expect(done()).toBe(false);
  expect(capsule()).not.toHaveAttribute("data-live-adopted");
  expect(capsule().className).toBe(LIVE_BAR_LIVE_CLASS);
  expect(capsule().style.backgroundColor).toBe(LIVE_ON_COLOR);
  expect(exitButton().className).toBe(EXIT_BUTTON_CLASS);
  expect(exitButton().textContent).toBe("");
}

/** 全部处理完的退出钮：实心、写着「退出」（那时它是下一步该按的那一颗）。 */
function expectDoneExit() {
  expect(exitButton().className).toBe(EXIT_BUTTON_DONE_CLASS);
  expect(exitButton().textContent).toBe("退出");
}

/**
 * 停在一条已采纳的条目上（还没全部处理完）：整枚胶囊是完成那一套配色、没有「已应用」那颗小签；退出钮照旧平常样子（作者 2026-09-27：
 * 「显示已同意的条目时badge不是添加一个新的「已应用的小气泡」，而是整个badge变绿，就像全局完成时候的那个badge背景变绿一样」）。
 */
function expectAdoptedHere() {
  expect(done()).toBe(false);
  expect(capsule()).toHaveAttribute("data-live-adopted", "");
  expectInk("adopted");
  // 没有「已应用」那颗小签；那个词只留给读屏（屏幕上看不见的那一段，作者 09-27 下午：状态由配色说）。
  expect(capsule().querySelector("[data-live-note]")).toBeNull();
  expect(capsule().querySelector("[data-live-status]")?.textContent).toBe("已采纳");
  expect(exitButton().className).toBe(EXIT_BUTTON_CLASS);
}

describe("live 胶囊 · 全部处理完换成完成那一套（作者 09-27；09-29 起完成那一套 = 已采纳墨点色的灰绿，~~绿~~）", () => {
  it("第一条应用了、还有一条待处理：平常样子；最后一条放弃之后：完成样子（已采纳墨点色的淡底、退出钮实心）；撤销第一条回到待处理：样子撤掉", async () => {
    // 撤回前那一句确认（`UNDO_CONFIRM`）：作者按「是」。
    vi.spyOn(window, "confirm").mockReturnValue(true);
    stub(two());
    open();
    await enter(2);
    expectOrdinary();

    // 第 1 处：应用。还剩第 2 处待处理——不算完；记下之后跳到第 2 处（作者 09-27），那一条待处理：平常样子。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/2"));
    expectOrdinary();
    // 退回第 1 处：停在这一条已采纳的上面，整枚是完成配色、退出钮照旧（作者 09-27，见下一组）。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "撤销" })).toBeInTheDocument());
    expectAdoptedHere();

    // 第 2 处：放弃（理由框空着直接放弃）——这是最后一条待处理的；没有下一条了，停在它身上。
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(position()).toBe("2/2"));
    expectOrdinary();
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
    // 点一下就放弃（作者 2026-10-11）。~~胶囊底下开理由框，框里那颗「放弃」才是确认~~。
    if (document.querySelector("[data-live-deck-dialog]") !== null) throw new Error("胶囊上 ✕ 开出了框：放弃应该点一下就生效");

    await waitFor(() => expect(done()).toBe(true));
    expectInk("adopted");
    expectDoneExit();
    // 和 live 面板「待处理 X」同一个口径：这时候面板上那个数是 0。
    expect(within(panel()).getByText(/待处理\s*0/)).toBeInTheDocument();

    // 退回第 1 处（已采纳、全部处理完）：照「全部处理完」那一套，退出钮实心。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("1/2"));
    expectInk("adopted");
    expectDoneExit();
    // 撤销：它回到待处理，胶囊回到平常样子。
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(done()).toBe(false));
    expectOrdinary();
  });
});

/** 作者 10-07：「所有undo和redo的tool icon换个比例正常一点的」——胶囊上那颗「撤销」和正文按钮条、大纲工具栏是同一颗画的图标。 */
describe("live 胶囊 · 撤销那一颗的图标", () => {
  it("停在已采纳的那一条上，「撤销」那颗是画的（`data-icon=\"undo\"`），不是字符 ↶；名字照旧", async () => {
    stub(two());
    open();
    await enter(2);
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/2"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    const undo = await waitFor(() => within(capsule()).getByRole("button", { name: "撤销" }));
    expect(undo.querySelector('svg[data-icon="undo"]')).not.toBeNull();
    expect(undo.textContent).not.toMatch(/[↶↷]/);
  });
});

describe("live 胶囊 · 停在已同意的条目上整枚换成完成那一套（作者 09-27；09-29 起跟墨点色走）", () => {
  it("停在已采纳的：已采纳墨点色的淡底、没有「已应用」小签、退出钮照旧；挪到待处理的：回到平常；停在已拒绝的：已拒绝墨点色（深灰）的淡底、没有小签（~~淡红~~，09-29 跟墨点；~~「已拒绝」小签还在、不变绿~~，作者 09-27 下午改）", async () => {
    stub(three());
    open();
    await enter(3);

    // 第 1 处应用：记下之后跳到第 2 处（作者 09-27）；退回去停在它上面。
    fireEvent.click(within(capsule()).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    // 第 2 处（待处理）：平常。
    expectOrdinary();
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "撤销" })).toBeInTheDocument());
    expectAdoptedHere();

    // 回第 2 处放弃它（跳到第 3 处），再退回去停在它上面：「已拒绝」小签还在，不变绿（第 3 处还待处理，没全部处理完）。
    fireEvent.click(within(capsule()).getByRole("button", { name: "下一处" }));
    await waitFor(() => expect(position()).toBe("2/3"));
    await waitFor(() => expect(within(capsule()).getByRole("button", { name: "放弃" })).toBeEnabled());
    fireEvent.click(within(capsule()).getByRole("button", { name: "放弃" }));
    // 点一下就放弃（作者 2026-10-11）。~~胶囊底下开理由框，框里那颗「放弃」才是确认~~。
    if (document.querySelector("[data-live-deck-dialog]") !== null) throw new Error("胶囊上 ✕ 开出了框：放弃应该点一下就生效");
    await waitFor(() => expect(position()).toBe("3/3"));
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    // ~~「已拒绝」小签还在、不变绿~~：作者 2026-09-27 下午——「已拒绝的也是显示成淡红色的……不再显示状态小签」。
    await waitFor(() => expect(capsule()).toHaveAttribute("data-live-tone", "rejected"));
    expectInk("rejected");
    expect(capsule().querySelector("[data-live-note]")).toBeNull();
    expect(capsule().querySelector("[data-live-status]")?.textContent).toBe("已拒绝");
    expect(exitButton().className).toBe(EXIT_BUTTON_CLASS);

    // 退回第 1 处：又是完成配色。
    fireEvent.click(within(capsule()).getByRole("button", { name: "上一处" }));
    await waitFor(() => expect(position()).toBe("1/3"));
    expectAdoptedHere();
  });
});
