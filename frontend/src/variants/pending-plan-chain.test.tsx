import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideCard } from "../agent/cardDecisions";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

// 模块探针：卡上那颗按钮交给**这一个** `decideCard` 的是什么（同 `adopt-together.test.tsx`）。
vi.mock("../agent/cardDecisions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/cardDecisions")>();
  return { ...actual, decideCard: vi.fn(actual.decideCard) };
});

/**
 * 一轮里搭起来的多层计划节点（C1 1.2）在真挂载点上：`VariantA` + 真的协作栏 + 真的提议卡，只把网络换成桩（同 `newkinds-cards.test.tsx`）。
 *
 * 一轮七条：新故事线 L、L 上依次排列的 A、B、C、A 底下的 a1、a2（spec 判据那个场景）。判据：
 * - 在 a2 上点「应用」交给 `adoptTogether` 的是 [L, A, a1, a2]（B、C 不在里面）；A 上是 [L, A]；L 上是一颗普通的「应用」。
 * - 一路真落下去：先建线、再按 A、a1、a2 建节点，每一条的上级 / 线都是前面刚落下的那一条，状态按这个次序记成已采纳。
 * - 放弃 B 之后 C 的卡：说「排在已拒绝的「误会」后面」，没有「应用」，「放弃」还在。
 */

beforeEach(() => {
  vi.mocked(decideCard).mockClear();
});

afterEach(() => {
  restoreScrollProbe();
});

const L = "01J9PENDINGLINE00000000000L";
const A = "01J9PENDINGNODE0000000000AA";
const B = "01J9PENDINGNODE0000000000BB";
const C = "01J9PENDINGNODE0000000000CC";
const A1 = "01J9PENDINGNODE00000000A1A1";
const A2 = "01J9PENDINGNODE00000000A2A2";

type Call = { tool: string; args: Record<string, unknown>; item: ChangeItemView };

const common = { rationale: "搭第一卷", variantIndex: 1, editedByAuthor: false, setId: "s1" };

function lineCall(status: ChangeItemView["status"] = "pending"): Call {
  return {
    tool: "propose_story_line",
    args: { action: "add", title: "第一卷感情线", color: "#d9822b", after_id: "l2" },
    item: {
      ...common,
      status,
      id: "i-L",
      versionRootId: "i-L",
      versionNumber: 1,
      position: 0,
      variantGroup: "g-L",
      kind: "story_line.add",
      target: { after_id: "l2" },
      payload: { id: L, title: "第一卷感情线", color: "#d9822b" },
      base: { siblings: ["l1", "l2"] },
    },
  };
}

function nodeCall(
  itemId: string,
  position: number,
  id: string,
  title: string,
  parent: string | null,
  after: string | null,
  status: ChangeItemView["status"] = "pending",
): Call {
  return {
    tool: "propose_plan_node",
    args: { action: "add", line_id: L, parent_id: parent, after_id: after, title },
    item: {
      ...common,
      status,
      id: itemId,
      versionRootId: itemId,
      versionNumber: 1,
      position,
      variantGroup: `g-${itemId}`,
      kind: "plan.node.add",
      target: { line_id: L, parent_id: parent, after_id: after },
      payload: { id, title, body: "" },
      base: {},
    },
  };
}

function round(overrides: Partial<Record<string, ChangeItemView["status"]>> = {}): Call[] {
  return [
    lineCall(overrides["i-L"]),
    nodeCall("i-A", 1, A, "初遇", null, null, overrides["i-A"]),
    nodeCall("i-B", 2, B, "误会", null, A, overrides["i-B"]),
    nodeCall("i-C", 3, C, "和解", null, B, overrides["i-C"]),
    nodeCall("i-a1", 4, A1, "雨夜", A, null, overrides["i-a1"]),
    nodeCall("i-a2", 5, A2, "借伞", A, A1, overrides["i-a2"]),
  ];
}

type Sent = { url: string; method: string; body: unknown };

