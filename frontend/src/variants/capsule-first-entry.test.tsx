import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 第一次进入 live mode，胶囊停在第一条上要有批阅按钮（作者 2026-09-24：「第一次进入livemode的时候，第一条的胶囊上经常没有决策
 * 按钮，请核实。」）。
 *
 * 出事的是**进入那一刻第一条的卡还没画出来**的两种：它折在一张合成卡里（进入之后那一行才自己展开、卡才登记），或者它那一轮切到了
 * 「过程」（只有进入之后才挂上的兜底登记）。两种的登记都晚于进入那一拍到——胶囊得在登记到了之后跟上。
 * 卡早就摊着的（点卡进入、从面板进入）是对照：进入那一拍卡已经登记过了。
 *
 * 判据：进入后 500ms 内三颗（应用 / 放弃 / 重新抽卡；~~在此基础上修改~~，作者 2026-10-11 改名）都在。挂的是真组合：`VariantA` + 真的协作栏、清单面板、胶囊、live 面板。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapterText = (() => {
  const found = work.chapters.find((item) => item.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

function rewrite(id: string, setId: string, position: number, anchor: string, text: string): ChangeItemView {
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    id,
    setId,
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text },
    rationale: `理由${id}`,
    base: { exists: true, chapter_id: "c3", text: chapterText },
    variantGroup: `g-${id}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/**
 * 后端的桩：`rounds` 是对话里每一轮提了哪几条（一轮里同一类的两条会在「回复」里合成一张合成卡）。每一轮一个变更集。
 */
function stub(rounds: ChangeItemView[][]) {
  const items = rounds.flat();
  const sets: ChangeSetView[] = rounds.map((round, index) => ({
    id: round[0].setId,
    threadId: "chapter:c3",
    roundId: `r${index}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      // 写作品那几趟晚一拍回来，同真网络（`live-deck.test.tsx` 那份桩写了为什么）。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: rounds.map((round, index) => ({
            id: `stored-round-${index}`,
            userMessage: `第 ${index + 1} 轮`,
            assistantText: "提好了。",
            toolCalls: round.map((item) => ({
              name: "propose_text_change",
              args: {},
              result: { message: "已记入清单", item },
            })),
          })),
        });
      }
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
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

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const panel = () => screen.getByRole("region", { name: "live mode 进度" });
const capsule = () => screen.getByRole("group", { name: "live mode 导航" });
const position = () => capsule().querySelector("span.tabular-nums")?.textContent ?? null;
const heads = () => within(sidebar()).queryAllByRole("button", { name: "第3章 青绫纸" });

/** 进入后 500ms 内，胶囊上批阅那一组三颗都在。 */
async function deckWithin500ms() {
  await waitFor(
    () => {
      const deck = within(capsule()).getByRole("group", { name: "批阅这一条" });
      for (const name of ["应用", "放弃", "重新抽卡"]) {
        expect(within(deck).getByRole("button", { name })).toBeInTheDocument();
      }
    },
    { timeout: 500 },
  );
}

const A = () => rewrite("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边");
const B = (setId: string, position: number) => rewrite("b", setId, position, "浆色也对不上", "浆色怎么也仿不出来");
const C = (setId: string) => rewrite("c", setId, 0, "南市方向有火光", "南边坊里有火光");

describe("第一次进入 live mode：胶囊停在第一条上，500ms 内三颗按钮都在", () => {
  it("对照 · 卡摊着，点第一张卡进入", async () => {
    stub([[A()], [B("s2", 0)], [C("s3")]]);
    open();
    await waitFor(() => expect(heads()).toHaveLength(3));
    await act(async () => undefined);
    expect(screen.queryByRole("group", { name: "live mode 导航" })).toBeNull();

    fireEvent.click(heads()[0]);
    await waitFor(() => expect(position()).toBe("1/3"));
    await deckWithin500ms();
  });

  it("对照 · 卡摊着，从 live 面板「进入 live mode」", async () => {
    stub([[A()], [B("s2", 0)], [C("s3")]]);
    open();
    await waitFor(() => expect(heads()).toHaveLength(3));
    await act(async () => undefined);

    fireEvent.click(within(panel()).getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(position()).toBe("1/3"));
    await deckWithin500ms();
  });

  it("第一条折在合成卡里（卡没画出来），从 live 面板进入", async () => {
    stub([[A(), B("s1", 1)], [C("s2")]]);
    open();
    await waitFor(() => expect(sidebar().querySelector('[data-proposal-group="正文修改"]')).not.toBeNull());
    await waitFor(() => expect(heads()).toHaveLength(1));
    await act(async () => undefined);
    // 前提：第一条的卡此刻没画出来。
    expect(sidebar().querySelector('[data-proposed-item-id="a"]')).toBeNull();

    fireEvent.click(within(panel()).getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(position()).toBe("1/3"));
    await deckWithin500ms();
  });

  it("第一条那一轮切到「过程」（卡卸掉了），从 live 面板进入", async () => {
    stub([[A()], [B("s2", 0)], [C("s3")]]);
    open();
    await waitFor(() => expect(heads()).toHaveLength(3));
    fireEvent.click(within(sidebar()).getAllByRole("tab", { name: /^过程 · / })[0]);
    await waitFor(() => expect(heads()).toHaveLength(2));
    await act(async () => undefined);
    expect(sidebar().querySelector('[data-proposed-item-id="a"]')).toBeNull();

    fireEvent.click(within(panel()).getByRole("button", { name: "进入 live mode" }));
    await waitFor(() => expect(position()).toBe("1/3"));
    await deckWithin500ms();
  });
});
