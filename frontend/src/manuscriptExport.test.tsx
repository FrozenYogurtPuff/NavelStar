import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import {
  DEFAULT_MANUSCRIPT_EXPORT,
  exportVolumeRows,
  fitManuscriptExportChoice,
  loadManuscriptExportChoice,
  MANUSCRIPT_EXPORT_ACTION,
  MANUSCRIPT_EXPORT_CONFIRM,
  MANUSCRIPT_EXPORT_KEY,
  manuscriptExportMessage,
  manuscriptExportProblem,
  manuscriptExportQuery,
  manuscriptFallbackFilename,
} from "./manuscriptExport";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";
import { railButton } from "./variants/railTestKit";

/**
 * 「导出整书」从菜单里那颗按钮点到底的验收。
 *
 * 这一格里问的不是「按钮画出来了没有」，而是三件在真机上会伤到作者的事——
 *
 *  1. 那条路真的打到了 `GET /export/manuscript`，交给浏览器的是**取回来的那份
 *     字节**，不是前端自己拼的什么；
 *  2. 存下去的文件名来自后端 `Content-Disposition` 的 `filename*`，**不是**前端手
 *     上那个 `work.title`——两者不一致的时候（作者刚改完名还没落盘、`?package=`
 *     指着另一个包），拿前端那份拼出来的名字会指着一部并不是这份字节的作品；
 *  3. 失败时后端那句中文原样到作者眼前，而且**磁盘上什么都不多出来**。
 */

/** 后端手上那一份的书名。**故意和 `fixture` 里的「巡夜录」不同名。** */
const BACKEND_TITLE = "青绫记";

/**
 * `app.py` 那条路由真发出来的头：ASCII 那半永远是 `manuscript.txt`（给读不懂
 * RFC 5987 的浏览器兜底），`filename*` 那半才是书名。这里写的是**百分号编码后的字
 * 面量**，不是 `encodeURIComponent(BACKEND_TITLE)` ——用编码函数去造再用解码函数去
 * 读，测的就只剩「这两个函数互逆」了。
 */
const DISPOSITION = `attachment; filename="manuscript.txt"; filename*=UTF-8''%E9%9D%92%E7%BB%AB%E8%AE%B0.txt`;

/** 后端渲染出来的那份正文。整书 = 作品名 + 卷名 + 章名 + 正文，别的一个字没有。 */
const MANUSCRIPT = `${BACKEND_TITLE}\n\n卷一 · 青绫\n\n第一章 雨停\n\n雨停了。\n`;

const plain = (disposition?: string) =>
  new Response(MANUSCRIPT, {
    status: 200,
    headers: {
      "Content-Type": "text/plain",
      ...(disposition === undefined ? {} : { "Content-Disposition": disposition }),
    },
  });

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

type Call = { method: string; url: string };

/** 存下来的那几次「浏览器，把这个存到磁盘上」。 */
const saved: { download: string; blob: Blob }[] = [];

/**
 * jsdom 里没有 `URL.createObjectURL`，`<a>` 也点不出一次真的下载。桩掉的同时把
 * 「浏览器被要求存了什么」记下来——连同那份 `Blob` 本身，因为「交出去的是不是取回
 * 来的那份字节」只有在这里才问得到。
 */
type ObjectURLs = {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};

function stubExport(onExport: () => Response = () => plain(DISPOSITION)) {
  const calls: Call[] = [];
  let handing: Blob | null = null;

  const urls = URL as unknown as ObjectURLs;
  urls.createObjectURL = vi.fn((blob: Blob) => {
    handing = blob;
    return "blob:navelstar-test";
  });
  urls.revokeObjectURL = vi.fn();
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      if (handing !== null) saved.push({ download: this.download, blob: handing });
    });

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      if (method === "GET" && /\/export\/manuscript(\?|$)/.test(url)) return onExport();
      // 别的都不是这一格的事（挂载时那几次读）。抛出去会被 `attempt()` 认成
      // 「连不上本机服务」，界面照样渲染得出来。
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { calls, click };
}

