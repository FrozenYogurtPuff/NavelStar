import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 test_history_take_back_contract.py 读的是同一个文件。
import contractRaw from "../../../contracts/history-take-back.json?raw";
import { compareHistory, fetchHistoryChange, type HistoryFieldName, type HistoryKind } from "../api/writes";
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
