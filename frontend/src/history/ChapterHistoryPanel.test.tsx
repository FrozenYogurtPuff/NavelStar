import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChapterHistoryEntry, HistoryVersion } from "../api/writes";
import { ChapterHistoryPanel } from "./ChapterHistoryPanel";
import { HistoryPanel } from "./HistoryPanel";

/**
 * 面板这一层的测试。**每一句话的措辞已经在 `chapterVersions.test.ts` 里钉住了**，
 * 这里只问组件独有的事——先是装着这一切的那具壳子，再按那一格要回答的三个问题各一条：
 *
 *  0. 壳子：右贴边那具抽屉、盖满整屏的遮罩、点外面关得掉、点里面关不掉。作者
 *     2026-09-10 点名保下来的就是**这具壳子的样子**，所以它自己也得有守卫；那一段
 *     里有两条在断言类名字符串，为什么只能这么写写在那一段上。
 *  1. 列表：请求发到哪一条路由、哪些行画得出来。
 *  2. 差异：点开一行才去取那一份的正文，取回来画的是同一种对照。
 *  3. 拿回：确认之后**真的走 `saveChapterText`**，也就是一笔
 *     `PUT /chapters/{id}/text`，body 里装的是那一份的正文。
 *
 * 第 3 条是这一格唯一会改到作者稿子的动作，所以它守的不是「屏幕上出现了一句话」，
 * 而是「线上真的发出了那一笔、而且发的是那段字」。
 *
 * 外加最后一段「两张面板同一句」：那一条要同时把作品级那张面板也画出来，是这个文件
 * 里唯一一条跨组件的，理由写在那一段上。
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

function open(
  onRestored: (message: string) => void = () => {},
  onClose: () => void = () => {},
) {
  render(
    <ChapterHistoryPanel
      chapterId="c1"
      chapterName="第一章 青绫抵司"
      currentText={NOW_TEXT}
      onClose={onClose}
      onRestored={onRestored}
    />,
  );
}

const panel = () => screen.getByRole("dialog", { name: "本章历史" });

/**
 * 遮罩是面板外面那一层，组件画出来的最外一个节点。不用 `container.firstChild` 去认，
 * 那样一旦有人在外面再包一层就悄悄认错人；从 `role="dialog"` 往上走一格是它自己说的
 * 那一层。
 */
function maskOf(dialog: HTMLElement): HTMLElement {
  const mask = dialog.parentElement;
  if (mask === null) throw new Error("面板外面没有遮罩那一层");
  return mask;
}

// ---------------------------------------------------------------------------
// 问题零：这具壳子还是不是作者点头的那一具
// ---------------------------------------------------------------------------

/**
 * 这一段守的是**形状**，不是行为。
 *
 * 作者 2026-09-10 看过两版之后裁的是「但是我想保留现在这个右侧抽屉的版本」——留下
 * 来的是原「修订历史」那具壳子的样子（右贴边、410px、`border-l`、不圆角），换掉的
 * 是它里面那些假东西。也就是说**几何本身就是那次裁决的全部内容**，它没有守卫就等于
 * 那次裁决没有落到代码上：日后谁顺手把它改回居中模态，这个文件里其余八条一条都不
 * 会红。
 *
 * **下面第 3、4 条在断言 Tailwind 类名字符串，这个仓库平时不这么写测试。** 之所以
 * 只能这么写：jsdom 不算样式表，Tailwind 的类在这里没有任何计算结果，
 * `getBoundingClientRect()` 恒为 0 —— 「贴在右边」「410px 宽」「盖满整屏」在单元测试
 * 里没有第二种钉法。真正量几何的那一次是在浏览器里做的（`e13862e` 的提交信息里记着
 * 那次实测：`x=1078 y=0 w=410 h=1002`、滚动条 1 根）。这两条只是把那次实测的结论钉
 * 在 CI 里，让改动至少红一次。
 *
 * **它们脆，这是明知的代价：** 改类名（比如换一种写法表达同一个位置）会误红。碰到
 * 误红的人该做的是**去屏幕上确认那具壳子还在**，然后连着这段注释一起改；而不是把
 * 断言删掉了事——那样删掉的是作者的裁决，不是一条过时的测试。
 */
