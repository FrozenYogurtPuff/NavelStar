import { afterEach, describe, expect, it, vi } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那一份，后端 test_field_drop_contract.py 读的是同一个文件。
import contractRaw from "../../contracts/field-drop.json?raw";
import {
  FIELD_VALUES_WOULD_DROP,
  fetchCardCategoryDeleteImpact,
  fetchCardCategoryFieldsImpact,
  fetchStoryLineFieldsImpact,
  patchCardCategoryFields,
  patchStoryLineFields,
  type CardCategoryDeleteImpact,
  type CardCategoryFieldsImpact,
  type StoryLineFieldsImpact,
} from "./api/writes";
import { aiDropWhy } from "./settingsDropImpact";
import { categoryDeleteMessage } from "./variants/WorldSettingRail";

/**
 * 设定字段清值那几处（EXP-BATCH3 单 11 · T8 / T9 + EXP-BATCH4 P2，合同 `contracts/field-drop.json`）：**拿合同里写的名字、路径、句式去打真代码**——发出去的
 * 是不是合同那一条、回包照合同那几格认不认、屏幕上那一句是不是合同那个句式。只动合同（改一格名字、一条路径、一个字）红在这里；只动代码红在这里，也红在各自
 * 那一层的测试上（`WorldSettingRail.test`、`settingsDropImpact.test`、`fieldTemplates.test`）。`optionDrop` 那一段在 `fieldTemplates.test.ts`。
 */

type Contract = {
  categoryDelete: {
    impact: { method: string; path: string; response: string[]; field: string[] };
    confirm: { withValues: string; fieldPart: string; fieldJoin: string; withoutValues: string; withoutCards: string };
  };
  settingsImpact: { kinds: Record<string, { method: string; path: string; count: string }> };
  adoption: { refusal: { status: number; error: string; fields: string[] }; confirmField: string };
  aiHand: { why: string };
};

const contract = JSON.parse(contractRaw) as Contract;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** 记下发出去的每一条（方法、路径、请求体），回给定的那一份。 */
function stub(answer: () => Response) {
  const seen: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({
        method: init?.method ?? "GET",
        path: new URL(url, "http://test").pathname,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return answer();
    }),
  );
  return seen;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const fill = (template: string, values: Record<string, string | number>) =>
  template.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));

describe("删分类（categoryDelete）", () => {
  const impact: CardCategoryDeleteImpact = {
    cards: 3,
    valueCards: 2,
    valueCells: 3,
    fields: [
      { id: "f1", name: "境界", cards: 2 },
      { id: "f2", name: "阵营", cards: 1 },
    ],
  };

  it("问的是合同那一条（方法、路径），回包照合同那几格：齐了算成功，少哪一格（连每个字段那几格）都当读不懂", async () => {
    const whole = Object.fromEntries(contract.categoryDelete.impact.response.map((key) => [key, impact[key as keyof CardCategoryDeleteImpact]]));
    const seen = stub(() => json(200, whole));
    expect(await fetchCardCategoryDeleteImpact("cat 1")).toEqual({ ok: true, value: whole });
    const path = contract.categoryDelete.impact.path.replace("{category_id}", encodeURIComponent("cat 1"));
    expect(seen).toEqual([{ method: contract.categoryDelete.impact.method.toUpperCase(), path: `/api${path}`, body: null }]);
    for (const missing of contract.categoryDelete.impact.response) {
      stub(() => json(200, Object.fromEntries(Object.entries(whole).filter(([key]) => key !== missing))));
      const short = await fetchCardCategoryDeleteImpact("cat 1");
      expect([missing, short.ok ? "ok" : short.failure.kind]).toEqual([missing, "invalid_response"]);
    }
    for (const missing of contract.categoryDelete.impact.field) {
      const fields = impact.fields.map((one) => Object.fromEntries(Object.entries(one).filter(([key]) => key !== missing)));
      stub(() => json(200, { ...whole, fields }));
      const short = await fetchCardCategoryDeleteImpact("cat 1");
      expect([`fields.${missing}`, short.ok ? "ok" : short.failure.kind]).toEqual([`fields.${missing}`, "invalid_response"]);
    }
  });

  it("确认框照合同那三句：有值逐个字段说、没值照旧那一句、一张卡都没用只问删不删", () => {
    const { withValues, fieldPart, fieldJoin, withoutValues, withoutCards } = contract.categoryDelete.confirm;
    const fields = impact.fields.map((one) => fill(fieldPart, { name: one.name, cards: one.cards })).join(fieldJoin);
    expect(categoryDeleteMessage("修士", impact)).toBe(
      fill(withValues, { name: "修士", cards: 3, valueCards: 2, valueCells: 3, fields }),
    );
    expect(categoryDeleteMessage("修士", { cards: 3, valueCards: 0, valueCells: 0, fields: [] })).toBe(fill(withoutValues, { name: "修士", cards: 3 }));
    expect(categoryDeleteMessage("修士", { cards: 0, valueCards: 0, valueCells: 0, fields: [] })).toBe(fill(withoutCards, { name: "修士" }));
  });
});

