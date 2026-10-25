import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SkillSummary } from "../api/skills";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { indexStatus } from "./indexStatus.fixture";
import { organizerStatus } from "./organizerStatus.fixture";
import {
  BUILTIN_OVERVIEW_ID,
  SKILLS_BUILTIN_SOURCE,
  SKILLS_CATEGORY_LABEL,
  SKILLS_FILE_EMPTY,
  SKILLS_HOW_TO,
  SKILLS_RELOAD_LABEL,
  SKILLS_ROOT_MISSING,
  skillsShown,
  skillToggleable,
} from "./panel";
import { SettingsModal } from "./SettingsModal";
import { SkillsPanel } from "./SkillsPanel";

/**
 * 项目设置「技能」那一栏（`docs/skills-design.md` §4）。
 *
 * **夹具照设计 §5 的形状一字不差**，一格不多：后端那一半和这一半同时在做，这里比 §5 多一格，
 * 就是在替一个后端没答应过的字段写测试——合进来之后那一格永远是 `undefined`，测试照样绿。
 *
 * 判据是**出到线上的那一份**（方法、路径、请求体）加**屏幕上那一行**：开关是先动的，屏幕会立刻
 * 变，设置里可能什么都没记下。
 *
 * 作者 10-11：分割线以下并排两颗「内置技能」「外部技能」，点哪颗列哪一类，缺省「内置技能」、不记；写作守则那一项两类里都不列（后端
 * 照旧回它）；「内置技能总览」在内置那一类第一个。看作者自己的技能（`source: "file"`）的那几条，先点「外部技能」（`showKind`）。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const ROOT = "/Users/an/NavelStar/data/skills";

const MANAGED: SkillSummary = {
  id: "managed:writing-rules",
  name: "写作守则",
  description: "这本书的写作守则，每一轮都整段带上。",
  source: "managed",
  folder: null,
  enabled: true,
  mode: "always",
  error: null,
  manageIn: "writing-rules",
  ruleCount: 3,
};

const FIGHT: SkillSummary = {
  id: "fight-scenes",
  name: "打斗场面",
  description: "写打斗、对决、追逐场面时用——节奏、视角、伤势怎么写。",
  source: "file",
  folder: "fight-scenes",
  enabled: true,
  mode: "on-demand",
  error: null,
  manageIn: null,
  ruleCount: null,
};

const DIALOGUE: SkillSummary = {
  id: "dialogue",
  name: "对话",
  description: "写多人对话时用：谁先开口、怎么打断、少用「说道」。",
  source: "file",
  folder: "dialogue",
  enabled: false,
  mode: "on-demand",
  error: null,
  manageIn: null,
  ruleCount: null,
};

/** 认不出的那一项：没有 SKILL.md，名字退回文件夹名。`enabled` 故意是 `true`——设置里没关过它。 */
const BROKEN: SkillSummary = {
  id: "旧笔记",
  name: "旧笔记",
  description: "",
  source: "file",
  folder: "旧笔记",
  enabled: true,
  mode: "on-demand",
  error: "这个文件夹里没有 SKILL.md",
  manageIn: null,
  ruleCount: null,
};

/** 内置技能：随程序一起发的，不在作者的技能文件夹里（`backend/builtin_skills`）。 */
const BUILTIN: SkillSummary = {
  id: "开书构思",
  name: "开书构思",
  description: "开一本新书、定核心卖点和主线时用。",
  source: "builtin",
  folder: "开书构思",
  enabled: true,
  mode: "on-demand",
  error: null,
  manageIn: null,
  ruleCount: null,
};

const FIGHT_DETAIL = {
  id: "fight-scenes",
  name: "打斗场面",
  description: FIGHT.description,
  body: "# 打斗\n\n- 一招一行，别写招式名大全。\n- 伤势要延续到下一场。",
  files: ["refs/招式.md", "examples/雨夜.txt"],
};

