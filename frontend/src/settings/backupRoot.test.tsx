import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import { BackupRootPanel } from "./BackupRootPanel";
import {
  BACKUP_NOW_LABEL,
  BACKUP_ROOT_EFFECTIVE_LABEL,
  BACKUP_ROOT_LABEL,
  BACKUP_ROOT_MISSING,
  BACKUP_ROOT_TITLE,
  backupNowBlocked,
  backupRunSentence,
  WORKS_CATEGORY_LABEL,
  WORKS_ROOT_LABEL,
} from "./panel";
import { SettingsModal } from "./SettingsModal";

/**
 * 「备份文件夹」这一格和旁边的「立即备份」（EXP-BATCH46 第 1 条，作者 12-08 批；后端 `backend/auto_backup.py`）。
 *
 * 同作品文件夹那一格的口径：路径、在不在都用后端回来的那一份；找不到只说一声，不拦保存、不去建；保存失败输入框不清。
 * 「立即备份」按存下来的那一份判断能不能点，做完照实说几本成功、哪本没成功、为什么。
 */

type Answer = { status?: number; payload: unknown };
type Call = { method: string; url: string; body: string | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/** 只答备份那三条路，别的一律抛（这一格不许去建目录、不许碰别的设置）。 */
function stub(answers: { get: Answer[]; put?: Answer; run?: Answer }): Call[] {
  const calls: Call[] = [];
  const gets = [...answers.get];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, body: init?.body === undefined ? null : String(init.body) });
      if (url.endsWith("/settings/backup-root") && method === "GET") {
        const next = gets.length > 1 ? gets.shift() : gets[0];
        if (next !== undefined) return json(next.status ?? 200, next.payload);
      }
      if (url.endsWith("/settings/backup-root") && method === "PUT" && answers.put !== undefined) {
        return json(answers.put.status ?? 200, answers.put.payload);
      }
      if (url.endsWith("/backups/run") && method === "POST" && answers.run !== undefined) {
        return json(answers.run.status ?? 200, answers.run.payload);
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

const UNSET = { backupRoot: "", effective: "", exists: false };
const SET = { backupRoot: "~/网盘/书", effective: "/Users/x/网盘/书", exists: true };
const GONE = { backupRoot: "/Volumes/备份盘/书", effective: "/Volumes/备份盘/书", exists: false };

const input = () => screen.getByLabelText(BACKUP_ROOT_LABEL) as HTMLInputElement;
const nowButton = () => screen.getByRole("button", { name: BACKUP_NOW_LABEL });
const runs = (calls: Call[]) => calls.filter((call) => call.method === "POST" && call.url.endsWith("/backups/run"));

describe("备份文件夹这一格", () => {
  it("首读晚到不冲掉作者已经打的字（BACKUP2 收尾）：两次首读里后一次压住 → 打字 → 放行 → 字还在；「立即备份」按存下来的那一份判断，存了才能点", async () => {
    /*
      开发版是 StrictMode：挂上时读两次（这里同样包一层，先核真的读了两次）。第一次回来画出输入框，作者开始打字；第二次晚到。
      变异点：~~读回来一律 setTyped~~（晚到那一次把打好的字冲成存着的空串，「保存」存进去的是空的——e2e 满负载时红过）。
    */
    const calls: Call[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
        const url = String(request instanceof Request ? request.url : request);
        const method = (init?.method ?? "GET").toUpperCase();
        calls.push({ method, url, body: init?.body === undefined ? null : String(init.body) });
        if (url.endsWith("/settings/backup-root") && method === "GET") {
          gets += 1;
          if (gets === 2) await held;
          return json(200, UNSET);
        }
        if (url.endsWith("/settings/backup-root") && method === "PUT") {
          return json(200, { backupRoot: "/Volumes/新盘/书", effective: "/Volumes/新盘/书", exists: true });
        }
        throw new Error(`没有预料到的请求：${method} ${url}`);
      }),
    );
    render(
      <StrictMode>
        <BackupRootPanel />
      </StrictMode>,
    );
    await screen.findByLabelText(BACKUP_ROOT_LABEL);
    expect(gets).toBe(2);
    fireEvent.change(input(), { target: { value: "/Volumes/新盘/书" } });
    await act(async () => {
      release();
      await held;
    });
    await waitFor(() => expect(calls.filter((call) => call.method === "GET")).toHaveLength(2));
    expect(input()).toHaveValue("/Volumes/新盘/书");
    // 还没存：「立即备份」照存下来的（没设）判断，灰着。
    expect(nowButton()).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(nowButton()).toBeEnabled());
    expect(input()).toHaveValue("/Volumes/新盘/书");
    expect(calls.filter((call) => call.method === "PUT").map((call) => call.body)).toEqual([JSON.stringify({ backupRoot: "/Volumes/新盘/书" })]);
  });

  it("没设：输入框空着，「立即备份」灰着、旁边说为什么，点了也不发", async () => {
    const calls = stub({ get: [{ payload: UNSET }] });
    render(<BackupRootPanel />);
    expect(await screen.findByLabelText(BACKUP_ROOT_LABEL)).toHaveValue("");
    expect(nowButton()).toBeDisabled();
    expect(screen.getByText("先填写备份文件夹并保存，才能备份。")).toBeInTheDocument();
    fireEvent.click(nowButton());
    expect(runs(calls)).toEqual([]);
    expect(screen.queryByText(BACKUP_ROOT_EFFECTIVE_LABEL)).toBeNull();
  });

  it("填了保存：发的是原文，屏幕上换成后端展开以后的路径；「立即备份」能点，做完说几本成功", async () => {
    const calls = stub({
      get: [{ payload: UNSET }],
      put: { payload: SET },
      run: { payload: { results: [
        { name: "巡夜录.navelstar", title: "巡夜录", ok: true, reason: null },
        { name: "夜航船.navelstar", title: "夜航船", ok: true, reason: null },
      ] } },
    });
    render(<BackupRootPanel />);
    fireEvent.change(await screen.findByLabelText(BACKUP_ROOT_LABEL), { target: { value: "~/网盘/书" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("已保存。")).toBeInTheDocument();
    expect(calls.find((call) => call.method === "PUT")?.body).toBe(JSON.stringify({ backupRoot: "~/网盘/书" }));
    expect(screen.getByText("/Users/x/网盘/书")).toBeInTheDocument();
    expect(nowButton()).toBeEnabled();

    fireEvent.click(nowButton());
    expect(await screen.findByText("已备份 2 本。")).toBeInTheDocument();
    expect(runs(calls)).toHaveLength(1);
  });

  it("有一本没备成：照实说哪本、为什么（原因是后端那一句）", async () => {
    stub({
      get: [{ payload: SET }],
      run: { payload: { results: [
        { name: "坏书.navelstar", title: "坏书", ok: false, reason: "这本书打不开。" },
        { name: "巡夜录.navelstar", title: "巡夜录", ok: true, reason: null },
      ] } },
    });
    render(<BackupRootPanel />);
    fireEvent.click(await screen.findByRole("button", { name: BACKUP_NOW_LABEL }));
    expect(await screen.findByText("已备份 1 本，1 本未备份：《坏书》这本书打不开。")).toBeInTheDocument();
  });

  it("文件夹找不到：说一声、不拦保存、不去建；「立即备份」灰着说找不到", async () => {
    const calls = stub({ get: [{ payload: GONE }], put: { payload: GONE } });
    render(<BackupRootPanel />);
    expect(await screen.findByText(BACKUP_ROOT_MISSING)).toBeInTheDocument();
    expect(nowButton()).toBeDisabled();
    expect(screen.getByText("备份文件夹找不到，无法备份。")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText("已保存。")).toBeInTheDocument();
    expect(calls.map((call) => [call.method, call.url.endsWith("/settings/backup-root")])).toEqual([
      ["GET", true],
      ["PUT", true],
    ]);
  });

  it("点的时候文件夹刚被拔掉（后端 409）：说备份失败和原因，再问一次在不在，按钮跟着灰掉", async () => {
    stub({
      get: [{ payload: SET }, { payload: GONE }],
      run: { status: 409, payload: { error: "backup_root_missing", detail: "备份文件夹 /Volumes/备份盘/书 找不到。" } },
    });
    render(<BackupRootPanel />);
    fireEvent.click(await screen.findByRole("button", { name: BACKUP_NOW_LABEL }));
    await waitFor(() => expect(nowButton()).toBeDisabled());
    expect(screen.getByText("备份文件夹找不到，无法备份。")).toBeInTheDocument();
    expect(screen.getByText(BACKUP_ROOT_MISSING)).toBeInTheDocument();
  });

  it("保存失败：输入框里的字不清，说保存失败和原因", async () => {
    stub({ get: [{ payload: UNSET }], put: { status: 400, payload: { detail: "请填完整路径，比如 /Volumes/备份盘/书 或 ~/Dropbox/书" } } });
    render(<BackupRootPanel />);
    fireEvent.change(await screen.findByLabelText(BACKUP_ROOT_LABEL), { target: { value: "相对/路径" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByText(/^保存失败：/)).toBeInTheDocument();
    expect(input()).toHaveValue("相对/路径");
  });

  it("书架上的设置框：点「作品文件夹」，作品文件夹那一格下面就是备份文件夹这一格", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL) => {
        const url = String(request instanceof Request ? request.url : request);
        if (url.endsWith("/settings/works-root")) {
          return json(200, { worksRoot: "", effective: "/x/data", source: "default", exists: true, defaultPackageCount: 1 });
        }
        if (url.endsWith("/settings/backup-root")) return json(200, SET);
        if (url.endsWith("/settings/model")) return json(500, { detail: "不在这条测试里" });
        if (url.endsWith("/organizer/status")) return json(500, { detail: "不在这条测试里" });
        throw new Error(`没有预料到的请求：${url}`);
      }),
    );
    render(<SettingsModal onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    fireEvent.click(within(dialog).getByRole("button", { name: WORKS_CATEGORY_LABEL }));
    expect(await within(dialog).findByLabelText(WORKS_ROOT_LABEL)).toBeInTheDocument();
    expect(await within(dialog).findByLabelText(BACKUP_ROOT_LABEL)).toHaveValue("~/网盘/书");
    expect(within(dialog).getByRole("heading", { name: BACKUP_ROOT_TITLE })).toBeInTheDocument();
  });
});

describe("立即备份旁边那一句", () => {
  it("能不能点按存下来的那一份判断", () => {
    expect(backupNowBlocked(null)).toBeNull();
    expect(backupNowBlocked(UNSET)).toBe("先填写备份文件夹并保存，才能备份。");
    expect(backupNowBlocked({ backupRoot: "  ", exists: false })).toBe("先填写备份文件夹并保存，才能备份。");
    expect(backupNowBlocked(GONE)).toBe("备份文件夹找不到，无法备份。");
    expect(backupNowBlocked(SET)).toBeNull();
  });

  it("做完那一句：全成功、部分没成、书架上没书", () => {
    expect(backupRunSentence([{ title: "甲", ok: true, reason: null }])).toBe("已备份 1 本。");
    expect(
      backupRunSentence([
        { title: "甲", ok: false, reason: "没有写入备份文件夹的权限。" },
        { title: "乙", ok: false, reason: null },
        { title: "丙", ok: true, reason: null },
      ]),
    ).toBe("已备份 1 本，2 本未备份：《甲》没有写入备份文件夹的权限。《乙》备份失败。");
    expect(backupRunSentence([])).toBe("书架上没有书，没有可备份的。");
  });
});
