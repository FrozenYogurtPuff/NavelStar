import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { indexStatus } from "./indexStatus.fixture";
import { organizerStatus } from "./organizerStatus.fixture";
import { BOOK_BOUND_ON_HOME, GENERAL_SETTINGS_TITLE, INDEX_BOOK_BOUND_ON_HOME, SETTINGS_TITLE } from "./panel";
import { SettingsModal } from "./SettingsModal";

/**
 * 设置框**从哪儿打开**（137）。
 *
 * 作者 2026-09-12 对着作品选择主页那颗按钮：「这个不应该是项目设置，应该是通用的吧？修改为设置即可」。据此
 * （调度端的读法）从主页打开时只留跟书无关的那几块：服务商档案、启用哪些模型、作品文件夹；跟某一本书绑定的
 * 那一节——向量检索（这本书用哪个嵌入模型、这本书的索引）——不画，换成一句「打开一本书之后才能设这些」。在一本
 * 书里面打开时一个字不变。
 *
 * census：设置框里跟书绑定的只有向量检索那一节；「这本书用哪个模型 / 思考深度」不在设置框里（在协作输入框底栏
 * 的 `AgentPicker`，主页上本来就没有）。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PROFILE = {
  id: "profile-ollama",
  name: "自建 Ollama",
  baseUrl: "http://localhost:11434/v1",
  apiKey: { configured: false, hint: null },
  enabledModels: ["qwen3-embedding:0.6b"],
  availableModels: ["qwen3-embedding:0.6b"],
  keyless: true,
  enabled: true,
  protocol: "openai",
};

const SETTINGS = {
  models: [
    {
      qualified: `${PROFILE.id}:qwen3-embedding:0.6b`,
      profileId: PROFILE.id,
      providerName: PROFILE.name,
      model: "qwen3-embedding:0.6b",
    },
  ],
  model: null,
  modelStatus: { usable: true, reason: null },
  embeddingModel: null,
  embeddingModelStatus: { usable: false, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  reasoningEffort: null,
  configPath: null,
  profiles: [PROFILE],
};

function stub(): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
      if (url.endsWith("/settings/model")) return json(200, SETTINGS);
      if (url.endsWith("/search/index")) return json(200, indexStatus());
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

describe("设置框从哪儿打开", () => {
  it("从主页打开：框叫「设置」；向量检索那一节不在，换成那一句；服务商档案照常；这本书的索引状态、索引进度一次都不读", async () => {
    const calls = stub();
    render(<SettingsModal scope="home" onClose={() => {}} />);

    expect(screen.getByRole("dialog", { name: GENERAL_SETTINGS_TITLE })).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "服务商档案" })).toBeInTheDocument();
    expect(screen.getByText(BOOK_BOUND_ON_HOME)).toBeInTheDocument();
    expect(screen.queryByLabelText("嵌入模型")).toBeNull();
    expect(calls.some((call) => call.endsWith("/search/index"))).toBe(false);
    // 索引层那一节：索引模型跟人走、照样能选，进度和翻看跟书走——主页上只说一句什么时候能看，进度一次都不问（10-26）。
    expect(screen.getByText(INDEX_BOOK_BOUND_ON_HOME)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "翻看索引层" })).toBeNull();
    expect(calls.some((call) => call.includes("/organizer/"))).toBe(false);
  });

  it("在书里面打开（缺省）：框叫「项目设置」，向量检索那一节在，那一句不在", async () => {
    stub();
    render(<SettingsModal onClose={() => {}} />);

    expect(screen.getByRole("dialog", { name: SETTINGS_TITLE })).toBeInTheDocument();
    expect(await screen.findByLabelText("嵌入模型")).toBeInTheDocument();
    expect(screen.queryByText(BOOK_BOUND_ON_HOME)).toBeNull();
    expect(await screen.findByRole("button", { name: "翻看索引层" })).toBeInTheDocument();
    expect(screen.queryByText(INDEX_BOOK_BOUND_ON_HOME)).toBeNull();
  });
});
