import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, getCardJump } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";
import { kindName } from "../changeList";

/**
 * 30 类提议统一的类名（作者 2026-09-23：「改xx -> xx修改……新添xx -> xx新增，挪xx -> xx移动，删xx -> xx删除，设定卡不应该是包含
 * 概念和关系么？所以就是 概念新增、概念描述修改，关系新增等。这些类名后应该跟上标题名，比如 概念新增：王小明」）。
 *
 * 从真挂载点画：`VariantA` + 真的协作栏 + 真的提议卡，只把网络换成桩。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapter3 = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

type Call = { tool: string; args: Record<string, unknown>; item: ChangeItemView };

const common = { rationale: "因为", variantIndex: 1, editedByAuthor: false, status: "pending" as const };

function prose(
  id: string,
  setId: string,
  position: number,
  anchor: string,
  text: string,
  rationale = common.rationale,
  chapterId = "c3",
): Call {
  const chapterText = work.chapters.find((one) => one.id === chapterId)?.text ?? "";
  if (chapterText.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
  return {
    tool: "propose_text_change",
    args: { chapter_id: chapterId, action: "replace_exact", exact_text: anchor, new_text: text },
    item: {
      ...common,
      rationale,
      id,
      versionRootId: id,
      versionNumber: 1,
      setId,
      position,
      kind: "text.replace",
      target: { chapter_id: chapterId, anchor },
      payload: { text },
      base: { exists: true, chapter_id: chapterId, text: chapterText },
      variantGroup: `g-${id}`,
    },
  };
}

function description(id: string, setId: string, position: number, kind: "concept" | "relation", cardId: string): Call {
  return {
    tool: "propose_card",
    args: { action: "set_description", id: cardId, at: null, description: "新的描述" },
    item: {
      ...common,
      id,
      versionRootId: id,
      versionNumber: 1,
      setId,
      position,
      kind: "card.description",
      target: { kind, id: cardId },
      payload: { description: "新的描述" },
      base: { exists: true, kind, id: cardId, description: "", at: null },
      variantGroup: `g-${id}`,
    },
  };
}

const newConcept: Call = {
  tool: "propose_card",
  args: { action: "add", id: null, title: "王小明", card_type: "人物" },
  item: {
    ...common,
    id: "k",
    versionRootId: "k",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "card.add",
    target: { kind: "concept", id: "k-new" },
    payload: { id: "k-new", title: "王小明", type: "人物", description: "", exists_from: null, exists_until: null },
    base: {},
    variantGroup: "g-k",
  },
};

function stub(rounds: readonly (readonly Call[])[]) {
  const items = rounds.flat().map((call) => call.item);
  const sets: ChangeSetView[] = rounds.map((round, index) => ({
    id: round[0].item.setId,
    threadId: "chapter:c3",
    roundId: `r${index + 1}`,
    createdAt: `2026-09-0${index + 1}T00:00:00Z`,
    status: "pending",
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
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
            toolCalls: round.map((call) => ({
              name: call.tool,
              args: call.args,
              result: { message: "已记入清单", item: call.item },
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
const card = (itemId: string) =>
  sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);
const rows = () => [...sidebar().querySelectorAll<HTMLElement>("[data-proposal-group]")];

/*
  ~~卡的抬头统一成「类名：标题名」~~——作者 2026-09-23 下一版：单张卡首行三个 badge（审核状态 / 提议类型 / 修改类型），第二行只写标题名；
  「标题现在冒号做 line break，上一行是修改提议类型，下一行才是具体的 item title」。类名表照留：合成卡抬头、「过程」页、胶囊还在用。
*/
describe("单张卡：首行三个 badge，第二行是标题名", () => {
  it("一张新建概念的卡：「待处理 / 设定卡 / 新增」，标题行「王小明」", async () => {
    stub([[newConcept]]);
    open();
    await waitFor(() => expect(card("k")).not.toBeNull());
    const one = card("k") as HTMLElement;
    const badges = [...(one.querySelector("[data-card-badges]")?.children ?? [])];
    expect(badges.slice(0, 3).map((badge) => badge.textContent)).toEqual(["待处理", "设定卡", "新增"]);
    expect(within(one).getByText("王小明", { selector: "[data-card-title]" })).toBeInTheDocument();
    expect(within(one).queryByText(/概念新增：/)).toBeNull();
  });

  it("正文修改：标题行是「第3章 青绫纸」（~~那颗能点开预览的按钮~~：作者 10-28 起进预览是卡头 ↗），判定句没了", async () => {
    stub([[prose("t", "s1", 0, "雨落到第三更才停", "雨一直下到天亮")]]);
    open();
    await waitFor(() => expect(card("t")).not.toBeNull());
    const one = card("t") as HTMLElement;
    expect(one.querySelector("[data-card-title]")?.textContent).toBe("第3章 青绫纸");
    expect(within(one).queryByRole("button", { name: "第3章 青绫纸" })).toBeNull();
    expect(getCardJump(one, "第3章 青绫纸")).toBeInTheDocument();
    // ~~「这一段可以照原样替换」~~：作者 2026-09-23「这些描述太啰嗦抽象，直接删除」。
    expect(within(one).queryByText("这一段可以照原样替换")).toBeNull();
  });

  it("「过程」里那一步的开头是这一类的类名（同一张类名表）", async () => {
    stub([[newConcept]]);
    open();
    await waitFor(() => expect(card("k")).not.toBeNull());
    fireEvent.click(within(sidebar()).getByRole("tab", { name: /^过程 · / }));
    // 作者 10-06 起那一格叫「分类」（~~「类型「人物」」~~）。
    const step = await within(sidebar()).findByText(/王小明 · 分类「人物」/);
    const stepName = (step.textContent ?? "").split(" · ")[0].trim();
    expect(stepName).toBe(kindName("card.add", "concept"));
    expect(stepName).toBe("概念新增");
  });
});

