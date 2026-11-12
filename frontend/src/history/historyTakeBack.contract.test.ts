import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 test_history_take_back_contract.py 读的是同一个文件。
import contractRaw from "../../../contracts/history-take-back.json?raw";
import { compareHistory, fetchHistoryChange, takeBackChapter, type HistoryFieldName, type HistoryKind } from "../api/writes";
import { fieldWord, KIND_WORD } from "./historyChanges";

/**
 * 历史面板多出的一类、四格（EXP-BATCH3 单 12 · T7，后端 order-be-history）：**拿合同里写的名字去打真代码**——真的取回包校验认不认（不认整份回包当坏的，
 * 面板说「读不出」），真的 `fieldWord` / `KIND_WORD` 叫它什么。只动合同（改一个名字 / 一个叫法）红在这里；只动代码（删 `HISTORY_FIELDS` 的一行、改一个叫法）
 * 这里和 `versions.test.ts` 那一组一起红。
 */

type Contract = {
  compare: {
    newKinds: Record<string, { word: string; titleWord: string; fields: string[] }>;
    newFields: Record<string, { kinds: Record<string, string>; long: boolean }>;
  };
};

const contract = JSON.parse(contractRaw) as Contract;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("历史面板多出的一类、四格（contracts/history-take-back.json）", () => {
  it("每一类、每一格面板上叫什么照合同", () => {
    for (const [kind, spec] of Object.entries(contract.compare.newKinds)) {
      expect(KIND_WORD[kind as HistoryKind]).toBe(spec.word);
      expect(fieldWord(kind as HistoryKind, "title")).toBe(spec.titleWord);
    }
    for (const [field, spec] of Object.entries(contract.compare.newFields)) {
      for (const [kind, word] of Object.entries(spec.kinds)) {
        expect([kind, field, fieldWord(kind as HistoryKind, field as HistoryFieldName)]).toEqual([kind, field, word]);
      }
    }
  });

  it("带这几类、这几格的回包照收，不当成坏的", async () => {
    const pairs = [
      ...Object.entries(contract.compare.newKinds).flatMap(([kind, spec]) => spec.fields.map((field) => [kind, field] as const)),
      ...Object.entries(contract.compare.newFields).flatMap(([field, spec]) => Object.keys(spec.kinds).map((kind) => [kind, field] as const)),
    ];
    const changes = pairs.map(([kind, field], index) => ({
      kind, id: `x${index}`, name: "某一条", number: null, change: "changed", fields: [field], plus: null, minus: null,
    }));
    vi.stubGlobal("fetch", vi.fn(async () => json(200, {
      from: "a", to: "current", changes, counts: [{ kind: "cardCategory", added: 0, deleted: 0, changed: 1 }], plus: 0, minus: 0, chapterIds: [],
    })));
    const compared = await compareHistory("a", "current");
    expect(compared.ok).toBe(true);

    const empty = { text: null, ref: null, flag: null, items: null, number: null, range: null, spans: null };
    vi.stubGlobal("fetch", vi.fn(async () => json(200, {
      from: "a", to: "current", kind: "cardCategory", id: "concept:修士", name: "修士", number: null, change: "changed",
      fields: pairs.map(([, field]) => ({
        field, timePointId: null, timePointName: null, changed: true, long: true,
        before: { ...empty, text: "前" }, after: { ...empty, text: "后" }, diff: null, plus: null, minus: null,
      })),
    })));
    const detail = await fetchHistoryChange("a", "current", "cardCategory", "concept:修士");
    expect(detail.ok).toBe(true);
  });
});

/**
 * 「只恢复当前章」那一条（EXP-BATCH4 B2 前端那一半，合同 `takeBack`）：拿合同里写的方法、路径、回包那几格去打真的 `takeBackChapter`——发出去的就是
 * 合同那一条（不带请求体）；回包照合同的格子齐了才算成功，少一格当读不懂（`invalid_response`）。只动合同（改路径 / 改一格的名字）红在这里；
 * 只动代码（`writes.ts` 换路径 / 校验换一格）这里红，`HistoryPanel.test` 断的路径也红。
 */
describe("只恢复当前章那一条（contracts/history-take-back.json 的 takeBack）", () => {
  type TakeBack = { method: string; path: string; response: string[] };
  const takeBack = (JSON.parse(contractRaw) as { takeBack: TakeBack }).takeBack;
  const answer: Record<string, unknown> = { revision: 7, beforeRestoreId: "before-1", unplacedBeatIds: ["b9"] };

  it("发出去的是合同那一条：方法、路径（那一份、这一章），不带请求体", async () => {
    const seen: { method: string; path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({ method: init?.method ?? "GET", path: new URL(url, "http://test").pathname, body: init?.body ?? null });
      return json(200, Object.fromEntries(takeBack.response.map((key) => [key, answer[key]])));
    }));
    const result = await takeBackChapter("v 1", "c3");
    expect(result.ok).toBe(true);
    const path = takeBack.path.replace("{version_id}", encodeURIComponent("v 1")).replace("{chapter_id}", "c3");
    expect(seen).toEqual([{ method: takeBack.method.toUpperCase(), path: `/api${path}`, body: null }]);
  });

  it("回包照合同那几格：齐了算成功、值原样交出去；少哪一格都当读不懂", async () => {
    expect(takeBack.response.length).toBeGreaterThan(0);
    vi.stubGlobal("fetch", vi.fn(async () => json(200, Object.fromEntries(takeBack.response.map((key) => [key, answer[key]])))));
    const whole = await takeBackChapter("v1", "c3");
    expect(whole).toEqual({ ok: true, value: Object.fromEntries(takeBack.response.map((key) => [key, answer[key]])) });
    for (const missing of takeBack.response) {
      vi.stubGlobal("fetch", vi.fn(async () =>
        json(200, Object.fromEntries(takeBack.response.filter((key) => key !== missing).map((key) => [key, answer[key]]))),
      ));
      const short = await takeBackChapter("v1", "c3");
      expect([missing, short.ok ? "ok" : short.failure.kind]).toEqual([missing, "invalid_response"]);
    }
  });
});
