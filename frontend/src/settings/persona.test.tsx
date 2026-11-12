import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PersonaPanel } from "./PersonaPanel";
import {
  LIMITS,
  PERSONA_EMPTY,
  PERSONA_ENABLE_LABEL,
  PERSONA_NONE_SELECTED,
  PERSONA_OFF_NOTE,
  catchphrasesOf,
  charCount,
  counterOf,
  formProblems,
  personaSummary,
  type PersonaForm,
} from "./persona";

/**
 * 设置里「AI 人设」那一类（单子 `orders/order-fe-persona.md`）。假服务照合同 `contracts/persona.json` 的路由和规矩：回包整份、同一时间只用一个、
 * 删掉正在用的那一个 activeId 变 null、关开关不删人设、重名 422 `invalid_persona`。
 */

type Persona = { id: string; name: string; personality: string; tone: string; catchphrases: string[]; notes: string; updatedAt: string };
type State = { enabled: boolean; activeId: string | null; personas: Persona[] };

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
      if (url.endsWith("/settings/personas")) {
        if (method === "GET") return json(200, state);
        if (method === "POST") {
          if (state.personas.some((p) => p.name === body.name)) return json(422, { error: "invalid_persona", detail: "已有同名的人设。" });
          const id = `p${next++}`;
          state.personas.push({ id, updatedAt: "2026-11-12T10:00:00Z", ...body });
          return json(200, { ...state, id });
        }
      }
      if (one !== undefined && one !== "enabled" && one !== "active") {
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

const SHEN: Persona = {
  id: "p-shen",
  name: "沈砚",
  personality: "冷静、话少",
  tone: "简短，偶尔反问",
  catchphrases: ["且看", "罢了"],
  notes: "",
  updatedAt: "2026-11-12T09:00:00Z",
};
const QING: Persona = { id: "p-qing", name: "青绫", personality: "活泼", tone: "带笑", catchphrases: [], notes: "", updatedAt: "2026-11-12T09:00:00Z" };

const row = (id: string) => document.querySelector<HTMLElement>(`[data-persona-row="${id}"]`);
const enabled = () => screen.getByRole("checkbox", { name: PERSONA_ENABLE_LABEL });

describe("人设的话和判断（persona.ts）", () => {
  it("字数按字符算（同后端 Python len），口头禅每行一条、空行不算", () => {
    expect(charCount("沈砚👀")).toBe(3);
    expect(catchphrasesOf(" 且看 \n\n罢了\n")).toEqual(["且看", "罢了"]);
  });

  it("上限同后端：名称 1–20、性格 / 语气 ≤200、口头禅 ≤10 条 × ≤30、补充说明 ≤1000；重名先在前端说", () => {
    const form = (patch: Partial<PersonaForm>): PersonaForm => ({ name: "沈砚", personality: "", tone: "", catchphrases: "", notes: "", ...patch });
    expect(Object.values(formProblems(form({}))).every((one) => one === null)).toBe(true);
    expect(formProblems(form({ name: "" })).name).toBe("请输入人设名称。");
    expect(formProblems(form({ name: "字".repeat(LIMITS.name + 1) })).name).toBe("人设名称不能超过 20 个字。");
    expect(formProblems(form({ name: "字".repeat(LIMITS.name) })).name).toBeNull();
    expect(formProblems(form({ personality: "字".repeat(201) })).personality).toBe("性格不能超过 200 个字。");
    expect(formProblems(form({ tone: "字".repeat(201) })).tone).toBe("语气不能超过 200 个字。");
    expect(formProblems(form({ catchphrases: Array.from({ length: 11 }, (_, i) => `第${i}句`).join("\n") })).catchphrases).toBe("口头禅最多 10 条。");
    expect(formProblems(form({ catchphrases: "字".repeat(31) })).catchphrases).toBe("每条口头禅不能超过 30 个字。");
    expect(formProblems(form({ notes: "字".repeat(1001) })).notes).toBe("补充说明不能超过 1000 个字。");
    expect(formProblems(form({}), ["沈砚"]).name).toBe("已有同名的人设。");
  });

  it("计数那一行、列表里那一句摘要", () => {
    const form: PersonaForm = { name: "沈砚", personality: "冷静", tone: "", catchphrases: "且看\n罢了", notes: "" };
    expect(counterOf("name", form)).toBe("2/20");
    expect(counterOf("catchphrases", form)).toBe("2/10 条");
    expect(personaSummary(SHEN)).toBe("冷静、话少 · 简短，偶尔反问");
    expect(personaSummary({ personality: "", tone: "" })).toBe("未填写性格和语气");
  });
});

describe("设置里「AI 人设」那一类", () => {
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
    fireEvent.change(within(form).getByLabelText("口头禅"), { target: { value: "且慢\n此事有蹊跷" } });
    expect(form.querySelector('[data-persona-counter="catchphrases"]')).toHaveTextContent("2/10 条");
    // 后端那一份里这会儿已经有了同名的（前端那一份是旧的）：422 那一句摆在表单里。
    state.personas.push({ ...QING, id: "p-x", name: "程录事" });
    fireEvent.click(save);
    expect(await within(form).findByRole("alert")).toHaveTextContent("保存失败：已有同名的人设。");
    expect(within(form).getByLabelText("名称")).toHaveValue("程录事");
    expect(within(form).getByLabelText("口头禅")).toHaveValue("且慢\n此事有蹊跷");
  });

  it("新建成了：回到列表、多了这一条；编辑：改名存下", async () => {
    const { state } = personaServer({ enabled: true, activeId: null, personas: [SHEN] });
    render(<PersonaPanel />);
    fireEvent.click(await screen.findByRole("button", { name: /新建人设/ }));
    const form = screen.getByRole("form", { name: "新建人设" });
    fireEvent.change(within(form).getByLabelText("名称"), { target: { value: "程录事" } });
    fireEvent.change(within(form).getByLabelText("性格"), { target: { value: "谨慎" } });
    fireEvent.change(within(form).getByLabelText("口头禅"), { target: { value: "且慢\n\n此事有蹊跷" } });
    fireEvent.click(within(form).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
    expect(state.personas.find((p) => p.name === "程录事")).toMatchObject({ personality: "谨慎", catchphrases: ["且慢", "此事有蹊跷"] });
    fireEvent.click(within(row("p-shen")!).getByRole("button", { name: "编辑" }));
    const edit = screen.getByRole("form", { name: "编辑人设" });
    expect(within(edit).getByLabelText("口头禅")).toHaveValue("且看\n罢了");
    fireEvent.change(within(edit).getByLabelText("名称"), { target: { value: "沈砚之" } });
    fireEvent.click(within(edit).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(row("p-shen")).toHaveTextContent("沈砚之"));
    expect(state.personas.find((p) => p.id === "p-shen")?.name).toBe("沈砚之");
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
});
