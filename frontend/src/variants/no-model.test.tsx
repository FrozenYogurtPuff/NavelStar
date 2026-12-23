import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { MANUSCRIPT_EXPORT_ACTION, MANUSCRIPT_EXPORT_CONFIRM } from "../manuscriptExport";
import { SessionProvider } from "../session";
import { TXT_CHOOSE_LABEL, TXT_IMPORT_ACTION } from "../txtImport";
import { VariantA } from "./VariantA";
import { railButton } from "./railTestKit";

/**
 * **没配生成模型的时候，除了对话那一格，别的都照常。**
 *
 * 普查（110-BE，2026-09-11）列的那一条：写正文、存历史版本、导入、导出四样在界面上都照常能用。
 * 它指的守卫 `offline.test.tsx::keeps the rest of the app available while chat is disabled`
 * **今天已经不在仓库里了**（2026-09-13 在 `59e5083` 上全仓 grep 不到这个名字，`agent/` 和
 * `settings/` 两个 `offline.test.tsx` 里都没有）。剩下两条停用态的测试——
 * `agent/CollabThread.test.tsx`「没配模型时优雅停用」、`VariantAWrite.test.tsx`「对话停用的
 * 时候，那张告示还在侧边栏里…」——问的都是对话那一格自己，这四样一样都没碰。
 *
 * 所以这里一样一条。每一条都**先等「对话暂时停用」那张告示出来**：没有这一句，下面那几样
 * 「照常」就是在一台配好了模型的机器上照常，什么都没问。
 *
 * 「没配」是两处一起说的，和真机上一样：探测（`GET /agent/model-status`，~~那次空请求体的 `POST /agent/chat`~~）回
 * `503 model_not_configured`，`GET /settings/model` 回的这本书的模型是 `null`、
 * `modelStatus.usable` 是假。哪一处被人拿去当「灰掉入口」的依据，这里都接得住。
 *
 * **判据**：让任一样的入口在没配模型时灰掉（写正文那一格不可写、「手动保存」 / 「存下来」按不下（~~「存一份」~~，
 * 2026-09-30 历史版本面板重做）、「导入 TXT」「导出整书」按不下），对应那一条必须红。
 */

type Call = { url: string; method: string; body: string | null };

/** 这本书没选模型：和 `settings/worksRoot.test.tsx` 那份同形状。 */
const NO_MODEL_SETTINGS = {
  models: [],
  model: null,
  modelStatus: { usable: false, reason: "还没配模型" },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: null,
  configPath: null,
  profiles: [],
};

/** 后端渲染出来的那份整书。 */
const MANUSCRIPT = "巡夜录\n\n卷一 · 青绫\n\n第一章 雨停\n\n雨停了。\n";

type ObjectURLs = {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};

function stubNoModel(): Call[] {
  const calls: Call[] = [];
  let revision = 0;
  const json = (status: number, value: unknown) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  // jsdom 里没有 `URL.createObjectURL`，`<a>` 也点不出一次真的下载（同 `manuscriptExport.test.tsx`）。
  const urls = URL as unknown as ObjectURLs;
  urls.createObjectURL = vi.fn(() => "blob:navelstar-test");
  urls.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      calls.push({ url, method, body });

      if (url.endsWith("/agent/model-status")) {
        // 探模型配没配（BACKUP2：只读的 GET；~~空请求体的 POST /agent/chat~~）：没配模型。
        return json(503, { error: "model_not_configured", detail: "未配置模型" });
      }
      if (url.endsWith("/agent/chat")) {
        // 对话这几条里一次都不该有。
        return json(500, { detail: "没配模型的时候不该有对话请求" });
      }
      if (url.includes("/agent/threads/")) return json(200, { rounds: [] });
      if (url.endsWith("/settings/model")) return json(200, NO_MODEL_SETTINGS);
      if (url.endsWith("/history") && method === "GET") return json(200, []);
      if (url.endsWith("/history") && method === "POST") {
        const label = (JSON.parse(body ?? "{}") as { label?: unknown }).label;
        return json(200, {
          id: "h1",
          createdAt: "2026-09-13T00:00:00Z",
          label: typeof label === "string" ? label : "",
          packageTitle: "巡夜录",
          source: "manual",
        });
      }
      if (url.endsWith("/export/manuscript") && method === "GET") {
        return new Response(MANUSCRIPT, {
          status: 200,
          headers: {
            "Content-Type": "text/plain",
            "Content-Disposition": `attachment; filename="manuscript.txt"; filename*=UTF-8''%E5%B7%A1%E5%A4%9C%E5%BD%95.txt`,
          },
        });
      }
      if (method === "GET") {
        // 别的读都不是这一格的事（挂载时那几次）。抛出去会被 `attempt()` 认成「连不上本机服务」，
        // 界面照样渲染得出来（同 `manuscriptExport.test.tsx` 那一句）。
        throw new Error(`没有预料到的请求 ${method} ${url}`);
      }
      revision += 1;
      return json(200, { revision });
    }),
  );
  return calls;
}

