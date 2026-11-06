import { describe, expect, it } from "vitest";
// 合同正文（仓库根 contracts/），后端 `test_card_fields.py` 读同一份。
import presetsRaw from "../../contracts/field-template-presets.json?raw";
// 删选项、删分类、AI 改字段表那几处清值的规矩（EXP-BATCH3 单 11 · T8 / T9 + EXP-BATCH4 P2），后端 `test_field_drop_contract.py` 读同一份。
import fieldDropRaw from "../../contracts/field-drop.json?raw";
import {
  FIELD_TEMPLATE_PRESETS,
  carriedFieldValues,
  droppedFieldValues,
  fieldSummaryLine,
  fieldsLeftBehind,
  fold,
  mintPreset,
  normalizeValue,
  templateProblem,
  valueDisplay,
  valueProblem,
} from "./fieldTemplates";
import type { FieldDef } from "./types";

const FACTION: FieldDef = {
  id: "fa",
  name: "阵营",
  type: "single",
  options: [
    { id: "zheng", label: "正派" },
    { id: "fan", label: "反派" },
  ],
};
const REALM: FieldDef = { id: "fb", name: "境界", type: "text", options: [] };
const TAGS: FieldDef = {
  id: "fc",
  name: "标签",
  type: "multi",
  options: [
    { id: "a", label: "甲" },
    { id: "b", label: "乙" },
  ],
};

describe("预设合同", () => {
  it("和 contracts/field-template-presets.json 逐字相等（派单第二版的选项文字一字不差）", () => {
    const contract = JSON.parse(presetsRaw) as { presets: unknown };
    expect(FIELD_TEMPLATE_PRESETS).toEqual(contract.presets);
    const flat = JSON.stringify(FIELD_TEMPLATE_PRESETS);
    expect(flat).toContain("爽点");
    expect(flat).not.toContain("爆点");
  });

  it("套用预设铸新的 id：同一套套两次，两份字段、选项的 id 都不一样", () => {
    let n = 0;
    const next = () => `id-${++n}`;
    const first = mintPreset(FIELD_TEMPLATE_PRESETS[0], next);
    const second = mintPreset(FIELD_TEMPLATE_PRESETS[0], next);
    expect(first.map((field) => field.name)).toEqual(["方向", "作用"]);
    const ids = (fields: FieldDef[]) => fields.flatMap((field) => [field.id, ...field.options.map((option) => option.id)]);
    expect(new Set([...ids(first), ...ids(second)]).size).toBe(ids(first).length * 2);
    expect(first[0].options.map((option) => option.label)).toEqual(["↗ 上行", "↘ 下行", "→ 平"]);
  });
});

describe("字段表的规矩（后端 normalize_template 同一套）", () => {
  it.each([
    ["空名字", [{ ...REALM, name: "  " }], "第 1 个字段还没有名字。"],
    ["空白折叠后重名", [REALM, { ...REALM, id: "x", name: " 境界 " }], "有两个字段都叫「境界」。"],
    ["选项文字空", [{ ...FACTION, options: [{ id: "o", label: " " }] }], "「阵营」有一个选项是空的。"],
    [
      "选项文字折叠后重复",
      [{ ...FACTION, options: [{ id: "o1", label: "正 派" }, { id: "o2", label: "正  派" }] }],
      "「阵营」里有两个选项都是「正 派」。",
    ],
  ] as const)("%s", (_why, fields, message) => {
    expect(templateProblem(fields as unknown as FieldDef[])).toBe(message);
  });

  it("合规矩的回 null", () => {
    expect(templateProblem([FACTION, REALM, TAGS])).toBeNull();
    expect(fold("  正　 派 ")).toBe("正 派");
  });
});

describe("值", () => {
  it("单选给了选项外的、多选里有选项外的或重复的，都不合", () => {
    expect(valueProblem(FACTION, "zheng")).toBeNull();
    expect(valueProblem(FACTION, null)).toBeNull();
    expect(valueProblem(FACTION, "中立")).not.toBeNull();
    expect(valueProblem(TAGS, ["a", "x"])).not.toBeNull();
    expect(valueProblem(TAGS, ["a", "a"])).not.toBeNull();
    expect(valueProblem(REALM, ["金丹"])).not.toBeNull();
    expect(normalizeValue(TAGS, ["b", "a"])).toEqual(["a", "b"]);
  });

  it("一行看清：按模板次序、没填的不列、多选用顿号（后端 summary_line 同拼法）", () => {
    expect(fieldSummaryLine([FACTION, REALM, TAGS], { fa: "zheng", fb: "", fc: ["a", "b"] })).toBe("阵营：正派；标签：甲、乙");
    expect(fieldSummaryLine([FACTION, REALM], { fa: null, fb: "" })).toBe("");
    expect(valueDisplay(FACTION, "认不出的 id")).toBe("");
  });
});