afterEach(() => {
  const urls = URL as unknown as ObjectURLs;
  delete urls.createObjectURL;
  delete urls.revokeObjectURL;
  saved.length = 0;
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** 从顶栏一路点到「导出整书」按下去为止。 */
function exportFromMenu() {
  render(
    <SessionProvider work={work} initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(railButton("更多"));
  fireEvent.click(
    screen.getByRole("button", { name: `${MANUSCRIPT_EXPORT_ACTION}…` }),
  );
  // EXPORTUSE：先开小框，缺省 TXT、整本、一个文件；点「导出」才发。
  fireEvent.click(
    within(screen.getByRole("dialog", { name: MANUSCRIPT_EXPORT_ACTION })).getByRole("button", { name: MANUSCRIPT_EXPORT_CONFIRM }),
  );
}

describe("导出整书 · 从菜单点到底", () => {
  it("打的是 GET /export/manuscript，交给浏览器的就是取回来的那份字节", async () => {
    const { calls, click } = stubExport();

    exportFromMenu();

    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls).toContainEqual({ method: "GET", url: "/api/export/manuscript" });
    expect(saved).toHaveLength(1);
    // 存下去的是后端渲染的那一份，不是前端照着 `work` 自己拼的一份。
    await expect(saved[0].blob.text()).resolves.toBe(MANUSCRIPT);
  });

  it("存下去的名字来自后端的 filename*，不是前端手上那个书名", async () => {
    stubExport();

    exportFromMenu();

    await waitFor(() => expect(saved).toHaveLength(1));
    // 后端那份叫《青绫记》，前端屏幕上这部叫《巡夜录》。两者不一致时，作者手里那个
    // 文件必须叫后端那个名字——它才是这份字节里真正写着的那部作品。
    expect(work.title).not.toBe(BACKEND_TITLE);
    expect(saved[0].download).toBe(`${BACKEND_TITLE}.txt`);
    // 而且是解码之后的中文，不是 `%E9%9D%92…` 那一串。
    expect(saved[0].download).not.toContain("%");
  });

  it("那句回执把文件名说出来——作者只能靠它在下载目录里认这个文件", async () => {
    stubExport();

    exportFromMenu();

    expect(
      await screen.findByText(`已经把整书交给浏览器下载：${BACKEND_TITLE}.txt。`),
    ).toBeInTheDocument();
  });

  it("后端没给 filename* 就退回 manuscript.txt，不去读 ASCII 那半", async () => {
    // ASCII 那半在这里故意换成了另一个名字（头里只塞得下 Latin-1，所以用拼音；真
    // 机上它永远是 `manuscript.txt`）。读它等于永远读不到书名——所以这一格根本不读
    // 它，而这一条就是那个「不读」。
    stubExport(() => plain('attachment; filename="xunyelu.txt"'));

    exportFromMenu();

    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0].download).toBe("manuscript.txt");
  });

  it("导出失败时说出后端那句话，磁盘上一个文件都不多出来", async () => {
    const { click } = stubExport(() =>
      json(404, { error: "package_not_found", detail: "这个作品包已经不在原来的位置" }),
    );

    exportFromMenu();

    expect(
      await screen.findByText(
        "导出整书失败：这个作品包已经不在原来的位置。作品未改动。",
      ),
    ).toBeInTheDocument();
    // 走 `<a href="/api/export/manuscript">` 直接下载的话，作者这时手里会多一个装着
    // 一行 JSON 的 .txt，而且什么提示都没有。
    expect(click).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });
});

describe("导出整书 · 那句话怎么说", () => {
  const failed = (kind: string, detail: string) =>
    manuscriptExportMessage({ ok: false, failure: { kind, detail } });

  it("连不上的时候说的是「后端没起来」，不是把异常原文倒给作者", () => {
    expect(failed("unreachable", "Failed to fetch")).toBe(
      "导出整书失败：无法连接本机服务。作品未改动。",
    );
  });

  it("包读不出来的那两句，后端的中文原样交出去", () => {
    expect(failed("unsupported_schema", "这个包是更新版本的程序写的")).toContain(
      "这个包是更新版本的程序写的",
    );
  });

  it("没见过的错也带上状态码——那是作者唯一能拿去问的东西", () => {
    expect(failed("http_500", "Internal Server Error")).toBe(
      "导出整书失败：请求失败（500），请重试。作品未改动。",
    );
  });
});

