import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderContextSend, type ContextSend } from "../contextList";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/*
  模块探针：发出去的那三样（送出去的字、勾着的守则 id、守则以外每一条带没带）是不是**同一次** `renderContextSend` 算出来的（规矩「同一个函数」：只比输出拦不住
  逐字副本，问的是它到底走没走这一个函数、三样是不是同一回的结果）。包的是真实现，行为照旧。
*/
vi.mock("../contextList", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../contextList")>();
  return { ...actual, renderContextSend: vi.fn(actual.renderContextSend) };
});

/**
 * 作者取消勾选的不给 AI（EXP-BATCH4 单 16 · I2，单子 order-fe-unticked-rules；合同 `contracts/context-ticks.json`）：每一轮发 `/agent/chat` 时照这一轮发出去的那份
 * 上下文清单带上 `includedRuleIds`（勾着的守则 id）、`contextIncluded`（守则以外每一条带没带），和 `contextText` 出自同一次算。
 *
 * 真挂载点（`VariantA`、真会话、真 `CollabThread`），网络换桩，判据落在真的出到线上的那一份请求体上（同 `VariantAWrite.test.tsx` 的 `sentContextText`）。
 * 书：两条全书守则「对话多一点」（wr-on）、「每章结尾留一个钩子」（wr-off），在第 3 章里发。
 */

const RULE_ON = {
  id: "wr-on",
  text: "对话多一点，别大段描写心理。",
  enabled: true,
  createdAt: "2026-09-15T01:00:00.000Z",
  updatedAt: "2026-09-15T01:00:00.000Z",
  sourceChangeItemId: null,
  scope: [],
};
const RULE_OFF = { ...RULE_ON, id: "wr-off", text: "每章结尾留一个钩子。", createdAt: "2026-09-15T02:00:00.000Z" };
const RULED: Work = { ...work, writingRules: [RULE_ON, RULE_OFF] };

type Forwarded = { contextText?: unknown; includedRuleIds?: unknown; contextIncluded?: unknown };

/** 对话那几条路的桩：探测（空体 POST）回 400 = 配了模型；真的一轮回一段最短的 SSE，记下请求体。 */
function stub(): Forwarded[] {
  const sent: Forwarded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);
      const json = (value: unknown, status = 200) =>
        new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/agent/threads")) return json([]);
      if (url.includes("/agent/threads/")) return json(storedThreadWithProposals([]));
      if (url.includes("/agent/chat")) {
        if (raw === null) return json({ detail: "request body must be non-empty JSON" }, 400);
        sent.push((JSON.parse(raw) as { forwardedProps: Forwarded }).forwardedProps);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        const threadId = headers["x-agent-thread-id"];
        const events = [
          { type: "RUN_STARTED", threadId, runId: `r${sent.length}` },
          { type: "RUN_FINISHED", threadId, runId: `r${sent.length}` },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url.includes("/items")) return json([]);
      if (url.includes("/change-sets")) return json([]);
      return json({ revision: 1 });
    }),
  );
  return sent;
}

beforeEach(() => {
  vi.mocked(renderContextSend).mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function open(): { sent: Forwarded[]; session: () => Session } {
  const sent = stub();
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={RULED} initialSurface="write">
      <VariantA />
      <Probe />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名不在一颗按钮里");
  fireEvent.click(row);
  enterLiveThread();
  return {
    sent,
    session: () => {
      if (captured === null) throw new Error("session missing");
      return captured;
    },
  };
}

/** 真发一句，交回这一轮的请求体（`forwardedProps`）和发出去那一刻手上的那一份 `renderContextSend` 结果（最近一次调用交回的那一个）。 */
async function sendOnce(sent: Forwarded[]): Promise<{ body: Forwarded; latest: ContextSend }> {
  await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());
  const latest = vi.mocked(renderContextSend).mock.results.at(-1)?.value as ContextSend | undefined;
  if (latest === undefined) throw new Error("renderContextSend 一次都没调过");
  const before = sent.length;
  fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "这一章还缺什么？" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "发送" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await waitFor(() => expect(sent.length).toBe(before + 1));
  return { body: sent[before], latest };
}

async function untick(session: () => Session, id: string) {
  await act(async () => {
    session().setContextIncluded(id, false);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("每一轮带上这一轮勾没勾（合同 contracts/context-ticks.json）", () => {
  it("勾掉一条守则：下一轮 includedRuleIds 里没有它（守则 id，不是条目 id），contextText 里也没有它；勾着的那一条照旧在", async () => {
    const { sent, session } = open();
    const first = await sendOnce(sent);
    expect(first.body.includedRuleIds).toEqual(["wr-on", "wr-off"]);
    expect(first.body.contextText).toContain(RULE_OFF.text);

    await untick(session, "rule:wr-off");
    const second = await sendOnce(sent);
    expect(second.body.includedRuleIds).toEqual(["wr-on"]);
    expect(second.body.contextText).not.toContain(RULE_OFF.text);
    expect(second.body.contextText).toContain(RULE_ON.text);
    // 守则那几条不进 contextIncluded（合同 contextIncluded.rules）。
    expect(Object.keys(second.body.contextIncluded as Record<string, boolean>).some((id) => id.startsWith("rule:"))).toBe(false);
  });

  it("三样出自同一次 renderContextSend：请求体里的 contextText、includedRuleIds、contextIncluded 正是发出去那一刻那一回的结果", async () => {
    const { sent, session } = open();
    await untick(session, "rule:wr-on");
    const { body, latest } = await sendOnce(sent);
    expect(vi.mocked(renderContextSend)).toHaveBeenCalled();
    expect(body.contextText).toBe(latest.text);
    expect(body.includedRuleIds).toEqual(latest.includedRuleIds);
    expect(body.contextIncluded).toEqual(latest.contextIncluded);
    expect(latest.includedRuleIds).toEqual(["wr-off"]);
  });

  it("一条守则都没勾：带 []（不是不带——不带后端当每一条都勾着）", async () => {
    const { sent, session } = open();
    await untick(session, "rule:wr-on");
    await untick(session, "rule:wr-off");
    const { body } = await sendOnce(sent);
    expect(body).toHaveProperty("includedRuleIds", []);
    expect(body.contextText).not.toContain(RULE_ON.text);
    expect(body.contextText).not.toContain(RULE_OFF.text);
  });

  it("守则以外勾掉一条：contextIncluded 里那一条是 false，别的勾着的照旧 true", async () => {
    const { sent, session } = open();
    const first = await sendOnce(sent);
    const included = first.body.contextIncluded as Record<string, boolean>;
    const target = Object.keys(included).find((id) => included[id]);
    if (target === undefined) throw new Error("守则以外一条带进开场的都没有");
    const others = Object.keys(included).filter((id) => id !== target && included[id]);
    await untick(session, target);
    const second = await sendOnce(sent);
    const now = second.body.contextIncluded as Record<string, boolean>;
    expect(now[target]).toBe(false);
    for (const id of others) expect(now[id], id).toBe(true);
  });
});
