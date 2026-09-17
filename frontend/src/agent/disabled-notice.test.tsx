import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { indexStatus } from "../settings/indexStatus.fixture";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "../variants/VariantA";
import { MODEL_NOT_CONFIGURED_SENTENCE } from "./errors";

/**
 * 「对话暂时停用」那张告示挂在协作这一格**顶上**，目录上也看得见（CONTROL 2026-09-17 裁决，
 * `09-14-collab-sidebar-d/prd.md` 第 179 行下面那一条）。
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
 * `configured: true` 起手就是配好了的（探测回 400，`probeModel` 据此判成能说话）。
 */
function stubBook({ configured: initiallyConfigured = false }: { configured?: boolean } = {}) {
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
      embeddingModel: null,
      embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" },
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
      if (url.endsWith("/search/index")) return json(200, indexStatus());
      // 目录：`/agent/threads` 后面**没有**那一道斜杠。这本书一条协作记录都没有。
      if (url.endsWith("/agent/threads")) return json(200, []);
      if (url.includes("/agent/threads/")) return json(200, { rounds: [] });
      if (url.includes("/agent/chat")) {
        // 空请求体那一次是探测。带请求体的对话这几条里一次都不该有。
        if (raw !== null) return json(500, { detail: "这几条里不该有对话请求" });
        return configured()
          ? json(400, { detail: "request body must be non-empty JSON" })
          : json(503, { error: "model_not_configured", detail: "未配置模型" });
      }
      if (url.endsWith("/change-sets") || url.endsWith("/change-items")) return json(200, []);
      return json(200, { revision: 1 });
    }),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sidebar = () => screen.getByRole("complementary", { name: "统一侧边栏" });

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

describe("对话停用的告示挂在协作这一格顶上，目录上也看得见", () => {
  it("没配模型、停在目录上：看得见「对话暂时停用」和「去设置里配」，点它打开项目设置并落在「模型」那一类", async () => {
    stubBook();
    await openAtDirectory();

    await waitFor(() => expect(within(sidebar()).getByText("对话暂时停用")).toBeVisible());
    expect(within(sidebar()).getByText(MODEL_NOT_CONFIGURED_SENTENCE)).toBeVisible();
    // 还在目录上：没有谁替作者点进哪一条去。
    expect(within(sidebar()).getByRole("group", { name: "筛选" })).toBeVisible();

    const go = within(sidebar()).getByRole("button", { name: "去设置里配" });
    expect(go).toBeVisible();
    fireEvent.click(go);

    const dialog = await screen.findByRole("dialog", { name: "项目设置" });
    expect(within(dialog).getByRole("button", { name: "模型" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(await within(dialog).findByLabelText("Base URL")).toBeInTheDocument();
  });

  it("进了一条对话里：告示还是那一张，不另挂一张", async () => {
    stubBook();
    await openAtDirectory();
    await waitFor(() => expect(within(sidebar()).getByText("对话暂时停用")).toBeVisible());

    enterLiveThread();
    // 真的进去了：目录抬头上那三个筛选不在了，正在说的那一条抬头上的「历史」在。
    await waitFor(() =>
      expect(within(sidebar()).queryByRole("group", { name: "筛选" })).toBeNull(),
    );
    expect(within(sidebar()).getByRole("button", { name: "历史" })).toBeVisible();

    const notices = screen.getAllByText("对话暂时停用");
    expect(notices).toHaveLength(1);
    expect(notices[0]).toBeVisible();
    const buttons = screen.getAllByRole("button", { name: "去设置里配" });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBeVisible();
  });

  it("在设置里配好模型之后，目录上那张告示当场消失，输入框回来", async () => {
    stubBook();
    await openAtDirectory();
    await waitFor(() => expect(within(sidebar()).getByText("对话暂时停用")).toBeVisible());
    expect(screen.queryByLabelText("对这一章说点什么")).toBeNull();

    fireEvent.click(within(sidebar()).getByRole("button", { name: "去设置里配" }));
    const dialog = await screen.findByRole("dialog", { name: "项目设置" });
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
    expect(screen.queryByRole("button", { name: "去设置里配" })).toBeNull();
    expect(screen.getByLabelText("对这一章说点什么")).toBeInTheDocument();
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

  it("对话停用：只说还没有过协作记录，不叫作者去一片没有输入框的地方写", async () => {
    stubBook();
    await openAtDirectory();
    // 先等停用这件事真的发生了：探测回来之前，这一格还当自己能说话。
    await waitFor(() => expect(within(sidebar()).getByText("对话暂时停用")).toBeVisible());
    expect(screen.queryByLabelText("对这一章说点什么")).toBeNull();

    expect(within(sidebar()).getByText("这本书还没有过协作记录。")).toBeVisible();
    expect(sidebar().textContent ?? "").not.toContain("在下面写下想问的");
  });
});
