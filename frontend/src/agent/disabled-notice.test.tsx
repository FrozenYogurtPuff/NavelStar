import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "../variants/VariantA";
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";

/** 设置页中间那一块（`SettingsPage`，~~「项目设置」那个框~~）。 */
async function settingsPage(): Promise<HTMLElement> {
  return waitFor(() => {
    const page = document.querySelector<HTMLElement>("[data-settings-page]");
    if (page === null) throw new Error("没换到设置页");
    return page;
  });
}

/**
 * 「对话暂时停用」那张告示**在哪、看不看得见**，以及停用时那条栏还在不在。
 *
 * ## 2026-09-21：告示从侧栏搬进底栏那一条，这一族跟着搬
 *
 * ~~挂在协作这一格**顶上**~~（CONTROL 2026-09-17 裁决，`09-14-collab-sidebar-d/prd.md`
 * 第 179 行下面那一条）。**作者 09-21 推翻**：「这个部分怎么又回去了，能不能保持下面
 * 对话协作栏的形式，哪怕现在的模型没有正确配置」——模型配错那一刻，底栏整条消失、
 * 所有东西退回侧栏，界面换了个样子。现在停用态和能说话时同一条栏：输入框在、发不出去，
 * 告示和「前往设置」就在那条栏里。
 *
 * **这一族改了四条，改的是「去哪儿找」，不是「问什么」**：
 *
 * 1. 三条把 `within(sidebar())` 换成底栏那一条（`[data-collab-dock]`）——「停在目录上
 *    也看得见」这件事一个字没松：底栏在两种视图外面，目录上照样看得见，还是 `toBeVisible`；
 * 2. 两条原来断「停用时**没有**输入框」（`queryByLabelText(…)).toBeNull()`）——那正是作者
 *    圈出来的那件事。现在改成断**输入框在、但发送键按不下去**（断的是发不出去，不是看着灰）。
 *
 * 没改的一条：目录空状态在停用时仍旧只说「这本书还没有过协作记录。」，不接「在下面写下
 * 想问的」。理由变了一半——从前是「下面没有输入框」，现在是「写了也发不出去」，话还是不该
 * 叫他去写。
 *
 * ---
 *
 * 开页停在目录（作者 2026-09-16「停在历史列表上，你自己点」）之后，告示还长在正在说的那一条里，跟着那一片一起被
 * `hidden` 藏住：作者打开页面、建了第一章，屏幕上一处都看不到对话为什么用不了，目录那句「在下面写下想问的」还指着
 * 一片没有输入框的空白。`e2e/no-outbound.spec.ts` 在真浏览器里撞上的就是这个。
 *
 * 老的那几条（`CollabThread.test.tsx`「没配模型时优雅停用」、`VariantAWrite.test.tsx`「对话停用的时候，那张告示还
 * 在侧边栏里」、`variants/no-model.test.tsx`）问的都是 `toBeInTheDocument`——藏在 `hidden` 里的节点照样在文档里，
 * 所以它们一条都没红。**这里一律问 `toBeVisible`**：jsdom 不排版，但认得祖先上的 `hidden`。
 *
 * **判据**：把告示退回只画在正在说的那一条里，「停在目录上看得见」那几条必须红；目录停用时仍说「在下面写下想问的」，
 * 「对话停用」那一条空状态必须红。
 */

const PROFILE_ID = "p1";
const BASE_URL = "https://api.example.com/v1";
const NEW_MODEL = "qwen2.5-32b-instruct";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 一本还没有任何协作记录的书，后端**有记忆**：`PUT /settings/provider` 进去的东西，下一次 `GET /settings/model`
 * 读得回来，下一次探测的答复也跟着变。形状照 `modelHotRefresh.test.tsx` 那份（理由也同：固定响应桩下「保存之后后端
 * 的说法变了」根本没发生过，告示消失只可能是别的原因）。
 *
 * `configured: true` 起手就是配好了的（探测 `GET /agent/model-status` 回 200，`probeModel` 据此判成能说话）。
 */
