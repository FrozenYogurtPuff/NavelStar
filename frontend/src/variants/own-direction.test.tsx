import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";

/**
 * 「给方向」自带的「其他：我自己说」，走真组合一路到请求体（作者 2026-09-28：「现在用户提供选项的工具功能添加一个额外选项：用户可以
 * 输入自己想要的。这个参数不需要工具调用时提供，而是自带的」）。
 *
 * 挂的是 `VariantA` + 协作栏：那一块（`CollabRound` 的 `Directions`）→ 创作页的接线（`onPickDirection` → `session.askAgainAt`）
 * → `pendingAsk` → `CollabThread` 发出去 → `transport` 拼请求体。网络换成桩，判据落在**真的出到线上的那一份**上：消息正文、
 * `forwardedProps.customDirection`、没有 `chosenDirectionId`。后端那一半（开场里怎么说）不在这里，这里只断言前端发了什么。
 */

type Call = { url: string; method: string; body: Record<string, unknown> | null };

/** 两轮都给了方向：第 1 轮作者已经回过话（第 2 轮就是他回的），第 2 轮是最后一轮、还没回。 */
const STORED = {
  rounds: [
    {
      id: "stored-round-0",
      userMessage: "这一段写得克制一点。",
      assistantText: "先给你三个方向：",
      toolCalls: [
        {
          name: "offer_directions",
          args: {
            directions: [
              { id: "a1", title: "只留动作", note: "" },
              { id: "a2", title: "留一句心理", note: "" },
            ],
          },
          result: { ok: true },
        },
      ],
    },
    {
      id: "stored-round-1",
      userMessage: "再换两个。",
      assistantText: "这两个方向你挑一个：",
      toolCalls: [
        {
          name: "offer_directions",
          args: {
            directions: [
              { id: "d1", title: "收在动作上", note: "不写心理，只留动作和对话。" },
              { id: "d2", title: "保留心理", note: "心理照旧，把形容词砍掉一半。" },
            ],
          },
          result: { ok: true },
        },
      ],
    },
  ],
};

function stub() {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body: raw === null ? null : (JSON.parse(raw) as Record<string, unknown>) });
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/settings/collaboration")) {
        return json({ liveModeEnabled: true, collabNewThreadTimeoutMinutes: 30, collabNewThreadOnCrossChapterTimeout: true });
      }
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(STORED);
      if (url.includes("/agent/chat")) {
        // 空体那一趟是探测模型配没配：回 400 = 配了。
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        // 真发的那一趟：开跑、跑完，什么都不说（同 `live-formal.test.tsx`）。
        const threadId = (init?.headers as Record<string, string> | undefined)?.["x-agent-thread-id"];
        const runId = `r-${calls.length}`;
        return new Response(
          [
            { type: "RUN_STARTED", threadId, runId },
            { type: "RUN_FINISHED", threadId, runId },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.includes("/change-sets")) return json([]);
      if (url.includes("/change-items")) return json([]);
      return json({ revision: 1 });
    }),
  );
  return calls;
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

/** 真发了一句话的那几趟 `/agent/chat`：最后那句用户消息、`forwardedProps`。 */
const chats = (calls: Call[]) =>
  calls
    .filter((call) => call.url.includes("/agent/chat") && call.body !== null)
    .map((call) => {
      const body = call.body as { forwardedProps?: Record<string, unknown>; messages?: { role: string; content: unknown }[] };
      const last = [...(body.messages ?? [])].reverse().find((message) => message.role === "user");
      return { text: last?.content, forwarded: body.forwardedProps ?? {} };
    });

const blocks = () => [...document.querySelectorAll<HTMLElement>("[data-directions]")];
const ownOf = (block: HTMLElement) => within(block).getByRole("button", { name: /^其他：我自己说$|^你选了：其他——/ });