function stub(calls: Call[]): Sent[] {
  const items = calls.map((one) => one.item);
  const sent: Sent[] = [];
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-10-10T00:00:00Z", status: "pending" },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 写作品那几趟晚一拍回来，同真网络。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 10));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "详细构建第一卷的感情线",
              assistantText: "提好了。",
              toolCalls: calls.map((one) => ({ name: one.tool, args: one.args, result: { message: "已记入清单", item: one.item } })),
            },
          ],
        });
      }
      if (url.includes("/agent/chat")) return json({});
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-10-10T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}/`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          if (typeof patch["status"] === "string") target.status = patch["status"] as ChangeItemView["status"];
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: 1 });
    }),
  );
  return sent;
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
const TOGETHER = "连同它依赖的那几条一起采纳";

/** 同类五条新节点合成一行：展开它，卡才画出来（`same-round-same-kind-cards-fold`）。 */
async function expandNodes() {
  const row = await waitFor(() => {
    const found = sidebar().querySelector<HTMLElement>('[data-proposal-group="计划节点新增"]');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  const toggle = within(row).queryByRole("button", { name: /^展开这 \d+ 条$/ });
  if (toggle !== null) fireEvent.click(toggle);
  await waitFor(() => expect(card("i-a2")).not.toBeNull());
}

function lastDecision(): unknown {
  const calls = vi.mocked(decideCard).mock.calls;
  return calls[calls.length - 1]?.[2];
}

const statusPatches = (sent: Sent[]) =>
  sent
    .filter((one) => one.method === "PATCH" && one.url.includes("/change-items/"))
    .map((one) => one.url.replace(/^.*\/change-items\/([^/]+)\/.*$/, "$1"));

describe("一轮里搭多层：在下级上点应用，连同它依赖的那几条一起采纳", () => {
  it("a2 上：交给 adoptTogether 的是 [L, A, a1, a2]，卡上写它排在待定的「雨夜」后面", async () => {
    stub(round());
    open();
    await expandNodes();
    const a2 = card("i-a2") as HTMLElement;
    expect(within(a2).getByText("排在待定的「雨夜」后面")).toBeInTheDocument();
    // 它不是「失败」：卡上那一格状态是待处理，「放弃」还在。
    expect(a2.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("待处理");
    expect(within(a2).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(within(a2).queryByRole("button", { name: "应用" })).toBeNull();

    fireEvent.click(within(a2).getByRole("button", { name: TOGETHER }));
    expect(lastDecision()).toMatchObject({ kind: "adoptTogether", itemIds: ["i-L", "i-A", "i-a1", "i-a2"] });
  });

  it("A 上：[L, A]", async () => {
    stub(round());
    open();
    await expandNodes();
    fireEvent.click(within(card("i-A") as HTMLElement).getByRole("button", { name: TOGETHER }));
    expect(lastDecision()).toMatchObject({ kind: "adoptTogether", itemIds: ["i-L", "i-A"] });
  });

  it("C 上：[L, A, B, C]", async () => {
    stub(round());
    open();
    await expandNodes();
    fireEvent.click(within(card("i-C") as HTMLElement).getByRole("button", { name: TOGETHER }));
    expect(lastDecision()).toMatchObject({ kind: "adoptTogether", itemIds: ["i-L", "i-A", "i-B", "i-C"] });
  });

  it("L 上：一颗普通的「应用」，只落它自己", async () => {
    stub(round());
    open();
    await waitFor(() => expect(card("i-L")).not.toBeNull());
    const line = card("i-L") as HTMLElement;
    expect(within(line).queryByRole("button", { name: TOGETHER })).toBeNull();
    fireEvent.click(within(line).getByRole("button", { name: "应用" }));
    expect(lastDecision()).toMatchObject({ kind: "adopt" });
  });

  it("一路真落下去：先建线，再建 A、a1、a2，各挂在前面刚落下的那一条上；状态按 L、A、a1、a2 记成已采纳", async () => {
    const sent = stub(round());
    open();
    await expandNodes();
    fireEvent.click(within(card("i-a2") as HTMLElement).getByRole("button", { name: TOGETHER }));
    await waitFor(() => expect(statusPatches(sent)).toEqual(["i-L", "i-A", "i-a1", "i-a2"]));
    const created = sent
      .filter((one) => one.method === "POST" && (one.url.endsWith("/story-lines") || one.url.endsWith("/plan-nodes")))
      .map((one) => {
        const body = one.body as Record<string, unknown>;
        return [one.url.endsWith("/story-lines") ? "line" : "node", body["id"], body["lineId"] ?? null, body["parentId"] ?? null];
      });
    expect(created).toEqual([
      ["line", L, null, null],
      ["node", A, L, null],
      ["node", A1, L, A],
      ["node", A2, L, A],
    ]);
    // B、C 没动：还是待处理，卡上照旧给「连同……」。
    expect(statusPatches(sent)).not.toContain("i-B");
    expect(statusPatches(sent)).not.toContain("i-C");
  });
});

describe("放弃上级之后：依赖它的那一条失效、说清为什么", () => {
  it("B 放弃了：C 的卡说「排在已拒绝的「误会」后面」，没有应用、也没有「连同……」；放弃照旧在；A、a2 照旧能一起采纳", async () => {
    stub(round({ "i-B": "rejected" }));
    open();
    await expandNodes();
    const c = card("i-C") as HTMLElement;
    expect(c.querySelector("[data-chain-blocked]")?.textContent).toBe("排在已拒绝的「误会」后面");
    expect(within(c).queryByRole("button", { name: "应用" })).toBeNull();
    expect(within(c).queryByRole("button", { name: TOGETHER })).toBeNull();
    expect(within(c).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(c.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("待处理");
    // 没有混进「等同一处的前一步」那一句。
    expect(c.textContent).not.toContain("等同一处的前一步");
    // 卡上那几格写名字：所属脉络是「第一卷感情线」、排在谁后面是「误会」，不是一串 id。
    expect(c.textContent).toContain("第一卷感情线");
    expect(c.textContent).not.toContain(L);
    expect(c.textContent).not.toContain(B);
    expect(within(card("i-a2") as HTMLElement).getByRole("button", { name: TOGETHER })).toBeInTheDocument();
  });
});

describe("共进退（C3 第 4 条）：放弃新故事线 L，挂在它上面的全部失效", () => {
  it("A、B、C、a1、a2 五张卡各自一句「所在的新故事线「第一卷感情线」已拒绝」，一张都不给应用", async () => {
    stub(round({ "i-L": "rejected" }));
    open();
    await expandNodes();
    for (const id of ["i-A", "i-B", "i-C", "i-a1", "i-a2"]) {
      const one = card(id) as HTMLElement;
      expect(one.querySelector("[data-chain-blocked]")?.textContent).toBe("所在的新故事线「第一卷感情线」已拒绝");
      expect(within(one).queryByRole("button", { name: "应用" })).toBeNull();
      expect(within(one).queryByRole("button", { name: TOGETHER })).toBeNull();
      expect(within(one).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    }
  });
});

describe("共进退的方向：只往下游传，不往上游传（作者 10-10）", () => {
  it("放弃 a2 → a1、A 的卡照常给「连同……」，L 照常给「应用」，一张都不说「已拒绝」", async () => {
    stub(round({ "i-a2": "rejected" }));
    open();
    await expandNodes();
    // a2 真的是放弃了的（卡上状态那一格），不是夹具没换上。
    expect(card("i-a2")?.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("已拒绝");
    for (const id of ["i-A", "i-a1", "i-B", "i-C"]) {
      const one = card(id) as HTMLElement;
      expect(within(one).getByRole("button", { name: TOGETHER })).toBeInTheDocument();
      expect(one.querySelector("[data-chain-blocked]")).toBeNull();
    }
    expect(within(card("i-L") as HTMLElement).getByRole("button", { name: "应用" })).toBeInTheDocument();
  });

  it("放弃 A → B、C、a1、a2 各自一句话、不给应用；L 照常给「应用」", async () => {
    stub(round({ "i-A": "rejected" }));
    open();
    await expandNodes();
    const said = Object.fromEntries(
      ["i-B", "i-C", "i-a1", "i-a2"].map((id) => [id, card(id)?.querySelector("[data-chain-blocked]")?.textContent ?? null]),
    );
    expect(said).toEqual({
      "i-B": "排在已拒绝的「初遇」后面",
      "i-C": "排在「误会」后面，「误会」排在已拒绝的「初遇」后面",
      "i-a1": "挂在已拒绝的「初遇」底下",
      "i-a2": "挂在已拒绝的「初遇」底下",
    });
    for (const id of ["i-B", "i-C", "i-a1", "i-a2"]) {
      expect(within(card(id) as HTMLElement).queryByRole("button", { name: TOGETHER })).toBeNull();
    }
    expect(card("i-A")?.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("已拒绝");
    expect(within(card("i-L") as HTMLElement).getByRole("button", { name: "应用" })).toBeInTheDocument();
  });
});