/**
 * 合成卡的抬头（作者 2026-09-23 晚 P2）：只写类名 + 圈数。~~「正文修改：第3章 青绫纸 ×3」~~——「标题取消显示任何item标题，直接就是
 * 参考资料新增，右侧一个圈6」。
 */
const head = (row: HTMLElement) => ({
  name: row.querySelector("[data-collection-name]")?.textContent ?? null,
  count: row.querySelector("[data-collection-count]")?.textContent ?? null,
});

describe("另外 14 类也进合成一行", () => {
  it("一轮里 3 条正文修改（同一章）→ 合成一行，抬头「正文修改」+ 圈 3", async () => {
    stub([
      [
        prose("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边"),
        prose("b", "s1", 1, "浆色也对不上", "浆色怎么也仿不出来"),
        prose("c", "s1", 2, "南市方向有火光", "南边坊里有火光"),
      ],
    ]);
    open();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const row = rows()[0];
    expect(row.dataset.proposalGroup).toBe("正文修改");
    await waitFor(() => expect(head(row)).toEqual({ name: "正文修改", count: "3" }));
    expect(row.querySelector("[data-proposal-group-status]")?.textContent).toBe("3 条待处理");
  });

  /*
    合成卡底下那几行：一条一行「标题 — 理由」（作者 2026-09-23 晚 P2）。~~整行一个名字时每行只写依据~~（CONTROL 2026-09-23）——那时
    章名在抬头「×3」里已经有了；抬头只剩类名之后，名字只在这几行里，三行同一章也照写。
  */
  const lines = (row: HTMLElement) =>
    [...row.querySelectorAll<HTMLElement>("[data-proposal-group-line]")].map((line) => line.textContent);

  it("三条同一章：每行照写「第3章 青绫纸 — 依据」（抬头里已经没有章名）", async () => {
    stub([
      [
        prose("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边", "雨下了一夜"),
        prose("b", "s1", 1, "浆色也对不上", "浆色怎么也仿不出来", "上一段说纸是旧的"),
        prose("c", "s1", 2, "南市方向有火光", "南边坊里有火光", "坊名前后要一致"),
      ],
    ]);
    open();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const row = rows()[0];
    await waitFor(() => expect(lines(row)).toHaveLength(3));
    expect(lines(row)).toEqual([
      "第3章 青绫纸 — 雨下了一夜",
      "第3章 青绫纸 — 上一段说纸是旧的",
      "第3章 青绫纸 — 坊名前后要一致",
    ]);
  });

  it("两章混在一行：每行「名字 — 依据」，抬头只有类名 + 圈 3", async () => {
    stub([
      [
        prose("a", "s1", 0, "被潮气浸透一角", "被雨气浸透了半边", "雨下了一夜"),
        prose("m", "s1", 1, "被墨点过", "被人用墨涂过", "名册要有涂改的痕迹", "c2"),
        prose("c", "s1", 2, "南市方向有火光", "南边坊里有火光", "坊名前后要一致"),
      ],
    ]);
    open();
    await waitFor(() => expect(rows()).toHaveLength(1));
    const row = rows()[0];
    await waitFor(() => expect(head(row)).toEqual({ name: "正文修改", count: "3" }));
    expect(lines(row)).toEqual([
      "第3章 青绫纸 — 雨下了一夜",
      "第2章 名册 — 名册要有涂改的痕迹",
      "第3章 青绫纸 — 坊名前后要一致",
    ]);
  });

  it("设定卡描述：概念两条 + 关系两条 → 两行（类名不同就是不同的堆）", async () => {
    stub([
      [
        description("d1", "s1", 0, "concept", "k1"),
        description("d2", "s1", 1, "relation", "rel1"),
        description("d3", "s1", 2, "concept", "k2"),
        description("d4", "s1", 3, "relation", "rel2"),
      ],
    ]);
    open();
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((one) => one.dataset.proposalGroup)).toEqual(["概念描述修改", "关系描述修改"]);
    await waitFor(() => expect(head(rows()[0])).toEqual({ name: "概念描述修改", count: "2" }));
    expect(head(rows()[1])).toEqual({ name: "关系描述修改", count: "2" });
    // 名字在下面那几行里：概念那一堆是沈砚、巡夜司，关系那一堆第一条是「沈砚 → 程录事」。
    expect(lines(rows()[0]).map((line) => line?.split(" — ")[0])).toEqual(["沈砚", "巡夜司"]);
    expect(lines(rows()[1])[0]).toMatch(/^沈砚 → 程录事/);
  });
});
