import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 `tests/test_context_ticks_contract.py` 拿代码真解析、真跑出来的东西比的是同一个文件。
import contractRaw from "../../../contracts/context-ticks.json?raw";
import { API_BASE } from "../api/client";
import { buildContextList, renderContextSend, type ContextList } from "../contextList";
import { work } from "../fixture";
import type { Work } from "../types";
import { AGENT_CHAT_URL, NavelStarAgent, NO_SEND_ONCE, ticksFit, type ContextTicks, type RunParams } from "./transport";

/**
 * 作者取消勾选的不给 AI（EXP-BATCH4 单 16 · I2，单子 order-fe-unticked-rules）：前端认的几样名字、形状等于 `contracts/context-ticks.json`。**每一条都拿合同里写的
 * 名字去打真代码**（规矩「自证的合同测试」）：
 *
 * - `request`：真 `NavelStarAgent` 发出去的那一轮，路径是合同那一条、两格在合同说的那一格（`forwardedProps`）里、叫合同那两个名字；
 * - `includedRuleIds.shape`：真 `renderContextSend` 交出来的是勾着的守则的**守则 id**（`detail.ruleId`，不是条目 id），按清单先后；一条都没勾是 `[]`（`empty`）；
 * - `contextIncluded.shape` / `rules`：键是守则以外每一条的条目 id，值是它带没带进开场（`included && available`）；守则那几条不在里面；
 * - `invalid`：真 `ticksFit` 认得出合同说会 422 的那两种形状，那种不带出去。
 *
 * 只动合同（改一格的名字）红在这里；只动代码（改代码里那一格的名字），这里和写死后端真名字的行为测试（`variants/context-ticks-send.test.tsx`）一起红。
 */

type Contract = {
  request: { path: string; in: string };
  includedRuleIds: { field: string };
  contextIncluded: { field: string };
};
const contract = JSON.parse(contractRaw) as Contract;

afterEach(() => {
  vi.restoreAllMocks();
});

const RULE_A = { id: "wr-a", text: "对话多一点。", enabled: true, createdAt: "2026-11-06T00:00:00.000Z", updatedAt: "2026-11-06T00:00:00.000Z", sourceChangeItemId: null, scope: [] };
const RULE_B = { ...RULE_A, id: "wr-b", text: "每章结尾留一个钩子。" };
const RULE_C = { ...RULE_A, id: "wr-c", text: "人名第一次出场写全名。" };
const RULED: Work = { ...work, writingRules: [RULE_A, RULE_B, RULE_C] };

/** 照作者在「上下文」里勾掉这几条（条目 id）之后的那一份清单。 */
function untick(list: ContextList, ids: readonly string[]): ContextList {
  return {
    ...list,
    sections: list.sections.map((section) => ({
      ...section,
      entries: section.entries.map((entry) => (ids.includes(entry.id) ? { ...entry, included: false } : entry)),
    })),
  };
}

const listOf = () => buildContextList(RULED, { at: { chapterId: "c3", beatId: null } }, "t3");