describe("导出整书 · 那个小框（EXPORTUSE）", () => {
  const openDialog = () => {
    render(
      <SessionProvider work={work} initialSurface="world">
        <VariantA />
      </SessionProvider>,
    );
    fireEvent.click(railButton("更多"));
    fireEvent.click(screen.getByRole("button", { name: `${MANUSCRIPT_EXPORT_ACTION}…` }));
    return screen.getByRole("dialog", { name: MANUSCRIPT_EXPORT_ACTION });
  };

  it("缺省 TXT、整本、一个文件；不点「导出」什么都不发", () => {
    const { calls } = stubExport();
    const dialog = openDialog();
    expect(within(dialog).getByRole("radio", { name: "TXT" })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "整本" })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "一个文件" })).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog", { name: MANUSCRIPT_EXPORT_ACTION })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.url.includes("/export/manuscript"))).toEqual([]);
  });

  it("选 Word、每章一个文件：发 format=docx&files=chapters，没名字时兜底 manuscript.zip；下次打开还是这一样", async () => {
    const { calls } = stubExport(() => plain());
    let dialog = openDialog();
    fireEvent.click(within(dialog).getByRole("radio", { name: "Word" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "每章一个文件" }));
    expect(within(dialog).getByText("每章一个文件时，下载的是 ZIP 压缩包。")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: MANUSCRIPT_EXPORT_CONFIRM }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(calls).toContainEqual({ method: "GET", url: "/api/export/manuscript?format=docx&files=chapters" });
    expect(saved[0].download).toBe("manuscript.zip");
    expect(JSON.parse(window.localStorage.getItem(MANUSCRIPT_EXPORT_KEY) ?? "null")).toMatchObject({ format: "docx", files: "chapters" });

    fireEvent.click(railButton("更多"));
    fireEvent.click(screen.getByRole("button", { name: `${MANUSCRIPT_EXPORT_ACTION}…` }));
    dialog = screen.getByRole("dialog", { name: MANUSCRIPT_EXPORT_ACTION });
    expect(within(dialog).getByRole("radio", { name: "Word" })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "每章一个文件" })).toBeChecked();
  });

  it("选章节：章号越界时「导出」灰着、说出范围；改对了发 scope=range&start&end", async () => {
    const { calls } = stubExport();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole("radio", { name: "选章节" }));
    const total = work.chapters.length;
    fireEvent.change(within(dialog).getByLabelText("到第几章"), { target: { value: String(total + 1) } });
    expect(within(dialog).getByRole("button", { name: MANUSCRIPT_EXPORT_CONFIRM })).toBeDisabled();
    expect(within(dialog).getByText(`章号要在 1 到 ${total} 之间`)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("从第几章"), { target: { value: "2" } });
    fireEvent.change(within(dialog).getByLabelText("到第几章"), { target: { value: String(total) } });
    fireEvent.click(within(dialog).getByRole("button", { name: MANUSCRIPT_EXPORT_CONFIRM }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(calls).toContainEqual({ method: "GET", url: `/api/export/manuscript?scope=range&start=2&end=${total}` });
  });

  it("选卷：列出这本书的卷（带全书卷号），一卷都不勾不能导", async () => {
    const { calls } = stubExport();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole("radio", { name: "选卷" }));
    const rows = exportVolumeRows(work);
    const boxes = within(dialog).getAllByRole("checkbox");
    expect(boxes).toHaveLength(rows.length);
    for (const box of boxes) if ((box as HTMLInputElement).checked) fireEvent.click(box);
    expect(within(dialog).getByText("至少选一卷")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: new RegExp(rows[0].label) }));
    fireEvent.click(within(dialog).getByRole("button", { name: MANUSCRIPT_EXPORT_CONFIRM }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(calls).toContainEqual({ method: "GET", url: `/api/export/manuscript?scope=volumes&volumes=${rows[0].id}` });
  });
});

