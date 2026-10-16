import { describe, expect, it } from "vitest";
import {
  formatDuration,
  formatTokens,
  formatTps,
  modelLabel,
  parseRoundMeta,
  parseRoundUsage,
  usageCells,
  type RoundModelInfo,
  type RoundUsage,
} from "./roundUsage";

/* 每一轮用了多少、用的哪个模型（作者 10-15）：数字写法、不知道的格子、右上角那一格的字。 */

const USAGE: RoundUsage = {
  requests: 1,
  inputTokens: 1200,
  outputTokens: 80,
  cacheReadTokens: 1000,
  cacheWriteTokens: 300,
  elapsedMs: 4000,
  firstTokenMs: 2000,
  tps: 40,
};

const model = (overrides: Partial<RoundModelInfo>): RoundModelInfo => ({
  model: "model-a",
  reasoningEffort: "medium",
  sentEfforts: ["medium"],
  responded: [{ name: "model-a", requests: 1 }],
  ...overrides,
});

describe("数字写法", () => {
  it("token：不到一千整数，往上一位小数加 k / M", () => {
    expect([0, 856, 999, 1000, 12_345, 999_949, 999_950, 1_234_567].map(formatTokens)).toEqual([
      "0", "856", "999", "1.0k", "12.3k", "999.9k", "1.0M", "1.2M",
    ]);
  });

  it("时长：不到 10 秒一位小数，往上整秒，一分钟以上分秒", () => {
    expect([420, 4200, 9949, 9950, 38_000, 59_600, 125_000].map(formatDuration)).toEqual([
      "0.4 s", "4.2 s", "9.9 s", "10 s", "38 s", "1 min 0 s", "2 min 5 s",
    ]);
  });

  it("TPS：不到 10 一位小数，往上整数", () => {
    expect([7.46, 9.9, 9.95, 38.4].map(formatTps)).toEqual(["7.5 tok/s", "9.9 tok/s", "10 tok/s", "38 tok/s"]);
  });
});

describe("最下面那一行", () => {
  it("五格都知道：↑ · ↓ · 缓存 读 / 写 · 耗时 · TPS", () => {
    expect(usageCells(USAGE).map((cell) => cell.text)).toEqual(["↑ 1.2k", "↓ 80", "缓存 读 1.0k / 写 300", "4.0 s", "40 tok/s"]);
  });

  it("不知道的格子不画、不写 0：缓存读写都不知道整格不画，只知道读就只写读", () => {
    const unknown = { ...USAGE, inputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, tps: null };
    expect(usageCells(unknown).map((cell) => cell.key)).toEqual(["output", "elapsed"]);
    expect(usageCells({ ...USAGE, cacheWriteTokens: null }).find((cell) => cell.key === "cache")?.text).toBe("缓存 读 1.0k");
  });

  it("知道是 0 的照写 0（回了没命中，和没回不是一回事）", () => {
    expect(usageCells({ ...USAGE, cacheReadTokens: 0, cacheWriteTokens: null }).find((cell) => cell.key === "cache")?.text).toBe("缓存 读 0");
  });
});

describe("右上角那一格", () => {
  it("回包说的就是选的那个：只写一个", () => {
    expect(modelLabel(model({}))).toBe("model-a");
  });

  it("回包说的和选的不一样：两个都写", () => {
    expect(modelLabel(model({ responded: [{ name: "served-x", requests: 1 }] }))).toBe("选的 model-a · 实际 served-x");
  });

  it("一轮里用到不止一个：按用了几次排（服务端排好的先后）", () => {
    const two = model({ responded: [{ name: "served-y", requests: 2 }, { name: "served-x", requests: 1 }] });
    expect(modelLabel(two)).toBe("选的 model-a · 实际 served-y、served-x");
  });

  it("思考深度被退档：写出来（屏幕上的词，medium 是 mid）", () => {
    expect(modelLabel(model({ reasoningEffort: "xhigh", sentEfforts: ["high", "high"] }))).toBe("model-a · 选 xhigh · 实发 high");
    expect(modelLabel(model({ reasoningEffort: "high", sentEfforts: ["medium"] }))).toBe("model-a · 选 high · 实发 mid");
  });

  it("思考深度整格没发：写「不发」", () => {
    expect(modelLabel(model({ reasoningEffort: "high", sentEfforts: [null] }))).toBe("model-a · 选 high · 实发 不发");
  });

  it("没有真发出去的记录（桩）、或选的就是实发的：不写思考深度", () => {
    expect(modelLabel(model({ sentEfforts: [] }))).toBe("model-a");
    expect(modelLabel(model({ reasoningEffort: null, sentEfforts: ["high"] }))).toBe("model-a");
  });

  it("回包没说模型名：写选的那一个；选的也不知道、回包也没说：不画", () => {
    expect(modelLabel(model({ responded: [] }))).toBe("model-a");
    expect(modelLabel(model({ model: null, responded: [], sentEfforts: [] }))).toBeNull();
    expect(modelLabel(model({ model: null, responded: [{ name: "served-x", requests: 1 }] }))).toBe("served-x");
  });
});

describe("认回包", () => {
  it("不是对象、缺了 requests、一格都不知道（耗时也不知道）：当没有（整行不画），不编数", () => {
    expect(parseRoundUsage(null)).toBeNull();
    expect(parseRoundUsage({ requests: 1 })).toBeNull();
    expect(parseRoundUsage({ ...USAGE, requests: undefined })).toBeNull();
    expect(parseRoundUsage({ ...USAGE, inputTokens: "1200" })?.inputTokens).toBeNull();
  });

  it("从存档推的老轮次（作者 10-16）：耗时、首字、TPS 是 null 照收，底下只剩 ↑ ↓ 缓存，不画耗时、TPS，不写 0 / NaN", () => {
    const archived = parseRoundUsage({
      requests: 3, inputTokens: 2400, outputTokens: 55, cacheReadTokens: 1800, cacheWriteTokens: 500,
      elapsedMs: null, firstTokenMs: null, tps: null,
    });
    expect(archived).toEqual({
      requests: 3, inputTokens: 2400, outputTokens: 55, cacheReadTokens: 1800, cacheWriteTokens: 500,
      elapsedMs: null, firstTokenMs: null, tps: null,
    });
    if (archived === null) return;
    const cells = usageCells(archived);
    expect(cells.map((cell) => cell.key)).toEqual(["input", "output", "cache"]);
    expect(cells.map((cell) => cell.text)).toEqual(["↑ 2.4k", "↓ 55", "缓存 读 1.8k / 写 500"]);
    expect(cells.some((cell) => /NaN|undefined/.test(cell.text + cell.title))).toBe(false);
  });

  it("按 runId 要回来的那一份：两样各认各的", () => {
    expect(parseRoundMeta({ usage: USAGE, model: null, ended: null })).toEqual({ usage: USAGE, model: null });
  });
});