afterEach(() => {
  const urls = URL as unknown as ObjectURLs;
  delete urls.createObjectURL;
  delete urls.revokeObjectURL;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 创作页，等「对话暂时停用」那张告示出来——下面每一条的前提。 */
async function openWriteWithoutModel(): Promise<Call[]> {
  const calls = stubNoModel();
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  expect(await screen.findByText("对话暂时停用")).toBeInTheDocument();
  return calls;
}

function openWorkMenu() {
  fireEvent.click(railButton("更多"));
}

describe("没配生成模型：除了对话那一格，四样照常能用", () => {
  it("写正文：正文那一格仍然可写，打的字照样发出去", async () => {
    const calls = await openWriteWithoutModel();

    const editor = screen.getByRole("textbox", { name: "章节正文" });
    expect(editor).toHaveAttribute("contenteditable", "true");

    const typed = "没配模型也照写的一句。";
    editor.textContent = typed;
    fireEvent.input(editor);

    // 正文的写入压在防抖里（300ms），等它真的发出去。
    await waitFor(
      () =>
        expect(
          calls.some(
            (call) =>
              call.method === "PUT" &&
              /\/chapters\/[^/]+\/text$/.test(call.url) &&
              (call.body ?? "").includes(typed),
          ),
        ).toBe(true),
    );
  });

  it("存历史版本：「手动保存」按得下，起名之后「保存」，POST /history 照样发出去", async () => {
    const calls = await openWriteWithoutModel();

    // ~~作品菜单 →「历史版本…」开面板~~——作者 11-15：历史是图标栏里的一页。
    fireEvent.click(railButton("历史"));
    await waitFor(() => expect(document.querySelector("[data-history-page]")).not.toBeNull());
    const panel = document.body;

    // 列表栏抬头那颗（筛选里另有一颗同名的「手动保存」，选中「当前」时详情里还有一颗）。
    const manualSave = panel.querySelector<HTMLButtonElement>("aside[aria-label='历史'] [data-save-origin='header']");
    expect(manualSave).not.toBeNull();
    expect(manualSave).toBeEnabled();
    fireEvent.click(manualSave as HTMLButtonElement);

    const label = "没配模型时存的一份";
    fireEvent.change(within(panel).getByLabelText("版本名称"), { target: { value: label } });
    const save = within(panel).getByRole("button", { name: "保存" });
    expect(save).toBeEnabled();
    fireEvent.click(save);

    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.method === "POST" && call.url.endsWith("/history") && (call.body ?? "").includes(label),
        ),
      ).toBe(true),
    );
  });

  it("导入：「导入 TXT / Word」按得下，面板打得开，选文件那一格能用", async () => {
    await openWriteWithoutModel();

    openWorkMenu();
    const entry = screen.getByRole("button", { name: TXT_IMPORT_ACTION });
    expect(entry).toBeEnabled();
    fireEvent.click(entry);

    const panel = await screen.findByRole("dialog", { name: TXT_IMPORT_ACTION });
    expect(within(panel).getByLabelText(TXT_CHOOSE_LABEL)).toBeEnabled();
  });

  it("导出：「导出整书」按得下，GET /export/manuscript 照样发出去", async () => {
    const calls = await openWriteWithoutModel();

    openWorkMenu();
    const entry = screen.getByRole("button", { name: `${MANUSCRIPT_EXPORT_ACTION}…` });
    expect(entry).toBeEnabled();
    fireEvent.click(entry);
    // EXPORTUSE：菜单那一颗先开小框，框里「导出」才发（缺省那一种，发的还是原来那一条）。
    fireEvent.click(within(screen.getByRole("dialog", { name: MANUSCRIPT_EXPORT_ACTION })).getByRole("button", { name: MANUSCRIPT_EXPORT_CONFIRM }));

    await waitFor(() =>
      expect(calls).toContainEqual({ url: "/api/export/manuscript", method: "GET", body: null }),
    );
  });
});