describe("导出整书 · 选项怎么换算", () => {
  const volumes = [
    { id: "b", number: 2, title: "", label: "第2卷", chapters: 1 },
    { id: "a", number: 1, title: "上", label: "第1卷 上", chapters: 2 },
  ];

  it("缺省那一种发的就是原来那一条，一个查询参数都不带", () => {
    expect(manuscriptExportQuery(DEFAULT_MANUSCRIPT_EXPORT)).toBe("");
    expect(manuscriptExportQuery({ ...DEFAULT_MANUSCRIPT_EXPORT, volumeIds: ["a"], start: 2, end: 3 })).toBe("");
    expect(manuscriptFallbackFilename(DEFAULT_MANUSCRIPT_EXPORT)).toBe("manuscript.txt");
    expect(manuscriptFallbackFilename({ format: "docx", files: "one" })).toBe("manuscript.docx");
  });

  it("卷号按排布（position）算，同后端", () => {
    const rows = exportVolumeRows({
      volumes: [{ id: "x", position: 1, title: "下" }, { id: "y", position: 0, title: "" }],
      chapters: [{ volumeId: "x" }, { volumeId: "x" }, { volumeId: null }],
    });
    expect(rows.map((row) => [row.id, row.label, row.chapters])).toEqual([["y", "第1卷", 0], ["x", "第2卷 下", 2]]);
  });

  it("上次选的放到这本书上：没了的卷去掉、章号夹进范围、没有卷就回整本", () => {
    const fitted = fitManuscriptExportChoice({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "volumes", volumeIds: ["gone", "b"], start: 0, end: 99 }, volumes, 3);
    expect(fitted).toMatchObject({ scope: "volumes", volumeIds: ["b"], start: 1, end: 3 });
    expect(fitManuscriptExportChoice({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "volumes", volumeIds: ["gone"] }, volumes, 3).volumeIds).toEqual(["b", "a"]);
    expect(fitManuscriptExportChoice({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "volumes" }, [], 3).scope).toBe("all");
    expect(fitManuscriptExportChoice({ ...DEFAULT_MANUSCRIPT_EXPORT, start: 3, end: 2 }, volumes, 3)).toMatchObject({ start: 1, end: 3 });
  });

  it("存坏了的那几格回缺省", () => {
    const storage = (text: string | null) => ({ getItem: () => text });
    expect(loadManuscriptExportChoice(storage(null))).toEqual(DEFAULT_MANUSCRIPT_EXPORT);
    expect(loadManuscriptExportChoice(storage("{not json"))).toEqual(DEFAULT_MANUSCRIPT_EXPORT);
    expect(loadManuscriptExportChoice(storage(JSON.stringify({ format: "pdf", files: "chapters", scope: 3, start: 1.5 })))).toEqual({
      ...DEFAULT_MANUSCRIPT_EXPORT,
      files: "chapters",
    });
  });

  it("导不了的说出为什么", () => {
    expect(manuscriptExportProblem({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "volumes", volumeIds: [] }, 3)).toBe("至少选一卷");
    expect(manuscriptExportProblem({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "range", start: 2, end: 1 }, 3)).toBe("章号要在 1 到 3 之间");
    expect(manuscriptExportProblem({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "range", start: null, end: 3 }, 3)).toBe("章号要在 1 到 3 之间");
    expect(manuscriptExportProblem({ ...DEFAULT_MANUSCRIPT_EXPORT, files: "chapters" }, 0)).toBe("这本书还没有章节");
    expect(manuscriptExportProblem({ ...DEFAULT_MANUSCRIPT_EXPORT, scope: "range", start: 1, end: 3 }, 3)).toBeNull();
  });
});