function stubBook({ configured: initiallyConfigured = false }: { configured?: boolean } = {}) {
  /** 真的出门了几条**对话**请求（探测那一次不算：它的请求体是空的）。 */
  const sent = { chat: 0 };
  const state = {
    baseUrl: initiallyConfigured ? BASE_URL : "",
    keyConfigured: initiallyConfigured,
    enabledModels: initiallyConfigured ? [NEW_MODEL] : ([] as string[]),
  };
  const configured = () =>
    state.baseUrl !== "" && state.keyConfigured && state.enabledModels.length > 0;
  const modelSettings = () => {
    const stored = state.enabledModels[0] ?? null;
    return {
      models: state.enabledModels.map((model) => ({
        qualified: `${PROFILE_ID}:${model}`,
        profileId: PROFILE_ID,
        providerName: "本机",
        model,
      })),
      model: stored === null ? null : `${PROFILE_ID}:${stored}`,
      modelStatus:
        stored === null
          ? { usable: false, reason: "这本书还没有选择模型" }
          : { usable: true, reason: null },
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
          id: PROFILE_ID,
          name: "本机",
          baseUrl: state.baseUrl,
          apiKey: { configured: state.keyConfigured, hint: state.keyConfigured ? "…cdef" : null },
          enabledModels: state.enabledModels,
          availableModels: [],
          keyless: false,
          enabled: true,
          protocol: "openai",
        },
      ],
    };
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const raw = init?.body === undefined || init.body === null ? null : String(init.body);

      if (url.includes("/settings/provider") && method === "PUT") {
        const body = JSON.parse(raw ?? "{}");
        state.baseUrl = body.baseUrl;
        state.enabledModels = body.enabledModels;
        if (typeof body.apiKey === "string") state.keyConfigured = body.apiKey !== "";
        return json(200, { saved: true });
      }
      if (url.includes("/settings/model")) return json(200, modelSettings());
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      // 目录：`/agent/threads` 后面**没有**那一道斜杠。这本书一条协作记录都没有。
      if (url.endsWith("/agent/threads")) return json(200, []);
      if (url.includes("/agent/threads/")) return json(200, { rounds: [] });
      if (url.includes("/agent/model-status")) {
        // 探模型配没配（BACKUP2：只读的 GET；~~空请求体的 POST /agent/chat~~）。
        return configured() ? json(200, { configured: true }) : json(503, { error: "model_not_configured", detail: "未配置模型" });
      }
      if (url.includes("/agent/chat")) {
        // 对话这几条里一次都不该有。
        sent.chat += 1;
        return json(500, { detail: "这几条里不该有对话请求" });
      }
      if (url.endsWith("/change-sets") || url.endsWith("/change-items")) return json(200, []);
      return json(200, { revision: 1 });
    }),
  );
  return { chatSends: () => sent.chat };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });

/**
 * 底栏那一条（三页外面只有这一条，`variants/CollabDock.tsx`）。
 *
 * 告示从 2026-09-21 起画在**这里面**，不在侧栏里。用 `within(dock())` 问，等于同时问了
 * 两件事：那句话在不在，以及**它在不在那条栏里**——只问 `screen.getByText` 的话，它哪天
 * 又退回侧栏，这一族照样绿，而作者看到的正是退回去的那个样子。
 */
function dock(): HTMLElement {
  const found = document.querySelector<HTMLElement>("[data-collab-dock]");
  if (found === null) throw new Error("底栏那一条不在");
  return found;
}

/** 发送那一颗。停用时它必须在、且按不下去。 */
const sendButton = () => screen.getByRole("button", { name: "发送" });

/** 创作页，停在目录上（开页的样子，不点进任何一条）。 */
async function openAtDirectory() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  // 眼前是目录：三个筛选是它抬头上的（`enterLiveThread` 认的也是这一个）。
  expect(await within(sidebar()).findByRole("group", { name: "筛选" })).toBeVisible();
}

