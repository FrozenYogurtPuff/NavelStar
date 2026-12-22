import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackupBook, BackupList } from "../api/backups";
import { ROSTER_LABEL } from "./library";
import {
  bookMenuLabel,
  copyMoment,
  defaultRestoreName,
  factsLine,
  initialFolder,
  restoreFailureMessage,
} from "./restore";
import { WorkHome } from "./WorkHome";

/**
 * 书架上「从备份恢复」（RESTORE，作者 12-22「全部修改。」清单第 21 条）：两处入口开同一个框，框里两步（左边哪一本、右边哪一份），恢复成一本新书，
 * 回到书架、新书那张卡亮出来、不打开它。桩是一个很小的后端（书单、备份文件夹那一格、三条恢复的路）。屏幕上的字逐字写在这儿，不只拿常量比。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const ORIGINAL: BackupBook = {
  folder: "巡夜录",
  title: "巡夜录",
  shelfName: "巡夜录.navelstar",
  copies: [
    { file: "巡夜录-20261209.zip", day: "2026-12-09", at: "2026-12-09T06:30:00Z", bytes: 3_355_443 },
    { file: "巡夜录-20261208.zip", day: "2026-12-08", at: "2026-12-08T01:05:00Z", bytes: 3_250_000 },
  ],
};
const GONE: BackupBook = {
  folder: "旧稿",
  title: "旧稿",
  shelfName: null,
  copies: [{ file: "旧稿-20261120.zip", day: "2026-11-20", at: "2026-11-20T10:00:00Z", bytes: 800 }],
};
const SET = { backupRoot: "/Volumes/备份盘/书", effective: "/Volumes/备份盘/书", exists: true };
const UNSET = { backupRoot: "", effective: "", exists: false };

function stub(options: {
  backupRoot?: Record<string, unknown>;
  books?: BackupBook[];
  onRestore?: (body: Record<string, unknown>) => Response;
} = {}) {
  const state = { packages: ["巡夜录.navelstar", "第二部.navelstar"] };
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ method, url, body });
      const [path, query = ""] = url.split("?");
      if (method === "GET" && path === "/api/packages") {
        return json(200, {
          packages: state.packages,
          current: null,
          details: state.packages.map((name) => ({
            name, title: name.replace(".navelstar", ""), chapterCount: 3, wordCount: 100, updatedAt: null, backup: { state: "never" },
          })),
        });
      }
      if (method === "GET" && path === "/api/settings/works-root") {
        return json(200, { worksRoot: "", effective: "/x/data", source: "default", exists: true, defaultPackageCount: 2 });
      }
      if (method === "GET" && path === "/api/settings/backup-root") return json(200, options.backupRoot ?? SET);
      if (method === "GET" && path === "/api/packages/backups") {
        return json(200, { state: "ok", detail: null, books: options.books ?? [ORIGINAL, GONE] } satisfies BackupList);
      }
      if (method === "GET" && path === "/api/packages/backups/copy") {
        const params = new URLSearchParams(query);
        if (params.get("file") === "巡夜录-20261208.zip") return json(200, { title: "巡夜录", volumeCount: 2, chapterCount: 12, wordCount: 35120 });
        if (params.get("file") === "旧稿-20261120.zip") return json(422, { error: "backup_damaged", detail: "备份文件已损坏，无法恢复。" });
        return json(200, { title: "巡夜录", volumeCount: 2, chapterCount: 13, wordCount: 36000 });
      }
      if (method === "POST" && path === "/api/packages/restore") {
        if (options.onRestore !== undefined) return options.onRestore(body ?? {});
        const name = `${String(body?.name)}.navelstar`;
        state.packages = [...state.packages, name].sort();
        return json(200, { name });
      }
      return json(404, { error: "not_stubbed", detail: url });
    }),
  );
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

async function shelf() {
  const list = await screen.findByRole("list", { name: ROSTER_LABEL });
  await within(list).findByRole("button", { name: /^巡夜录/ });
  return list;
}

async function backupRootRead(calls: Call[]) {
  await waitFor(() => expect(calls.some((call) => call.url === "/api/settings/backup-root")).toBe(true));
  await act(async () => {
    await Promise.resolve();
  });
}

describe("restore.ts", () => {
  it("名字默认「<书名>（<月>-<日> 备份）」，月日是那一份文件名上的日子", () => {
    expect(defaultRestoreName(ORIGINAL, ORIGINAL.copies[1])).toBe("巡夜录（12-08 备份）");
  });

  it("打开时停在哪一本：从菜单开的停在认它的那一本，认不到是 null；书架头上开的停在第一本", () => {
    const list: BackupList = { state: "ok", detail: null, books: [GONE, ORIGINAL] };
    expect(initialFolder(list, "巡夜录.navelstar")).toBe("巡夜录");
    expect(initialFolder(list, "第二部.navelstar")).toBeNull();
    expect(initialFolder(list, null)).toBe("旧稿");
    expect(initialFolder({ ...list, books: [] }, null)).toBeNull();
  });

  it("一份的时刻：今年的写月日时分，往年的带年份；几卷几章多少字", () => {
    const at = new Date(2026, 11, 8, 9, 5);
    const copy = { file: "x", day: "2026-12-08", at: at.toISOString(), bytes: 1 };
    expect(copyMoment(copy, new Date(2026, 11, 23))).toBe("12月8日 09:05");
    expect(copyMoment(copy, new Date(2027, 0, 2))).toBe("2026年12月8日 09:05");
    expect(factsLine({ title: "x", volumeCount: 2, chapterCount: 12, wordCount: 35120 })).toBe("2 卷 · 12 章 · 35120 字");
  });

  it("恢复失败：后端那句原样（前面加「恢复失败：」）；400 的英文不上屏", () => {
    expect(restoreFailureMessage({ ok: false, failure: { kind: "name_taken", detail: "这个名字已经有一部作品了，换一个。" } }))
      .toBe("恢复失败：这个名字已经有一部作品了，换一个。");
    expect(restoreFailureMessage({ ok: false, failure: { kind: "http_400", detail: "package name must be a visible name" } }))
      .toBe("恢复失败：服务未接受这个名称。");
  });
});

describe("书架上的两处入口", () => {
  it("没设备份文件夹：书架头上那一颗和书菜单里那一项都灰着，旁边说「未设置备份文件夹」", async () => {
    const calls = stub({ backupRoot: UNSET });
    render(<WorkHome onOpened={() => {}} />);
    const list = await shelf();
    await backupRootRead(calls);
    const entry = screen.getByRole("button", { name: "从备份恢复…" });
    expect(entry).toBeDisabled();
    expect(entry).toHaveAccessibleDescription("未设置备份文件夹");
    fireEvent.click(within(list).getByRole("button", { name: bookMenuLabel("巡夜录") }));
    const item = screen.getByRole("menuitem", { name: "从备份恢复…" });
    expect(item).toBeDisabled();
    expect(item).toHaveAccessibleDescription("未设置备份文件夹");
    expect(calls.some((call) => call.url.startsWith("/api/packages/backups"))).toBe(false);
  });

  it("书架头上那一颗：左边每一本（书架上没有的标出来），右边各份新的在前；点中一份说几卷几章多少字；恢复成新书、回到书架、那张卡亮出来、不打开", async () => {
    const calls = stub();
    const opened = vi.fn();
    render(<WorkHome onOpened={opened} />);
    await shelf();
    await backupRootRead(calls);
    fireEvent.click(screen.getByRole("button", { name: "从备份恢复…" }));
    const dialog = await screen.findByRole("dialog", { name: "从备份恢复" });
    const books = await within(dialog).findByRole("radiogroup", { name: "备份里的作品" });
    expect(within(books).getAllByRole("radio").map((one) => one.textContent)).toEqual(["巡夜录", "旧稿书架上没有"]);
    expect(within(books).getByRole("radio", { name: "巡夜录" })).toHaveAttribute("aria-checked", "true");
    const copies = within(dialog).getByRole("radiogroup", { name: "备份时间" });
    const rows = within(copies).getAllByRole("radio");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("aria-checked", "true");
    expect(rows[0].textContent).toContain("3.2 MB");
    const name = within(dialog).getByRole("textbox", { name: "恢复为" });
    expect(name).toHaveValue("巡夜录（12-09 备份）");
    expect(await within(dialog).findByText("2 卷 · 13 章 · 36000 字")).toBeInTheDocument();
    fireEvent.click(rows[1]);
    expect(await within(dialog).findByText("2 卷 · 12 章 · 35120 字")).toBeInTheDocument();
    expect(name).toHaveValue("巡夜录（12-08 备份）");
    expect(within(dialog).getByText("恢复为一部新作品，不会覆盖现有作品。")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "恢复" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "从备份恢复" })).toBeNull());
    const restore = calls.find((call) => call.method === "POST" && call.url === "/api/packages/restore");
    expect(restore?.body).toEqual({ folder: "巡夜录", file: "巡夜录-20261208.zip", name: "巡夜录（12-08 备份）" });
    expect(await screen.findByRole("status")).toHaveTextContent("已恢复为「巡夜录（12-08 备份）」。");
    const card = await waitFor(() => {
      const found = document.querySelector('[data-book-card="巡夜录（12-08 备份）.navelstar"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(card).toHaveAttribute("data-just-restored");
    expect(document.querySelectorAll("[data-just-restored]")).toHaveLength(1);
    expect(opened).not.toHaveBeenCalled();
    expect(calls.some((call) => call.url === "/api/packages/select")).toBe(false);
  });

  it("书的菜单：框停在这一本；这一本还没备份过就说一句；点中坏了的那一份说原因、「恢复」按不下去", async () => {
    const calls = stub();
    render(<WorkHome onOpened={() => {}} />);
    const list = await shelf();
    await backupRootRead(calls);
    fireEvent.click(within(list).getByRole("button", { name: bookMenuLabel("巡夜录") }));
    fireEvent.click(screen.getByRole("menuitem", { name: "从备份恢复…" }));
    let dialog = await screen.findByRole("dialog", { name: "从备份恢复" });
    const books = await within(dialog).findByRole("radiogroup", { name: "备份里的作品" });
    expect(within(books).getByRole("radio", { name: "巡夜录" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(books).getByRole("radio", { name: /旧稿/ }));
    expect(await within(dialog).findByText("备份文件已损坏，无法恢复。")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "恢复" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(within(list).getByRole("button", { name: bookMenuLabel("第二部") }));
    fireEvent.click(screen.getByRole("menuitem", { name: "从备份恢复…" }));
    dialog = await screen.findByRole("dialog", { name: "从备份恢复" });
    expect(await within(dialog).findByText("「第二部」还没有备份。")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "恢复" })).toBeDisabled();
  });

  it("改过的名字换一份时不被盖掉；名字有毛病说那一句、按不下去；后端拒了照实说、框留着", async () => {
    const calls = stub({ onRestore: () => json(409, { error: "name_taken", detail: "这个名字已经有一部作品了，换一个。" }) });
    render(<WorkHome onOpened={() => {}} />);
    await shelf();
    await backupRootRead(calls);
    fireEvent.click(screen.getByRole("button", { name: "从备份恢复…" }));
    const dialog = await screen.findByRole("dialog", { name: "从备份恢复" });
    const name = await within(dialog).findByRole("textbox", { name: "恢复为" });
    fireEvent.change(name, { target: { value: "a/b" } });
    expect(within(dialog).getByText(/名字里不能有斜杠/)).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "恢复" })).toBeDisabled();
    fireEvent.change(name, { target: { value: "第二部" } });
    fireEvent.click(within(within(dialog).getByRole("radiogroup", { name: "备份时间" })).getAllByRole("radio")[1]);
    expect(name).toHaveValue("第二部");
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复" }));
    expect(await within(dialog).findByText("恢复失败：这个名字已经有一部作品了，换一个。")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "从备份恢复" })).toBeInTheDocument();
  });

  it("备份文件夹找不到：框里照后端那句说", async () => {
    const calls = stub();
    render(<WorkHome onOpened={() => {}} />);
    await shelf();
    await backupRootRead(calls);
    const original = vi.mocked(fetch).getMockImplementation();
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input) === "/api/packages/backups"
        ? json(200, { state: "missing", detail: "备份文件夹 /Volumes/备份盘/书 找不到。请确认磁盘已连接、路径没有变，或者换一个文件夹。", books: [] })
        : original!(input, init),
    );
    fireEvent.click(screen.getByRole("button", { name: "从备份恢复…" }));
    const dialog = await screen.findByRole("dialog", { name: "从备份恢复" });
    expect(await within(dialog).findByText(/备份文件夹 \/Volumes\/备份盘\/书 找不到/)).toBeInTheDocument();
  });
});
