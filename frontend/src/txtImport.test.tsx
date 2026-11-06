import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider } from "./session";
import {
  DEMOTE_TO_PROSE,
  PROMOTE_CHAPTER,
  TXT_CHOOSE_LABEL,
  TXT_IMPORT_ACTION,
  TXT_OVERRIDE_IGNORED,
  TXT_UNREADABLE_ENCODING,
  importActionLabel,
} from "./txtImport";
import { VariantA } from "./variants/VariantA";

/**
 * 「导入 TXT」从菜单里那颗按钮点到底的验收。
 *
 * 这一格问的不是「三段式画出来了没有」，而是几件在真机上会伤到作者的事——
 *
 *  1. **预览和导入发的是同一份 `{text, filename, overrides}`**。后端切分是纯函数，导入
 *     时漏发一次 `overrides`（或者 `filename`，见判据六），作者眼前那棵树和落进包里的
 *     那一棵就分家了，而屏幕上看不出来；
 *  2. 一份 **GBK** 的稿子必须解得出中文——中文 TXT 大量不是 UTF-8，而一屏乱码看起来
 *     像「这个程序坏了」；
 *  3. 没认的那些行必须**带着理由**摆出来，而且那个 K 是**数出来的**：这是作者能发现
 *     「漏切了」的唯一一处；
 *  4. 选完文件**必过预览**，一个字节都不许自动导进去。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// ---------------------------------------------------------------------------
// 稿子
// ---------------------------------------------------------------------------

/** 作者选的那份稿子（UTF-8 那一路）。第 6 行是后端没认的那一行。 */
const MANUSCRIPT =
  "卷一 · 起夜\n第一章 起夜\n雨落在瓦上，他没有起身。\n第二章 再起\n天亮的时候风停了。\n楔子\n他后来才想起那一夜。\n";

/**
 * **同一份稿子的 GBK 字节**，逐字节量出来的，不是拿编码函数现造的。
 *
 * JS 里没有 GBK 编码器——`TextEncoder` 只会 UTF-8——所以这里只能是字面量。下面第一
 * 条测试会先验一遍「它确实不是合法的 UTF-8」：不验的话，哪天有人把这串换成 UTF-8
 * 字节，`gb18030` 那条退路就再也没被走过，而测试照绿。
 *
 * 解出来是：`第一章 起夜\n雨落在瓦上，他没有起身。\n第二章 再起\n天亮的时候风停了。\n`
 */
const GBK_BYTES = new Uint8Array([
  181, 218, 210, 187, 213, 194, 32, 198, 240, 210, 185, 10, 211, 234, 194, 228,
  212, 218, 205, 223, 201, 207, 163, 172, 203, 251, 195, 187, 211, 208, 198,
  240, 201, 237, 161, 163, 10, 181, 218, 182, 254, 213, 194, 32, 212, 217, 198,
  240, 10, 204, 236, 193, 193, 181, 196, 202, 177, 186, 242, 183, 231, 205, 163,
  193, 203, 161, 163, 10,
]);

const GBK_TEXT =
  "第一章 起夜\n雨落在瓦上，他没有起身。\n第二章 再起\n天亮的时候风停了。\n";

/** 两种解码器都认不出来的字节。UTF-8 起手不许是 0x80，gb18030 也接不了这一串。 */
const NONSENSE = new Uint8Array([0x80, 0x80, 0xff]);

const chosen = (bytes: BlobPart, name = "青绫记.txt") =>
  new File([bytes], name, { type: "text/plain" });

// ---------------------------------------------------------------------------
// 后端回的预览
// ---------------------------------------------------------------------------

const REASON = "这种写法全书只出现 1 次，不像本书的章节写法";

/*
  **一章上没有 `text`。** 这不是省略——后端 `2766088` 起就不发整段正文了（下行
  4.55 MB → 85 KB），画这棵树只用 `title` / `line` / `wordCount` / `firstLine`。

  ~~这三份原来各带一格 `text`~~，**而那一格正是这一族当时没红的原因**：屏幕上每一次
  预览都被运行时守卫判成「形状不对」（它当时要求 `text` 是字符串），而这里的夹具替它
  补上了那一格，于是这一族全绿、作者那一侧全白。**夹具比真回包多一格，就等于替产品
  圆了一个谎。**

  键集合由下面那条「和后端真发的对得上」现从后端的形状读，不在这里手写第二份。
*/
const CH1 = {
  title: "第一章 起夜",
  firstLine: "雨落在瓦上，他没有起身。",
  wordCount: 12,
  line: 2,
  volumeIndex: 0,
};
const CH2 = {
  title: "第二章 再起",
  firstLine: "天亮的时候风停了。",
  wordCount: 9,
  line: 4,
  volumeIndex: 0,
};
const CH3 = {
  title: "楔子",
  firstLine: "他后来才想起那一夜。",
  wordCount: 10,
  line: 6,
  volumeIndex: 0,
};