/** 「模型」那一类一挂上就去读这两样；这个文件问的不是它们。 */
const MODEL_SETTINGS = {
  models: [],
  model: null,
  modelStatus: { usable: true, reason: null },
  embeddingModel: null,
  embeddingModelStatus: { usable: false, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  reasoningEffort: null,
  configPath: null,
  profiles: [],
};

type Call = { method: string; path: string; body: unknown };
type Answer = { status?: number; body: unknown };
type Routes = Record<string, Answer | (() => Answer | Promise<Answer>)>;

/**
 * 按 `"<方法> <路径>"` 答话，**没登记的一律抛**——这一栏不许自己去建文件夹、不许顺手发别的写入，
 * 多出来的那一条在这个桩下会当场炸出来。
 */
function stubBackend(routes: Routes): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), "http://localhost");
      const method = (init?.method ?? "GET").toUpperCase();
      const path = decodeURIComponent(url.pathname.replace(/^\/api/, ""));
      calls.push({ method, path, body: init?.body === undefined ? null : JSON.parse(String(init.body)) });
      if (path === "/settings/model") return json(200, MODEL_SETTINGS);
      if (path === "/search/index") return json(200, indexStatus());
      if (path === "/organizer/status") return json(200, organizerStatus());
      const route = routes[`${method} ${path}`];
      if (route === undefined) throw new Error(`没有预料到的请求：${method} ${path}`);
      const answer = typeof route === "function" ? await route() : route;
      return json(answer.status ?? 200, answer.body);
    }),
  );
  return calls;
}

const listing = (skills: SkillSummary[], rootExists = true) => ({
  body: { root: ROOT, rootExists, skills },
});

const rowOf = (id: string) => document.querySelector(`[data-skill="${CSS.escape(id)}"]`) as HTMLElement;
const rowNames = () =>
  [...document.querySelectorAll("[data-skill]")].map((row) => row.getAttribute("data-skill"));

afterEach(() => {
  vi.unstubAllGlobals();
});

const kindTabs = () => screen.getAllByRole("tab").filter((tab) => tab.closest('[role="tablist"]')?.getAttribute("aria-label") === "技能分类");

/** 分割线下面那一组里点一颗（清单读回来之后才画那一组，所以等它出来）。 */
async function showKind(label: "内置技能" | "外部技能") {
  const tablist = await screen.findByRole("tablist", { name: "技能分类" });
  fireEvent.click(within(tablist).getByRole("tab", { name: label }));
  expect(within(tablist).getByRole("tab", { name: label })).toHaveAttribute("aria-selected", "true");
}

/** 「内置技能总览」那一项（内置的）。 */
const OVERVIEW: SkillSummary = { ...BUILTIN, id: BUILTIN_OVERVIEW_ID, folder: BUILTIN_OVERVIEW_ID, name: "内置技能总览", description: "先看分工。" };

describe("技能 · 两类各列哪几项、先后（skillsShown）", () => {
  it("内置那一类只列内置的、外部那一类只列外部的；写作守则那一项两类里都没有；各按名字的拼音排，不按后端给的数组顺序", () => {
    const PEOPLE = { ...FIGHT, id: "people", folder: "people", name: "人物出场" };
    const PLAN = { ...BUILTIN, id: "卷纲规划", folder: "卷纲规划", name: "卷纲规划" };
    // 码位序是 人 < 对 < 打，拼音序是 打 < 对 < 人：喂的是码位序，排出来要是拼音序。
    const all = [PEOPLE, BUILTIN, DIALOGUE, BROKEN, MANAGED, FIGHT, PLAN];
    expect(skillsShown("file", all).map((skill) => skill.name)).toEqual(["打斗场面", "对话", "旧笔记", "人物出场"]);
    // 拼音：卷 < 开。
    expect(skillsShown("builtin", all).map((skill) => skill.name)).toEqual(["卷纲规划", "开书构思"]);
  });

  it("内置那一类「内置技能总览」在第一个，其余照旧按名字；外部那一类里同 id 的那一份（作者盖掉了内置的）不排第一", () => {
    const PLAN = { ...BUILTIN, id: "卷纲规划", folder: "卷纲规划", name: "卷纲规划" };
    const REVIEW = { ...BUILTIN, id: "审稿", folder: "审稿", name: "审稿" };
    // 拼音：卷 < 开 < 内 < 审——按名字它该排第三。
    expect(skillsShown("builtin", [REVIEW, OVERVIEW, BUILTIN, PLAN]).map((skill) => skill.name)).toEqual([
      "内置技能总览",
      "卷纲规划",
      "开书构思",
      "审稿",
    ]);
    // 作者放了一个同名文件夹：后端只列作者那份，它是外部的，按名字排（打 < 内）。
    const MINE = { ...OVERVIEW, source: "file" as const };
    expect(skillsShown("file", [MINE, FIGHT]).map((skill) => skill.name)).toEqual(["打斗场面", "内置技能总览"]);
  });

  it("只有认得出的技能点得动开关：认不出的那一项不行（后端照旧回的写作守则那一项也不行）", () => {
    expect(skillToggleable(FIGHT)).toBe(true);
    expect(skillToggleable(BUILTIN)).toBe(true);
    expect(skillToggleable(MANAGED)).toBe(false);
    expect(skillToggleable(BROKEN)).toBe(false);
    expect(skillToggleable({ ...BUILTIN, error: "缺少说明（description）" })).toBe(false);
  });
});

