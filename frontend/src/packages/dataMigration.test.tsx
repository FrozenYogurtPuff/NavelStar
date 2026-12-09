import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PACKAGE_GENERATION_HEADER, packageGeneration, rememberPackageGeneration } from "../api/client";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import { DataMigrationPanel } from "./DataMigrationPanel";
import { HOME_TITLE, ROSTER_LABEL } from "./library";
import {
  CHOOSE_MIGRATION_LABEL,
  closedTheBook,
  COMMIT_IMPORT_ACTION,
  EXPORT_ALL_TITLE,
  IMPORT_ALL_ACTION,
  IMPORT_ALL_TITLE,
  IMPORT_RULES,
  KEY_WARNING,
  LEGACY_HINT,
  MIGRATION_TITLE,
  REPLACES_MARK,
  summaryBooksTitle,
  UNSAVED_BEFORE_IMPORT,
} from "./migration";
import { railButton } from "../variants/railTestKit";

/**
 * 「数据迁移」（作者 10-11）：两个入口开同一个框；导出打到导出接口、存文件；导入先摘要、点「导入」才打第二步；导入完回选书页、
 * 说那一句结果。走的是真的载入那一条路（`SessionProvider` 不给 `work`），桩是一个很小的后端（同 `workHome.test.tsx`）。
 */

// 「开的是同一个框」：两处挂的是不是这同一个组件，拿模块探针问（只比长相拦不住两份一模一样的抄本）。
vi.mock("./DataMigrationPanel", async (importOriginal) => {
  const real = await importOriginal<typeof import("./DataMigrationPanel")>();
  return { ...real, DataMigrationPanel: vi.fn(real.DataMigrationPanel) };
});

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

type Call = { method: string; path: string; body: unknown; upload?: string };

const OTHER = "第二部.navelstar";
const GENERATION = "7";
const TOKEN = "abc123";
const EXPORT_TOKEN = "ex456";
const BACKUP = "/Users/x/NavelStar/data/迁移备份/导入前-20261011-120000.zip";

const SUMMARY = {
  token: TOKEN,
  source: "export",
  appVersion: "20261011-1234567",
  books: [
    { name: work.packageName, title: "青绫记", replaces: true },
    { name: "新来的.navelstar", title: "新来的", replaces: false },
  ],
  hasSettings: true,
  profileCount: 2,
  skills: [{ name: "外部技能", replaces: false }],
  warnings: [],
};