/** 没加任何裁定时切出来的：1 卷 2 章，第 6 行没认。 */
const PREVIEW = {
  // `volumes[i].chapters` 和顶层 `chapters` 在后端是**同一批对象**，这里照样摆成
  // 同一批——界面只读顶层那一份，摆两份不同的会让这件事变得看不出来。
  volumes: [{ title: "卷一 · 起夜", line: 1, chapters: [CH1, CH2] }],
  chapters: [CH1, CH2],
  rejected: [{ line: 6, text: "楔子", reason: REASON, kind: "chapter" as const }],
  // 现在的后端每一次都发这一格（dc17872，EXP-BATCH3 单 8 · T2），这一卷建，所以是空的。老回包没有它的那一支见「判据七」。
  skippedVolumes: [],
};

/** 作者把第 6 行提为章之后：3 章，一行都不剩。 */
const PREVIEW_PROMOTED = {
  volumes: [{ title: "卷一 · 起夜", line: 1, chapters: [CH1, CH2, CH3] }],
  chapters: [CH1, CH2, CH3],
  rejected: [],
  skippedVolumes: [],
};

/** `POST /import/manuscript` 成功回的三个数。 */
const IMPORTED_COUNTS = { revision: work.revision + 1, volumes: 1, chapters: 2 };

/**
 * `reloadWork()` 那一次读回来的作品：**多出来一章**，id 在旧那份里查不到。
 *
 * 「跳到新进来的第一章」只有拿新旧两份章列表比才认得出来，所以这一份必须真的多一
 * 条，而且正文在屏幕上看得见。
 */
const FRESH_TEXT = "新章的正文只在创作页上看得见。";
const FRESH_CHAPTER = {
  ...work.chapters[0],
  id: "c-txt-1",
  title: "第一章 起夜",
  position: work.chapters.length,
  outline: "",
  beats: [],
  text: FRESH_TEXT,
  wordCount: FRESH_TEXT.length,
};
const RELOADED = {
  ...work,
  revision: work.revision + 1,
  chapters: [...work.chapters, FRESH_CHAPTER],
};

// ---------------------------------------------------------------------------
// 桩
// ---------------------------------------------------------------------------

type Call = { method: string; url: string };
type Body = { text: string; filename: string; overrides: Record<string, string> };
type Answers = {
  /** 每一次预览回什么。缺省按 `overrides` 决定回哪一份。 */
  onPreview?: (body: Body) => Response;
  /** `POST /import/manuscript` 回什么。缺省成功。 */
  onImport?: (body: Body) => Response;
  /** `reloadWork()` 那一次读回什么。缺省多一章的那份。 */
  onWork?: () => Response;
};

const defaultPreview = (body: Body) =>
  json(200, body.overrides["6"] === "chapter" ? PREVIEW_PROMOTED : PREVIEW);

