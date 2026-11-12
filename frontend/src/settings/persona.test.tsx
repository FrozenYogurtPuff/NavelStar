import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PersonaPanel } from "./PersonaPanel";
import type { SettingsSnapshot } from "./store";
import {
  DESCRIPTION_PLACEHOLDER,
  PERSONA_MODEL_LABEL,
  PERSONA_MODEL_NONE,
  PERSONA_NO_MODELS,
  PERSONA_SHOW_ORIGINAL_LABEL,
  LIMITS,
  PERSONA_EMPTY,
  PERSONA_ENABLE_LABEL,
  PERSONA_NONE_SELECTED,
  PERSONA_OFF_NOTE,
  charCount,
  counterOf,
  formProblems,
  personaSummary,
  type PersonaForm,
} from "./persona";

/**
 * 设置里「智能体人设」那一类（~~AI 人设~~，作者 11-12 改名；单子 `orders/order-fe-persona.md`；作者 11-12 改成名称 + 人设描述）。假服务照合同 `contracts/persona.json` 的路由和规矩：
 * 回包整份、同一时间只用一个、删掉正在用的那一个 activeId 变 null、关开关不删人设、重名 422 `invalid_persona`。
 */

type Persona = { id: string; name: string; description: string; updatedAt: string };
type State = {
  enabled: boolean;
  activeId: string | null;
  personas: Persona[];
  rewriteModel?: string | null;
  rewriteModelStatus?: { usable: boolean; reason: string | null };
  showOriginalWhileRewriting?: boolean;
};

/**
 * 「改写用的模型」那一节读模型设置里摊平的那张表（`useModelSettings`，同正文模型那一节）：这里只给它两档两个模型，别的格子不读。
 * 读那张表的 GET 不进下面这个假服务（那一份有自己的形状和测试，`writerSection.test.tsx`）。
 */