describe("技能 · 这一栏在哪儿画", () => {
  it("书里面：左边有「技能」，点进去是技能文件夹的路径、怎么加；分割线下面并排「内置技能」「外部技能」，缺省内置那一类", async () => {
    const calls = stubBackend({ "GET /skills": listing([FIGHT, MANAGED, BROKEN, BUILTIN, OVERVIEW]) });
    render(<SettingsModal onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog", { name: "项目设置" });
    fireEvent.click(within(dialog).getByRole("button", { name: SKILLS_CATEGORY_LABEL }));

    // 路径单独一个元素、整条可选（`select-all`）：作者要拿它去 Finder 里找。
    const root = await waitFor(() => {
      const found = dialog.querySelector("[data-skills-root]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(root.textContent).toBe(ROOT);
    expect(root.className).toContain("select-all");
    expect(within(dialog).getByText(SKILLS_HOW_TO)).toBeInTheDocument();

    // 并排两颗（同世界观左栏「分类 / 卡片」那一组：等宽、一个浅底托着），在分割线下面；缺省「内置技能」。
    const tablist = within(dialog).getByRole("tablist", { name: "技能分类" });
    expect(kindTabs().map((tab) => [tab.textContent, tab.getAttribute("aria-selected")])).toEqual([
      ["内置技能", "true"],
      ["外部技能", "false"],
    ]);
    expect(kindTabs().every((tab) => tab.className.includes("flex-1"))).toBe(true);
    expect(tablist.parentElement?.className).toContain("border-t");
    expect(root.compareDocumentPosition(tablist) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(rowNames()).toEqual([BUILTIN_OVERVIEW_ID, "开书构思"]);

    await showKind("外部技能");
    expect(rowNames()).toEqual(["fight-scenes", "旧笔记"]);
    expect(kindTabs()[0]).toHaveAttribute("aria-selected", "false");
    await showKind("内置技能");
    expect(rowNames()).toEqual([BUILTIN_OVERVIEW_ID, "开书构思"]);
    // 切到这一栏读一次；换类不另读。
    expect(calls.filter((call) => call.path === "/skills")).toHaveLength(1);
  });

  it("选的是哪颗不记：换到「外部技能」、关了再开，又是「内置技能」", async () => {
    stubBackend({ "GET /skills": listing([FIGHT, BUILTIN]) });
    const first = render(<SkillsPanel />);
    await showKind("外部技能");
    expect(rowNames()).toEqual(["fight-scenes"]);
    first.unmount();
    render(<SkillsPanel />);
    const tablist = await screen.findByRole("tablist", { name: "技能分类" });
    expect(within(tablist).getByRole("tab", { name: "内置技能" })).toHaveAttribute("aria-selected", "true");
    expect(rowNames()).toEqual(["开书构思"]);
  });

  it("写作守则那一项（后端照旧回）：书里、主页上，两类里都不列，也没有「去管理」", async () => {
    stubBackend({ "GET /skills": listing([MANAGED, FIGHT, BUILTIN]) });
    render(
      <SessionProvider work={work}>
        <SettingsModal initialCategory="skills" onClose={() => {}} />
      </SessionProvider>,
    );
    const dialog = await screen.findByRole("dialog", { name: "项目设置" });
    await waitFor(() => expect(rowNames()).toEqual(["开书构思"]));
    await showKind("外部技能");
    expect(rowNames()).toEqual(["fight-scenes"]);
    expect(dialog.querySelector('[data-skill="managed:writing-rules"]')).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "去管理" })).toBeNull();
    expect(dialog.textContent).not.toContain("由写作守则管理");
  });

  it("主页上：「技能」一栏在，两类里都没有写作守则那一项", async () => {
    // 后端照样回了写作守则那一项（它手里还开着刚才那一本）——屏幕上不许出现。
    stubBackend({ "GET /skills": listing([MANAGED, FIGHT]) });
    render(<SettingsModal scope="home" initialCategory="skills" onClose={() => {}} />);
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    expect(within(dialog).getByRole("button", { name: SKILLS_CATEGORY_LABEL })).toHaveAttribute("aria-current", "page");

    await waitFor(() => expect(within(dialog).getByRole("tablist", { name: "技能分类" })).toBeInTheDocument());
    expect(rowNames()).toEqual([]);
    await showKind("外部技能");
    expect(rowNames()).toEqual(["fight-scenes"]);
    expect(within(dialog).queryByText("写作守则")).toBeNull();
  });
});

describe("技能 · 每一行", () => {
  it("来源一栏：内置技能写「内置」，作者的写「skills/<文件夹>」；两种都有开关，内置的关掉也发 PUT", async () => {
    const calls = stubBackend({
      "GET /skills": listing([BUILTIN, FIGHT]),
      "PUT /skills/开书构思/enabled": { body: { ...BUILTIN, enabled: false } },
    });
    render(<SkillsPanel />);
    await waitFor(() => expect(rowNames()).toEqual(["开书构思"]));

    const builtin = rowOf("开书构思");
    expect(within(builtin).getByText(SKILLS_BUILTIN_SOURCE, { exact: true })).toBeInTheDocument();
    // 内置的不在上面那条路径底下：写成 `skills/…` 作者会去那里找。
    expect(builtin.textContent).not.toContain("skills/");

    const toggle = within(builtin).getByRole("checkbox", { name: "启用技能「开书构思」" });
    expect(toggle).toBeEnabled();
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(calls.filter((call) => call.method === "PUT")).toEqual([
      { method: "PUT", path: "/skills/开书构思/enabled", body: { enabled: false } },
    ]);

    await showKind("外部技能");
    expect(within(rowOf("fight-scenes")).getByText("skills/fight-scenes", { exact: true })).toBeInTheDocument();
    expect(rowOf("fight-scenes").textContent).not.toContain(SKILLS_BUILTIN_SOURCE);
    expect(within(rowOf("fight-scenes")).getByRole("checkbox", { name: "启用技能「打斗场面」" })).toBeEnabled();
  });

  it("认不出的那一项：写原因，开关灰着、没勾——设置里没关过它也一样", async () => {
    stubBackend({ "GET /skills": listing([BROKEN]) });
    render(<SkillsPanel />);
    await showKind("外部技能");
    await waitFor(() => expect(rowNames()).toEqual(["旧笔记"]));

    const row = rowOf("旧笔记");
    expect(row.querySelector("[data-skill-error]")?.textContent).toBe("认不出这个技能：这个文件夹里没有 SKILL.md");
    const toggle = within(row).getByRole("checkbox", { name: "启用技能「旧笔记」" });
    expect(toggle).toBeDisabled();
    expect(toggle).not.toBeChecked();
  });

  it("说明一行：超出省略，悬停看全（title 是全文）", async () => {
    stubBackend({ "GET /skills": listing([FIGHT]) });
    render(<SkillsPanel />);
    await showKind("外部技能");
    const description = await screen.findByText(FIGHT.description);
    expect(description).toHaveAttribute("title", FIGHT.description);
    expect(description.className).toContain("truncate");
  });

  it("界面上不出现 frontmatter / YAML 这类词", async () => {
    stubBackend({ "GET /skills": listing([MANAGED, FIGHT, BROKEN, BUILTIN], false) });
    const { container } = render(<SkillsPanel />);
    await waitFor(() => expect(rowNames()).toHaveLength(1));
    expect(container.textContent).not.toMatch(/frontmatter|yaml/i);
    await showKind("外部技能");
    await waitFor(() => expect(rowNames()).toHaveLength(2));
    expect(container.textContent).not.toMatch(/frontmatter|yaml/i);
  });
});

describe("技能 · 开关", () => {
  it("关掉一个技能：发 PUT /skills/{id}/enabled、请求体只有 enabled；回来的那一份换上屏幕", async () => {
    let answer: (value: Answer) => void = () => {};
    const calls = stubBackend({
      "GET /skills": listing([FIGHT]),
      "PUT /skills/fight-scenes/enabled": () => new Promise<Answer>((resolve) => (answer = resolve)),
    });
    render(<SkillsPanel />);
    await showKind("外部技能");
    const toggle = await screen.findByRole("checkbox", { name: "启用技能「打斗场面」" });
    expect(toggle).toBeChecked();

    fireEvent.click(toggle);
    // 先动：回话之前就是没勾的，而且等着的时候点不动。
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeDisabled();
    const put = calls.filter((call) => call.method === "PUT");
    expect(put).toEqual([{ method: "PUT", path: "/skills/fight-scenes/enabled", body: { enabled: false } }]);

    // 后端回的那一份说明也变了：屏幕上整行换成它，不是只翻那一个勾。
    await act(async () => answer({ body: { ...FIGHT, enabled: false, description: "后端那一份" } }));
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    expect(screen.getByText("后端那一份")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("失败：开关退回原样，那一行底下写后端那句原因", async () => {
    stubBackend({
      "GET /skills": listing([DIALOGUE]),
      // 后端原话（`backend/app.py`）：列出来之后作者在磁盘上把它改坏了，再点开关就是这一句。
      "PUT /skills/dialogue/enabled": {
        status: 422,
        body: { detail: "这个技能认不出来（缺少说明（description）），改好了才能启用或停用。" },
      },
    });
    render(<SkillsPanel />);
    await showKind("外部技能");
    const toggle = await screen.findByRole("checkbox", { name: "启用技能「对话」" });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(toggle).toBeEnabled();
    expect(within(rowOf("dialogue")).getByRole("status")).toHaveTextContent(
      "这个技能认不出来（缺少说明（description）），改好了才能启用或停用。",
    );
  });

  it("404：说它已经不在了、按「重新读取」看看——比后端那句「没有这个技能」多说一步怎么办", async () => {
    stubBackend({
      "GET /skills": listing([FIGHT]),
      // 后端原话：普通 HTTPException，不带 `error`，前端按 `http_404` 认。
      "PUT /skills/fight-scenes/enabled": { status: 404, body: { detail: "没有这个技能" } },
    });
    render(<SkillsPanel />);
    await showKind("外部技能");
    fireEvent.click(await screen.findByRole("checkbox", { name: "启用技能「打斗场面」" }));
    const status = await within(rowOf("fight-scenes")).findByRole("status");
    expect(status.textContent).toContain("这个技能已经不在了");
    expect(status.textContent).not.toContain("没有这个技能");
    expect(screen.getByRole("checkbox", { name: "启用技能「打斗场面」" })).toBeChecked();
  });
});

describe("技能 · 展开看正文", () => {
  it("点一行：读 GET /skills/{id}，正文原样（不过 markdown）、列出文件夹里别的文件；再点收起", async () => {
    const calls = stubBackend({
      "GET /skills": listing([FIGHT]),
      "GET /skills/fight-scenes": { body: FIGHT_DETAIL },
    });
    render(<SkillsPanel />);
    await showKind("外部技能");
    const head = await screen.findByRole("button", { name: /打斗场面/ });
    expect(head).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "true");
    const text = await waitFor(() => {
      const found = rowOf("fight-scenes").querySelector("[data-skill-text]");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(text.textContent).toBe(FIGHT_DETAIL.body);
    expect(text.querySelector("h1, ul")).toBeNull();
    const files = [...rowOf("fight-scenes").querySelectorAll("[data-skill-files] li")].map((li) => li.textContent);
    expect(files).toEqual(["refs/招式.md", "examples/雨夜.txt"]);
    // 只读：展开这一块里一个能写的控件都没有，也没发任何写入。
    expect(rowOf("fight-scenes").querySelector("[data-skill-body] textarea, [data-skill-body] input")).toBeNull();
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);

    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(rowOf("fight-scenes").querySelector("[data-skill-body]")).toBeNull();
  });
});

describe("技能 · 技能文件夹", () => {
  it("文件夹还不存在：照样写路径，说一句「建一个就行」；外部那一类说怎么加；不替作者建——只发了那一条读", async () => {
    const calls = stubBackend({ "GET /skills": listing([], false) });
    render(<SkillsPanel />);
    expect(await screen.findByText(SKILLS_ROOT_MISSING)).toBeInTheDocument();
    expect(document.querySelector("[data-skills-root]")?.textContent).toBe(ROOT);
    await showKind("外部技能");
    // 「在上面的技能文件夹里建一个文件夹……」接在「还没有这个文件夹，建一个就行」后面说得通，文件夹不在也说。
    expect(screen.getByText(SKILLS_FILE_EMPTY)).toBeInTheDocument();
    expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /skills"]);
  });

  it("外部那一类一项都没有：那一格说怎么加（逐字）；内置那一类照旧列着，不说这一句", async () => {
    stubBackend({ "GET /skills": listing([MANAGED, BUILTIN]) });
    render(<SkillsPanel />);
    await waitFor(() => expect(rowNames()).toEqual(["开书构思"]));
    expect(document.querySelector("[data-skills-empty]")).toBeNull();
    await showKind("外部技能");
    expect(document.querySelector("[data-skills-empty]")?.textContent).toBe(
      "还没有外部技能：在上面的技能文件夹里建一个文件夹、放一个 SKILL.md，就会出现在这里。",
    );
    expect(rowNames()).toEqual([]);
  });

  it("「重新读取」：再读一次 GET /skills，作者刚放进去的那个列出来；停在原来那一类", async () => {
    let skills: SkillSummary[] = [FIGHT];
    const calls = stubBackend({ "GET /skills": () => listing(skills) });
    render(<SkillsPanel />);
    await showKind("外部技能");
    await waitFor(() => expect(rowNames()).toEqual(["fight-scenes"]));

    skills = [FIGHT, DIALOGUE];
    fireEvent.click(screen.getByRole("button", { name: SKILLS_RELOAD_LABEL }));
    await waitFor(() => expect(rowNames()).toEqual(["fight-scenes", "dialogue"]));
    expect(calls.filter((call) => call.path === "/skills")).toHaveLength(2);
    expect(kindTabs()[1]).toHaveAttribute("aria-selected", "true");
  });

  it("读不到：说一声，「重新读取」照样点得动", async () => {
    let fail = true;
    stubBackend({
      "GET /skills": () => (fail ? { status: 500, body: { detail: "磁盘读不了" } } : listing([FIGHT])),
    });
    render(<SkillsPanel />);
    expect(await screen.findByText("没能读到技能文件夹：磁盘读不了")).toBeInTheDocument();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: SKILLS_RELOAD_LABEL }));
    await showKind("外部技能");
    await waitFor(() => expect(rowNames()).toEqual(["fight-scenes"]));
  });
});