describe("对话停用的告示挂在底栏那一条里，目录上也看得见", () => {
  it("没配模型、停在目录上：底栏那条里看得见「对话暂时停用」和「前往设置」，点它换到设置页并落在「模型」那一类（~~打开项目设置~~）", async () => {
    stubBook();
    await openAtDirectory();

    await waitFor(() => expect(within(dock()).getByText("对话暂时停用")).toBeVisible());
    expect(within(dock()).getByText(MODEL_NOT_CONFIGURED_SENTENCE)).toBeVisible();
    // **只有这一份**：同一句话挂两个地方，早晚各漂各的。~~侧栏里不再有第二份~~——作者 11-14（单子 order-collab-layout-abcf · A） 起输入框那一截就在侧栏（协作栏）最底下，
    // 按「整页只有一份、就是输入框那一截里那一份」问。
    expect(screen.getAllByText("对话暂时停用")).toHaveLength(1);
    expect(sidebar().querySelector('[data-collab-notice]')?.textContent ?? "").not.toContain("对话暂时停用");
    // 还在目录上：没有谁替作者点进哪一条去。
    expect(within(sidebar()).getByRole("group", { name: "筛选" })).toBeVisible();

    const go = within(dock()).getByRole("button", { name: "前往设置" });
    expect(go).toBeVisible();
    fireEvent.click(go);

    // ~~打开项目设置框~~——作者 11-15「设置也做成全局页面吧」：换到设置页、落在「模型」那一类，不弹框。
    const dialog = await settingsPage();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "设置分类" })).getByRole("button", { name: /模型/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // 右边真的是模型面板：档案列表在，点开那一档就是地址那一格。（2026-10-04 起谁都没选时
    // 那一格不画，要先点一行。）
    expect(await within(dialog).findByRole("list", { name: "服务商档案" })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("radio", { name: "本机" }));
    expect(within(dialog).getByLabelText("Base URL")).toBeInTheDocument();
  });

  it("停用着：输入框就在底栏那个常驻挂点里，而且真的发不出去", async () => {
    const book = stubBook();
    await openAtDirectory();
    await waitFor(() => expect(within(dock()).getByText("对话暂时停用")).toBeVisible());

    const box = screen.getByLabelText("对这一章说点什么");
    // 结构照【守卫那一笔】同一种断法：爬 DOM 父链，不问「它在不在屏幕上」。
    const host = box.closest('[data-collab-host="composer"]');
    expect(host, "停用时输入框不在那个常驻挂点里").not.toBeNull();
    expect(host?.closest("[data-collab-dock]"), "挂点自己不在协作栏最底下那一截里").not.toBeNull();
    // 退回去的那个去处：画在对话那一片里原地（没有挂点时 `CollabThread` 的画法）。~~不在侧栏那一格里~~——作者 11-14（单子 order-collab-layout-abcf · A） 起那一截就在协作格里。
    expect(box.closest('[data-collab-view="live"]'), "停用时输入框退回对话那一片里了").toBeNull();

    /*
      **发不出去断的是「一条请求都没出门」**，不是按钮看着灰：按钮的 `disabled` 和 Enter
      读的是同一个 `sendable`，可只断 `toBeDisabled` 的话，哪天 Enter 那一路绕过它，
      这一条照样绿，而作者按回车就把话发出去了——发到一个配错的模型上。
    */
    fireEvent.change(box, { target: { value: "这一句不该发出去" } });
    fireEvent.click(sendButton());
    fireEvent.keyDown(box, { key: "Enter" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(book.chatSends(), "停用着还是把话发出去了").toBe(0);
    expect(sendButton()).toBeDisabled();
    // 字还在框里：发出去了才清（`Composer` 的 `submit`），没发就不该清。
    expect(box).toHaveValue("这一句不该发出去");
  });

  it("进了一条对话里：告示还是那一张，不另挂一张", async () => {
    stubBook();
    await openAtDirectory();
    await waitFor(() => expect(within(dock()).getByText("对话暂时停用")).toBeVisible());

    enterLiveThread();
    // 真的进去了：目录抬头上那三个筛选不在了，正在说的那一条抬头上的「历史」在。
    await waitFor(() =>
      expect(within(sidebar()).queryByRole("group", { name: "筛选" })).toBeNull(),
    );
    expect(within(sidebar()).getByRole("button", { name: "列表" })).toBeVisible();

    const notices = screen.getAllByText("对话暂时停用");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toBeVisible();
    const buttons = screen.getAllByRole("button", { name: "前往设置" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBeVisible();
  });

  it("在设置里配好模型之后，那张告示当场消失，同一条栏当场能发了", async () => {
    stubBook();
    await openAtDirectory();
    await waitFor(() => expect(within(dock()).getByText("对话暂时停用")).toBeVisible());
    /*
      ~~`expect(screen.queryByLabelText("对这一章说点什么")).toBeNull()`~~ ——停用时**没有**
      输入框，正是作者 2026-09-21 圈出来的那件事。现在问的是它在、而且**发不出去**：
      断的是发不出去（`toBeDisabled`），不是「看起来是灰的」。
    */
    const box = screen.getByLabelText("对这一章说点什么");
    expect(within(dock()).getByLabelText("对这一章说点什么")).toBe(box);
    fireEvent.change(box, { target: { value: "停用着也让我先打一句" } });
    expect(sendButton()).toBeDisabled();

    fireEvent.click(within(dock()).getByRole("button", { name: "前往设置" }));
    // 设置页（作者 11-15，~~项目设置框~~）：协作栏在设置页上照旧在，配好以后同一条栏当场能发。
    const dialog = await settingsPage();
    // 点开那一档、按「编辑档案」：地址和 key 只在「编辑」里填得进（2026-10-04）。
    fireEvent.click(await within(dialog).findByRole("radio", { name: "本机" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "编辑档案" }));
    fireEvent.change(await within(dialog).findByLabelText("Base URL"), {
      target: { value: BASE_URL },
    });
    fireEvent.change(within(dialog).getByLabelText("API key"), {
      target: { value: "sk-live-abcdef" },
    });
    fireEvent.change(within(dialog).getByLabelText("手动添加模型名"), {
      target: { value: NEW_MODEL },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: /添加/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(within(dialog).getByText("已保存。")).toBeInTheDocument());

    await waitFor(() => expect(screen.queryByText("对话暂时停用")).toBeNull());
    expect(screen.queryByRole("button", { name: "前往设置" })).toBeNull();
    // 还是同一条栏、同一个框，里面那半句也还在——配好模型不该把作者刚打的字带走。
    expect(within(dock()).getByLabelText("对这一章说点什么")).toHaveValue(
      "停用着也让我先打一句",
    );
    expect(sendButton()).toBeEnabled();
  });
});

describe("目录里一条记录都没有时那句话", () => {
  it("对话能用：照旧叫作者在下面写下想问的", async () => {
    stubBook({ configured: true });
    await openAtDirectory();
    // 能说话的样子已经出来了：输入框在正文底下。
    await waitFor(() => expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument());

    expect(
      within(sidebar()).getByText(
        "这本书还没有过协作记录。在下面写下想问的，第一条就从这一章开始。",
      ),
    ).toBeVisible();
    expect(within(sidebar()).queryByText("对话暂时停用")).toBeNull();
  });

  it("对话停用：只说还没有过协作记录，不叫作者去写一句发不出去的话", async () => {
    stubBook();
    await openAtDirectory();
    // 先等停用这件事真的发生了：探测回来之前，这一格还当自己能说话。
    await waitFor(() => expect(within(dock()).getByText("对话暂时停用")).toBeVisible());
    /*
      ~~`queryByLabelText(…)).toBeNull()`~~：从前停用时整条栏都不在，所以那句「在下面写下
      想问的」指着一片空白。现在框在、发不出去，这句话**照旧不说**——理由换了一半：不是
      「下面没有地方写」，是「写了也发不出去」。
    */
    expect(sendButton()).toBeDisabled();

    expect(within(sidebar()).getByText("这本书还没有过协作记录。")).toBeVisible();
    expect(sidebar().textContent ?? "").not.toContain("在下面写下想问的");
  });
});
