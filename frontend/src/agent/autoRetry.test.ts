import { describe, expect, it } from "vitest";
import { parseAutoStepReply } from "./autoMode";
import { AUTO_RETRY_EVENT, autoRetriedLine, autoRetryingLine, parseAutoRetry } from "./autoRetry";
import { classifyRunError, RUN_ERROR_SENTENCES } from "./errors";
import { buildRounds, type RoundMessage } from "./rounds";
import { autoStepFailure } from "./transport";

/**
 * 自动重试一次（作者 11-11「自动重试一次即可。而且重试的话，上一次也提示」；合同 `contracts/auto-retry.json`）这一侧：流里那一条认得出、那一轮记下来、
 * 之后流来东西就算答上了；那一行的字（重试中 / 重试过）；又失败时报错那一句前面加「已自动重试 1 次。」（协作栏那一轮、全自动替身那一步）。
 * 真后端那一侧（第一次 503 第二次照常、两次都 503）在 e2e `auto-retry.spec.ts`。
 */

function part(value: object): RoundMessage["content"][number] {
  return value as RoundMessage["content"][number];
}
const text = (value: string) => part({ type: "text", text: value });
const user = (value: string): RoundMessage => ({ role: "user", content: [text(value)] });
const assistant = (parts: RoundMessage["content"], status?: RoundMessage["status"]): RoundMessage => ({ role: "assistant", content: parts, status });
const retryData = (code: string, source = "chat") =>
  part({ type: "data", name: AUTO_RETRY_EVENT, data: { code, message: RUN_ERROR_SENTENCES.provider_unavailable, waitSeconds: 2, source } });

describe("流里那一条（CUSTOM navelstar.auto_retry）", () => {
  it("认四格；source 认不出当 chat；缺格不认", () => {
    expect(parseAutoRetry({ code: "provider_unavailable", message: "m", waitSeconds: 2, source: "writer" })).toEqual({
      code: "provider_unavailable",
      message: "m",
      waitSeconds: 2,
      source: "writer",
    });
    expect(parseAutoRetry({ code: "provider_rate_limit", message: "m", waitSeconds: 10 })?.source).toBe("chat");
    expect(parseAutoRetry({ code: "provider_unavailable", message: "m" })).toBeNull();
  });

  it("那一轮记下来：重试之后还没流来东西是没答上；流来字或工具调用就算答上了；那一块不进段流", () => {
    const waiting = buildRounds([user("一"), assistant([retryData("provider_unavailable")], { type: "running" })]);
    expect(waiting[0].autoRetries).toEqual([{ retry: expect.objectContaining({ code: "provider_unavailable", source: "chat" }), answered: false }]);
    const done = buildRounds([user("一"), assistant([retryData("provider_unavailable")], { type: "complete" }), assistant([text("甲")], { type: "complete" })]);
    expect(done[0].autoRetries?.map((one) => one.answered)).toEqual([true]);
    expect(done[0].answer).toBe("甲");
    // 一轮里第二次请求又重试了一次：前一条答上了、后一条还没。
    const two = buildRounds([user("一"), assistant([retryData("provider_unavailable"), text("甲"), retryData("provider_rate_limit", "writer")], { type: "running" })]);
    expect(two[0].autoRetries?.map((one) => [one.retry.code, one.retry.source, one.answered])).toEqual([
      ["provider_unavailable", "chat", true],
      ["provider_rate_limit", "writer", false],
    ]);
  });
});

describe("那一行的字", () => {
  it("重试中、重试过；正文模型那一次带「正文模型」；认不出的类说「服务商出错」", () => {
    expect(autoRetryingLine({ code: "provider_unavailable", source: "chat" })).toBe("请求失败（服务商暂时不可用），正在自动重试…");
    expect(autoRetriedLine({ code: "provider_unavailable", source: "chat" })).toBe("第一次请求失败（服务商暂时不可用），已自动重试");
    expect(autoRetryingLine({ code: "provider_rate_limit", source: "writer" })).toBe("正文模型请求失败（请求太频繁或额度已用完），正在自动重试…");
    expect(autoRetriedLine({ code: "something_new" })).toBe("第一次请求失败（服务商出错），已自动重试");
  });
});

describe("又失败了：报错那一句前面加「已自动重试 1 次。」", () => {
  it("协作栏那一轮：rawEvent.autoRetried 为真才加；没这一格（老后端）不加", () => {
    const retried = classifyRunError({ type: "RUN_ERROR", code: "provider_unavailable", message: "x", rawEvent: { detail: "503", autoRetried: true } } as never);
    expect(retried.message).toBe(`已自动重试 1 次。${RUN_ERROR_SENTENCES.provider_unavailable}`);
    const plain = classifyRunError({ type: "RUN_ERROR", code: "provider_auth", message: "x", rawEvent: { detail: "401", autoRetried: false } } as never);
    expect(plain.message).toBe(RUN_ERROR_SENTENCES.provider_auth);
    const old = classifyRunError({ type: "RUN_ERROR", code: "provider_unavailable", message: "x", rawEvent: { detail: "503" } } as never);
    expect(old.message).toBe(RUN_ERROR_SENTENCES.provider_unavailable);
  });

  it("全自动替身那一步：502 auto_step_failed 带 autoRetried 才加", () => {
    expect(autoStepFailure(502, { error: "auto_step_failed", code: "provider_unavailable", message: "m", detail: "503", autoRetried: true }).message).toBe(
      `已自动重试 1 次。${RUN_ERROR_SENTENCES.provider_unavailable}`,
    );
    expect(autoStepFailure(502, { error: "auto_step_failed", code: "provider_unavailable", message: "m", detail: "503", autoRetried: false }).message).toBe(
      RUN_ERROR_SENTENCES.provider_unavailable,
    );
  });

  it("替身那一步重试成了：回包 autoRetry 读出来；没有这一格（老后端）是 null", () => {
    const base = { runId: "r", step: 1, decisions: [], dropped: [], next: { kind: "stop", reason: "够了" } };
    expect(parseAutoStepReply({ ...base, autoRetry: { code: "provider_rate_limit", message: "m", waitSeconds: 3 } })?.autoRetry).toEqual({
      code: "provider_rate_limit",
      message: "m",
      waitSeconds: 3,
    });
    expect(parseAutoStepReply(base)?.autoRetry).toBeNull();
  });
});
