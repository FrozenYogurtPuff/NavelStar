import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ADOPTED_CASES } from "../liveRevert.testkit";
import { liveRevertTargetOf } from "../liveThen";
import { SessionProvider, useSession, type Session } from "../session";
import { enterLiveThread } from "../test-setup";
import type { Work } from "../types";
import { ExistenceHost, useExistenceGate, type ExistenceGate } from "./ExistenceHost";
import { VariantA } from "./VariantA";
import { workTextOf } from "./VariantAWrite";

/**
 * 看历史修改时（已处理的卡 ↗），会话的 `planWork` 是内存里撤完那一份书（fix1），真的那一份是 `bookWork`。不写书、但**拿书去问别人**的两处，问的必须是真的那一份
 * （61683a9 改的，CONTROL 10-30 定补测试守，单子 order-fe-card-jump-diff-fix1 末尾「10-30 CONTROL 定」第 3 条）：
 *
 * - 发一句话时交给 `/agent/chat` 的开场上下文（`VariantAWrite.tsx` 的 `useContextList`）：照撤完那一份拼，AI 读到的是「那一条还没采纳」的书，照它提的改动对不上
 *   真稿子；
 * - 登场区间那道预检（`ExistenceHost.tsx` 的 `gate` → `resolveExistenceRange`）：照撤完那一份算区间，问后端的就是另一本书。
 *
 * 两条都挑「撤完那一份和真的那一份在这一格上不一样」的那一类：改回读 `planWork`，红在这里。
 */

let current: Session | null = null;
function Probe() {
  current = useSession();
  return null;
}
const session = (): Session => {
  if (current === null) throw new Error("还没挂上");
  return current;
};

/** 已采纳的那一条 ↗：进 live 看历史修改（同 `card-jump-return.test.tsx`）。 */
function recallAdopted(kind: string) {
  const one = ADOPTED_CASES[kind];
  const then = liveRevertTargetOf(one.item, session().bookWork, one.tombstones ?? {}, (book: Work) => workTextOf(book, {}), false);
  if (then === null) throw new Error(`夹具坏了：${kind} 撤不出来`);
  act(() => session().recallChange({ itemId: one.item.id, outcome: "adopted", then }));
  expect(session().liveRecalled).not.toBeNull();
}

describe("看历史修改时拿书去问别人，问的是真的那一份（bookWork）", () => {
  it("发一句话：交给 /agent/chat 的开场上下文是真的那一份——第 2 章已采纳改名「花名册」，撤完那一份里的「名册」不在", async () => {
    const sent: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (url.includes("/agent/threads/")) {
          return new Response(JSON.stringify({ rounds: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (url.includes("/agent/chat")) {
          sent.push(String(init?.body ?? ""));
          const events = [
            { type: "RUN_STARTED", threadId: headers["x-agent-thread-id"], runId: "r1" },
            { type: "RUN_FINISHED", threadId: headers["x-agent-thread-id"], runId: "r1" },
          ];
          return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(JSON.stringify({ revision: 1 }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    current = null;
    render(
      <SessionProvider work={ADOPTED_CASES["chapter.rename"].book} initialSurface="write">
        <Probe />
        <VariantA />
      </SessionProvider>,
    );
    const structure = screen.getAllByRole("complementary")[0];
    fireEvent.click(within(structure).getByText("花名册").closest("button")!);
    enterLiveThread();

    recallAdopted("chapter.rename");
    expect(session().chapterId).toBe("c2");
    // 前提：两份在这一格上真的不一样（撤完那一份是「名册」，真的那一份是「花名册」）。
    expect(session().planWork.chapters.find((one) => one.id === "c2")?.title).toBe("名册");
    expect(session().bookWork.chapters.find((one) => one.id === "c2")?.title).toBe("花名册");

    fireEvent.change(await screen.findByLabelText("对这一章说点什么"), { target: { value: "这一章接着写。" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    /*
      认**带着这一句的那一发**，不认「最后一发」：开页时还有一发探模型的 `/agent/chat`（`no-outbound.spec.ts` 里「一定会发」的那条），它早就在 `sent` 里了。
      头一版等的是 `sent.length > 0`、读最后一发，读到的就是那一发探模型的——那时还没进看历史修改，两份书一样，改回读 `planWork` 的刀照样绿（a3ec534 的刀查出来的）。
    */
    const mine = () => sent.filter((body) => body.includes("这一章接着写。"));
    await waitFor(() => expect(mine()).toHaveLength(1));
    const context = JSON.parse(mine()[0]).forwardedProps.contextText as string;
    // 「正在写的位置」和【正文】那一章的抬头都是「第2章 ‹章名›」：真的那一份是「花名册」；照撤完那一份拼就是「名册」。
    expect(context).toContain("第2章 花名册");
    expect(context).not.toContain("第2章 名册");
  });

  it("登场区间预检：照真的那一份算——设定卡「巡夜司」已采纳登场时间改成「名册被点」，撤完那一份里它不设限；改退场那一头，问后端的登场那一头是真的那一份", async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? "GET").toUpperCase();
        // 回一个非 0 的数：停在确认框上，一个字都不写（这一条只问它拿哪一份书去问）。
        if (url.includes("/existence-impact")) {
          asked.push(url);
          return new Response(JSON.stringify({ snapshotsOutsideRange: 2 }), { status: 200, headers: { "Content-Type": "application/json" } });
        }
        if (method === "GET") throw new Error(`没有预料到的读请求 ${method} ${url}`);
        return new Response(JSON.stringify({ revision: 1 }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    let gate: ExistenceGate | null = null;
    function GateProbe() {
      gate = useExistenceGate();
      return null;
    }
    current = null;
    render(
      <SessionProvider work={ADOPTED_CASES["card.existence"].book} initialSurface="world">
        <Probe />
        <ExistenceHost>
          <GateProbe />
        </ExistenceHost>
      </SessionProvider>,
    );

    recallAdopted("card.existence");
    // 前提：两份在这一格上真的不一样。
    expect(session().planWork.concepts.find((one) => one.id === "k2")?.existsFrom).toBeNull();
    expect(session().bookWork.concepts.find((one) => one.id === "k2")?.existsFrom).toBe("t2");

    await act(async () => {
      void gate!("concept", "k2", { existsUntil: "t4" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(asked.length).toBe(1));
    const query = new URL(asked[0], "http://x").searchParams;
    expect(query.get("exists_from")).toBe("t2");
    expect(query.get("exists_until")).toBe("t4");
  });
});
