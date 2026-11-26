import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView, ChangeSetView } from "../api/writes";
import { work } from "../fixture";
import { textBackend } from "../test-fixtures/textBackend";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { restoreScrollProbe } from "./scrollProbe";
import { VariantA } from "./VariantA";

/**
 * 一次决定，挂着的卡共用一趟清单读（CONTROL 2026-09-23）：从前每张卡各读一遍，作者那本书一轮 37 张卡，点一下「应用」就是
 * 37 趟 GET。改成同一条对话同一时刻只有一个在路上的请求（`agent/changeListReads.ts`）。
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

/** 第 3 章里互不相挨的十处（相挨的会被叠成「同一处」，那是另一行）。 */
const ANCHORS = [
  "第三更才停",
  "未拆的信",
  "旧年的青绫纸",
  "北衙内库",
  "浆色也对不上",
  "灯笼又举高了一寸",
  "南市方向有火光",
  "收进袖里",
  "铜铃声",
  "心照不宣",
];
for (const anchor of ANCHORS) {
  if (chapter3.split(anchor).length !== 2) throw new Error(`锚点不是恰好一处：${anchor}`);
}

function ten(): ChangeItemView[] {
  return ANCHORS.map((anchor, index) => ({
    id: `p${index}`,
    versionRootId: `p${index}`,
    versionNumber: 1,
    setId: "s1",
    position: index,
    kind: "text.replace",
    target: { chapter_id: "c3", anchor },
    payload: { text: `${anchor}（改）` },
    rationale: `第 ${index + 1} 处`,
    base: { exists: true, chapter_id: "c3", text: chapter3 },
    variantGroup: `g-${index}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  }));
}

type Sent = { url: string; method: string };

function stub(items: ChangeItemView[]): Sent[] {
  const sent: Sent[] = [];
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
      const answered = await backend.answer(url, method, raw);
      if (answered !== null) return answered;
      sent.push({ url, method });
      // 读写都晚一拍回来，同真网络：读要是当场就回，「在路上」那一段根本不存在，共用不共用测不出来。
      await new Promise((resolve) => setTimeout(resolve, method === "GET" ? 5 : 20));
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) {
        return json({
          rounds: [
            {
              id: "stored-round-0",
              userMessage: "第 1 轮",
              assistantText: "十处都提好了。",
              toolCalls: ten().map((item) => ({
                name: "propose_text_change",
                args: {},
                result: { message: "已记入清单", item },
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
          target.status = (JSON.parse(raw) as { status: ChangeItemView["status"] }).status;
        }
        return json(target ?? {});
      }
      if (url.includes("/items")) return json(items.filter((entry) => url.includes(`/change-sets/${entry.setId}/`)));
      if (url.includes("/change-sets")) return json(sets);
      return json({ revision: backend.bump() });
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
/** 读清单的那一趟（「列出这条对话的变更集」）。逐集列条目那几趟跟着它走，不另数。 */
const listGets = (sent: Sent[]) =>
  sent.filter((one) => one.method === "GET" && decodeURIComponent(one.url).includes("/change-sets?threadId="));

/** 放空一拍：写入链、重读、各卡听到「做了决定」之后的那一轮重读都走完，再数。数早了，「只发一次」可能只是还没来得及发。 */
async function quiet() {
  for (let round = 0; round < 5; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
  }
}

describe("一次决定，挂着的卡共用一趟清单读", () => {
  it("一轮挂 10 张卡，点一次「应用」→ 清单 GET 只发 1 次", async () => {
    const sent = stub(ten());
    open();
    const row = await waitFor(() => {
      const found = sidebar().querySelector<HTMLElement>('[data-proposal-group="正文修改"]');
      if (found === null) throw new Error("那一行还没出来");
      return found;
    });
    fireEvent.click(within(row).getByRole("button", { name: "展开这 10 条" }));
    await waitFor(() => {
      for (const one of ANCHORS.keys()) {
        expect(within(card(`p${one}`) as HTMLElement).getByRole("button", { name: "应用" })).toBeInTheDocument();
      }
    });
    await quiet();
    const before = listGets(sent).length;

    fireEvent.click(within(card("p0") as HTMLElement).getByRole("button", { name: "应用" }));
    await waitFor(() => expect(card("p0")?.querySelector("[data-settled-tag]")?.textContent).toBe("已采纳"));
    await quiet();

    // 十张卡都听「做了决定」重读，搭的是采纳那一张写完之后发的那一趟。
    expect(listGets(sent).length - before).toBe(1);
    /*
      那一趟读回来的，十张卡都用上了：合起来那一行的状态句也跟着变。展开着只画表头、不画状态句（作者 2026-09-24），收起来再看——收起
      只是换个样子，**不另读一趟**（表头那个面板没卸、没重挂）。
    */
    fireEvent.click(within(row).getByRole("button", { name: "收起" }));
    await quiet();
    expect(row.querySelector("[data-proposal-group-status]")?.textContent).toBe("9 条待处理 · 1 条已采纳");
    expect(listGets(sent).length - before).toBe(1);
  });
});
