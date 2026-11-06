import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 test_no_overwrite_contract.py 读的是同一个文件（`?raw`，同 adoptCases.contract.test.ts）。
import contractRaw from "../../contracts/no-overwrite.json?raw";
import { adoptForAi, NEEDS_AUTHOR } from "./agent/aiDecisions";
import type { LiveDeckHandle } from "./agent/cardDecisions";
import { needsAuthorMarks } from "./agent/needsAuthor";
import { requestAutoStep } from "./agent/transport";
import { reportAiDecisionMiss, type ChangeItemView } from "./api/writes";
import { assess, PARAGRAPH_TEXTS_KEY, type WorkText } from "./changeList";

/**
 * AI 改稿不盖作者后来写的字（EXP-BATCH2 单 2 · H1）：前端认的那几样名字等于 `contracts/no-overwrite.json`。**每一条都拿合同里写的名字去打真代码**，看代码
 * 认不认——不是拿合同比合同（规矩「自证的合同测试」）：
 *
 * - `paragraphTexts.key`：照合同的键把原文挂在 `target` 上，真 `assess` 要逐段比出「原文已变」；
 * - `needsAuthor.code` / `miss.code`：卡上判成原文已变时，真 `adoptForAi` 报回去的 code 就是它；
 * - `miss.route` / `miss.body`：真 `reportAiDecisionMiss` 发出去的那一笔，路由、体里的几个键照合同。
 *
 * 只动合同（改一个名字）红在这里；只动代码（改 `PARAGRAPH_TEXTS_KEY` / `NEEDS_AUTHOR`），这里和写死后端真名字的那几条行为测试（`paragraphTexts.test.ts`、
 * `aiDecisions.test.ts`、`ai-decide.test.tsx`）一起红。
 */

type Contract = {
  paragraphTexts: { key: string };
  needsAuthor: { code: string };
  miss: { route: string; body: string; code: string };
  autoStep: { needsAuthor: { route: string; key: string; item: string[]; maxItems: number; maxWhy: number } };
};
const contract = JSON.parse(contractRaw) as Contract;

const P = ["第一段的字。", "第二段的字。", "第三段的字。"];

