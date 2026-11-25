import { describe, expect, it } from "vitest";
import { GENERIC_FAILURE_SENTENCE } from "../history/versions";
import {
  classifyChatFailure,
  classifyRunError,
  MODEL_NOT_CONFIGURED_SENTENCE,
  type ChatFailureKind,
} from "./errors";

const HISTORY_SENTENCE = "协作历史无法读取；请保留作品包并联系支持人员";
const CONFLICT_SENTENCE = "服务端拒绝了这次协作请求";
/** 后端 `agent.py:142` 现在还在说的那句——**已经过时**，见下面那一组用例。 */
const STALE_MODEL_SENTENCE = "未配置模型；请设置 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL";
const UNAVAILABLE_SENTENCE = "这本书指定的模型本机没有，请前往设置重新选择";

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
    body: { error: "model_not_configured", detail: STALE_MODEL_SENTENCE },
    kind: "model_not_configured",
  },
  {
    name: "配了，但这本书指定的那个本机没启用",
    status: 503,
    body: { error: "model_unavailable", detail: UNAVAILABLE_SENTENCE },
    kind: "model_unavailable",
  },
  {
    name: "未知的 409",
    status: 409,
    body: { detail: CONFLICT_SENTENCE },
    kind: "other",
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
    expect(CASES.length).toBeGreaterThanOrEqual(7);
  });

  it.each(CASES)("$name → $kind", ({ status, body, kind }) => {
    expect(classifyChatFailure(status, body).kind).toBe(kind);
  });

  it("服务端自己那句话原样显示，不改写", () => {
    expect(classifyChatFailure(422, { detail: HISTORY_SENTENCE }).message).toBe(
      HISTORY_SENTENCE,
    );
    expect(classifyChatFailure(409, { detail: CONFLICT_SENTENCE })).toEqual({
      kind: "other",
      message: CONFLICT_SENTENCE,
      remedy: null,
      disablesChat: false,
    });
    expect(
      classifyChatFailure(503, { error: "model_unavailable", detail: UNAVAILABLE_SENTENCE })
        .message,
    ).toBe(UNAVAILABLE_SENTENCE);
  });

  describe("「还没配模型」这一句是唯一的例外：由前端说", () => {
    const failure = () =>
      classifyChatFailure(503, {
        error: "model_not_configured",
        detail: STALE_MODEL_SENTENCE,
      });

    it("不转发后端那句已经过时的 detail", () => {
      /*
        后端那句指的是「设 NAVELSTAR_AGENT_MODEL 或 OPENAI_MODEL」——那是项目设置
        面板落地**之前**的配置方式。照转发，产品就亲手把作者指去一条自己已经废掉
        的路，而「不许回落到环境变量」正是这一轮的安全口径。
      */
      expect(failure().message).not.toBe(STALE_MODEL_SENTENCE);
      expect(failure().message).toBe(MODEL_NOT_CONFIGURED_SENTENCE);
    });

    it("那句话里一个环境变量名都没有", () => {
      for (const name of ["NAVELSTAR_AGENT_MODEL", "OPENAI_MODEL", "OPENAI_API_KEY", "环境变量"]) {
        expect(MODEL_NOT_CONFIGURED_SENTENCE).not.toContain(name);
      }
    });

    /*
      ~~指的是「项目设置」~~——作者 11-15「设置也做成全局页面吧」：书里的入口是图标栏「设置」那一页、列表里「模型」那一类，「项目设置」那个名字屏幕上没有了；
      还写它就是把作者指去一个不存在的名字。
    */
    it("指的是设置页「模型」那一类（图标栏「设置」），不提「项目设置」", () => {
      expect(MODEL_NOT_CONFIGURED_SENTENCE).toContain("「设置 · 模型」");
      expect(MODEL_NOT_CONFIGURED_SENTENCE).not.toContain("项目设置");
    });
  });

  describe("没配 与 配了但这本书那个没启用，是两条", () => {
    const notConfigured = classifyChatFailure(503, {
      error: "model_not_configured",
      detail: STALE_MODEL_SENTENCE,
    });
    const unavailable = classifyChatFailure(503, {
      error: "model_unavailable",
      detail: UNAVAILABLE_SENTENCE,
    });

    it("kind 不同——合并了界面就再也分不出该说哪句话", () => {
      /*
        两者都是 503 + 停用，看起来正好能合成一个码。合了之后，作者在「配过服务商、
        只是这本书选中的那个没启用」时会被告知「还没配模型」，于是他去把 Base URL
        和 key 又配一遍——而那两样本来就是好的，他要改的是这本书选中的模型。
      */
      expect(notConfigured.kind).not.toBe(unavailable.kind);
      expect(unavailable.kind).toBe("model_unavailable");
    });

    it("说的话不同", () => {
      expect(unavailable.message).not.toBe(notConfigured.message);
    });

    it("停用的动作相同", () => {
      expect(notConfigured.disablesChat).toBe(true);
      expect(unavailable.disablesChat).toBe(true);
    });
  });

  it("协作历史读不动时**不**提示作者去改什么", () => {
    // 这是这一条和 503 那两条分开的全部理由。合并了的话，作者会去动设置——动了还是读
    // 不动，然后他会去动作品包，而正确的下一步恰恰是保留作品包。
    const failure = classifyChatFailure(422, { detail: HISTORY_SENTENCE });
    expect(failure.remedy).toBeNull();
    expect(failure.message).not.toContain("焦点");
  });

  it("只有模型的那两条和历史读不动会停用整个对话面", () => {
    expect(
      classifyChatFailure(503, { error: "model_not_configured", detail: STALE_MODEL_SENTENCE })
        .disablesChat,
    ).toBe(true);
    expect(classifyChatFailure(422, { detail: HISTORY_SENTENCE }).disablesChat).toBe(true);
    // 未知的 409 落到通用失败：保留服务端说明、不停用整面。
    expect(classifyChatFailure(409, { detail: CONFLICT_SENTENCE }).disablesChat).toBe(false);
    expect(classifyChatFailure(null, null).disablesChat).toBe(false);
  });

  it("503 但不在那两个错误码里的，不当成模型的事", () => {
    // 把一个未知的 503 读成「没配模型」，作者会去改一个本来没错的配置。
    expect(classifyChatFailure(503, { detail: "upstream busy" }).kind).toBe("other");
    // `write_busy` 也是 503（`backend/app.py:361`）：那是写入排队冲突，和模型
    // 一点关系都没有，更不该把整格对话停掉。
    const busy = classifyChatFailure(503, { error: "write_busy", detail: "另一处正在写入" });
    expect(busy.kind).toBe("other");
    expect(busy.disablesChat).toBe(false);
  });

  it("响应体解析不出来也要有话说", () => {
    expect(classifyChatFailure(500, null).message).toBe("请求失败（500），请重试。");
  });
});

