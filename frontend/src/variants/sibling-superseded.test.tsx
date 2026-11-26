import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 同一处两个候选（同组两版），作者采纳了其中一版：后端当场把另一版顶成「已作废」（`change_set.py` 采纳那一支），**另一版那张卡
 * 得跟着变**——不然它还挂着「待你处理」和一颗按得下去的「应用」，作者点下去就把刚采纳的那一版又顶掉了。
 *
 * 两张卡各是一个只画一条的面板（`ChangeListTab onlyItemId`），各读各的清单；决定落在哪一张上，只有那一张自己重读。这一条问的
 * 是另一张有没有跟着重读。~~整格清单里两条在同一个面板上，天然跟着变~~——那一路产品里没有挂载点（CONTROL 2026-09-23 D 删了），
 * `ChangeListPanel.test.tsx` 里「预览着 A、采纳了 B」那两条从前就是靠它绿的。
 */

afterEach(() => {
  restoreScrollProbe();
});

const chapter3 = (() => {
  const found = work.chapters.find((one) => one.id === "c3");
  if (found === undefined) throw new Error("fixture broken: 没有第 3 章");
  return found.text;
})();

const ANCHOR = "浆色也对不上";

function version(id: string, position: number, text: string): ChangeItemView {
  return {
    id,
    versionRootId: id,
    versionNumber: 1,
    setId: "s1",
    position,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor: ANCHOR },
    payload: { text },
    rationale: `第 ${position + 1} 版`,
    base: { exists: true, chapter_id: "c3", text: chapter3 },
    // 后端给的组是 thread + kind + target：同一处的两版就是同一组。
    variantGroup: "g-same",
    variantIndex: position + 1,
    editedByAuthor: false,
    status: "pending",
  };
}

function stub(items: ChangeItemView[]) {
  const sets: ChangeSetView[] = [
    { id: "s1", threadId: "chapter:c3", roundId: "r1", createdAt: "2026-09-01T00:00:00Z", status: "pending" },
  ];
  // 正文两类采纳 / 撤回搬到了后端（第 4 批）：后端那几条路由由替身照真的那样落正文（`test-fixtures/textBackend.ts`，形状照合同）。
  const backend = textBackend(items, work);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      // 写作品那几趟晚一拍回来，同真网络（`proposal-groups.test.tsx` 那份桩写了为什么）。
      if (method !== "GET") await new Promise((resolve) => setTimeout(resolve, 20));
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) {
        /*
          采纳搬到了后端（第 4 批，单子 order-adopt-b4）：同组顶掉另几版的那一下也在后端那一趟里（`adopt_items` 记账走 `change_set.update_status`，
          同下面 PATCH 那一支）。替身只管正文那几格，这一下照真后端补上：采纳成了的那一条，同组里还待处理的当场顶成 `superseded`。
        */
        if (method === "POST" && url.endsWith("/change-items/adopt")) {
          for (const target of items.filter((entry) => entry.status === "adopted")) {
            for (const other of items) {
              if (other.id !== target.id && other.variantGroup === target.variantGroup && other.status === "pending") {
                other.status = "superseded";
              }
            }
          }
        }
        return answered;
      }
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "第 1 轮",
              assistantText: "两版你挑一个。",
              toolCalls: items.map((item) => ({
                name: "propose_text_change",
                args: {},
                result: { message: "已记入清单", item: { ...item, status: "pending" } },
              })),
            },
          ],
        });
      }
      if (url.includes("/agent/chat")) {
        return raw === null ? json({ detail: "request body must be non-empty JSON" }, 400) : json({});
      }
      if (url.includes("/history")) {
        return json({ id: "h1", createdAt: "2026-09-23T00:00:00Z", label: "应用变更前", packageTitle: "巡夜录", source: "before-apply" });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(`/change-items/${entry.id}/`));
        if (target !== undefined && raw !== null) {
          const patch = JSON.parse(raw) as Record<string, unknown>;
          target.status = patch["status"] as ChangeItemView["status"];
          // 真后端（`change_set.py` 采纳那一支）：同组里还没收口的其余几条当场顶成 `superseded`。
          if (patch["status"] === "adopted") {
            for (const other of items) {
              if (other.id !== target.id && other.variantGroup === target.variantGroup && other.status === "pending") {
                other.status = "superseded";
              }
            }
          }
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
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

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });
const card = (itemId: string) =>
  sidebar().querySelector<HTMLElement>(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);

describe("同组另一版被采纳：这一张卡当场跟着变", () => {
  it("采纳第 2 版 → 第 1 版那张卡变「已作废」，「应用」没了", async () => {
    stub([version("v1", 0, "浆色怎么也仿不出来"), version("v2", 1, "浆色一眼就不对")]);
    open();
    // 两版同属「正文修改」，合成一行；展开看两张卡。
    const row = await waitFor(() => {
      const found = sidebar().querySelector<HTMLElement>('[data-proposal-group="正文修改"]');
      if (found === null) throw new Error("那一行还没出来");
      return found;
    });
    fireEvent.click(within(row).getByRole("button", { name: "展开这 2 条" }));
    await waitFor(() => expect(card("v2")).not.toBeNull());
    expect(within(card("v1") as HTMLElement).getByRole("button", { name: "应用" })).toBeInTheDocument();

    fireEvent.click(within(card("v2") as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(card("v2")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    await waitFor(() => expect(card("v1")?.querySelector("[data-settled-tag]")?.textContent).toBe("已作废"));
    expect(within(card("v1") as HTMLElement).queryByRole("button", { name: "应用" })).toBeNull();
  });
});
