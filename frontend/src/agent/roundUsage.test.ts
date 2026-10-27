import { describe, expect, it } from "vitest";
import {
  formatDuration,
  formatTokens,
  formatTps,
  liveUsageAt,
  liveWriterCells,
  modelLabel,
  parseRoundLive,
  parseRoundMeta,
  parseRoundUsage,
  usageCells,
  writerCells,
  writerLabel,
  writerTitle,
  type LiveWriter,
  type RoundModelInfo,
  type RoundUsage,
  type RoundWriter,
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
  profileName: null,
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

  it("进行中那一份（作者 10-16）：认第几份、用量、模型；缺了第几份或耗时当没有", () => {
    const value = {
      seq: 3,
      usage: { requests: 1, inputTokens: 1000, outputTokens: 40, cacheReadTokens: 600, cacheWriteTokens: null, elapsedMs: 5000, firstTokenMs: 3000, outputEstimated: true },
      model: { source: "settings", profileName: "botcf", model: "model-a", reasoningEffort: "high", sentEfforts: ["high"], responded: [] },
    };
    const live = parseRoundLive(value);
    expect(live?.seq).toBe(3);
    expect(live?.usage.outputEstimated).toBe(true);
    expect(live?.model).toEqual({ profileName: "botcf", model: "model-a", reasoningEffort: "high", sentEfforts: ["high"], responded: [] });
    expect(parseRoundLive({ ...value, seq: undefined })).toBeNull();
    expect(parseRoundLive({ ...value, usage: { ...value.usage, elapsedMs: null } })).toBeNull();
  });

  it("按 runId 要回来的那一份：各认各的（正文那一份 `writer` 是第 2 步加的、档 `mode` 是三个模式加的，老后端没这两格当 `null`）", () => {
    expect(parseRoundMeta({ usage: USAGE, model: null, ended: null })).toEqual({ usage: USAGE, model: null, writer: null, mode: null });
    // 三个模式（作者 10-26）：四种档照认，认不出的当没有（气泡上什么都不标，不编一个档）。
    for (const mode of ["readonly", "review", "continuous", "auto"] as const) {
      expect(parseRoundMeta({ usage: USAGE, model: null, mode })?.mode).toBe(mode);
    }
    expect(parseRoundMeta({ usage: USAGE, model: null, mode: "global" })?.mode).toBeNull();
  });
});

describe("进行中那一行（作者 10-16）", () => {
  const LIVE = {
    requests: 1, inputTokens: 1_100_000, outputTokens: 1_100, cacheReadTokens: 1_100_000, cacheWriteTokens: null,
    elapsedMs: 100_000, firstTokenMs: 60_000, tps: null, outputEstimated: true,
  };

  it("耗时 = 后端那一份的耗时 + 收到之后又过了多久；TPS 照出字那一段（首字到这一刻）算，不是 ÷ 总耗时", () => {
    const now = liveUsageAt(LIVE, 5_000);
    expect(now.elapsedMs).toBe(105_000);
    // 1100 ÷ (105 − 60) 秒 = 24.4。
    expect(now.tps).toBe(24.4);
    // 往回拨（新来一份时本机钟还没走到）不倒退。
    expect(liveUsageAt(LIVE, -300).elapsedMs).toBe(100_000);
    // 还没出字：TPS 不知道。
    expect(liveUsageAt({ ...LIVE, firstTokenMs: null }, 1_000).tps).toBeNull();
  });

  it("↓ 里有估的那一截：↓ 和 TPS 前面写「约」；估算换成真数之后「约」去掉", () => {
    const estimated = usageCells(liveUsageAt(LIVE, 5_000), { estimated: true });
    expect(estimated.map((cell) => cell.text)).toEqual(["↑ 1.1M", "↓ 约 1.1k", "缓存 读 1.1M", "1 min 45 s", "约 24 tok/s"]);
    const real = usageCells(liveUsageAt({ ...LIVE, outputEstimated: false }, 5_000));
    expect(real.map((cell) => cell.text)).toEqual(["↑ 1.1M", "↓ 1.1k", "缓存 读 1.1M", "1 min 45 s", "24 tok/s"]);
    expect(real.some((cell) => cell.text.includes("约"))).toBe(false);
  });
});