function stubBackend(start: {
  current: string | null;
  onCommit?: () => Response;
  onText?: () => Response | Promise<Response>;
}) {
  const state = { current: start.current, packages: [work.packageName, OTHER] };
  const calls: Call[] = [];
  let revision = work.revision;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : (init?.body ?? null);
      const path = url.split("?")[0];
      calls.push({ method, path, body, upload: (init?.headers as Record<string, string> | undefined)?.["X-NavelStar-Write"] });
      if (method === "GET" && path === "/api/work") {
        if (state.current === null) return json(409, { error: "no_package_selected", detail: "还没有选择作品" });
        return json(200, { ...work, packageName: state.current }, { [PACKAGE_GENERATION_HEADER]: GENERATION });
      }
      if (method === "GET" && path === "/api/packages") return json(200, { packages: state.packages, current: state.current });
      if (method === "POST" && path === "/api/packages/select") {
        state.current = String((body as { name?: string } | null)?.name ?? "");
        return json(200, { name: state.current, generation: Number(GENERATION) });
      }
      if (method === "GET" && path === "/api/settings/works-root") {
        return json(200, {
          worksRoot: "", effective: "/Users/x/NavelStar/data", source: "default", exists: true,
          defaultPackageCount: state.packages.length,
        });
      }
      if (method === "POST" && path === "/api/data-migration/export") return json(200, { token: EXPORT_TOKEN });
      if (method === "GET" && path === `/api/data-migration/export/${EXPORT_TOKEN}`) {
        return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
          status: 200,
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="NavelStar-data.zip"; filename*=UTF-8''${encodeURIComponent("NavelStar-数据迁移-20261011-1200.zip")}`,
          },
        });
      }
      if (method === "POST" && path === "/api/data-migration/import") return json(200, SUMMARY);
      if (method === "POST" && path === `/api/data-migration/import/${TOKEN}`) {
        if (start.onCommit !== undefined) return start.onCommit();
        // 真后端：关掉开着的那本、代次加一，书单换成导入之后的。
        state.current = null;
        state.packages = [work.packageName, OTHER, "新来的.navelstar"];
        return json(200, { books: 2, backup: BACKUP, generation: Number(GENERATION) + 1 });
      }
      if (method === "DELETE" && path === `/api/data-migration/import/${TOKEN}`) return json(200, { cancelled: true });
      if (method === "GET" && path.endsWith("/history")) return json(200, []);
      if (method === "POST" && path === "/api/agent/chat" && body === null) return json(400, {});
      if (path.startsWith("/api/agent/threads/")) return json(200, { threadId: "t", focus: {}, rounds: [] });
      if (path.includes("/change-sets") || path.includes("/items")) return json(200, []);
      if (method === "PUT" && /^\/api\/chapters\/[^/]+\/text$/.test(path)) {
        return await (start.onText ?? (() => json(200, { revision: (revision += 1) })))();
      }
      revision += 1;
      return json(200, { revision });
    }),
  );
  return { calls, state };
}

/** jsdom 里点不出一次真的下载：记下「浏览器被要求存了什么」（同 `entry.test.tsx`）。 */
const saved: string[] = [];
type ObjectURLs = { createObjectURL?: (blob: Blob) => string; revokeObjectURL?: (url: string) => void };

function stubDownloads() {
  const urls = URL as unknown as ObjectURLs;
  urls.createObjectURL = vi.fn(() => "blob:navelstar-test");
  urls.revokeObjectURL = vi.fn();
  return vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
}

beforeEach(() => {
  vi.mocked(DataMigrationPanel).mockClear();
});

afterEach(() => {
  const urls = URL as unknown as ObjectURLs;
  delete urls.createObjectURL;
  delete urls.revokeObjectURL;
  saved.length = 0;
  vi.restoreAllMocks();
  rememberPackageGeneration(null);
});

/** 照 `main.tsx` 包一层 `StrictMode`：开发时组件先挂、卸、再挂一次，框里「回来时框还在不在」那一格要经得住（e2e 撞上过）。 */
function openApp(surface: "world" | "write" = "world") {
  return render(
    <StrictMode>
      <SessionProvider initialSurface={surface}>
        <VariantA />
      </SessionProvider>
    </StrictMode>,
  );
}

const migrationCalls = (calls: Call[]) => calls.filter((call) => call.path.startsWith("/api/data-migration"));
const commits = (calls: Call[]) =>
  calls.filter((call) => call.method === "POST" && call.path === `/api/data-migration/import/${TOKEN}`);

async function openFromHome() {
  await screen.findByText(HOME_TITLE);
  fireEvent.click(screen.getByRole("button", { name: MIGRATION_TITLE }));
  return await screen.findByRole("dialog", { name: MIGRATION_TITLE });
}

async function openFromMenu() {
  await screen.findByLabelText("设定标题");
  fireEvent.click(railButton("更多"));
  fireEvent.click(screen.getByRole("button", { name: `${MIGRATION_TITLE}…` }));
  return await screen.findByRole("dialog", { name: MIGRATION_TITLE });
}

const chosen = () => new File([new Uint8Array([0x50, 0x4b])], "NavelStar-数据迁移.zip", { type: "application/zip" });

async function chooseFile(panel: HTMLElement) {
  fireEvent.change(within(panel).getByLabelText(CHOOSE_MIGRATION_LABEL), { target: { files: [chosen()] } });
  return await within(panel).findByRole("button", { name: COMMIT_IMPORT_ACTION });
}

describe("入口", () => {
  it("选书页右上角有「数据迁移」，开的是数据迁移框（新版本第一次打开就是这一页，没有作品菜单）", async () => {
    stubBackend({ current: null });
    openApp();
    const panel = await openFromHome();
    expect(within(panel).getByRole("region", { name: EXPORT_ALL_TITLE })).toBeInTheDocument();
    expect(within(panel).getByRole("region", { name: IMPORT_ALL_TITLE })).toBeInTheDocument();
    expect(vi.mocked(DataMigrationPanel)).toHaveBeenCalled();
  });

  it("作品菜单里有「数据迁移…」，开的是同一个框", async () => {
    stubBackend({ current: work.packageName });
    openApp();
    const panel = await openFromMenu();
    expect(within(panel).getByRole("region", { name: EXPORT_ALL_TITLE })).toBeInTheDocument();
    expect(vi.mocked(DataMigrationPanel)).toHaveBeenCalled();
    // 菜单收了：入口是一次性的。
    expect(screen.queryByRole("button", { name: `${MIGRATION_TITLE}…` })).not.toBeInTheDocument();
  });

  it("框里写明 Key 那一句、导入那三件事、旧版 data 也认", async () => {
    stubBackend({ current: null });
    openApp();
    const panel = await openFromHome();
    expect(within(panel).getByText(KEY_WARNING)).toBeInTheDocument();
    for (const rule of IMPORT_RULES) expect(within(panel).getByText(rule)).toBeInTheDocument();
    expect(within(panel).getByText(LEGACY_HINT)).toBeInTheDocument();
  });
});

describe("导出", () => {
  it("按下先让后端打包、再按回来的编号取那份 zip，按服务器给的中文名存下去", async () => {
    const { calls } = stubBackend({ current: null });
    const click = stubDownloads();
    openApp();
    const panel = await openFromHome();
    fireEvent.click(within(panel).getByRole("button", { name: EXPORT_ALL_TITLE }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(migrationCalls(calls)).toEqual([
      expect.objectContaining({ method: "POST", path: "/api/data-migration/export" }),
      expect.objectContaining({ method: "GET", path: `/api/data-migration/export/${EXPORT_TOKEN}` }),
    ]);
    expect(saved).toEqual(["NavelStar-数据迁移-20261011-1200.zip"]);
    expect(within(panel).getByRole("status")).toHaveTextContent("NavelStar-数据迁移-20261011-1200.zip");
  });
});

describe("导入", () => {
  it("选了文件先列摘要（书、会换掉的、设置、技能），什么都还没导；点「导入」才打第二步", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();
    const panel = await openFromHome();
    const confirm = await chooseFile(panel);

    // 上传的是作者选的那个文件本身（不读进内存）。
    const staged = migrationCalls(calls).find((call) => call.method === "POST");
    expect(staged?.path).toBe("/api/data-migration/import");
    expect(staged?.body).toBeInstanceOf(File);
    // 带着写请求要的那个头（`api/writeHeader.ts`）：后端没见到它就 403（EXP-BATCH46 第 5 条，单子 WRITEHEADER 推到全部写接口）。
    expect(staged?.upload).toBe("1");
    const summary = panel.querySelector<HTMLElement>("[data-migration-summary]");
    expect(summary).not.toBeNull();
    const books = within(summary!).getByRole("list", { name: "要导入的书" });
    const rows = within(books).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([`《青绫记》${REPLACES_MARK}`, "《新来的》"]);
    expect(summary).toHaveTextContent(summaryBooksTitle(SUMMARY as never));
    expect(summary).toHaveTextContent("2 个服务商档案");
    expect(summary).toHaveTextContent("外部技能：外部技能。");
    expect(summary).toHaveTextContent("来自版本 20261011-1234567");
    expect(commits(calls)).toEqual([]);

    fireEvent.click(confirm);
    await waitFor(() => expect(commits(calls)).toHaveLength(1));
  });

  it("点「取消」：后端那份暂存清掉，第二步不打", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();
    const panel = await openFromHome();
    await chooseFile(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "取消" }));
    await waitFor(() =>
      expect(calls).toContainEqual(expect.objectContaining({ method: "DELETE", path: `/api/data-migration/import/${TOKEN}` })),
    );
    expect(commits(calls)).toEqual([]);
    expect(within(panel).getByRole("button", { name: IMPORT_ALL_ACTION })).toBeEnabled();
  });

  it("看着摘要把框关了也算取消", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();
    const panel = await openFromHome();
    await chooseFile(panel);
    fireEvent.click(within(panel).getByRole("button", { name: `关闭${MIGRATION_TITLE}` }));
    await waitFor(() => expect(calls).toContainEqual(expect.objectContaining({ method: "DELETE" })));
    expect(commits(calls)).toEqual([]);
  });

  it("在选书页导入完：书单读新的，框里说导入了几本、备份的完整路径，代次换成新的", async () => {
    stubBackend({ current: null });
    openApp();
    const panel = await openFromHome();
    fireEvent.click(await chooseFile(panel));
    const outcome = await within(panel).findByText(`导入好了：2 本书。导入之前的数据另存在 ${BACKUP}。`);
    expect(outcome).toBeInTheDocument();
    const roster = await screen.findByRole("list", { name: ROSTER_LABEL });
    await within(roster).findByRole("button", { name: "新来的" });
    expect(packageGeneration()).toBe(Number(GENERATION) + 1);
  });

  it("在作品里导入完：回选书页、书单是新的，框接着开着说那一句结果", async () => {
    stubBackend({ current: work.packageName });
    openApp();
    const panel = await openFromMenu();
    fireEvent.click(await chooseFile(panel));
    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    const reopened = await screen.findByRole("dialog", { name: MIGRATION_TITLE });
    expect(within(reopened).getByText(`导入好了：2 本书。导入之前的数据另存在 ${BACKUP}。`)).toBeInTheDocument();
    const roster = await screen.findByRole("list", { name: ROSTER_LABEL });
    await within(roster).findByRole("button", { name: "新来的" });
    // 关了再开是一个干净的框，不再说上一次那句。
    fireEvent.click(within(reopened).getByRole("button", { name: `关闭${MIGRATION_TITLE}` }));
    const again = await openFromHome();
    expect(within(again).queryByText(/导入好了/)).not.toBeInTheDocument();
  });

  it("在作品里有改动没存上：不导入，说为什么", async () => {
    const { calls } = stubBackend({
      current: work.packageName,
      onText: () => json(500, { error: "disk_full", detail: "磁盘满了" }),
    });
    openApp("write");
    const editor = await screen.findByRole("textbox", { name: "章节正文" });
    editor.textContent = `${editor.textContent ?? ""}没存上的一句`;
    fireEvent.input(editor);
    fireEvent.click(railButton("更多"));
    fireEvent.click(screen.getByRole("button", { name: `${MIGRATION_TITLE}…` }));
    const panel = await screen.findByRole("dialog", { name: MIGRATION_TITLE });
    fireEvent.click(await chooseFile(panel));
    expect(await within(panel).findByText(UNSAVED_BEFORE_IMPORT)).toBeInTheDocument();
    expect(commits(calls)).toEqual([]);
  });

  it("换到一半失败、书已经关了：在作品里也回选书页，说那一句", async () => {
    const detail = "导入中途出错（拒绝改名），已经全部换回导入前的样子。导入前的备份在 /x。";
    stubBackend({
      current: work.packageName,
      onCommit: () => json(500, { error: "migration_failed", detail }),
    });
    openApp();
    const panel = await openFromMenu();
    fireEvent.click(await chooseFile(panel));
    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    const reopened = await screen.findByRole("dialog", { name: MIGRATION_TITLE });
    expect(within(reopened).getByText(`导入失败：${detail}`)).toBeInTheDocument();
  });

  it("什么都没动的失败（有协作轮在跑）：留在原地，摘要还在，可以再点", async () => {
    const detail = "有一轮协作还在生成，等它答完（或者停掉它）再导入。";
    stubBackend({ current: work.packageName, onCommit: () => json(409, { error: "round_running", detail }) });
    openApp();
    const panel = await openFromMenu();
    fireEvent.click(await chooseFile(panel));
    expect(await within(panel).findByText(`导入失败：${detail}`)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: COMMIT_IMPORT_ACTION })).toBeEnabled();
    expect(screen.queryByText(HOME_TITLE)).not.toBeInTheDocument();
  });
});

describe("closedTheBook", () => {
  it("只有换东西那一步之后的失败才算书已经关了", () => {
    expect(closedTheBook({ kind: "migration_failed", detail: "" })).toBe(true);
    expect(closedTheBook({ kind: "migration_incomplete", detail: "" })).toBe(true);
    for (const kind of ["round_running", "backup_failed", "works_root_missing", "migration_busy", "unreachable"]) {
      expect(closedTheBook({ kind, detail: "" })).toBe(false);
    }
  });
});
