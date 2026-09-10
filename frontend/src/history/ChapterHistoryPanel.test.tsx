import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChapterHistoryEntry } from "../api/writes";
import { ChapterHistoryPanel } from "./ChapterHistoryPanel";

/**
 * 面板这一层的测试。**每一句话的措辞已经在 `chapterVersions.test.ts` 里钉住了**，
 * 这里只问组件独有的三件事——按那一格要回答的三个问题各一条：
 *
 *  1. 列表：请求发到哪一条路由、哪些行画得出来。
 *  2. 差异：点开一行才去取那一份的正文，取回来画的是同一种对照。
 *  3. 拿回：确认之后**真的走 `saveChapterText`**，也就是一笔
 *     `PUT /chapters/{id}/text`，body 里装的是那一份的正文。
 *
 * 第 3 条是这一格唯一会改到作者稿子的动作，所以它守的不是「屏幕上出现了一句话」，
 * 而是「线上真的发出了那一笔、而且发的是那段字」。
 */

type Call = { url: string; method: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function stubService(respond: (call: Call) => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const call: Call = {
        url: String(input),
        method: (init?.method ?? "GET").toUpperCase(),
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      return respond(call);
    }),
  );
  return calls;
}

const at = (month: number, day: number, hour: number, minute: number): string =>
  new Date(new Date().getFullYear(), month - 1, day, hour, minute).toISOString();

const entry = (
  over: Partial<ChapterHistoryEntry> & { versionId: string },
): ChapterHistoryEntry => ({
  createdAt: at(1, 2, 9, 30),
  label: "会话开始前",
  source: "session",
  presence: "present",
  title: "第一章 青绫抵司",
  length: 5,
  readable: true,
  ...over,
});

const manual = entry({
  versionId: "m1",
  source: "manual",
  label: "改结局之前",
  createdAt: at(1, 3, 21, 14),
});
const auto = entry({ versionId: "a1" });

/** 那一份里这一章的正文。屏幕上现在是「青绫抵司，天未亮。」，比它多一截。 */
const OLD_TEXT = "青绫抵司。";
const NOW_TEXT = "青绫抵司，天未亮。";

/** 缺省服务：列表两条，点开哪一份都回 `OLD_TEXT`，写回去成功。可按 URL 覆盖。 */
function service(over: (call: Call) => Response | null = () => null) {
  return stubService((call) => {
    const custom = over(call);
    if (custom !== null) return custom;
    if (call.method === "GET" && call.url.endsWith("/chapters/c1/history")) {
      return json(200, [manual, auto]);
    }
    if (call.method === "GET" && call.url.includes("/chapters/c1/history/")) {
      return json(200, { ...manual, text: OLD_TEXT });
    }
    if (call.method === "PUT" && call.url.endsWith("/chapters/c1/text")) {
      return json(200, { revision: 7 });
    }
    throw new Error(`没有预料到的请求 ${call.method} ${call.url}`);
  });
}

function open(onRestored: (message: string) => void = () => {}) {
  render(
    <ChapterHistoryPanel
      chapterId="c1"
      chapterName="第一章 青绫抵司"
      currentText={NOW_TEXT}
      onClose={() => {}}
      onRestored={onRestored}
    />,
  );
}

const panel = () => screen.getByRole("dialog", { name: "这一章的历史" });

// ---------------------------------------------------------------------------
// 问题一：有哪些份
// ---------------------------------------------------------------------------

describe("列表", () => {
  it("开面板就去问这一章的历史，手动的画出来、自动的默认折叠", async () => {
    const calls = service();
    open();

    expect(await screen.findByText("改结局之前")).toBeInTheDocument();
    // 问的是章级那一条路由，不是作品级的 `/history`。
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /api/chapters/c1/history",
    ]);

    expect(screen.queryByText("会话开始前")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: /自动存下的（1 份）/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(screen.getByText("会话开始前")).toBeInTheDocument();
  });

  /**
   * 红过：把顶上那句 `view.notice` 不画，
   * `AssertionError: expected '这一章的历史第一章 青绫抵司×你自己存的改结局之前1月3日 21:14那时…'`
   * `to contain '这一章在这 2 份存档里都不在场——它们都存在这一章写下之前。'`。
   */
  it("一份存档都没有和「都没有这一章」是两屏，后者照画列表", async () => {
    // 后端对不存在的章回的是 200 加一整张 absent 的清单，不是 404——所以这一屏
    // 必须能靠回包本身分辨，而不是靠状态码。
    service((call) =>
      call.url.endsWith("/chapters/c1/history")
        ? json(200, [
            { ...auto, presence: "absent", title: null, length: null },
            {
              ...manual,
              presence: "absent",
              title: null,
              length: null,
            },
          ])
        : null,
    );
    open();

    expect(await screen.findByText("改结局之前")).toBeInTheDocument();
    expect(panel().textContent ?? "").toContain(
      "这一章在这 2 份存档里都不在场——它们都存在这一章写下之前。",
    );
    // 「一份存档都没有」那一句不许出现在这一屏上。
    expect(panel().textContent ?? "").not.toContain("这部书还没有存下任何一份存档");
  });
});

// ---------------------------------------------------------------------------
// 问题二：那一份和现在差在哪
// ---------------------------------------------------------------------------

