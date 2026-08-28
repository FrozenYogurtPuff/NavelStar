import { describe, expect, it } from "vitest";
import { classifyChatFailure, type ChatFailureKind } from "./errors";

const HISTORY_SENTENCE = "协作历史无法读取；请保留作品包并联系支持人员";
const FOCUS_SENTENCE = "这条协作脉络已钉在另一个焦点上";
const MODEL_SENTENCE = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";

/**
 * 服务端**真的**会返回的那几种。每一行的 body 都是实测抄下来的，不是照文档写
 * 的：`research/` 里那次 curl 的输出。
 */
const CASES: {
  name: string;
  status: number | null;
  body: unknown;
  kind: ChatFailureKind;
}[] = [
  {
    name: "没配模型",
    status: 503,
    body: { error: "model_not_configured", detail: MODEL_SENTENCE },
    kind: "model_not_configured",
  },
  {
    name: "脉络已经钉在别的焦点上",
    status: 409,
    body: { detail: FOCUS_SENTENCE },
    kind: "focus_conflict",
  },
  {
    name: "协作历史读不动",
    status: 422,
    body: { detail: HISTORY_SENTENCE },
    kind: "history_unreadable",
  },
  {
    name: "连不上后端",
    status: null,
    body: null,
    kind: "unreachable",
  },
  {
    name: "同样是 422，但说的是别的事",
    status: 422,
    body: { detail: "thread id is required" },
    kind: "other",
  },
  {
    name: "空请求体（探测走到这里就说明配了模型）",
    status: 400,
    body: { detail: "request body must be non-empty JSON" },
    kind: "other",
  },
];

describe("失败分流", () => {
  // 数据源空了 `it.each` 会静默消失，一条报错都没有——所以先钉住条数。
  it("用例表不能空掉", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(6);
  });

  it.each(CASES)("$name → $kind", ({ status, body, kind }) => {
    expect(classifyChatFailure(status, body).kind).toBe(kind);
  });

  it("服务端自己那句话原样显示，不改写", () => {
    expect(classifyChatFailure(422, { detail: HISTORY_SENTENCE }).message).toBe(
      HISTORY_SENTENCE,
    );
    expect(classifyChatFailure(409, { detail: FOCUS_SENTENCE }).message).toBe(FOCUS_SENTENCE);
    expect(
      classifyChatFailure(503, { error: "model_not_configured", detail: MODEL_SENTENCE })
        .message,
    ).toBe(MODEL_SENTENCE);
  });

  it("协作历史读不动时**不**提示作者换焦点", () => {
    // 这是 409 与 422 分开的全部理由。合并了的话，作者会去换焦点——换了还是读
    // 不动，然后他会去动作品包，而正确的下一步恰恰是保留作品包。
    const failure = classifyChatFailure(422, { detail: HISTORY_SENTENCE });
    expect(failure.remedy).toBeNull();
    expect(failure.message).not.toContain("焦点");
  });

  it("换焦点这句话只出现在 409 上", () => {
    expect(classifyChatFailure(409, { detail: FOCUS_SENTENCE }).remedy).toContain("焦点");
  });

  it("只有没配模型和历史读不动会停用整个对话面", () => {
    expect(
      classifyChatFailure(503, { error: "model_not_configured", detail: MODEL_SENTENCE })
        .disablesChat,
    ).toBe(true);
    expect(classifyChatFailure(422, { detail: HISTORY_SENTENCE }).disablesChat).toBe(true);
    // 换个焦点就能接着说，停用整面等于把作者能自己解决的事变成解决不了的事。
    expect(classifyChatFailure(409, { detail: FOCUS_SENTENCE }).disablesChat).toBe(false);
    expect(classifyChatFailure(null, null).disablesChat).toBe(false);
  });

  it("503 但不是 model_not_configured 的，不当成没配模型", () => {
    // 把一个未知的 503 读成「没配模型」，作者会去改一个本来没错的配置。
    expect(classifyChatFailure(503, { detail: "upstream busy" }).kind).toBe("other");
  });

  it("响应体解析不出来也要有话说", () => {
    expect(classifyChatFailure(500, null).message).toBe("服务返回了 500。");
  });
});