function work(text: string): WorkText {
  return {
    chapters: { c1: text },
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("contracts/no-overwrite.json：前端认的名字", () => {
  it("paragraphTexts.key：照合同的键挂上原文，真 assess 逐段比——第 2 段改过就是原文已变（不挂就照旧只认 head、判 ready）", () => {
    const target = { chapter_id: "c1", replace_from: 1, replace_to: 2, head: P[0] };
    const item = (extra: Record<string, unknown>): ChangeItemView => ({
      id: "i1",
      versionRootId: "i1",
      versionNumber: 1,
      setId: "s1",
      position: 0,
      kind: "text.replace",
      target: { ...target, ...extra },
      payload: { text: "改写。" },
      rationale: "",
      base: { exists: true, chapter_id: "c1", text: P.join("\n") },
      variantGroup: "g1",
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    });
    const edited = work([P[0], "第二段的字，作者后来改的。", P[2]].join("\n"));
    expect(assess(item({ [contract.paragraphTexts.key]: [P[0], P[1]] }), edited).outcome).toBe("drifted");
    expect(assess(item({}), edited).outcome).toBe("ready");
    expect(PARAGRAPH_TEXTS_KEY).toBe(contract.paragraphTexts.key);
  });

  it("needsAuthor.code、miss.code：卡上判成原文已变，真 adoptForAi 报回去的就是这个 code（两格是同一个）", async () => {
    const reported: (string | undefined)[] = [];
    const handle: LiveDeckHandle = {
      itemId: "b",
      busy: false,
      working: null,
      adopt: () => {
        throw new Error("原文已变的那一条不该替 AI 按");
      },
      needsAuthor: "第 2 段在提议之后改过。",
      reject: null,
      unsaved: false,
      targetLocked: false,
      lockedTitle: null,
      revise: null,
      undo: null,
      adoptTogether: null,
    };
    await adoptForAi(["b"], {
      deckOf: () => handle,
      report: (_itemId, _why, code) => reported.push(code),
      sleep: async () => undefined,
      now: () => 0,
    });
    expect(reported).toEqual([contract.needsAuthor.code]);
    expect(contract.miss.code).toBe(contract.needsAuthor.code);
    expect(NEEDS_AUTHOR).toBe(contract.needsAuthor.code);
  });

  it("miss.route、miss.body：真 reportAiDecisionMiss 发出去的那一笔——POST 到合同那条路由，体里的键正好是合同写的那几个，code 是合同那个值", async () => {
    const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        sent.push({
          method: (init?.method ?? "GET").toUpperCase(),
          url: String(input instanceof Request ? input.url : input),
          body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
        });
        return new Response(JSON.stringify({ accepted: true }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    await reportAiDecisionMiss("t1", "call-1", "b", "卡上那一句", NEEDS_AUTHOR);
    const [method, route] = contract.miss.route.split(" ");
    const path = route.replace("{thread_id}", "t1").replace("{call_id}", "call-1");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe(method);
    expect(new URL(sent[0].url, "http://x").pathname.endsWith(path)).toBe(true);
    const keys = (contract.miss.body.match(/^\{([^}]*)\}/)?.[1] ?? "").split(",").map((one) => one.trim());
    expect(Object.keys(sent[0].body).sort()).toEqual([...keys].sort());
    expect(sent[0].body.code).toBe(contract.miss.code);
  });
});

/*
  全自动替身问下一步时带的那一格（H1 跟进单 order-fe-standin-needs-author，合同 `autoStep.needsAuthor`）：拿合同里写的路由、名字、上限去打真 `requestAutoStep` /
  `needsAuthorMarks`，比它们真发出去 / 真截出来的。只动合同（改一个名字、一个数）红在这里；只动代码（`transport.ts` 那一格的名字、`needsAuthor.ts` 的上限），
  这里和写死后端真名字、真上限的那几条行为测试（`variants/standin-needs-author.test.tsx`、`agent/needsAuthor.test.ts`）一起红。
*/
describe("contracts/no-overwrite.json 的 autoStep.needsAuthor：真代码发出去 / 截出来的照合同", () => {
  const spec = contract.autoStep.needsAuthor;

  function capture(): { method: string; url: string; body: Record<string, unknown> }[] {
    const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { runId: string; step: number };
        sent.push({ method: (init?.method ?? "GET").toUpperCase(), url: String(input instanceof Request ? input.url : input), body });
        return new Response(JSON.stringify({ runId: body.runId, step: body.step, decisions: [], dropped: [], next: { kind: "stop", reason: "停" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    return sent;
  }
  const ask = (needsAuthor: { itemId: string; why: string }[]) =>
    requestAutoStep("t1", { goal: "收一收", runId: "run-1", step: 1, maxSteps: null, needsAuthor }, new AbortController().signal);

  it("route、key、item：带了要作者定的那几条，真 requestAutoStep 发到合同那条路由，体里那一格叫合同那个名字、每一项正好是合同那几个键", async () => {
    const sent = capture();
    await ask([{ itemId: "b", why: "第 2 段在提议之后改过。" }]);
    const [method, route] = spec.route.split(" ");
    expect(sent).toHaveLength(1);
    expect(sent[0].method).toBe(method);
    expect(new URL(sent[0].url, "http://x").pathname.endsWith(route.replace("{thread_id}", "t1"))).toBe(true);
    const marks = sent[0].body[spec.key];
    expect(Array.isArray(marks)).toBe(true);
    for (const one of marks as Record<string, unknown>[]) expect(Object.keys(one).sort()).toEqual([...spec.item].sort());
    expect((marks as Record<string, unknown>[])[0][spec.item[0]]).toBe("b");
  });

  it("optional：一条都没有（空的同不带）时，真 requestAutoStep 的体里没有那一格", async () => {
    const sent = capture();
    await ask([]);
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0].body)).not.toContain(spec.key);
  });

  it("maxItems、maxWhy：真 needsAuthorMarks 截到合同那两个数（条数、字数）", () => {
    const realm = { id: "fld-realm", name: "境界", type: "text" as const, options: [] };
    const category = { id: "cat-person", kind: "concept" as const, name: "人物", template: "", position: 0, description: "", fields: [realm] };
    const long = { cards: 1, fields: [{ id: "fld-realm", name: "境".repeat(spec.maxWhy + 100), cards: 1 }], options: [] };
    const text: WorkText = { ...work(P.join("\n")), cardCategories: [category], settingsDropImpact: () => long };
    const items = Array.from({ length: spec.maxItems + 5 }, (_, index): ChangeItemView => ({
      id: `f${index}`,
      versionRootId: `f${index}`,
      versionNumber: 1,
      setId: "s1",
      position: index,
      kind: "card_category.settings",
      target: { id: "cat-person" },
      payload: { fields: [] },
      rationale: "",
      base: { exists: true, fields: [realm] },
      variantGroup: `g${index}`,
      variantIndex: 1,
      editedByAuthor: false,
      status: "pending",
    }));
    const marks = needsAuthorMarks(items, text);
    expect(marks).toHaveLength(spec.maxItems);
    expect(Array.from(marks[0].why)).toHaveLength(spec.maxWhy);
  });
});