describe("差在哪", () => {
  /**
   * 红过：把 `className={markClass(part.kind)}` 换成一串手写的底色，
   * `AssertionError: expected 'text-[#2f6b41]' to be 'rounded bg-[#dff0e2] text-[#2f6b41]'`
   * ——这一条守的就是「没有新造第二种 diff 观感」。
   */
  it("点开一行才去取那一份的正文，取回来画成同一种对照", async () => {
    const calls = service();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "查看 改结局之前" }));

    await screen.findByText("那时 5 字，现在 9 字。");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /api/chapters/c1/history",
      "GET /api/chapters/c1/history/m1",
    ]);

    // 现在多出来的那一截标成 added，用的是 `diff.ts` 那一对底色——和设定卡的版本
    // 对照同一处 `markClass`，没有第二种观感。句号两边都有，所以它留在 `same` 里，
    // 长出来的只有中间这一截。
    const grown = screen.getByText("，天未亮");
    expect(grown.className).toBe("rounded bg-[#dff0e2] text-[#2f6b41]");
  });

  it("那一份读不出来时说读不出来，且不给「拿回这一章」", async () => {
    service((call) =>
      call.url.includes("/history/")
        ? json(200, {
            ...manual,
            readable: false,
            presence: "absent",
            title: null,
            length: null,
            text: null,
          })
        : null,
    );
    open();
    fireEvent.click(await screen.findByRole("button", { name: "查看 改结局之前" }));

    expect(
      await screen.findByText(
        "这个存档读不出来，看不到这一章那时的样子。你的稿子没有变。",
      ),
    ).toBeInTheDocument();
    // 没有正文就没有可写回去的东西——按钮不该在。
    expect(
      screen.queryByRole("button", { name: "拿回这一章" }),
    ).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// 问题三：拿回这一章
// ---------------------------------------------------------------------------

describe("拿回这一章", () => {
  /**
   * 这一格唯一改稿子的动作，守的是它**真的发生了、发的是那段字、走的是正文那条路**。
   *
   * 三处各红过一遍：
   *  - 把 `saveChapterText(chapterId, { text })` 整个换成本地假装成功
   *    （`const result = { ok: true, revision: 0 }`），
   *    `AssertionError: expected [] to deeply equal [ '/api/chapters/c1/text' ]`
   *    ——这一条就是「真的走了那条路」本身。
   *  - 把 body 换成 `{ text: currentText }`，
   *    `AssertionError: expected { text: '青绫抵司，天未亮。' } to deeply equal`
   *    `{ text: '青绫抵司。' }`。
   *  - 把「点了先弹确认」改成「点了就写」，
   *    `TestingLibraryElementError: Unable to find an accessible element with the`
   *    `role "dialog" and name "拿回这一章确认"`。
   */
  it("确认之后真的走 saveChapterText，body 里装的是那一份的正文", async () => {
    const seen: string[] = [];
    const calls = service();
    open((message) => seen.push(message));

    fireEvent.click(await screen.findByRole("button", { name: "查看 改结局之前" }));
    fireEvent.click(await screen.findByRole("button", { name: "拿回这一章" }));

    // 确认框里必须写着现在的多少字会没。
    const confirm = screen.getByRole("dialog", { name: "拿回这一章确认" });
    expect(confirm.textContent ?? "").toContain(
      "现在这一章的 9 字会被整段覆盖，换成那一份的 5 字。",
    );

    // 还没点确认之前，一笔写入都不许发出去。
    expect(calls.some((call) => call.method === "PUT")).toBe(false);

    fireEvent.click(
      within(confirm).getByRole("button", { name: "拿回这一章" }),
    );

    await waitFor(() => expect(seen).toHaveLength(1));
    const wrote = calls.filter((call) => call.method === "PUT");
    expect(wrote.map((call) => call.url)).toEqual(["/api/chapters/c1/text"]);
    expect(wrote[0]?.body).toEqual({ text: OLD_TEXT });
    expect(seen[0]).toContain("已经把这一章换回");
  });

  /**
   * 红过：同上那条「点了就写」的改动，这一条报的是
   * `TestingLibraryElementError: Unable to find an accessible element with the role`
   * `"button" and name "取消"`。
   */
  it("不确认就一个字都不动", async () => {
    const calls = service();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "查看 改结局之前" }));
    fireEvent.click(await screen.findByRole("button", { name: "拿回这一章" }));
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    expect(
      screen.queryByRole("dialog", { name: "拿回这一章确认" }),
    ).not.toBeInTheDocument();
    expect(calls.some((call) => call.method === "PUT")).toBe(false);
  });

  /**
   * 红过：把 `onRestored(message)` 挪到 `if (result.ok)` 外面，
   * `AssertionError: expected [ '没能换回去：连不上本机服务（后端没起来？）。这一章一个字都没动。' ]`
   * `to deeply equal []`。
   */
  it("没换成时说清一个字都没动，也不通知外面去换本地状态", async () => {
    const seen: string[] = [];
    service((call) =>
      call.method === "PUT"
        ? json(503, { error: "backend_unreachable", detail: "没起来" })
        : null,
    );
    open((message) => seen.push(message));

    fireEvent.click(await screen.findByRole("button", { name: "查看 改结局之前" }));
    fireEvent.click(await screen.findByRole("button", { name: "拿回这一章" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "拿回这一章确认" })).getByRole(
        "button",
        { name: "拿回这一章" },
      ),
    );

    expect(await screen.findByRole("status")).toHaveTextContent(
      "这一章一个字都没动。",
    );
    // `onRestored` 是「去把屏幕上那一份换掉」的信号。没换成还发，等于凭空丢草稿。
    expect(seen).toEqual([]);
  });
});