/*
  交出去写正文那一份（正文模型第 2 步，单子第 3、4 条）：气泡底下分两份写时正文那一行、进行中那一行里正文那一份。形状照 be 单子「接口形状」。
*/
describe("正文那一行", () => {
  const WRITER: RoundWriter = {
    profileName: "写字那一家", model: "prose-pro", reasoningEffort: null, usesChatModel: false, calls: 1,
    inputTokens: 14_200, outputTokens: 3_100, cacheReadTokens: 9_000, cacheWriteTokens: 1_200, elapsedMs: 22_000,
  };

  it("打头那几个字：选了正文模型是「正文 · 模型名」；没选（交给这一轮的对话模型）是「正文（用对话模型）」；模型名没有退到档案名，都没有只写「正文」", () => {
    expect(writerLabel(WRITER)).toBe("正文 · prose-pro");
    expect(writerLabel({ ...WRITER, usesChatModel: true, model: "chat-big" })).toBe("正文（用对话模型）");
    expect(writerLabel({ ...WRITER, model: null })).toBe("正文 · 写字那一家");
    expect(writerLabel({ ...WRITER, model: null, profileName: null })).toBe("正文");
    expect(writerTitle({ ...WRITER, usesChatModel: true, model: "chat-big" })).toBe("没选正文模型，正文交给这一轮的对话模型写（写字那一家 · chat-big）");
    expect(writerTitle(WRITER)).toBe("正文交给正文模型写（写字那一家 · prose-pro）");
  });

  it("跑完的那一份：↑ · ↓ · 缓存 读 / 写 · 耗时，没有 TPS；交了不止一次再写「交了 N 次」", () => {
    expect(writerCells(WRITER).map((cell) => cell.text)).toEqual(["↑ 14.2k", "↓ 3.1k", "缓存 读 9.0k / 写 1.2k", "22 s"]);
    expect(writerCells({ ...WRITER, calls: 2 }).map((cell) => cell.text)).toEqual(["↑ 14.2k", "↓ 3.1k", "缓存 读 9.0k / 写 1.2k", "22 s", "交了 2 次"]);
  });

  it("不知道的格子不画、不写 0：四样 token 都不知道，只剩耗时（交了不止一次再加「交了 N 次」）", () => {
    const blind = { ...WRITER, inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
    expect(writerCells(blind).map((cell) => cell.text)).toEqual(["22 s"]);
    expect(writerCells({ ...blind, calls: 3 }).map((cell) => cell.text)).toEqual(["22 s", "交了 3 次"]);
    expect(writerCells({ ...WRITER, cacheWriteTokens: null }).map((cell) => cell.text)).toContain("缓存 读 9.0k");
  });

  it("进行中那一份：在写是「在写 · 已写 N 字」，写完是「写完 · N 字」；↓ 是估的写「约」", () => {
    const live: LiveWriter = { profileName: "写字那一家", model: "prose-pro", usesChatModel: false, writing: true, chars: 640, outputTokens: 1_100, outputEstimated: true };
    expect(liveWriterCells(live).map((cell) => cell.text)).toEqual(["在写 · 已写 640 字", "↓ 约 1.1k"]);
    expect(liveWriterCells({ ...live, writing: false, chars: 3_050, outputEstimated: false }).map((cell) => cell.text)).toEqual(["写完 · 3050 字", "↓ 1.1k"]);
    expect(liveWriterCells({ ...live, outputTokens: null }).map((cell) => cell.text)).toEqual(["在写 · 已写 640 字"]);
  });
});
