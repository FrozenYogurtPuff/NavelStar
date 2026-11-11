import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProviderProfile, QualifiedModel } from "../api/settings";
import { ContextWindowSection, CONTEXT_WINDOW_RANGE_NOTE, CONTEXT_WINDOW_SOURCE_LABELS, formatTokens, tokensFromInput } from "./ContextWindowSection";

/**
 * 设置 → 模型 → 一档里每个模型的「上下文窗口设置」（EXP-BATCH13 单 33 第一步；合同 `contracts/long-chat-1.json`；文案照返修单
 * order-fe-context-window-copy，作者 11-11：照常见软件的说法）。
 *
 * 只问这一小节：列哪几行、每行写什么数和来源、编辑 / 恢复默认发出去的是什么、失败说什么。整页那一条（保存得下、刷新还在）在 e2e
 * `model-context-window.spec.ts`。
 */

afterEach(() => {
  vi.restoreAllMocks();
});

const PROFILE: ProviderProfile = {
  id: "p1",
  name: "桩",
  baseUrl: "http://127.0.0.1:1/v1",
  apiKey: { configured: false, hint: null },
  enabledModels: ["deepseek-v4-flash", "my-local", "tuned"],
  availableModels: [],
  keyless: true,
  enabled: true,
  protocol: "openai",
  contextWindows: { tuned: 64000 },
};

const option = (model: string, contextWindow: number, source: QualifiedModel["contextWindowSource"]): QualifiedModel => ({
  qualified: `p1:${model}`,
  profileId: "p1",
  providerName: "桩",
  model,
  contextWindow,
  contextWindowSource: source,
});

const MODELS: QualifiedModel[] = [
  // 内置表 deepseek-v4 那一行（be LC1FIX 6d5a8a4 起 1M，`backend/context_length.py`）。
  option("deepseek-v4-flash", 1000000, "table"),
  option("my-local", 128000, "default"),
  option("tuned", 64000, "setting"),
  // 别的档里同名的那一个：不许串进这一档的行。
  { ...option("my-local", 32000, "learned"), qualified: "p2:my-local", profileId: "p2" },
];

type Sent = { method: string; url: string; body: unknown };

function stubBackend(answer: (sent: Sent) => Response | null = () => null): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const one = { method, url, body: init?.body === undefined ? null : JSON.parse(String(init.body)) };
      sent.push(one);
      const custom = answer(one);
      if (custom !== null) return custom;
      const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
      if (method === "PUT" && url.includes("/context-window")) return json({ saved: true });
      // 存完那一下重读设置：这里不关心读回来的是什么，回一份读不出来的就行（store 自己记成 failed）。
      if (url.endsWith("/settings/model")) return json({});
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return sent;
}

const row = (model: string) => document.querySelector<HTMLElement>(`[data-context-window="${model}"]`)!;