describe("换分类搬值（后端 cards.carry_field_values 同一条规矩）", () => {
  const XIU_REALM: FieldDef = { id: "x-realm", name: "境界", type: "text", options: [] };
  const XIU_FACTION_MULTI: FieldDef = { id: "x-faction", name: "阵营", type: "multi", options: [{ id: "x1", label: "正派" }] };
  const JIANGHU_FACTION: FieldDef = {
    id: "j-faction",
    name: "阵营",
    type: "single",
    options: [
      { id: "j-fan", label: "反派" },
      { id: "j-zheng", label: " 正派 " },
    ],
  };
  const values = { fa: { "": "zheng" }, fb: { "": "炼气", t3: "金丹" } };

  it("同名同类型的连各时间点搬过去，不同类型的不搬，旧的一格不删", () => {
    const next = carriedFieldValues(values, [FACTION, REALM], [XIU_REALM, XIU_FACTION_MULTI]);
    expect(next["x-realm"]).toEqual({ "": "炼气", t3: "金丹" });
    expect(next["x-faction"]).toBeUndefined();
    expect(next.fa).toEqual({ "": "zheng" });
    expect(next.fb).toEqual({ "": "炼气", t3: "金丹" });
  });

  it("单选按选项文字（空白折叠）换成新字段的选项 id", () => {
    expect(carriedFieldValues(values, [FACTION], [JIANGHU_FACTION])["j-faction"]).toEqual({ "": "j-zheng" });
  });

  it("换过去时那句提示列的：旧分类里填过、新分类里没有同名同类型的那几格", () => {
    expect(fieldsLeftBehind(values, [FACTION, REALM], [XIU_REALM]).map((field) => field.name)).toEqual(["阵营"]);
    expect(fieldsLeftBehind({ fa: { "": null } }, [FACTION, REALM], [])).toEqual([]);
  });
});

describe("删字段 / 删选项后本地跟着清（后端 card_categories._drop_values 同一条规矩）", () => {
  /**
   * ~~删掉的选项单选那一刻删、多选去空了那一刻也删~~（EXP-BATCH3 单 11 · T8）：时间点那一行删掉，那一刻起读回更早的值（「阵营」最初「正派」、t1「反派」，
   * 删掉「反派」以后 t1 起读成「正派」）。现在时间点那一行写这一格的空值（单选 `null`、多选 `[]`），只有最初那一份那一行删。
   */
  it("删掉的字段整格删；删掉的选项：多选去掉那一项；那一格空了——最初那一份那一行删、时间点那一行写空值（单选 null、多选 []）", () => {
    const values = { fa: { "": "zheng", t1: "fan" }, fb: { "": "炼气" }, fc: { "": ["a", "b"], t2: ["b"] } };
    const after = droppedFieldValues(
      values,
      [FACTION, REALM, TAGS],
      [{ ...FACTION, options: FACTION.options.slice(0, 1) }, { ...TAGS, options: TAGS.options.slice(0, 1) }],
    );
    expect(after).toEqual({ fa: { "": "zheng", t1: null }, fc: { "": ["a"], t2: [] } });
    // 最初那一份那一格空了：那一行删（没填），不写空值。
    expect(droppedFieldValues({ fa: { "": "fan", t1: "zheng" } }, [FACTION], [{ ...FACTION, options: FACTION.options.slice(0, 1) }])).toEqual({
      fa: { t1: "zheng" },
    });
  });

  /**
   * 合同成对（`contracts/field-drop.json` 的 `optionDrop`，后端 `test_field_drop_contract.py` 拿真代码比同一份）：最初那一行怎么处置、时间点那一行怎么处置、
   * 空值长什么样，照合同里写的去打真的 `droppedFieldValues`。只动合同（`timePointRow` 改成 `delete`）红在这里；只动代码（时间点那一行照旧删）这里和上面那条一起红。
   */
  it("照合同：最初那一行 initialRow、时间点那一行 timePointRow、空值 emptyValue", () => {
    const optionDrop = (JSON.parse(fieldDropRaw) as {
      optionDrop: { initialRow: string; timePointRow: string; emptyValue: { single: unknown; multi: unknown } };
    }).optionDrop;
    const single = droppedFieldValues({ fa: { "": "fan", t1: "fan" } }, [FACTION], [{ ...FACTION, options: FACTION.options.slice(0, 1) }]).fa ?? {};
    const multi = droppedFieldValues({ fc: { "": ["b"], t2: ["b"] } }, [TAGS], [{ ...TAGS, options: TAGS.options.slice(0, 1) }]).fc ?? {};
    for (const [rows, empty] of [
      [single, optionDrop.emptyValue.single],
      [multi, optionDrop.emptyValue.multi],
    ] as const) {
      expect(["initialRow", "" in rows ? "keep" : "delete"]).toEqual(["initialRow", optionDrop.initialRow]);
      expect(["timePointRow", "t1" in rows || "t2" in rows ? "empty" : "delete"]).toEqual(["timePointRow", optionDrop.timePointRow]);
      expect(Object.values(rows)).toEqual(optionDrop.timePointRow === "empty" ? [empty] : []);
    }
  });
});