/** 单 copy-pass A 段第 3 条：英文不上屏。后端一句话都没给、只给了英文 error 码的那两处说通用一句，原文收进「详情」。 */
describe("英文不上屏", () => {
  it("RUN_ERROR 一句话都没带：通用一句（~~「回复未完成：Run failed」~~），不再叫作者「再问一次」两遍", () => {
    const failure = classifyRunError({ code: "something_new" });
    expect(failure.message).toBe(GENERIC_FAILURE_SENTENCE);
    expect(failure.message).not.toMatch(/[A-Za-z]/);
    expect(failure.remedy).toBeNull();
  });

  it("自动重试过又失败、一句话都没带：前面照旧加「已自动重试 1 次。」", () => {
    expect(classifyRunError({ rawEvent: { autoRetried: true } }).message).toBe(`已自动重试 1 次。${GENERIC_FAILURE_SENTENCE}`);
  });

  it("HTTP 失败只有 error 码、没有 detail：通用一句，码进「详情」", () => {
    const failure = classifyChatFailure(500, { error: "internal_error" });
    expect(failure.message).toBe(GENERIC_FAILURE_SENTENCE);
    expect(failure.detail).toBe("internal_error");
  });

  it("后端给了 detail：照旧原样（认不出的不编）", () => {
    expect(classifyChatFailure(409, { error: "conflict", detail: CONFLICT_SENTENCE }).message).toBe(CONFLICT_SENTENCE);
  });
});