const MODEL_SNAPSHOT = {
  state: "ready",
  settings: {
    models: [
      { qualified: "p1:deepseek-chat", profileId: "p1", providerName: "主力", model: "deepseek-chat" },
      { qualified: "p2:qwen-turbo", profileId: "p2", providerName: "便宜", model: "qwen-turbo" },
    ],
    profiles: [
      { id: "p1", baseUrl: "https://api.deepseek.com" },
      { id: "p2", baseUrl: "https://dashscope.example" },
    ],
  },
} as unknown as SettingsSnapshot;
/** 这一条用哪一份模型设置（缺省 `MODEL_SNAPSHOT`；「没有可用的模型」那一条换成空表）。 */
const modelHolder = vi.hoisted(() => ({ current: null as SettingsSnapshot | null }));
vi.mock("./store", async (original) => ({ ...(await original<typeof import("./store")>()), useModelSettings: () => modelHolder.current ?? MODEL_SNAPSHOT }));

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function personaServer(initial: State) {
  const state: State = structuredClone(initial);
  const calls: { method: string; url: string; body: unknown }[] = [];
  let next = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined ? null : JSON.parse(String(init.body));
      calls.push({ method, url, body });
      const one = /\/settings\/personas\/([^/?]+)$/.exec(url)?.[1];
      if (url.endsWith("/settings/personas/enabled") && method === "PUT") {
        state.enabled = body.enabled;
        return json(200, state);
      }
      if (url.endsWith("/settings/personas/active") && method === "PUT") {
        state.activeId = body.activeId;
        return json(200, state);
      }
      if (url.endsWith("/settings/personas/show-original") && method === "PUT") {
        state.showOriginalWhileRewriting = body.showOriginalWhileRewriting;
        return json(200, state);
      }
      if (url.endsWith("/settings/personas/model") && method === "PUT") {
        state.rewriteModel = body.model;
        state.rewriteModelStatus = { usable: true, reason: null };
        return json(200, state);
      }
      if (url.endsWith("/settings/personas")) {
        if (method === "GET") return json(200, state);
        if (method === "POST") {
          if (state.personas.some((p) => p.name === body.name)) return json(422, { error: "invalid_persona", detail: "已有同名的人设。" });
          const id = `p${next++}`;
          state.personas.push({ id, updatedAt: "2026-11-12T10:00:00Z", ...body });
          return json(200, { ...state, id });
        }
      }
      if (one !== undefined && one !== "enabled" && one !== "active" && one !== "model" && one !== "show-original") {
        const id = decodeURIComponent(one);
        if (method === "PUT") {
          const at = state.personas.findIndex((p) => p.id === id);
          if (state.personas.some((p) => p.id !== id && p.name === body.name)) return json(422, { error: "invalid_persona", detail: "已有同名的人设。" });
          state.personas[at] = { ...state.personas[at], ...body };
          return json(200, state);
        }
        if (method === "DELETE") {
          state.personas = state.personas.filter((p) => p.id !== id);
          if (state.activeId === id) state.activeId = null;
          return json(200, state);
        }
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return { state, calls };
}

const SHEN_DESCRIPTION = "冷静、话少，回答简短，偶尔反问。\n口头禅：且看、罢了。";
const SHEN: Persona = { id: "p-shen", name: "沈砚", description: SHEN_DESCRIPTION, updatedAt: "2026-11-12T09:00:00Z" };
const QING: Persona = { id: "p-qing", name: "青绫", description: "活泼，说话带笑。", updatedAt: "2026-11-12T09:00:00Z" };

const row = (id: string) => document.querySelector<HTMLElement>(`[data-persona-row="${id}"]`);
const enabled = () => screen.getByRole("checkbox", { name: PERSONA_ENABLE_LABEL });

describe("人设的话和判断（persona.ts）", () => {
  it("字数按字符算（同后端 Python len）", () => {
    expect(charCount("沈砚👀")).toBe(3);
  });

  it("两格都必填：名称 1–20、人设描述不设上限（作者 11-12，~~1–2000~~）；重名先在前端说；首尾空白不算", () => {
    const form = (patch: Partial<PersonaForm>): PersonaForm => ({ name: "沈砚", description: "冷静。", ...patch });
    expect(Object.values(formProblems(form({}))).every((one) => one === null)).toBe(true);
    expect(formProblems(form({ name: "" })).name).toBe("请输入人设名称。");
    expect(formProblems(form({ name: "   " })).name).toBe("请输入人设名称。");
    expect(formProblems(form({ name: "字".repeat(LIMITS.name + 1) })).name).toBe("人设名称不能超过 20 个字。");
    expect(formProblems(form({ name: "字".repeat(LIMITS.name) })).name).toBeNull();
    expect(formProblems(form({ description: "" })).description).toBe("请输入人设描述。");
    expect(formProblems(form({ description: " \n " })).description).toBe("请输入人设描述。");
    // 不设上限：2001 字、5 万字、10 万字都不拦（~~「人设描述不能超过 2000 个字。」~~）。
    expect(formProblems(form({ description: "字".repeat(2001) })).description).toBeNull();
    expect(formProblems(form({ description: "字".repeat(50_000) })).description).toBeNull();
    expect(formProblems(form({ description: ` ${"字".repeat(100_000)}\n` })).description).toBeNull();
    expect(Object.keys(LIMITS)).toEqual(["name"]);
    expect(formProblems(form({}), ["沈砚"]).name).toBe("已有同名的人设。");
  });

  it("计数那一行、列表里那一句摘要（描述开头一截，换行当空格）", () => {
    expect(counterOf("name", { name: "沈砚", description: "" })).toBe("2/20");
    // 人设描述只显示字数（~~「n/2000」~~）。
    expect(counterOf("description", { name: "", description: SHEN_DESCRIPTION })).toBe(`${charCount(SHEN_DESCRIPTION)} 字`);
    expect(counterOf("description", { name: "", description: "字".repeat(50_000) })).toBe("50000 字");
    expect(personaSummary(SHEN)).toBe("冷静、话少，回答简短，偶尔反问。 口头禅：且看、罢了。");
    expect(personaSummary({ description: "字".repeat(41) })).toBe(`${"字".repeat(40)}…`);
    expect(personaSummary({ description: " \n" })).toBe("未填写人设描述");
  });
});

describe("设置里「智能体人设」那一类", () => {
  it("关着：列表照常画、能编辑，说一句「关闭时 AI 按默认方式回复」；顶上不说「未选择人设」", async () => {
    personaServer({ enabled: false, activeId: null, personas: [SHEN] });
    render(<PersonaPanel />);
    await waitFor(() => expect(enabled()).not.toBeChecked());
    expect(screen.getByText(PERSONA_OFF_NOTE)).toBeInTheDocument();
    expect(screen.queryByText(PERSONA_NONE_SELECTED)).toBeNull();
    expect(row("p-shen")).toHaveTextContent("沈砚");
    expect(within(row("p-shen")!).getByRole("button", { name: "编辑" })).toBeEnabled();
  });

  it("没有人设：空状态一句 + 新建人设", async () => {
    personaServer({ enabled: true, activeId: null, personas: [] });
    render(<PersonaPanel />);
    expect(await screen.findByText(PERSONA_EMPTY)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /新建人设/ })).toBeInTheDocument();
  });

  it("开关、使用：照回包那一整份画（不另读一遍）；同一时间只用一个", async () => {
    const { state, calls } = personaServer({ enabled: false, activeId: null, personas: [SHEN, QING] });
    render(<PersonaPanel />);
    await waitFor(() => expect(enabled()).not.toBeChecked());
    fireEvent.click(enabled());
    await waitFor(() => expect(enabled()).toBeChecked());
    expect(state.enabled).toBe(true);
    // 开着没选：顶上那一句。
    expect(await screen.findByText(PERSONA_NONE_SELECTED)).toBeInTheDocument();
    fireEvent.click(within(row("p-shen")!).getByRole("button", { name: "使用" }));
    await waitFor(() => expect(row("p-shen")).toHaveTextContent("使用中"));
    expect(screen.queryByText(PERSONA_NONE_SELECTED)).toBeNull();
    fireEvent.click(within(row("p-qing")!).getByRole("button", { name: "使用" }));
    await waitFor(() => expect(row("p-qing")).toHaveTextContent("使用中"));
    expect(row("p-shen")).not.toHaveTextContent("使用中");
    expect(state.activeId).toBe("p-qing");
    // 写的回包是整份：打开时读一次，之后不再另读。路由照合同。
    expect(calls.filter((call) => call.method === "GET").length).toBe(1);
    expect(calls.filter((call) => call.method === "PUT").map((call) => call.url.replace(/^.*\/api/, ""))).toEqual([
      "/settings/personas/enabled",
      "/settings/personas/active",
      "/settings/personas/active",
    ]);
  });

  it("开关点下去回包还没到：先画成勾上的样子（不弹回去）；回包是失败 → 弹回原样、说一句", async () => {
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const method = (init?.method ?? "GET").toUpperCase();
        if (method === "GET") return json(200, { enabled: false, activeId: null, personas: [SHEN] });
        expect(String(input)).toMatch(/\/settings\/personas\/enabled$/);
        return new Promise<Response>((resolve) => {
          answer = resolve;
        });
      }),
    );
    render(<PersonaPanel />);
    await waitFor(() => expect(enabled()).not.toBeChecked());
    fireEvent.click(enabled());
    expect(enabled()).toBeChecked();
    expect(enabled()).toBeDisabled();
    answer(json(500, { error: "settings_write_failed", detail: "写设置失败。" }));
    await waitFor(() => expect(enabled()).not.toBeChecked());
    expect(enabled()).toBeEnabled();
    expect(screen.getByText(/^保存失败：/)).toBeInTheDocument();
  });

  it("新建：字数计数、超长时保存灰掉；后端 422（重名）那一句摆在表单里，字不清", async () => {
    const { state } = personaServer({ enabled: true, activeId: null, personas: [SHEN] });
    render(<PersonaPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /新建人设/ }));
    const form = screen.getByRole("form", { name: "新建人设" });
    const save = within(form).getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("名称"), { target: { value: "字".repeat(21) } });
    expect(form.querySelector('[data-persona-counter="name"]')).toHaveTextContent("21/20");
    expect(within(form).getByText("人设名称不能超过 20 个字。")).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("名称"), { target: { value: "沈砚" } });
    // 前端认得出重名：先说一句、保存灰着。
    expect(within(form).getByText("已有同名的人设。")).toBeInTheDocument();
    fireEvent.change(within(form).getByLabelText("名称"), { target: { value: "程录事" } });
    fireEvent.change(within(form).getByLabelText("人设描述"), { target: { value: "谨慎。\n口头禅：且慢、此事有蹊跷。" } });
    expect(form.querySelector('[data-persona-counter="description"]')).toHaveTextContent("17 字");
    // 后端那一份里这会儿已经有了同名的（前端那一份是旧的）：422 那一句摆在表单里。
    state.personas.push({ ...QING, id: "p-x", name: "程录事" });
    fireEvent.click(save);
    expect(await within(form).findByRole("alert")).toHaveTextContent("保存失败：已有同名的人设。");
    expect(within(form).getByLabelText("名称")).toHaveValue("程录事");
    expect(within(form).getByLabelText("人设描述")).toHaveValue("谨慎。\n口头禅：且慢、此事有蹊跷。");
  });

  it("表单只有名称 + 人设描述两格；描述是多行框、带占位的例子", async () => {
    personaServer({ enabled: true, activeId: null, personas: [] });
    render(<PersonaPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /新建人设/ }));
    const form = screen.getByRole("form", { name: "新建人设" });
    expect([...form.querySelectorAll("[data-persona-field]")].map((one) => one.getAttribute("data-persona-field"))).toEqual(["name", "description"]);
    const description = within(form).getByLabelText("人设描述");
    expect(description.tagName).toBe("TEXTAREA");
    expect(description).toHaveAttribute("placeholder", DESCRIPTION_PLACEHOLDER);
  });

  it("新建成了：回到列表、多了这一条（发出去的是去掉首尾空白的两格）；编辑：改名存下", async () => {
    const { state, calls } = personaServer({ enabled: true, activeId: null, personas: [SHEN] });
    render(<PersonaPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /新建人设/ }));
    const form = screen.getByRole("form", { name: "新建人设" });
    fireEvent.change(within(form).getByLabelText("名称"), { target: { value: " 程录事 " } });
    fireEvent.change(within(form).getByLabelText("人设描述"), { target: { value: "谨慎。\n\n口头禅：且慢。\n" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect(calls.find((call) => call.method === "POST")?.body).toEqual({ name: "程录事", description: "谨慎。\n\n口头禅：且慢。" });
    expect(state.personas.find((p) => p.name === "程录事")).toMatchObject({ description: "谨慎。\n\n口头禅：且慢。" });
    fireEvent.click(within(row("p-shen")!).getByRole("button", { name: "编辑" }));
    const edit = screen.getByRole("form", { name: "编辑人设" });
    expect(within(edit).getByLabelText("人设描述")).toHaveValue(SHEN_DESCRIPTION);
    fireEvent.change(within(edit).getByLabelText("名称"), { target: { value: "沈砚之" } });
    fireEvent.click(within(edit).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(row("p-shen")).toHaveTextContent("沈砚之"));
    expect(state.personas.find((p) => p.id === "p-shen")).toMatchObject({ name: "沈砚之", description: SHEN_DESCRIPTION });
  });

  it("删正在用的那一个：先问一句；删了以后没选人设，顶上说「未选择人设」", async () => {
    const { state } = personaServer({ enabled: true, activeId: "p-shen", personas: [SHEN, QING] });
    render(<PersonaPanel />);
    await waitFor(() => expect(row("p-shen")).toHaveTextContent("使用中"));
    fireEvent.click(within(row("p-shen")!).getByRole("button", { name: "删除" }));
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("确定删除人设「沈砚」吗？删除后无法恢复。");
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(row("p-shen")).toBeNull());
    expect(state.activeId).toBeNull();
    expect(await screen.findByText(PERSONA_NONE_SELECTED)).toBeInTheDocument();
  });

  it("改写用的模型：缺省「不选（使用对话模型）」、不印警告；选一个 → PUT /settings/personas/model 带限定名，照回包画、旁边说请求发往哪", async () => {
    const { state, calls } = personaServer({ enabled: true, activeId: null, personas: [SHEN] });
    render(<PersonaPanel />);
    const select = await screen.findByRole("combobox", { name: PERSONA_MODEL_LABEL });
    expect(select).toHaveValue("");
    expect(within(select).getAllByRole("option").map((one) => one.textContent)).toEqual([PERSONA_MODEL_NONE, "主力 · deepseek-chat", "便宜 · qwen-turbo"]);
    expect(document.querySelector("[data-persona-model-line]")).toBeNull();
    fireEvent.change(select, { target: { value: "p2:qwen-turbo" } });
    await waitFor(() => expect(state.rewriteModel).toBe("p2:qwen-turbo"));
    expect(calls.filter((call) => call.method === "PUT").map((call) => [call.url.replace(/^.*\/api/, ""), call.body])).toEqual([["/settings/personas/model", { model: "p2:qwen-turbo" }]]);
    await waitFor(() => expect(select).toHaveValue("p2:qwen-turbo"));
    expect(screen.getByText("改写请求发往：https://dashscope.example")).toBeInTheDocument();
    // 选回「不选」：发 null。
    fireEvent.change(select, { target: { value: "" } });
    await waitFor(() => expect(state.rewriteModel).toBeNull());
  });

  it("选了却用不了（档案删了）：后端那一句原样摆，落库的那个不在表里也照实列出来、标签用那一句", async () => {
    // 合同 `settings.rewriteModel.statusNote` 那三句之一。
    const reason = "人设改写模型所在的档案已删除";
    personaServer({ enabled: true, activeId: null, personas: [SHEN], rewriteModel: "p9:gone", rewriteModelStatus: { usable: false, reason } });
    render(<PersonaPanel />);
    const select = await screen.findByRole("combobox", { name: PERSONA_MODEL_LABEL });
    expect(select).toHaveValue("p9:gone");
    expect(within(select).getByRole("option", { name: reason })).toBeInTheDocument();
    expect(document.querySelector("[data-persona-model-line]")).toHaveTextContent(reason);
  });

  it("没有可用的模型：这一页自己那一句（「模型」那一类里启用，~~共用那一句的「上方」~~在这一页指错了地方），没有下拉", async () => {
    modelHolder.current = { state: "ready", settings: { models: [], profiles: [] } } as unknown as SettingsSnapshot;
    try {
      personaServer({ enabled: true, activeId: null, personas: [SHEN] });
      render(<PersonaPanel />);
      expect(await screen.findByText(PERSONA_NO_MODELS)).toBeInTheDocument();
      expect(screen.queryByRole("combobox", { name: PERSONA_MODEL_LABEL })).toBeNull();
      expect(screen.queryByText(/上方/)).toBeNull();
    } finally {
      modelHolder.current = null;
    }
  });

  it("长描述（5 万字）：保存不灰、不说超长，计数只显示字数；发出去的是整段（作者 11-12「不设置人设上限」）", async () => {
    const { state } = personaServer({ enabled: true, activeId: null, personas: [] });
    render(<PersonaPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /新建人设/ }));
    const form = screen.getByRole("form", { name: "新建人设" });
    const long = `${"长".repeat(49_990)}结尾这一句不许丢。`;
    fireEvent.change(within(form).getByLabelText("名称"), { target: { value: "长篇" } });
    fireEvent.change(within(form).getByLabelText("人设描述"), { target: { value: long } });
    expect(form.querySelector('[data-persona-counter="description"]')).toHaveTextContent(`${charCount(long)} 字`);
    expect(form.querySelector('[data-persona-counter="description"]')?.textContent ?? "").not.toContain("/");
    expect(within(form).queryByText(/不能超过/)).toBeNull();
    const save = within(form).getByRole("button", { name: "保存" });
    expect(save).toBeEnabled();
    fireEvent.click(save);
    await waitFor(() => expect(state.personas.map((one) => one.name)).toEqual(["长篇"]));
    expect(state.personas[0].description).toBe(long);
  });

  it("「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：缺省勾上（后端没带这一格也当勾上）；点掉 → PUT /settings/personas/show-original，照回包画", async () => {
    const { state, calls } = personaServer({ enabled: true, activeId: null, personas: [SHEN] });
    render(<PersonaPanel />);
    const box = await screen.findByRole("checkbox", { name: PERSONA_SHOW_ORIGINAL_LABEL });
    expect(box).toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(state.showOriginalWhileRewriting).toBe(false));
    await waitFor(() => expect(box).not.toBeChecked());
    expect(calls.filter((call) => call.method === "PUT").map((call) => [call.url.replace(/^.*\/api/, ""), call.body])).toEqual([
      ["/settings/personas/show-original", { showOriginalWhileRewriting: false }],
    ]);
  });
});