describe("「给方向」自带的「其他：我自己说」（真组合）", () => {
  it("最后一轮那一块：2 个方向 + 「其他」；写一句点发送，出到线上的消息就是那句、customDirection 为真、没有 chosenDirectionId；之后标「你选了」，再点方向照样发（改选）", async () => {
    const calls = stub();
    open();
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const [answered, last] = blocks();

    // 最后一轮：3 项，最后一项是「其他」，都点得动。
    const lastItems = within(last).getAllByRole("button");
    expect(lastItems.map((one) => one.textContent?.trim())).toEqual([
      "收在动作上不写心理，只留动作和对话。",
      "保留心理心理照旧，把形容词砍掉一半。",
      "其他：我自己说",
    ]);
    for (const one of lastItems) expect(one).toBeEnabled();
    // 作者已经回过话的那一轮：同样有「其他」，同样点得动（每一轮都点得动，T8-b）。
    const answeredItems = within(answered).getAllByRole("button");
    expect(answeredItems.map((one) => one.textContent?.trim()).at(-1)).toBe("其他：我自己说");
    for (const one of answeredItems) expect(one).toBeEnabled();

    fireEvent.click(ownOf(last));
    const box = within(last).getByRole("textbox", { name: "其他：我自己说" });
    const send = within(last).getByRole("button", { name: "发送" });
    // 空字不能发。
    expect(send).toBeDisabled();
    fireEvent.change(box, { target: { value: "   " } });
    expect(send).toBeDisabled();

    const said = "别写心理了，让他把信直接烧掉，火光照见那一行小字。";
    fireEvent.change(box, { target: { value: said } });
    const before = chats(calls).length;
    await act(async () => {
      fireEvent.click(send);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(chats(calls).length).toBe(before + 1));
    const sent = chats(calls).at(-1);
    expect(sent?.text).toBe(said);
    expect(sent?.forwarded["customDirection"]).toBe(true);
    expect(sent?.forwarded).not.toHaveProperty("chosenDirectionId");

    // 发出去之后：那一块标「你选了：其他——前一截」；方向照样点得动，点了就是改选，照样发一句（~~整块按不下去~~——CONTROL 09-28
    // 撤回：派单时把现有规矩写错了）。
    await waitFor(() => expect(ownOf(blocks()[1])).toHaveTextContent("你选了：其他——别写心理了，让他把信直接烧掉，火光照见那…"));
    await act(async () => {
      fireEvent.click(within(blocks()[1]).getByRole("button", { name: /保留心理/ }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats(calls).length).toBe(before + 2));
    const again = chats(calls).at(-1);
    expect(again?.text).toBe("按「保留心理」这个方向写");
    expect(again?.forwarded["chosenDirectionId"]).toBe("d2");
    expect(again?.forwarded).not.toHaveProperty("customDirection");
  });

  it("作者已经回过话的那一轮：方向照样点得动、照样发（每一轮都点得动，T8-b）", async () => {
    // ~~只有最后一轮点得动~~：CONTROL 09-28 撤回（派单时把现有规矩写错了）。改回「只有最后一轮」，这一条红。
    const calls = stub();
    open();
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const before = chats(calls).length;
    await act(async () => {
      fireEvent.click(within(blocks()[0]).getByRole("button", { name: /留一句心理/ }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats(calls).length).toBe(before + 1));
    const sent = chats(calls).at(-1);
    expect(sent?.text).toBe("按「留一句心理」这个方向写");
    expect(sent?.forwarded["chosenDirectionId"]).toBe("a2");
  });

  it("点 AI 给的方向：出到线上的是「按『标题』这个方向写」和 chosenDirectionId，不带 customDirection", async () => {
    const calls = stub();
    open();
    await waitFor(() => expect(blocks()).toHaveLength(2));
    const before = chats(calls).length;
    await act(async () => {
      fireEvent.click(within(blocks()[1]).getByRole("button", { name: /保留心理/ }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(chats(calls).length).toBe(before + 1));
    const sent = chats(calls).at(-1);
    expect(sent?.text).toBe("按「保留心理」这个方向写");
    expect(sent?.forwarded["chosenDirectionId"]).toBe("d2");
    expect(sent?.forwarded).not.toHaveProperty("customDirection");
  });
});
