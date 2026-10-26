import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { WRITER_MODEL_NONE, WRITER_PURPOSE } from "./panel";
import { WriterSection } from "./WriterSection";

/*
  设置「模型」那一页的「正文模型」那一节（作者 10-26，调研 `docs/调研-正文模型与交接-20261026.md` 第 2 步，单子 order-fe-writer-model）：选、清、
  思考深度、状态那句话。回包形状照 be 单子「接口形状」那一节（`GET /settings/model` 的 `writerModel` / `writerReasoningEffort` / `writerModelStatus`，
  `PUT /settings/writer`）和同日「10-26 改」：没选时 `writerModel: null`、`writerModelStatus: {usable: true, reason: null}`。
*/

type Call = { method: string; url: string; body: unknown };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PROFILE = {
  id: "p1",
  name: "写字那一家",
  baseUrl: "https://prose.example.com/v1",
  apiKey: { configured: true, hint: "…abcd" },
  enabledModels: ["chat-big", "prose-pro"],
  availableModels: ["chat-big", "prose-pro"],
  keyless: false,
  enabled: true,
  protocol: "openai",
};

const SETTINGS = {
  models: [
    { qualified: "p1:chat-big", profileId: "p1", providerName: PROFILE.name, model: "chat-big" },
    { qualified: "p1:prose-pro", profileId: "p1", providerName: PROFILE.name, model: "prose-pro" },
  ],
  model: "p1:chat-big",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null as string | null,
  writerReasoningEffort: null as string | null,
  writerModelStatus: { usable: true, reason: null as string | null },
  reasoningEffort: "medium",
  configPath: null,
  profiles: [PROFILE],
};

type Settings = typeof SETTINGS;

const CHOSEN: Partial<Settings> = { writerModel: "p1:prose-pro", writerModelStatus: { usable: true, reason: null } };

/** 一串答复按次序发出去，发完了就一直重复最后那一份。 */
function sequence<T>(list: readonly T[]): () => T {
  let at = 0;
  return () => list[Math.min(at++, list.length - 1)];
}

