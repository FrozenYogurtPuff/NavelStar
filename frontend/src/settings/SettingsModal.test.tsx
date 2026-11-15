import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { organizerStatus } from "./organizerStatus.fixture";
import { SettingsModal } from "./SettingsModal";
import { categoriesFor, GENERAL_SETTINGS_TITLE } from "./panel";
import { renderSettingsPage } from "./settingsPageKit";

/*
  ~~「项目设置」模态框（书里开的那一支，缺省 `scope="work"`）~~——作者 11-15 起书里的设置是图标栏「设置」那一页，那一支连同 `SETTINGS_TITLE` 删了（CONTROL 11-15）；
  这个框只剩书架上那一处（框叫「设置」、只有通用那几类）。这一份的几条照书架那个框改判据，本事一样不少；书里那一半守在设置页上：
  - 打开时落在哪一类 → `landing.test`（设置页那一组）、VariantAWrite.test「管理写作守则」、live-structure「写作守则」那一组、e2e history-settings-pages「设置」那一条；
  - 分类分两组、五类都打得开 → e2e history-settings-pages；
  - 光是打开不写、不自动重建索引 → 下面「书里的设置页」那一条。
*/
afterEach(() => {
  vi.unstubAllGlobals();
});

/** 一个档案，加上后端摊平出来的那张 `models` 表。这个文件不问模型怎么选。 */
const STORED = {
  models: [
    {
      qualified: "profile-1:gpt-4o-mini",
      profileId: "profile-1",
      providerName: "OpenAI 正式",
      model: "gpt-4o-mini",
    },
  ],
  model: "profile-1:gpt-4o-mini",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
  profiles: [
    {
      id: "profile-1",
      name: "OpenAI 正式",
      baseUrl: "https://api.example.com/v1",
      apiKey: { configured: true, hint: "…cdef" },
      enabledModels: ["gpt-4o-mini"],
      availableModels: ["gpt-4o-mini", "gpt-4o"],
      keyless: false,
      enabled: true,
      protocol: "openai",
    },
  ],
};

function stubBackend(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/settings/model")) {
        return new Response(JSON.stringify(STORED), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      // ~~「模型」那一类最下面那一段挂上去就读一次索引状态（`/search/index`）~~：向量检索那一节第 2f 步删了。
      // 「索引层」那一节挂上去就读一次索引进度（之后每 5 秒一次，开着才问）。
      if (url.endsWith("/organizer/status")) {
        return new Response(JSON.stringify(organizerStatus()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
}

/** 书里的设置页那一条用：设置、索引进度照回，会话自己要的那几样（协作、历史……）一律 404（那些不归这一份管），每一笔都记下来。 */
function stubBook(): { method: string; path: string }[] {
  const calls: { method: string; path: string }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ method: (init?.method ?? "GET").toUpperCase(), path: new URL(url, "http://test").pathname });
      if (url.endsWith("/settings/model")) return new Response(JSON.stringify(STORED), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.endsWith("/organizer/status")) return new Response(JSON.stringify(organizerStatus()), { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({ detail: "没有" }), { status: 404, headers: { "Content-Type": "application/json" } });
    }),
  );
  return calls;
}

function openModal(props: Partial<React.ComponentProps<typeof SettingsModal>> = {}) {
  const onClose = vi.fn();
  const view = render(<SettingsModal onClose={onClose} {...props} />);
  return { onClose, view };
}

