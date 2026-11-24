import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideCard } from "../agent/cardDecisions";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

// 模块探针：卡上那颗按钮交给**这一个** `decideCard` 的是什么（同 `pending-plan-chain.test.tsx`）。
vi.mock("../agent/cardDecisions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent/cardDecisions")>();
  return { ...actual, decideCard: vi.fn(actual.decideCard) };
});

/**
 * 一轮里排起来的一串新时间点（单子 fe-tp-chain，CONTROL 10-10 更正定 A）在真挂载点上：`VariantA` + 真的协作栏 + 真的提议卡，只把网络
 * 换成桩（同 `pending-plan-chain.test.tsx`）。
 *
 * 一轮四条：T（北上）排在书里最后一个顶层节点 sf4 后面；t1（渡河）排在 T 后、t2（入京）排在 t1 后；U（折返）也排在 T 后。判据：
 * - 在 t2 上点「应用」交给 `adoptTogether` 的是 [T, t1, t2]（U 不在里面）；T 上是一颗普通的「应用」。
 * - 一路真落下去：T、t1、t2 依次建在最上层第 3、4、5 格（sf4 后面一个接一个），状态按这个次序记成已采纳；U 不动。
 * - 拒绝 T：t1、U 一句「排在已拒绝的「北上」后面」，t2 照 1.2 的说法；拒绝 t2：T、t1 照常。
 */

beforeEach(() => {
  vi.mocked(decideCard).mockClear();
});

afterEach(() => {
  restoreScrollProbe();
});

const T = "01J9PENDINGTIME00000000000T";
const T1 = "01J9PENDINGTIME0000000000T1";
const T2 = "01J9PENDINGTIME0000000000T2";
const U = "01J9PENDINGTIME00000000000U";

type Call = { tool: string; args: Record<string, unknown>; item: ChangeItemView };

const common = { rationale: "排第二卷开头那几天", variantIndex: 1, editedByAuthor: false, setId: "s1" };

function pointCall(
  itemId: string,
  position: number,
  id: string,
  title: string,
  after: string,
  status: ChangeItemView["status"] = "pending",
): Call {
  return {
    tool: "propose_time_point",
    args: { action: "add", parent_id: null, after_id: after, title },
    item: {
      ...common,
      status,
      id: itemId,
      versionRootId: itemId,
      versionNumber: 1,
      position,
      variantGroup: `g-${itemId}`,
      kind: "time.point.add",
      target: { parent_id: null, after_id: after },
      payload: { id, title, description: `${title}那一天` },
      base: {},
    },
  };
}

function round(overrides: Partial<Record<string, ChangeItemView["status"]>> = {}): Call[] {
  return [
    pointCall("i-T", 0, T, "北上", "sf4", overrides["i-T"]),
    pointCall("i-t1", 1, T1, "渡河", T, overrides["i-t1"]),
    pointCall("i-t2", 2, T2, "入京", T1, overrides["i-t2"]),
    pointCall("i-U", 3, U, "折返", T, overrides["i-U"]),
  ];
}

type Sent = { url: string; method: string; body: unknown };

function stub(calls: Call[]): Sent[] {
  const items = calls.map((one) => one.item);
  const sent: Sent[] = [];
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-10-10T00:00:00Z", status: "pending" },
  ];
  let revision = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const pathOnly = new URL(url, "http://localhost").pathname;
      sent.push({ url, method, body: raw === null ? null : JSON.parse(raw) });
      // 写作品那几趟晚一拍回来，同真网络。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 10));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (method === "GET" && pathOnly === "/api/work") return json(work);
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "排第二卷开头那几天",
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
      if (method === "POST" && pathOnly === "/api/change-items/adopt") {
        const [itemId] = (JSON.parse(raw ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        const target = items.find((entry) => entry.id === itemId);
        if (target !== undefined) target.status = "adopted";
        revision += 1;
        return json({
          results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }],
          stoppedAt: null,
          revision,
          historyVersionId: "h1",
        });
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

/** 同类四条新时间点合成一行：展开它，卡才画出来（`same-round-same-kind-cards-fold`）。 */
async function expandPoints() {
  const row = await waitFor(() => {
    const found = sidebar().querySelector<HTMLElement>('[data-proposal-group="时间点新增"]');
    expect(found).not.toBeNull();
    return found as HTMLElement;
  });
  const toggle = within(row).queryByRole("button", { name: /^展开这 \d+ 条$/ });
  if (toggle !== null) fireEvent.click(toggle);
  await waitFor(() => expect(card("i-t2")).not.toBeNull());
}

function lastDecision(): unknown {
  const calls = vi.mocked(decideCard).mock.calls;
  return calls[calls.length - 1]?.[2];
}

const adoptedIds = (sent: Sent[]) =>
  sent
    .filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))
    .flatMap((one) => ((one.body as { itemIds?: string[] } | null)?.itemIds ?? []));

