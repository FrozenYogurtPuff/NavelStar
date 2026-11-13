import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { organizerStatus } from "./organizerStatus.fixture";
import { SettingsModal } from "./SettingsModal";
import { resetModelSettingsStore } from "./store";

/**
 * 设置框落到某一节（单子 order-compaction-fix fe 第 2 条）：对话底下「窗口太小」那一句的「前往设置」→ 设置框开在「模型」那一类、点开这本书对话用的那一档、
 * 滚到那一档的「上下文窗口设置」。那一节只在作者点开一档以后才画（作者 10-04），所以落到哪一档要带上；作者自己点过左边任何一类就不再带。
 * 真浏览器那一条（对话底下那一句点进来、那一节在框里看得见）在 e2e `compact-fix.spec.ts`。
 */

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function profile(id: string, name: string, model: string) {
  return {
    id,
    name,
    baseUrl: `http://127.0.0.1:1/${id}/v1`,
    apiKey: { configured: false, hint: null },
    enabledModels: [model],
    availableModels: [model],
    keyless: true,
    enabled: true,
    protocol: "openai",
    contextWindows: {},
  };
}

const PROFILES = [profile("pa", "桩 A", "model-a"), profile("pb", "桩 B", "model-b")];

beforeEach(() => {
  resetModelSettingsStore();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/settings/model")) {
        return json({
          models: PROFILES.map((one) => ({
            qualified: `${one.id}:${one.enabledModels[0]}`,
            profileId: one.id,
            providerName: one.name,
            model: one.enabledModels[0],
            contextWindow: 32000,
            contextWindowSource: "learned",
          })),
          model: "pb:model-b",
          modelStatus: { usable: true, reason: null },
          organizerModel: null,
          organizerReasoningEffort: null,
          organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
          writerModel: null,
          writerReasoningEffort: null,
          writerModelStatus: { usable: true, reason: null },
          reasoningEffort: "medium",
          configPath: "/tmp/settings.json",
          profiles: PROFILES,
        });
      }
      if (url.endsWith("/organizer/status")) return json(organizerStatus());
      return new Response(JSON.stringify({ detail: "没有" }), { status: 404, headers: { "Content-Type": "application/json" } });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetModelSettingsStore();
});

describe("设置框落到「上下文窗口设置」（landing）", () => {
  it("带 profileId：开在「模型」、点开那一档、那一档的「上下文窗口设置」画出来并记成落到了；别的档不点开", async () => {
    render(<SettingsModal initialCategory="model" landing={{ section: "context-windows", profileId: "pb" }} onClose={vi.fn()} />);
    const section = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-context-windows][data-settings-landed]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(section).toHaveTextContent("上下文窗口设置");
    expect(within(section).getByText("model-b")).toBeInTheDocument();
    expect(section.querySelector('[data-context-window="model-a"]')).toBeNull();
  });

  it("没带 landing：照旧谁都不选（作者 10-04：点了哪一档才显示那一档）", async () => {
    render(<SettingsModal initialCategory="model" onClose={vi.fn()} />);
    await screen.findByText("桩 B");
    expect(document.querySelector("[data-context-windows]")).toBeNull();
  });

  it("profileId 找不到（null）：只落到「模型」那一类，不替作者挑一档", async () => {
    render(<SettingsModal initialCategory="model" landing={{ section: "context-windows", profileId: null }} onClose={vi.fn()} />);
    await screen.findByText("桩 B");
    expect(document.querySelector("[data-context-windows]")).toBeNull();
  });

  it("作者自己点过左边一类再回到「模型」：不再替他点开那一档", async () => {
    render(<SettingsModal initialCategory="model" landing={{ section: "context-windows", profileId: "pb" }} onClose={vi.fn()} />);
    await waitFor(() => expect(document.querySelector("[data-context-windows]")).not.toBeNull());
    const nav = screen.getByRole("navigation", { name: "设置分类" });
    fireEvent.click(within(nav).getByRole("button", { name: "技能" }));
    fireEvent.click(within(nav).getByRole("button", { name: "模型" }));
    await screen.findByText("桩 B");
    expect(document.querySelector("[data-context-windows]")).toBeNull();
  });
});