describe("书架上的设置框（~~项目设置模态框~~）", () => {
  it("挂到 document.body 上，不是挂在调用它的那棵子树里", async () => {
    stubBackend();
    const { view } = openModal();

    const dialog = await screen.findByRole("dialog", { name: GENERAL_SETTINGS_TITLE });
    // 调用点在书架那一栏里（~~作品菜单里~~），那一层有自己的 `overflow` 和层叠上下文；框要是长在那
    // 里面，会被裁掉或者被压在后面。
    expect(view.container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
  });

  it("左侧分类是数组渲染出来的（书架那一份：没有写作守则），而且**一个灰掉的占位都没有**", async () => {
    stubBackend();
    openModal();

    const nav = await screen.findByRole("navigation", { name: "设置分类" });
    const items = within(nav).getAllByRole("button");
    expect(items.map((item) => item.textContent)).toEqual(
      categoriesFor("home").map((category) => category.label),
    );
    expect(items.map((item) => item.textContent)).not.toContain("写作守则");
    // 「外观」「导出」这种点不开的条目在作者眼里不是「以后会有」，是「这里坏了」。
    for (const item of items) expect(item).toBeEnabled();
  });

  it("`initialCategory` 决定打开时落在哪一类，右边确实是那一类的面板", async () => {
    stubBackend();
    openModal({ initialCategory: "model" });

    const dialog = await screen.findByRole("dialog", { name: GENERAL_SETTINGS_TITLE });
    expect(within(dialog).getByRole("button", { name: "模型" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // 选中的是分类按钮还不够——右边那半边要真的是模型面板：档案列表在，点开一档，地址和 key 那两格在。
    // （2026-10-04 起谁都没选时那两格不画，要先点一行。）
    expect(await within(dialog).findByRole("list", { name: "服务商档案" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("radio", { name: "OpenAI 正式" }));
    expect(within(dialog).getByLabelText("Base URL")).toBeInTheDocument();
    expect(within(dialog).getByLabelText("API key")).toBeInTheDocument();
  });

  it("关闭按钮和点遮罩都关，点面板里面**不**关", async () => {
    stubBackend();
    const { onClose } = openModal();

    const dialog = await screen.findByRole("dialog", { name: GENERAL_SETTINGS_TITLE });
    // 正在填 Base URL 的时候手一抖点到空白处就关掉，等于把刚敲的东西吞了。
    // （先点开一档、进「编辑」：2026-10-04 起那一格要点一行才出来，「看」的时候还锁着。）
    fireEvent.click(await within(dialog).findByRole("radio", { name: "OpenAI 正式" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "编辑档案" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByLabelText("Base URL"));
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: `关闭${GENERAL_SETTINGS_TITLE}` }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("光是打开这个框不写任何东西：只有一次读，没有写", async () => {
    stubBackend();
    openModal();

    // 打开、点开一档看一眼：都不是修改。（2026-10-04 起要点一行才有 Base URL 那一格。）
    fireEvent.click(await screen.findByRole("radio", { name: "OpenAI 正式" }));
    await screen.findByLabelText("Base URL");
    const calls = (globalThis.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls;
    /*
      打开设置**不是**一次修改。真正的写只能由作者按「保存」发起。

      书架上只有一条读：模型面板那一份设置。~~索引层那一节的进度（10-26 起）~~：那是跟着书走的，书架上只说一句什么时候能看、进度一次都不问
      （`INDEX_BOOK_BOUND_ON_HOME`，`scope.test`）；「打开设置不许自动重建」那一条搬到下面书里的设置页上。
    */
    expect(calls.map((call) => [(call[1] as RequestInit | undefined)?.method, String(call[0])])).toEqual([["GET", "/api/settings/model"]]);
  });
});

describe("书里的设置页（~~项目设置框~~）", () => {
  it("光是打开「模型」那一类不写任何东西：读设置、读这本书的索引进度，没有一笔写，不自动重建索引", async () => {
    const calls = stubBook();
    renderSettingsPage({ category: "model" });

    fireEvent.click(await screen.findByRole("radio", { name: "OpenAI 正式" }));
    await screen.findByLabelText("Base URL");
    await waitFor(() => expect(calls.some((call) => call.path === "/api/organizer/status")).toBe(true));
    /*
      打开设置**不是**一次修改，真正的写只能由作者按「保存」发起。这一条守的是索引层那一节最贵的那件事——**打开设置不许自动重建**：那一节自己发一次
      「全部重建」，会多出一条 `POST /api/organizer/rebuild`，会红掉。会话自己读的那几样（协作、历史……）不归这里管，只看有没有写。
    */
    expect(calls.filter((call) => call.method !== "GET")).toEqual([]);
    expect(calls.filter((call) => call.path === "/api/settings/model").length).toBeGreaterThan(0);
  });
});