describe("一轮里排一串新时间点：在后面那一个上点应用，连同排在它前面的那几条一起采纳", () => {
  it("t2 上：交给 adoptTogether 的是 [T, t1, t2]（U 不在里面），卡上写它排在待定的「渡河」后面", async () => {
    const sent = stub(round());
    open();
    await expandPoints();
    const t2 = card("i-t2") as HTMLElement;
    expect(within(t2).getByText("排在待定的「渡河」后面")).toBeInTheDocument();
    expect(t2.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("待处理");
    expect(within(t2).getByRole("button", { name: "放弃" })).toBeInTheDocument();
    expect(within(t2).queryByRole("button", { name: "应用" })).toBeNull();

    fireEvent.click(within(t2).getByRole("button", { name: TOGETHER }));
    expect(lastDecision()).toMatchObject({ kind: "adoptTogether", itemIds: ["i-T", "i-t1", "i-t2"] });
    await waitFor(() => expect(adoptedIds(sent)).toEqual(["i-T", "i-t1", "i-t2"]));
  });

  // 每一条都等那一串真落完再收：没落完就收，后半截的请求会打进下一条测试的桩里（同一个全局 fetch）。
  it("U 上：[T, U]", async () => {
    const sent = stub(round());
    open();
    await expandPoints();
    fireEvent.click(within(card("i-U") as HTMLElement).getByRole("button", { name: TOGETHER }));
    expect(lastDecision()).toMatchObject({ kind: "adoptTogether", itemIds: ["i-T", "i-U"] });
    await waitFor(() => expect(adoptedIds(sent)).toEqual(["i-T", "i-U"]));
  });

  it("T 上：一颗普通的「应用」，只落它自己", async () => {
    const sent = stub(round());
    open();
    await expandPoints();
    const first = card("i-T") as HTMLElement;
    expect(within(first).queryByRole("button", { name: TOGETHER })).toBeNull();
    fireEvent.click(within(first).getByRole("button", { name: "应用" }));
    expect(lastDecision()).toMatchObject({ kind: "adopt" });
    await waitFor(() => expect(adoptedIds(sent)).toEqual(["i-T"]));
  });

  it("一路真落下去：按 T、t1、t2 次序交给后端采纳（同批号）；前端不自己建时间点，U 不动", async () => {
    const sent = stub(round());
    open();
    await expandPoints();
    fireEvent.click(within(card("i-t2") as HTMLElement).getByRole("button", { name: TOGETHER }));
    await waitFor(() => expect(adoptedIds(sent)).toEqual(["i-T", "i-t1", "i-t2"]));
    const adoptCalls = sent.filter((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"));
    expect(adoptCalls.map((one) => (one.body as { batch?: string[] }).batch)).toEqual([
      ["i-T", "i-t1", "i-t2"],
      ["i-t1", "i-t2"],
      ["i-t2"],
    ]);
    const batchIds = adoptCalls.map((one) => (one.body as { batchId?: string }).batchId);
    expect(batchIds[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(new Set(batchIds).size).toBe(1);
    expect(sent.filter((one) => one.method === "POST" && one.url.endsWith("/time-nodes"))).toEqual([]);
    expect(adoptedIds(sent)).not.toContain("i-U");
  });
});

describe("拒绝只往下游传（作者 10-10「共进退」）", () => {
  it("拒绝 T：t1、U 各一句「排在已拒绝的「北上」后面」，t2 照 1.2 的说法；一张都不给应用，放弃照旧在", async () => {
    stub(round({ "i-T": "rejected" }));
    open();
    await expandPoints();
    const said = Object.fromEntries(
      ["i-t1", "i-t2", "i-U"].map((id) => [id, card(id)?.querySelector("[data-chain-blocked]")?.textContent ?? null]),
    );
    expect(said).toEqual({
      "i-t1": "排在已拒绝的「北上」后面",
      "i-t2": "排在「渡河」后面，「渡河」排在已拒绝的「北上」后面",
      "i-U": "排在已拒绝的「北上」后面",
    });
    for (const id of ["i-t1", "i-t2", "i-U"]) {
      const one = card(id) as HTMLElement;
      expect(within(one).queryByRole("button", { name: "应用" })).toBeNull();
      expect(within(one).queryByRole("button", { name: TOGETHER })).toBeNull();
      expect(within(one).getByRole("button", { name: "放弃" })).toBeInTheDocument();
      expect(one.textContent).not.toContain(T);
    }
    expect(card("i-T")?.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("已拒绝");
  });

  it("拒绝 t2：T 照常给「应用」，t1、U 照常给「连同……」，一张都不说「已拒绝」", async () => {
    stub(round({ "i-t2": "rejected" }));
    open();
    await expandPoints();
    expect(card("i-t2")?.querySelector("[data-card-badges]")?.children[0]?.textContent).toBe("已拒绝");
    for (const id of ["i-t1", "i-U"]) {
      const one = card(id) as HTMLElement;
      expect(within(one).getByRole("button", { name: TOGETHER })).toBeInTheDocument();
      expect(one.querySelector("[data-chain-blocked]")).toBeNull();
    }
    expect(within(card("i-T") as HTMLElement).getByRole("button", { name: "应用" })).toBeInTheDocument();
  });
});