/** 真跑一轮，拿发出去的那一份请求体。 */
async function sentBody(ticks: ContextTicks | undefined): Promise<{ url: string; body: Record<string, unknown> }> {
  const seen: { url: string; body: Record<string, unknown> }[] = [];
  const params: RunParams = {
    threadId: "chapter:c3",
    focus: { kind: "chapter", id: "c3" },
    nowTimeId: "t3",
    contextText: "【正在参考】",
    includeRecap: true,
    ...(ticks === undefined ? {} : { ticks }),
    once: NO_SEND_ONCE,
  };
  const agent = new NavelStarAgent({
    url: AGENT_CHAT_URL,
    threadId: params.threadId,
    params,
    fetch: async (url, init) => {
      seen.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      const events = [
        { type: "RUN_STARTED", threadId: params.threadId, runId: "r1" },
        { type: "RUN_FINISHED", threadId: params.threadId, runId: "r1" },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });
  agent.addMessage({ id: "m1", role: "user", content: "这一章还缺什么？" });
  await agent.runAgent();
  if (seen.length !== 1) throw new Error(`发了 ${seen.length} 次`);
  return seen[0];
}

describe("request：两格在哪、叫什么", () => {
  it("真发出去的那一轮：路径是合同那一条，两格在合同那一格里、叫合同那两个名字，值就是 renderContextSend 交出来的那一份", async () => {
    const send = renderContextSend(untick(listOf(), ["rule:wr-b"]));
    const { url, body } = await sentBody(send);
    expect(url.replace(API_BASE, "")).toBe(contract.request.path);
    const carried = body[contract.request.in] as Record<string, unknown>;
    expect(carried[contract.includedRuleIds.field]).toEqual(send.includedRuleIds);
    expect(carried[contract.contextIncluded.field]).toEqual(send.contextIncluded);
    // 和送出去的那段字是同一份：contextText 也在同一格里。
    expect(carried.contextText).toBe("【正在参考】");
  });

  it("一条都没勾：带 []（合同 includedRuleIds.empty），不是不带；不传就两格都不带（合同 omitted）", async () => {
    const none = renderContextSend(untick(listOf(), ["rule:wr-a", "rule:wr-b", "rule:wr-c"]));
    expect(none.includedRuleIds).toEqual([]);
    const carried = (await sentBody(none)).body[contract.request.in] as Record<string, unknown>;
    expect(carried).toHaveProperty(contract.includedRuleIds.field, []);
    const old = (await sentBody(undefined)).body[contract.request.in] as Record<string, unknown>;
    expect(old).not.toHaveProperty(contract.includedRuleIds.field);
    expect(old).not.toHaveProperty(contract.contextIncluded.field);
  });
});

describe("shape：两格里放的是什么", () => {
  it("includedRuleIds 是勾着的守则 id（detail.ruleId，不是条目 id），按清单先后；contextIncluded 的键是守则以外每一条的条目 id、值是带没带，守则不在里面", () => {
    const list = listOf();
    const others = list.sections.filter((section) => section.id !== "rule").flatMap((section) => section.entries);
    const card = others.find((entry) => entry.included && entry.available);
    if (card === undefined) throw new Error("fixture broken: 守则以外一条勾着的都没有");
    const send = renderContextSend(untick(list, ["rule:wr-b", card.id]));
    expect(send.includedRuleIds).toEqual(["wr-a", "wr-c"]);
    expect(Object.keys(send.contextIncluded).sort()).toEqual(others.map((entry) => entry.id).sort());
    expect(Object.keys(send.contextIncluded).some((id) => id.startsWith("rule:"))).toBe(false);
    expect(send.contextIncluded[card.id]).toBe(false);
    for (const entry of others.filter((one) => one.id !== card.id)) {
      expect(send.contextIncluded[entry.id], entry.id).toBe(entry.included && entry.available);
    }
  });
});

describe("invalid：合同说会整轮 422 的形状，这一头不带出去", () => {
  it("includedRuleIds 不是字符串数组、contextIncluded 不是「字符串 → 布尔」：ticksFit 不放行，两格都不带、这一轮照发", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const bad = [
      { includedRuleIds: [1], contextIncluded: {} },
      { includedRuleIds: "wr-a", contextIncluded: {} },
      { includedRuleIds: [], contextIncluded: { "card:k1": "yes" } },
      { includedRuleIds: [], contextIncluded: [] },
    ] as unknown as ContextTicks[];
    for (const ticks of bad) {
      expect(ticksFit(ticks)).toBe(false);
      const carried = (await sentBody(ticks)).body[contract.request.in] as Record<string, unknown>;
      expect(carried).not.toHaveProperty(contract.includedRuleIds.field);
      expect(carried).not.toHaveProperty(contract.contextIncluded.field);
    }
    expect(ticksFit({ includedRuleIds: ["wr-a"], contextIncluded: { "card:k1": true } })).toBe(true);
  });
});
