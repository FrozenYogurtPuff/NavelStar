import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { organizerStatus } from "./organizerStatus.fixture";
import { GENERAL_SETTINGS_TITLE, INDEX_BOOK_BOUND_ON_HOME } from "./panel";
import { SettingsModal } from "./SettingsModal";
import { renderSettingsPage } from "./settingsPageKit";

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
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: null,
  configPath: null,
  profiles: [PROFILE],
};

function stub(book = false): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${(init?.method ?? "GET").toUpperCase()} ${url}`);
      if (url.endsWith("/settings/model")) return json(200, SETTINGS);
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      // 书里的设置页挂在会话里，会话自己读的那几样（协作、历史……）不归这一份管：回 404。书架上那个框没有会话，照旧一条都不会走到这里。
      if (book) return json(404, { detail: "没有" });
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

describe("设置从哪儿打开（书架上的框 / 书里的设置页）", () => {
  // ~~向量检索那一节（主页上换成 `BOOK_BOUND_ON_HOME` 那一句）~~：第 2f 步删了（作者 10-26 定删掉嵌入模型），两种打开法都没有那一节。
  it("从主页打开：框叫「设置」；没有嵌入模型那一节；服务商档案照常；这本书的索引进度一次都不读", async () => {
    const calls = stub();
    render(<SettingsModal onClose={() => {}} />);

    expect(screen.getByRole("dialog", { name: GENERAL_SETTINGS_TITLE })).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "服务商档案" })).toBeInTheDocument();
    expect(screen.queryByLabelText("嵌入模型")).toBeNull();
    expect(screen.queryByText("向量检索")).toBeNull();
    expect(calls.some((call) => call.includes("/search/"))).toBe(false);
    // 索引层那一节：索引模型跟人走、照样能选，进度和翻看跟书走——主页上只说一句什么时候能看，进度一次都不问（10-26）。
    expect(screen.getByText(INDEX_BOOK_BOUND_ON_HOME)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "翻看索引层" })).toBeNull();
    expect(calls.some((call) => call.includes("/organizer/"))).toBe(false);
  });

  /* ~~在书里面打开（缺省）：框叫「项目设置」~~——作者 11-15 起书里是设置页（不弹框），那个框和「项目设置」那个名字删了（CONTROL 11-15）。 */
  it("在书里面打开：是设置页、不弹框；有「翻看索引层」，也没有嵌入模型那一节，书架那一句不在", async () => {
    const calls = stub(true);
    renderSettingsPage({ category: "model" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[data-settings-page]")).not.toBeNull();
    expect(await screen.findByRole("button", { name: "翻看索引层" })).toBeInTheDocument();
    expect(screen.queryByLabelText("嵌入模型")).toBeNull();
    expect(screen.queryByText("向量检索")).toBeNull();
    expect(calls.some((call) => call.includes("/search/"))).toBe(false);
    expect(screen.queryByText(INDEX_BOOK_BOUND_ON_HOME)).toBeNull();
  });
});