function stubBackend(options: { settings?: readonly Partial<Settings>[]; writerPut?: () => Response } = {}): Call[] {
  const calls: Call[] = [];
  const nextSettings = sequence(options.settings ?? [{}]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      if (url.endsWith("/settings/model")) return json(200, { ...SETTINGS, ...nextSettings() });
      if (url.endsWith("/settings/writer") && method === "PUT") return (options.writerPut ?? (() => json(200, { saved: true })))();
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

const writes = (calls: Call[]) => calls.filter((call) => call.method !== "GET");
const modelSelect = () => screen.getByLabelText("正文模型") as HTMLSelectElement;
const section = () => document.querySelector<HTMLElement>("[data-writer-model-section]") as HTMLElement;

async function renderSection(options: Parameters<typeof stubBackend>[0] = {}) {
  const calls = stubBackend(options);
  const view = render(<WriterSection />);
  await screen.findByLabelText("正文模型");
  return { calls, view };
}

describe("没选 / 选了：两种样子", () => {
  it("没选：说明那一句在（不选就用对话模型写、照样先写笔记、花谁的额度）；下拉停在「不选（用对话模型写）」，不拿对话模型预选；没有思考深度、没有警告；一笔都不写", async () => {
    const { calls } = await renderSection();

    expect(within(section()).getByText(WRITER_PURPOSE)).toBeInTheDocument();
    expect(WRITER_PURPOSE).toContain("不选就用这一轮的对话模型写");
    expect(WRITER_PURPOSE).toContain("额度");
    expect(modelSelect()).toHaveValue("");
    expect(modelSelect().options[0].textContent).toBe(WRITER_MODEL_NONE);
    // 对话模型选着（`p1:chat-big`），下拉也不停在它上面：不选是一种正常的选法，不替作者填。
    expect(modelSelect().value).not.toBe(SETTINGS.model);
    expect(screen.queryByRole("button", { name: /正文模型的思考深度/ })).toBeNull();
    expect(section().querySelector("[data-writer-model-line]")).toBeNull();
    expect(writes(calls)).toEqual([]);
  });

  it("选了：下拉停在那一个；思考深度在（`null` 读成「不指定」）；写明请求发往哪里", async () => {
    await renderSection({ settings: [CHOSEN] });

    expect(modelSelect()).toHaveValue("p1:prose-pro");
    expect(screen.getByRole("button", { name: "正文模型的思考深度：不指定" })).toBeInTheDocument();
    expect(screen.getByText("正文请求发往：https://prose.example.com/v1")).toBeInTheDocument();
    expect(section().querySelector("[data-writer-model-line]")).toBeNull();
  });

  it("选了却用不了（档案停用）：后端那一句原样（`writerModelStatus.reason`），一个字不改", async () => {
    const reason = "正文模型“prose-pro”所在的档案“写字那一家”已停用";
    await renderSection({ settings: [{ writerModel: "p1:prose-pro", writerModelStatus: { usable: false, reason } }] });

    expect(section().querySelector("[data-writer-model-line]")?.textContent).toBe(reason);
    expect(within(section()).getAllByText(reason)).toHaveLength(1);
  });

  it("落库的那个不在表里（档案删了）：照实列出来，标签是后端那一句，不替作者换一个", async () => {
    const reason = "正文模型所在的档案已删除";
    const { calls } = await renderSection({ settings: [{ writerModel: "gone:prose", writerModelStatus: { usable: false, reason } }] });

    expect(modelSelect()).toHaveValue("gone:prose");
    expect([...modelSelect().options].map((one) => one.textContent)).toContain(reason);
    expect(writes(calls)).toEqual([]);
  });
});

describe("选、清、思考深度：照索引模型那一套", () => {
  it("选一个：`PUT /settings/writer` 发限定名和思考深度（没动过是 `null`），存完重读设置", async () => {
    const { calls } = await renderSection({ settings: [{}, CHOSEN] });
    const before = calls.length;

    fireEvent.change(modelSelect(), { target: { value: "p1:prose-pro" } });

    await waitFor(() => expect(screen.getByRole("button", { name: "正文模型的思考深度：不指定" })).toBeInTheDocument());
    await waitFor(() => expect(calls.length).toBe(before + 2));
    expect(calls.slice(before).map((call) => [call.method, call.url, call.body])).toEqual([
      ["PUT", "/api/settings/writer", { model: "p1:prose-pro", reasoningEffort: null }],
      ["GET", "/api/settings/model", undefined],
    ]);
  });

  it("清掉（选「不选（用对话模型写）」）：发 `model: null`，思考深度那一行跟着没了", async () => {
    const { calls } = await renderSection({ settings: [CHOSEN, {}] });

    fireEvent.change(modelSelect(), { target: { value: "" } });

    await waitFor(() => expect(screen.queryByRole("button", { name: /正文模型的思考深度/ })).toBeNull());
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    expect(writes(calls).map((call) => [call.url, call.body])).toEqual([["/api/settings/writer", { model: null, reasoningEffort: null }]]);
    expect(modelSelect()).toHaveValue("");
  });

  it("思考深度：多一档「不指定」在最左；拨到 high 发 `high`，拨回「不指定」发 `null`，模型那一格照带", async () => {
    const { calls } = await renderSection({ settings: [CHOSEN, { ...CHOSEN, writerReasoningEffort: "high" }, CHOSEN] });

    fireEvent.click(screen.getByRole("button", { name: "正文模型的思考深度：不指定" }));
    const slider = screen.getByRole("slider", { name: "正文模型的思考深度" });
    expect(slider).toHaveAttribute("max", "5");
    expect(slider).toHaveValue("0");
    fireEvent.change(slider, { target: { value: "3" } });
    expect(screen.getByRole("button", { name: "正文模型的思考深度：high" })).toBeInTheDocument();
    await waitFor(() => expect(writes(calls)).toHaveLength(1));

    fireEvent.change(screen.getByRole("slider", { name: "正文模型的思考深度" }), { target: { value: "0" } });
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect(writes(calls).map((call) => call.body)).toEqual([
      { model: "p1:prose-pro", reasoningEffort: "high" },
      { model: "p1:prose-pro", reasoningEffort: null },
    ]);
  });

  it("存着的深度是 xhigh：滑动条停在它上面", async () => {
    await renderSection({ settings: [{ ...CHOSEN, writerReasoningEffort: "xhigh" }] });

    expect(screen.getByRole("button", { name: "正文模型的思考深度：xhigh" })).toBeInTheDocument();
  });

  it("没存进去：下拉退回去，那一句留着", async () => {
    await renderSection({ writerPut: () => json(500, { error: "boom", detail: "写不进去" }) });

    fireEvent.change(modelSelect(), { target: { value: "p1:prose-pro" } });

    expect(await screen.findByText("没能换正文模型：写不进去")).toBeInTheDocument();
    expect(modelSelect()).toHaveValue("");
  });
});