describe("卡上那一句现算（settingsImpact）", () => {
  it("两类各问合同那一条（方法、路径），请求体是这一条提议的 fields", async () => {
    const fields = [{ id: "f1", name: "境界", type: "text" as const, options: [] }];
    const asks = {
      "card_category.settings": () => fetchCardCategoryFieldsImpact("cat 1", fields),
      "story_line.settings": () => fetchStoryLineFieldsImpact("cat 1", fields),
    } as const;
    for (const [kind, spec] of Object.entries(contract.settingsImpact.kinds)) {
      const seen = stub(() => json(200, { cards: 0, nodes: 0, fields: [], options: [] }));
      await asks[kind as keyof typeof asks]();
      const path = spec.path.replace(/\{\w+\}/, encodeURIComponent("cat 1"));
      expect([kind, seen]).toEqual([kind, [{ method: spec.method.toUpperCase(), path: `/api${path}`, body: { fields } }]]);
    }
  });
});

describe("采纳那一路（adoption）：后端说会清掉值的那一种 409", () => {
  const cardImpact: CardCategoryFieldsImpact = { cards: 2, fields: [{ id: "f1", name: "境界", cards: 2 }], options: [] };
  const nodeImpact: StoryLineFieldsImpact = { nodes: 3, fields: [{ id: "f1", name: "方向", nodes: 3 }], options: [] };

  it("照合同的 status / error 认出来，带出回包里的 impact；error 不是那一个就照别的失败认", async () => {
    const { status, error, fields } = contract.adoption.refusal;
    expect(FIELD_VALUES_WOULD_DROP).toBe(error);
    expect(fields).toEqual(["error", "detail", "impact"]);
    stub(() => json(status, { error, detail: "would drop", impact: cardImpact }));
    expect(await patchCardCategoryFields("cat 1", { fields: [] })).toEqual({
      ok: false,
      failure: { kind: error, detail: "would drop" },
      impact: cardImpact,
    });
    stub(() => json(status, { error, detail: "would drop", impact: nodeImpact }));
    expect(await patchStoryLineFields("line 1", { fields: [] })).toEqual({
      ok: false,
      failure: { kind: error, detail: "would drop" },
      impact: nodeImpact,
    });
    stub(() => json(status, { error: "name_taken", detail: "撞名", impact: cardImpact }));
    const other = await patchCardCategoryFields("cat 1", { fields: [] });
    expect("impact" in other).toBe(false);
  });

  it("作者点了「一起清掉」才带的那一格叫合同里那个名字", async () => {
    const seen = stub(() => json(200, { revision: 7 }));
    await patchCardCategoryFields("cat 1", { fields: [], [contract.adoption.confirmField]: true } as { fields: []; dropValues: true });
    expect(seen[0].body).toEqual({ fields: [], [contract.adoption.confirmField]: true });
  });
});

describe("替 AI 按的那只手（aiHand）", () => {
  it("报回去的那一句照合同的句式：分类数卡、故事线数节点，逐格说", () => {
    expect(
      aiDropWhy({
        cards: 2,
        fields: [{ id: "f1", name: "境界", cards: 2 }],
        options: [{ fieldId: "f2", fieldName: "阵营", optionId: "o1", label: "正派", cards: 1 }],
      } as CardCategoryFieldsImpact),
    ).toBe(fill(contract.aiHand.why, { count: " 2 张卡", detail: "「境界」2 张、「阵营」的选项「正派」1 张" }));
    expect(
      aiDropWhy({
        nodes: 3,
        fields: [{ id: "f1", name: "方向", nodes: 3 }],
        options: [{ fieldId: "f2", fieldName: "作用", optionId: "o1", label: "爽点", nodes: 1 }],
      } as StoryLineFieldsImpact),
    ).toBe(fill(contract.aiHand.why, { count: " 3 个节点", detail: "「方向」3 个节点、「作用」的选项「爽点」1 个节点" }));
  });
});
