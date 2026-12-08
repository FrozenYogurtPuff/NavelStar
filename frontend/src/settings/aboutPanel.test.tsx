import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AboutPanel } from "./AboutPanel";
import { ABOUT_DEV_VERSION, ABOUT_LOAD_FAILED, ABOUT_NO_NOTES, categoriesFor, SETTINGS_PAGE_GROUPS, settingsCategoryMatches } from "./panel";
import { SettingsModal } from "./SettingsModal";

/*
  设置 →「关于」（EXP-BATCH46 第 2 条，作者 12-08 批：「设置里加一页『关于』：版本号 + 更新说明」）。说明用协作栏那套 Markdown 画（`agent/markdown.tsx`）。
  回包形状照生成的 `AppChangelogResponse`（`GET /app/changelog`）；真后端那一头在 pytest `test_sample_book_and_changelog.py`。
*/

function stubChangelog(body: unknown, status = 200) {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      urls.push(url);
      if (url.endsWith("/app/changelog")) {
        return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      }
      // 书架上的设置框开着别的面板时会读别的：这里只问「关于」那一页。
      return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
    }),
  );
  return urls;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const NOTES = "# 这一版\n\n- 书架上可以**打开示例书**了\n- 升级提示后面多了「看看改了什么」\n";

describe("关于", () => {
  it("版本号、更新说明（Markdown 画出来：标题、粗体、列表，标记不露在字里）", async () => {
    stubChangelog({ version: "20261209-1a2b3c4", changelog: NOTES });
    render(<AboutPanel />);
    const version = await screen.findByText("20261209-1a2b3c4");
    expect(version).toHaveAttribute("data-about-version");
    const notes = screen.getByRole("region", { name: "更新说明" });
    expect(notes.querySelector("h4, h5, h6")?.textContent).toBe("这一版");
    expect(notes.querySelector("strong")?.textContent).toBe("打开示例书");
    expect(within(notes).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "书架上可以打开示例书了",
      "升级提示后面多了「看看改了什么」",
    ]);
    expect(notes.textContent).not.toMatch(/#|\*\*/);
    expect(screen.queryByText(ABOUT_NO_NOTES)).toBeNull();
  });

  it("开发时（dev、没有说明）：版本印「开发版」，说明那一节说没有", async () => {
    stubChangelog({ version: "dev", changelog: "" });
    render(<AboutPanel />);
    expect(await screen.findByText(ABOUT_DEV_VERSION)).toBeInTheDocument();
    expect(screen.getByText(ABOUT_NO_NOTES)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "更新说明" }).querySelector("[data-release-notes]")).toBeNull();
  });

  it("读不到：说读不到，不编版本号", async () => {
    stubChangelog({ error: "boom" }, 500);
    render(<AboutPanel />);
    expect(await screen.findByText(ABOUT_LOAD_FAILED)).toBeInTheDocument();
    expect(screen.queryByText(ABOUT_DEV_VERSION)).toBeNull();
  });

  it("是通用那一组的最后一类；书架、书里都有；搜「版本」「更新说明」都找得到它", () => {
    const general = SETTINGS_PAGE_GROUPS.find((group) => group.key === "general");
    expect(general?.ids.at(-1)).toBe("about");
    for (const scope of ["home", "work"] as const) {
      expect(categoriesFor(scope).map((category) => category.id)).toContain("about");
    }
    const about = categoriesFor("home").find((category) => category.id === "about");
    if (about === undefined) throw new Error("书架上没有「关于」");
    expect(about.label).toBe("关于");
    expect(settingsCategoryMatches(about, "版本")).toBe(true);
    expect(settingsCategoryMatches(about, "更新说明")).toBe(true);
  });

  it("书架上的设置框：左边有「关于」，点了右边是版本号和说明", async () => {
    const urls = stubChangelog({ version: "20261209-1a2b3c4", changelog: NOTES });
    render(<SettingsModal initialCategory="works" onClose={() => undefined} />);
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(within(dialog).getByRole("navigation", { name: "设置分类" })).getByRole("button", { name: "关于" }));
    expect(await within(dialog).findByText("20261209-1a2b3c4")).toBeInTheDocument();
    expect(urls.filter((url) => url.endsWith("/app/changelog"))).toHaveLength(1);
  });
});