describe("壳子的形状", () => {
  /**
   * 红过：把遮罩上的 `onClick={onClose}` 整个删掉，
   * `AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times`。
   */
  it("点遮罩那一层，面板关得掉", async () => {
    service();
    const onClose = vi.fn();
    open(() => {}, onClose);
    await screen.findByText("改结局之前");

    fireEvent.click(maskOf(panel()));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  /**
   * 点面板里面不算点外面。抬头那一行没有自己的 `onClick`，所以这一下若是关掉了，
   * 只可能是冒泡冒到了遮罩上——也就是面板那层的 `stopPropagation` 没了。
   *
   * 红过：把面板上的 `onClick={(event) => event.stopPropagation()}` 删掉，
   * `AssertionError: expected "vi.fn()" to not be called at all, but actually been called 1 times`。
   */
  it("点面板里面不会把自己关掉", async () => {
    service();
    const onClose = vi.fn();
    open(() => {}, onClose);
    await screen.findByText("改结局之前");

    fireEvent.click(within(panel()).getByText("本章历史"));
    expect(onClose).not.toHaveBeenCalled();
  });

  /**
   * 遮罩偏要 `fixed` 不要 `absolute`，理由不是好看：`absolute` 那一张只盖得住正文
   * 那一片，左侧栏和顶栏既不变暗也照点得动——面板开着还能换章。**而这一格问的正是
   * 「当前这一章」**，换完章之后开着的那张就成了上一章的历史，抬头第二行写的还是新
   * 那一章的名字。原型那具壳子就是 `absolute`，搬过来的只有几何，这一半没有跟着搬。
   *
   * 红过：把遮罩的 `fixed inset-0` 换成 `absolute inset-0`，
   * `AssertionError: expected 'absolute inset-0 z-40 bg-[#172c2a]/35…' to contain 'fixed'`。
   */
  it("遮罩盖的是整屏，不是正文那一片", async () => {
    service();
    open();
    await screen.findByText("改结局之前");

    const mask = maskOf(panel()).className;
    expect(mask).toContain("fixed");
    expect(mask).not.toContain("absolute");
  });

  /**
   * 右贴边 410px 加左边那条线，就是作者点头的那具壳子；`h-full` 是它跟遮罩一起顶到
   * 天地的那一半。四个一起钉，是因为居中模态换过来正好这四样一样不剩（居中要的是
   * `inset-0 m-auto`、一个定宽、一圈 `border`）。
   *
   * 红过：把这一层换成 `absolute inset-0 m-auto flex h-[80%] w-[600px] … border`，
   * `AssertionError: expected 'absolute inset-0 m-auto flex h-[80%] …' to contain 'right-0'`。
   */
  it("是右贴边那具抽屉，不是居中模态", async () => {
    service();
    open();
    await screen.findByText("改结局之前");

    const shell = panel().className;
    for (const mark of ["right-0", "h-full", "w-[410px]", "border-l"]) {
      expect(shell).toContain(mark);
    }
  });
});

// ---------------------------------------------------------------------------
// 问题一：有哪些份
// ---------------------------------------------------------------------------

describe("列表", () => {
  /**
   * 自动那一条喂的是作者库里真躺着的形状：`source: "session"` 配
   * `label: "会话开始前"`，而屏幕上要出现的是翻译过的「当天第一次改动前」。
   *
   * 红过：把 `const title = versionTitle(row);` 换回 `const title = row.label;`，
   * `TestingLibraryElementError: Unable to find an element with the text: 当天第一次改动前.`
   */
  it("开面板就去问本章历史，手动的画出来、自动的默认折叠", async () => {
    const calls = service();
    open();

    expect(await screen.findByText("改结局之前")).toBeInTheDocument();
    // 问的是章级那一条路由，不是作品级的 `/history`。
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /api/chapters/c1/history",
    ]);

    expect(screen.queryByText("当天第一次改动前")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: /自动存下的（1 份）/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(screen.getByText("当天第一次改动前")).toBeInTheDocument();
    // 喂进去的那一条 `label` 是后端真回的「会话开始前」：屏幕上不许出现它。
    expect(screen.queryByText("会话开始前")).not.toBeInTheDocument();
  });

  /**
   * 红过：把顶上那句 `view.notice` 不画，
   * `AssertionError: expected '本章历史第一章 青绫抵司×你自己存的改结局之前1月3日 21:14那时…'`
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

// ---------------------------------------------------------------------------
// 两张面板同一句
// ---------------------------------------------------------------------------

/**
 * 两张面板各自那一行上的标题。
 *
 * 两边的行结构不一样：章级整行是一颗按钮，标题是行内 `min-w-0` 那一段里的第一个 `span`；作品级 2026-09-30 起是列表框里的
 * 一行（`role="option"`，按 `data-version-id` 认是哪一份），标题是那一行里标着 `data-row-title` 的那一段。**不用
 * `getByText("…")` 去认**：这一条要问的正是「两边写的是不是同一句」，把任何一句写进查询里，问题就问没了。
 */
const titleOf = (root: HTMLElement): string =>
  (root.querySelector("li span span")?.textContent ?? "").trim();
const workTitleOf = (root: HTMLElement, versionId: string): string =>
  (
    root.querySelector(`[role='option'][data-version-id='${versionId}'] [data-row-title]`)
      ?.textContent ?? ""
  ).trim();

describe("两张面板同一句", () => {
  /**
   * **这一条是这次改动的全部意义。**
   *
   * 同一条存档，在作品级「历史版本」和章级「本章历史」里必须显示同一句话。它今天
   * 是结构上成立的——两边调的是 `versions.ts` 同一个 `versionTitle`，章级那边没有第二
   * 个标题函数——而这一条是那个结构的守卫：谁在章级改回显示后端给的 `label`，两边就
   * 会各说各的，这一条当场红。
   *
   * 喂的是作者库里真躺着的那种形状：`source: "session"` 配 `label: "会话开始前"`，
   * 两边同一个 `createdAt` / `label` / `source`，各自补上自己那几个字段。
   *
   * 红过：把 `ChapterHistoryPanel.tsx` 里 `const title = versionTitle(row);` 换回
   * `const title = row.label;`，
   * `AssertionError: expected '会话开始前' to be '当天第一次改动前' // Object.is equality`
   * ——红在**两边相等**那一句上（章级吐 label、作品级吐翻译，两边就不是同一句了），
   * 而不是红在下面那句写死的措辞上。同一次里只有这个文件的两条红，别处一条都不动，
   * 也就是说：**除了这一条，没有第二样东西拦得住那次改动。**
   */
  it("同一条存档，作品级和章级显示的是同一句", async () => {
    const shared = {
      createdAt: at(1, 2, 9, 30),
      label: "会话开始前",
      source: "session" as const,
    };
    const workRow: HistoryVersion = { ...shared, id: "v1", packageTitle: "巡夜司" };
    const chapterRow: ChapterHistoryEntry = {
      ...shared,
      versionId: "v1",
      presence: "present",
      title: "第一章 青绫抵司",
      length: 5,
      readable: true,
    };

    stubService((call) => {
      // 章级那条先判：`/api/chapters/c1/history` 也是以 `/history` 结尾的。
      if (call.url.endsWith("/chapters/c1/history")) return json(200, [chapterRow]);
      if (call.url.endsWith("/history")) return json(200, [workRow]);
      throw new Error(`没有预料到的请求 ${call.method} ${call.url}`);
    });

    const work = render(
      <HistoryPanel onClose={() => {}} onRestored={() => {}} />,
    ).container;
    const chapter = render(
      <ChapterHistoryPanel
        chapterId="c1"
        chapterName="第一章 青绫抵司"
        currentText={NOW_TEXT}
        onClose={() => {}}
        onRestored={() => {}}
      />,
    ).container;

    // 章级那一格自动存的那一组默认折叠，先展开；作品级那一面 2026-09-30 起不分组不折叠，等那一行读回来就是。
    fireEvent.click(
      await within(chapter).findByRole("button", { name: /自动存下的（1 份）/ }),
    );
    await waitFor(() => expect(workTitleOf(work, "v1")).not.toBe(""));

    expect(titleOf(chapter)).toBe(workTitleOf(work, "v1"));
    // 而且是翻译过的那一句，不是后端存下来的 `label`——否则两边一起错也算相等。
    expect(titleOf(chapter)).toBe("当天第一次改动前");
  });
});