function stubTxt(answers: Answers = {}) {
  const calls: Call[] = [];
  /** 两条路各自**发出去的 body**。判据一整条压在这两个数组上。 */
  const previews: Body[] = [];
  const imports: Body[] = [];
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      const sent =
        init?.body === undefined || init.body === null
          ? null
          : (JSON.parse(String(init.body)) as Body);
      if (method === "POST" && url === "/api/import/manuscript/preview") {
        previews.push(sent as Body);
        return (answers.onPreview ?? defaultPreview)(sent as Body);
      }
      if (method === "POST" && url === "/api/import/manuscript") {
        imports.push(sent as Body);
        return (answers.onImport ?? (() => json(200, IMPORTED_COUNTS)))(sent as Body);
      }
      if (method === "GET" && url === "/api/work") {
        return (answers.onWork ?? (() => json(200, RELOADED)))();
      }
      if (method === "GET" && url.endsWith("/history")) return json(200, []);
      // 别的都不是这一格的事（挂载时那几次读）。抛出去会被 `attempt()` 认成
      // 「连不上本机服务」，界面照样渲染得出来。
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { calls, previews, imports, reload };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

// ---------------------------------------------------------------------------
// 点到底
// ---------------------------------------------------------------------------

function openWorld(book: typeof work = work) {
  render(
    <SessionProvider work={book} initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
}

/** 从顶栏一路点到面板开着为止。 */
async function openTxtPanel(book: typeof work = work) {
  openWorld(book);
  fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
  fireEvent.click(screen.getByRole("button", { name: TXT_IMPORT_ACTION }));
  return await screen.findByRole("dialog", { name: TXT_IMPORT_ACTION });
}

/** 选一份文件。`FileReader` 是异步的，所以调用点都要等预览回来。 */
function choose(panel: HTMLElement, file: File) {
  fireEvent.change(within(panel).getByLabelText(TXT_CHOOSE_LABEL), {
    target: { files: [file] },
  });
}

/**
 * 开面板 + 选那份 UTF-8 的稿子 + 等第一次预览画完。
 *
 * `file` 能换，是因为**文件名是发出去的 body 的一格**（判据六）：换一份名字重选，
 * 送出去的那一格必须跟着变，而缺省那一份（`青绫记.txt`）让「写死一个串」在这一族
 * 里没有落脚点——两处断言的名字不是同一个。
 */
async function reachThePreview(answers: Answers = {}, file = chosen(MANUSCRIPT), book: typeof work = work) {
  const stub = stubTxt(answers);
  const panel = await openTxtPanel(book);
  choose(panel, file);
  await screen.findByText("第一章 起夜");
  return { ...stub, panel };
}

/** 确认那颗按钮。名字里带着「接在现有的 N 章后面」，所以只能按正则找。 */
const importButton = (panel: HTMLElement) =>
  within(panel).getByRole("button", { name: /章接在现有的/ });

const txtCalls = (calls: Call[]) =>
  calls.filter((call) => call.url.includes("/import/manuscript"));

// ---------------------------------------------------------------------------

describe("入口", () => {
  it("藏在作品菜单里，点进去开的是那个面板", async () => {
    stubTxt();
    openWorld();

    expect(screen.queryByRole("dialog", { name: TXT_IMPORT_ACTION })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
    fireEvent.click(screen.getByRole("button", { name: TXT_IMPORT_ACTION }));

    expect(
      await screen.findByRole("dialog", { name: TXT_IMPORT_ACTION }),
    ).toBeInTheDocument();
    // 菜单收了：入口是一次性的，不留一个悬着的浮层。
    expect(screen.queryByText("导出整书")).not.toBeInTheDocument();
  });
});

describe("判据一 · 预览和导入发的是同一份 body", () => {
  it("改完判定之后按导入，发出去的 body 和最后一次预览逐字相同", async () => {
    const { panel, previews, imports } = await reachThePreview();

    // 作者把第 6 行提为章：整份重发一次，不是在前端那棵树上打补丁。
    fireEvent.click(
      within(panel).getByRole("button", { name: "把第 6 行「楔子」提为章" }),
    );
    await screen.findByText("楔子");
    await waitFor(() => expect(previews).toHaveLength(2));

    fireEvent.click(importButton(panel));
    await waitFor(() => expect(imports).toHaveLength(1));

    // 这一条是这一单最要紧的那条：后端切分是纯函数、不存会话态，两次发的不是同一份
    // 东西，作者预览里看见的树和落进包里的那一棵就分家了。
    expect(imports[0]).toEqual(previews[1]);
    // 而且分家最容易发生在**顺手漏掉也没人察觉**的那两格上。所以逐格再钉一次：
    // `overrides` 是作者刚点的那一下，`filename` 是他选的那份文件的名字（漏了它，
    // 整份稿子一个标题都没认出来时导进去的是一章「未命名」，见判据六）。
    expect(imports[0].overrides).toEqual({ "6": "chapter" });
    expect(imports[0].text).toBe(MANUSCRIPT);
    expect(imports[0].filename).toBe("青绫记.txt");
  });

  it("树上「降为正文」走的是同一条路：整份重发，带着 prose", async () => {
    const { panel, previews } = await reachThePreview();

    fireEvent.click(
      within(panel).getByRole("button", { name: "把第 2 行「第一章 起夜」降为正文" }),
    );

    await waitFor(() => expect(previews).toHaveLength(2));
    expect(previews[1].overrides).toEqual({ "2": "prose" });
    expect(previews[1].text).toBe(MANUSCRIPT);
  });
});

describe("判据二 · 编码", () => {
  it("那串字节确实不是合法的 UTF-8", () => {
    // 这一条是给上面那个字面量守门的：它一旦被换成 UTF-8 字节，下面那条就再也没走过
    // `gb18030` 那条退路了，而它照样会绿。
    expect(() =>
      new TextDecoder("utf-8", { fatal: true }).decode(GBK_BYTES),
    ).toThrow();
  });

  it("喂一份 GBK 的稿子，界面上出现的是正确中文", async () => {
    // 后端在这一格里是面镜子：回的预览照着**收到的正文**拼。这样屏幕上那几个字才真
    // 是解码解出来的，而不是测试自己写在 fixture 里的。
    const { previews } = stubTxt({
      onPreview: (body) => {
        const lines = body.text.split("\n").filter((line) => line.trim() !== "");
        return json(200, {
          volumes: [],
          chapters: lines.map((line, index) => ({
            title: line,
            text: line,
            firstLine: line,
            wordCount: line.length,
            line: index + 1,
            volumeIndex: null,
          })),
          rejected: [],
        });
      },
    });
    const panel = await openTxtPanel();

    choose(panel, chosen(GBK_BYTES));

    // 作者眼里的判据：他的字出现在屏幕上，不是一屏 `锟斤拷`。
    expect(await within(panel).findByText("第一章 起夜")).toBeInTheDocument();
    expect(within(panel).getByText("雨落在瓦上，他没有起身。")).toBeInTheDocument();
    expect(within(panel).getByText("天亮的时候风停了。")).toBeInTheDocument();
    // 发给后端的那一份也是解码之后的中文——它才是要被切、被存进包里的东西。
    expect(previews[0].text).toBe(GBK_TEXT);
  });

  it("两种编码都认不出来就直说，一个字节都不发出去", async () => {
    const { calls } = stubTxt();
    const panel = await openTxtPanel();

    choose(panel, chosen(NONSENSE, "乱码.txt"));

    expect(await within(panel).findByText(TXT_UNREADABLE_ENCODING)).toBeInTheDocument();
    // 塞一屏乱码给作者让他自己猜，是这条路上最坏的那个结局；把乱码当正文发去切分是
    // 第二坏的。
    expect(txtCalls(calls)).toHaveLength(0);
  });
});

describe("判据三 · 没认的那些行", () => {
  it("每一条都把后端那句理由摆出来", async () => {
    const { panel } = await reachThePreview();

    // 没有这一句，「提为章」就是一颗凭感觉按的按钮：作者看不懂我们为什么没认它，
    // 也就无从判断该不该点。
    expect(within(panel).getByText(REASON)).toBeInTheDocument();
  });

  it("提为章 / 提为卷 两颗按钮都带着行号和原文", async () => {
    const { panel } = await reachThePreview();

    // 一份稿子里同名的章不稀奇，只说标题的话读屏的作者听见的按钮一模一样。
    expect(
      within(panel).getByRole("button", { name: "把第 6 行「楔子」提为章" }),
    ).toBeInTheDocument();
    expect(
      within(panel).getByRole("button", { name: "把第 6 行「楔子」提为卷" }),
    ).toBeInTheDocument();
  });

  it("按了却还是没被认，就说出来——不留一颗按下去毫无反应的按钮", async () => {
    // 这一条当初对着两支量出来的空转写：那时头部伪条目和「编号回退」那一支强提上去
    // 都不动树。**两支后来都补上了**——`7f706f2` 让「编号回退」先看 overrides，
    // `d5f7451` 把头部伪条目从第 1 行改到第一条非空行上（override 的注入循环接的正是
    // 非空行）。在 `eeb6a8a` 上拿 `split_manuscript` 重新比过三种输入，没有一处空转。
    //
    // 这一条因此不再是「复现线上那个空转」，而是一根绊线：桩子直接把「带着 override
    // 却仍在 rejected 里」这一份读数摆上来，问的还是同一个问题——界面遇到这一份读数
    // 时说不说得出口。所以后端那两支修没修，它照旧问得成立。详见 `txtImport.ts` 里
    // `TXT_OVERRIDE_IGNORED` 上面那段。
    const { panel } = await reachThePreview({ onPreview: () => json(200, PREVIEW) });

    fireEvent.click(
      within(panel).getByRole("button", { name: "把第 6 行「楔子」提为章" }),
    );

    expect(await within(panel).findByText(TXT_OVERRIDE_IGNORED)).toBeInTheDocument();
  });
});

describe("判据四 · 那行总账", () => {
  it("K 是数出来的，不是写死的", async () => {
    const { panel } = await reachThePreview();

    expect(
      within(panel).getByText("认出 1 卷 2 章，另有 1 行像标题但没认。"),
    ).toBeInTheDocument();
  });

  it("一行都没漏时那句话照说，只是 K 是 0", async () => {
    const { panel } = await reachThePreview({ onPreview: () => json(200, PREVIEW_PROMOTED) });

    expect(
      await within(panel).findByText("认出 1 卷 3 章，另有 0 行像标题但没认。"),
    ).toBeInTheDocument();
  });
});

describe("确认导入", () => {
  it("选完文件必过预览，没按确认就一个字节都不导", async () => {
    const { panel, calls, imports } = await reachThePreview();

    expect(imports).toHaveLength(0);
    expect(
      txtCalls(calls).every((call) => call.url.endsWith("/preview")),
    ).toBe(true);
    // 而且按钮就在那儿等着他按——没被自动按掉。
    expect(importButton(panel)).toBeInTheDocument();
  });

  it("按钮上写清楚这是追加，接几章、接在几章后面", async () => {
    const { panel } = await reachThePreview();

    // 「导入」两个字在这个程序里已经被作品包那条路占了，而那一条是**覆盖**。
    expect(importButton(panel)).toHaveTextContent(
      `把这 2 章接在现有的 ${work.chapters.length} 章后面`,
    );
  });

  it("空作品里不说「接在现有内容后面」——那时候没有现有内容", () => {
    expect(importActionLabel(PREVIEW, 0)).toBe("把这 2 章导进来");
  });

  it("导完说出接进来几卷几章，以及去哪儿撤销", async () => {
    const { panel, imports } = await reachThePreview();

    fireEvent.click(importButton(panel));

    await waitFor(() => expect(imports).toHaveLength(1));
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(
      "已经接进来 1 卷 2 章。导入前的样子存在历史版本里那条「导入前」，可以再撤销回去。",
    );
    // 「去哪儿撤销」是两半：那句话说了它在哪个面板里，横幅上那颗按钮一步把面板打开。
    // 作品包导入那一路 2026-09-08 把这颗按钮拿掉了（导完之后那个面板里没有回头路），
    // TXT 是追加、「导入前」那条存档点就在面板里，所以这一颗必须还在。
    expect(
      within(notice).getByRole("button", { name: "打开历史版本" }),
    ).toBeInTheDocument();
  });

  it("导完跳到新进来的第一章", async () => {
    const { panel } = await reachThePreview();

    fireEvent.click(importButton(panel));

    // 导完停在世界观页、作者自己去目录里翻新章在哪，是这条路上最容易被漏掉的一半。
    //
    // 判据是**正文编辑器里那几个字**：`章节正文` 这个框只在创作页上有，框里装的是
    // 当前那一章。所以「没跳」和「跳错章」这两种坏法在这一句上都红——只看目录里有没有
    // 「第一章 起夜」是不作数的，`reloadWork` 本来就会把它添进侧栏。
    const editor = await screen.findByRole(
      "textbox",
      { name: "章节正文" },
    );
    expect(editor).toHaveTextContent(FRESH_TEXT);
    expect(panel).not.toBeInTheDocument();
  });
});

describe("失败", () => {
  it("预览切不出来时说出后端那句话，并且说清什么都还没导进去", async () => {
    stubTxt({
      onPreview: () => json(500, { error: "internal", detail: "切分的时候炸了" }),
    });
    const panel = await openTxtPanel();

    choose(panel, chosen(MANUSCRIPT));

    expect(
      await within(panel).findByText(
        "没能切分这份稿子：服务返回了错误：切分的时候炸了。什么都还没导进去。",
      ),
    ).toBeInTheDocument();
    // 确认那颗按钮不该在这时候能按——没有预览就没有要导的东西。
    expect(within(panel).queryByRole("button", { name: /章接在现有的/ })).toBeNull();
  });

  it("连一句 JSON 都没回来时，起码把状态码说出来", async () => {
    // 代理返回的那种 HTML 错误页：`{error, detail}` 一个都读不到，`failureOf` 只好
    // 拿 `http_500` 当名字。这一支要是也只会说「服务返回了错误」，作者手里就一点能
    // 拿去问人的东西都没有。
    stubTxt({
      onPreview: () =>
        new Response("<html>500</html>", {
          status: 500,
          statusText: "Internal Server Error",
          headers: { "Content-Type": "text/html" },
        }),
    });
    const panel = await openTxtPanel();

    choose(panel, chosen(MANUSCRIPT));

    expect(
      await within(panel).findByText(/没能切分这份稿子：服务返回了 500：/),
    ).toBeInTheDocument();
  });

  it("后端没起来时说的是「连不上本机服务」，不是一句英文报错", async () => {
    stubTxt({
      onPreview: () => {
        throw new Error("Failed to fetch");
      },
    });
    const panel = await openTxtPanel();

    choose(panel, chosen(MANUSCRIPT));

    expect(
      await within(panel).findByText(
        "没能切分这份稿子：连不上本机服务（后端没起来？）。什么都还没导进去。",
      ),
    ).toBeInTheDocument();
  });

  it("回话形状不对时说出来，而且不会出现两个句号", async () => {
    // 200 但读不懂，在这两条路上是真到得了的：后端 `TxtPreviewResponse` 三个字段都是
    // `list[dict[str, object]]`，形状是前端这一层自己声明的。静悄悄显示成「一章都没
    // 认出来」的话，作者会以为是他的稿子有问题。
    stubTxt({ onPreview: () => json(200, { volumes: [], chapters: {} }) });
    const panel = await openTxtPanel();

    choose(panel, chosen(MANUSCRIPT));

    const said = await within(panel).findByText(/稿子预览的响应形状不对/);
    expect(said).toBeInTheDocument();
    // `checked()` 拼的那句自带句号，这一层末尾还要补一个。
    expect(said.textContent).not.toContain("。。");
  });

  it("导入失败时说出后端那句话，面板不关", async () => {
    const { panel } = await reachThePreview({
      onImport: () =>
        json(404, {
          error: "package_not_found",
          detail: "这个作品包已经不在原来的位置",
        }),
    });

    fireEvent.click(importButton(panel));

    // `package_not_found` 这一支后端那句话已经是给作者看的，原样端上去、不加壳。
    expect(
      await within(panel).findByText("没能导入：这个作品包已经不在原来的位置。"),
    ).toBeInTheDocument();
    // 关掉的话，作者刚改好的那一堆判定就跟着没了，只能从选文件重来一遍。
    expect(panel).toBeInTheDocument();
  });
});

describe("导入前那个还原点", () => {
  it("按下去之前就说清楚：追加，而且有得撤", async () => {
    const { panel } = await reachThePreview();

    expect(
      within(panel).getByText(
        "导入不会动你已经写好的东西——新的卷章接在后面。开始之前还会自动存一个可以回去的点：历史版本里那条「导入前」。",
      ),
    ).toBeInTheDocument();
    // 「要不要先备份」不是一个选项：还原点是后端无条件建的。
    expect(within(panel).queryByRole("checkbox")).toBeNull();
  });
});

/**
 * **预览回包里没有正文，屏幕照样画得出来。**
 *
 * be 的 `2766088` 把整段正文从回包里摘了（下行 4.55 MB → 85 KB）。画那棵树只用
 * `title` / `line` / `wordCount` / `firstLine`，正文一处都没读——**可屏幕当场就坏了**：
 * `writes.ts` 的 `isPreviewChapter` 是**运行时**守卫，它当时要求 `text` 是字符串，
 * 于是每一次预览都判「形状不对」，作者看到的是一行红字而不是那棵树。
 *
 * 三道本该拦住它的闸全没响：`schema.ts` 看不见（后端把 `chapters` 声明成不透明的
 * `list[dict[str, object]]`）、`typecheck` 看不见（`PreviewChapter` 是**手写**的类型）、
 * 这一族也看不见——**因为上面那几份夹具自己补了一格 `text`**，比真回包多一格，等于
 * 替产品圆了那个谎。夹具那一格已经拿掉了，理由写在它头上。
 *
 * 「后端到底发了什么」由 `e2e/import-preview-shape.spec.ts` 问真后端；这一条问的是
 * **另一头**：那一份喂进来，这一侧画不画得出来。
 */
describe("判据五 · 回包里没有正文", () => {
  it("一章上没有 text，那棵树照样画得出来", async () => {
    const { panel } = await reachThePreview();

    // 前提：这一次回的那一份**确实**没有正文——夹具哪天又补回那一格，这一句先红。
    for (const chapter of PREVIEW.chapters) {
      expect(Object.keys(chapter), "夹具又替产品补上了 text").not.toContain("text");
    }
    /*
      **断的是那棵树真的在**，不是「没报错」：守卫一旦又要求 `text`，这一份就过不了闸，
      屏幕上剩的是「稿子预览的响应形状不对。」——章名、那行总账全都不在。
    */
    expect(within(panel).getByText("第一章 起夜")).toBeInTheDocument();
    expect(within(panel).getByText("第二章 再起")).toBeInTheDocument();
    expect(
      within(panel).getByText("认出 1 卷 2 章，另有 1 行像标题但没认。"),
    ).toBeInTheDocument();
    expect(within(panel).queryByText(/响应形状不对/)).toBeNull();
  });
});

/**
 * **作者选的那份文件名一路送到后端。**
 *
 * 这一格挡的是屏幕上一件明摆着的坏事：拿一份**没有任何章节标题**的
 * `我的小说.txt` 来导，整份稿子后端一个标题都没认出来，于是它把全文当一章、拿
 * **文件名去掉后缀**当那一章的名字（`backend/txt_import.py` 的 `if not accepted:`）。
 * 前端不送这一格，后端就退到自己那个默认值 `未命名.txt`——作者得到的是一章
 * 「未命名」，而他手里那份文件明明有名字。
 *
 * **两处都要。** 预览里看见「未命名」和导入之后变成「未命名」是同一件事的两头：
 * 后端切分是纯函数、不存会话态，两条路各自收一份 body，只补一头等于没补——而补了
 * 一头的样子最坏：预览里章名是对的，导进去之后变了。
 *
 * 这一族断的是**发出去的请求**，不是屏幕：这一层没有后端，「一个标题都没认出来」
 * 那一支是后端的判断，在这儿只能靠夹具假造——那就成了替产品圆谎。
 * 「章名真的变成文件名」由 `e2e/import-filename.spec.ts` 问真后端 + 真界面；
 * 这一条问的是另一头：前端到底送了什么。
 */
describe("判据六 · 文件名", () => {
  it("预览那一路带着作者选的那份文件名", async () => {
    const { previews } = await reachThePreview({}, chosen(MANUSCRIPT, "我的小说.txt"));

    expect(previews).toHaveLength(1);
    expect(previews[0].filename).toBe("我的小说.txt");
  });

  it("导入那一路也带着它，而且和预览那一次是同一个字符串", async () => {
    const { panel, previews, imports } = await reachThePreview(
      {},
      chosen(MANUSCRIPT, "我的小说.txt"),
    );

    fireEvent.click(importButton(panel));
    await waitFor(() => expect(imports).toHaveLength(1));

    expect(imports[0].filename).toBe("我的小说.txt");
    // 「两条路给出的章名一致」在真后端那边是拿这一格算出来的，所以这一层能问的是
    // 它：两次发的是同一个串。不一致的话，预览里的章名和导进去的那一个会分家。
    expect(imports[0].filename).toBe(previews[0].filename);
  });

  it("换一份文件重选，送出去的是新那一个名字", async () => {
    // **这一条是给「写死一个串」守门的**：上面两条单看，把 `filename` 填成常量
    // `"我的小说.txt"` 也全绿，而作者的每一份稿子就都叫「我的小说」了。
    const { panel, previews } = await reachThePreview();

    expect(previews[0].filename).toBe("青绫记.txt");

    choose(panel, chosen(MANUSCRIPT, "另一部.txt"));

    await waitFor(() => expect(previews).toHaveLength(2));
    expect(previews[1].filename).toBe("另一部.txt");
  });

  it("名字里的路径分隔符和怪字符原样送，这一层不清洗", async () => {
    // 取最后一段、去后缀是后端那一句 `filename.rsplit("/", 1)[-1].rsplit(".", 1)[0]`
    // 的事。前端再切一次就有了第二套规矩，而两套规矩要到某一份真文件名上才第一次
    // 分家——那时候作者已经把书导进去了。同「一行是不是标题只有后端说了算」。
    const odd = "草稿/第三稿 (最终).txt";
    const { previews } = await reachThePreview({}, chosen(MANUSCRIPT, odd));

    expect(previews[0].filename).toBe(odd);
  });

  it("屏幕上那行灰字就是送出去的那个名字", async () => {
    // 面板早先自己另存了一份 `fileName` 只为显示。两份同一个字符串迟早各漂各的，
    // 而漂了之后作者看着「我的小说.txt」、发出去的是别的——他没法发现。
    const { panel, previews } = await reachThePreview({}, chosen(MANUSCRIPT, "我的小说.txt"));

    expect(within(panel).getByText(previews[0].filename)).toBeInTheDocument();
  });

  it("一个标题都没认出来时回来的那一章，界面照样画得出来", async () => {
    // 这是后端那一支真回的形状：一章，**没有 `line`、没有 `volumeIndex`**（那一章
    // 不对应稿子里任何一行）。要求它们存在的话，作者最需要看见的这一支会被判成
    // 「形状不对」；没有行号也就没有「降为正文」——`overrides` 的键就是行号。
    stubTxt({
      onPreview: () =>
        json(200, {
          volumes: [],
          chapters: [
            { title: "我的小说", firstLine: "他推开门。", wordCount: 5 },
          ],
          rejected: [],
        }),
    });
    const panel = await openTxtPanel();

    choose(panel, chosen("他推开门。\n", "我的小说.txt"));

    expect(await within(panel).findByText("我的小说")).toBeInTheDocument();
    expect(within(panel).queryByText(/响应形状不对/)).toBeNull();
    expect(within(panel).queryByRole("button", { name: /降为正文/ })).toBeNull();
  });
});

/**
 * **这一次稿子里的卷不建时，树上面说一句**（EXP-BATCH3 单 8 · T2，作者 11-06 定「甲」；合同 `contracts/txt-import-placement.json`）。
 *
 * 书里已有「未分卷」的章、再导一份带卷的稿子：后端这一次不建卷，章全部接在「未分卷」那几章后面，回包 `volumes` 是空的、稿子里认出来的
 * 卷名在 `skippedVolumes`。树上不画卷那几行是回包本来就没有——不说这一句，作者看见的是自己稿子里的「卷一」凭空没了。说哪一句看书里现在
 * 有没有卷：一卷都没有是 `allLoose`，有卷是 `mixed`（两句的原文由 `txtImportPlacement.contract.test` 对着合同钉）。真后端那两种情形在
 * `e2e/import-placement.spec.ts`。
 */
describe("判据七 · 这一次不建的卷", () => {
  const loose = (chapter: typeof CH1) => ({ ...chapter, volumeIndex: null });
  /** 稿子里两卷三章；书里已有「未分卷」的章，这一次卷不建、三章都不分卷。 */
  const SKIPPED = {
    volumes: [],
    chapters: [loose(CH1), loose(CH2), loose(CH3)],
    rejected: [],
    skippedVolumes: [
      { line: 1, title: "卷一 · 起夜" },
      { line: 6, title: "卷二 · 天明" },
    ],
  };
  /** 书里一卷都没有、章全在「未分卷」里。 */
  const LOOSE_BOOK: typeof work = { ...work, volumes: [], chapters: work.chapters.map((chapter) => ({ ...chapter, volumeId: null })) };
  const ALL_LOOSE = "书里原有的章都没有分卷，这一次的 2 卷不建，3 章接在它们后面；要分卷，导入以后在卷章页里建。";
  const MIXED = "书里有的章在「未分卷」里，这一次的 2 卷不建，3 章接在「未分卷」那几章后面；要分卷，导入以后在卷章页里建。";
  const sentence = (panel: HTMLElement) => panel.querySelector("[data-skipped-volumes]");

  it("书里一卷都没有：那棵树上面说 allLoose 那一句——卷数是跳过了几卷、章数是这一次几章；树上没有卷那几行", async () => {
    const { panel } = await reachThePreview({ onPreview: () => json(200, SKIPPED) }, chosen(MANUSCRIPT), LOOSE_BOOK);

    const said = within(panel).getByText(ALL_LOOSE);
    expect(sentence(panel)).toBe(said);
    const tree = within(panel).getByRole("list", { name: "认出来的卷和章" });
    // 摆在树上面：作者先读到为什么，再看那棵没有卷的树。
    expect(said.compareDocumentPosition(tree) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(tree).queryByText("卷一 · 起夜")).toBeNull();
    expect(within(tree).getByText("楔子")).toBeInTheDocument();
    expect(within(panel).queryByText(MIXED)).toBeNull();
  });

  it("书里有卷（有的章在「未分卷」里）：说 mixed 那一句", async () => {
    expect(work.volumes.length).toBeGreaterThan(0);
    const { panel } = await reachThePreview({ onPreview: () => json(200, SKIPPED) });

    expect(within(panel).getByText(MIXED)).toBeInTheDocument();
    expect(within(panel).queryByText(ALL_LOOSE)).toBeNull();
  });

  it("这一次的卷照建（skippedVolumes 是空的）：不说那一句", async () => {
    const { panel } = await reachThePreview({}, chosen(MANUSCRIPT), LOOSE_BOOK);

    expect(within(panel).getByText("卷一 · 起夜")).toBeInTheDocument();
    expect(sentence(panel)).toBeNull();
  });

  it("老后端没发这一格：照旧——不说那一句，树照样画", async () => {
    const { skippedVolumes: _dropped, ...old } = PREVIEW;
    const { panel } = await reachThePreview({ onPreview: () => json(200, old) }, chosen(MANUSCRIPT), LOOSE_BOOK);

    expect(within(panel).getByText("认出 1 卷 2 章，另有 1 行像标题但没认。")).toBeInTheDocument();
    expect(sentence(panel)).toBeNull();
    expect(within(panel).queryByText(/响应形状不对/)).toBeNull();
  });

  it("带了这一格、有一条认不得：当整份读不懂，不悄悄少说几卷", async () => {
    stubTxt({ onPreview: () => json(200, { ...SKIPPED, skippedVolumes: [{ line: 1, title: "卷一 · 起夜" }, { line: 6 }] }) });
    const panel = await openTxtPanel(LOOSE_BOOK);

    choose(panel, chosen(MANUSCRIPT));

    expect(await within(panel).findByText(/稿子预览的响应形状不对/)).toBeInTheDocument();
    expect(sentence(panel)).toBeNull();
  });
});