describe("上下文窗口设置", () => {
  it("每个存下来的启用模型一行：数按 k 写，来源按后端说的那一种；别的档里同名的那个不串进来", () => {
    stubBackend();
    render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
    expect([...document.querySelectorAll<HTMLElement>("[data-context-window]")].map((one) => one.dataset.contextWindow)).toEqual([
      "deepseek-v4-flash",
      "my-local",
      "tuned",
    ]);
    expect(row("deepseek-v4-flash")).toHaveTextContent("1M token");
    expect(row("deepseek-v4-flash")).toHaveTextContent("默认值");
    expect(row("my-local")).toHaveTextContent("128k token");
    expect(row("my-local")).toHaveTextContent("未识别的模型，默认 128k");
    expect(row("tuned")).toHaveTextContent("64k token");
    expect(row("tuned")).toHaveTextContent("自定义");
  });

  it("这一档停用着（`models[]` 里没有它）：自定义的那个照写，别的不猜数、写「档案启用后显示」", () => {
    stubBackend();
    render(<ContextWindowSection profile={{ ...PROFILE, enabled: false }} models={[]} />);
    expect(row("tuned")).toHaveTextContent("64k token");
    expect(row("tuned")).toHaveTextContent("自定义");
    expect(row("my-local").querySelector("[data-context-window-value]")).toHaveTextContent("—");
    expect(row("my-local")).toHaveTextContent("档案启用后显示");
  });

  it("来源四种照常见软件的说法（返修单原样），标题「上下文窗口设置」；页面上没有旧说法", () => {
    expect(CONTEXT_WINDOW_SOURCE_LABELS).toEqual({
      setting: "自定义",
      table: "默认值",
      default: "未识别的模型，默认 128k",
      learned: "请求超长，已自动调低",
    });
    stubBackend();
    render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
    const section = document.querySelector<HTMLElement>("[data-context-windows]")!;
    expect(section).toHaveTextContent("上下文窗口设置");
    expect(section.textContent ?? "").not.toMatch(/能接多长|用回默认|按内置的表|不认得|撞过|你填的/);
    for (const name of ["改", "存", "用回默认"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^编辑「.+」的上下文窗口$/ })).toHaveLength(3);
  });

  it("一个启用模型都没存下：整节不画", () => {
    stubBackend();
    const { container } = render(<ContextWindowSection profile={{ ...PROFILE, enabledModels: [] }} models={MODELS} />);
    expect(container.querySelector("[data-context-windows]")).toBeNull();
  });

  it("编辑：框里是现在那个数（k token）；填 200 保存发 200000，读回来之后收起", async () => {
    const sent = stubBackend();
    render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑「my-local」的上下文窗口" }));
    const input = screen.getByRole("textbox", { name: "「my-local」的上下文窗口（k token）" });
    expect(input).toHaveValue("128");
    // 默认值 / 未识别那两种没有「恢复默认」：本来就是默认。
    expect(within(row("my-local")).queryByRole("button", { name: "恢复默认" })).toBeNull();
    fireEvent.change(input, { target: { value: "200" } });
    fireEvent.click(within(row("my-local")).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "「my-local」的上下文窗口（k token）" })).toBeNull());
    const put = sent.filter((one) => one.method === "PUT");
    expect(put).toHaveLength(1);
    expect(put[0].url).toContain("/settings/provider/profiles/p1/context-window");
    expect(put[0].body).toEqual({ model: "my-local", tokens: 200000 });
    // 保存完重读了一次设置（屏幕上的数和来源跟后端走）。
    expect(sent.some((one) => one.method === "GET" && one.url.endsWith("/settings/model"))).toBe(true);
  });

  it("自定义的：有「恢复默认」，发 `tokens: null`", async () => {
    const sent = stubBackend();
    render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑「tuned」的上下文窗口" }));
    fireEvent.click(within(row("tuned")).getByRole("button", { name: "恢复默认" }));
    await waitFor(() => expect(sent.filter((one) => one.method === "PUT")).toHaveLength(1));
    expect(sent.find((one) => one.method === "PUT")?.body).toEqual({ model: "tuned", tokens: null });
  });

  it("出了范围 / 不是数：不发，说那一句；回车也是保存", () => {
    const sent = stubBackend();
    render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑「my-local」的上下文窗口" }));
    const input = screen.getByRole("textbox", { name: "「my-local」的上下文窗口（k token）" });
    for (const typed of ["0.5", "10001", "abc", "", "-3"]) {
      fireEvent.change(input, { target: { value: typed } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(within(row("my-local")).getByRole("status")).toHaveTextContent(CONTEXT_WINDOW_RANGE_NOTE);
    }
    expect(sent.filter((one) => one.method === "PUT")).toHaveLength(0);
  });

  it("保存失败：「保存失败：{原因}」留着、框也留着（不收起，不像已经保存了）", async () => {
    stubBackend((one) =>
      one.method === "PUT" ? new Response(JSON.stringify({ detail: "这个档案里没有这个模型" }), { status: 400, headers: { "Content-Type": "application/json" } }) : null,
    );
    render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑「my-local」的上下文窗口" }));
    fireEvent.change(screen.getByRole("textbox", { name: "「my-local」的上下文窗口（k token）" }), { target: { value: "200" } });
    fireEvent.click(within(row("my-local")).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(within(row("my-local")).getByRole("status")).toHaveTextContent("保存失败：这个档案里没有这个模型"));
    expect(screen.getByRole("textbox", { name: "「my-local」的上下文窗口（k token）" })).toBeEnabled();
  });

  it("Esc 只收起这一格（不往外冒：设置框按 Esc 是整个关掉）", () => {
    stubBackend();
    const outside = vi.fn();
    document.addEventListener("keydown", outside);
    try {
      render(<ContextWindowSection profile={PROFILE} models={MODELS} />);
      fireEvent.click(screen.getByRole("button", { name: "编辑「my-local」的上下文窗口" }));
      fireEvent.keyDown(screen.getByRole("textbox", { name: "「my-local」的上下文窗口（k token）" }), { key: "Escape" });
      expect(screen.queryByRole("textbox", { name: "「my-local」的上下文窗口（k token）" })).toBeNull();
      expect(outside).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", outside);
    }
  });

  it("数怎么写、框里的数怎么换回 token", () => {
    expect(formatTokens(128000)).toBe("128k");
    expect(formatTokens(98304)).toBe("98.3k");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(1_048_576)).toBe("1.05M");
    expect(tokensFromInput("200")).toBe(200000);
    expect(tokensFromInput(" 1.5 ")).toBe(1500);
    expect(tokensFromInput("1")).toBe(1000);
    expect(tokensFromInput("10000")).toBe(10_000_000);
    expect(tokensFromInput("0.9")).toBeNull();
    expect(tokensFromInput("10000.1")).toBeNull();
    expect(tokensFromInput("1e3")).toBeNull();
  });
});
