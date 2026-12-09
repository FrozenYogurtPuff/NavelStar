import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider } from "./session";
import {
  MANUSCRIPT_ACCEPT,
  TXT_CHOOSE_LABEL,
  TXT_IMPORT_ACTION,
  WORD_READING,
  isWordFile,
} from "./txtImport";
import { VariantA } from "./variants/VariantA";
import { railButton } from "./variants/railTestKit";

/**
 * 「导入 TXT / Word」里 Word 那一条（作者 2026-09-29：「做一个从word文档导入的功能，解析方案可以和txt保持类似。word文档包括
 * doc、docx和wps」）。
 *
 * 问的是这几件：
 *
 *  1. 选了 Word，**先** `POST /import/manuscript/extract` 读成字，**再**拿那份字去预览——预览、导入发的 `text` 就是后端读出来的
 *     那一份，`filename` 是作者选的那个名字（没认出标题时后端拿它去掉后缀当章名）；
 *  2. 读不出来时，后端那句话**原样**摆在面板上，而且不往下发预览；
 *  3. 选 TXT 一次都不碰 extract——TXT 那条路和加 Word 之前一样；
 *  4. 读的那几秒里有「正在读取」，而且晚回来的一份不许盖掉后选的。
 *
 * 后端在这里是桩：Word 的字节对前端是不透明的，怎么读是 `backend/word_import.py` 的事（真 docx 走一遍在 e2e `word-import.spec.ts`）。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 一份「docx」：头四个字节是 zip 的，后面是什么前端不管。 */
const DOCX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
/** 一份「.doc」：OLE 复合文档那八个字节打头。 */
const DOC_BYTES = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);

/** 后端读出来的字。和上面那串字节毫无关系——所以屏幕上出现这几个字，只能是经过了 extract。 */
const EXTRACTED = "第一章 起夜\n雨落在瓦上，他没有起身。\n第二章 再起\n天亮的时候风停了。\n";

/** 一份普通的 TXT。 */
const TXT = "第一章 灯下\n她把信折好。\n";

/** 后端 `word_import.py` 的 `ENCRYPTED`——前端不认识它，只负责原样摆出来。 */
const ENCRYPTED =
  "这份文档设了打开密码，读不了。先在 Word / WPS 里去掉密码（或者另存一份不带密码的 docx）再导入。";

const file = (bytes: BlobPart, name: string, type = "") => new File([bytes], name, { type });

/** 回的预览照着**收到的正文**拼：屏幕上那几个章名是哪一份字切出来的，一眼就看得出。 */
function mirror(text: string) {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return {
    volumes: [],
    chapters: lines.map((line, index) => ({
      title: line,
      firstLine: line,
      wordCount: line.length,
      line: index + 1,
      volumeIndex: null,
    })),
    rejected: [],
  };
}

type Body = { text: string; filename: string; overrides: Record<string, string> };
type Extract = { url: string; bytes: number[]; upload?: string };

function stub(onExtract: (sent: Extract) => Response | Promise<Response> = () =>
  json(200, { text: EXTRACTED, filename: "稿子.docx", format: "docx" })) {
  /** 按发出去的先后记：`extract` / `preview` / `import`。判据一压在这一串上。 */
  const order: string[] = [];
  const extracts: Extract[] = [];
  const previews: Body[] = [];
  const imports: Body[] = [];
  vi.stubGlobal("location", { ...window.location, reload: vi.fn() });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.startsWith("/api/import/manuscript/extract?")) {
        order.push("extract");
        const sent = {
          url,
          bytes: Array.from(new Uint8Array(init?.body as ArrayBuffer)),
          upload: (init?.headers as Record<string, string> | undefined)?.["X-NavelStar-Write"],
        };
        extracts.push(sent);
        return onExtract(sent);
      }
      if (method === "POST" && url === "/api/import/manuscript/preview") {
        order.push("preview");
        const body = JSON.parse(String(init?.body)) as Body;
        previews.push(body);
        return json(200, mirror(body.text));
      }
      if (method === "POST" && url === "/api/import/manuscript") {
        order.push("import");
        imports.push(JSON.parse(String(init?.body)) as Body);
        return json(200, { revision: work.revision + 1, volumes: 0, chapters: 2 });
      }
      if (method === "GET" && url === "/api/work") return json(200, work);
      if (method === "GET" && url.endsWith("/history")) return json(200, []);
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { order, extracts, previews, imports };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

async function openPanel() {
  render(
    <SessionProvider work={work} initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(railButton("更多"));
  fireEvent.click(screen.getByRole("button", { name: TXT_IMPORT_ACTION }));
  return await screen.findByRole("dialog", { name: TXT_IMPORT_ACTION });
}

function choose(panel: HTMLElement, chosen: File) {
  fireEvent.change(within(panel).getByLabelText(TXT_CHOOSE_LABEL), {
    target: { files: [chosen] },
  });
}

/** 手动放行的回话：「正在读取」那一拍、以及晚回来那一份，都要在回话之前看。 */
function held() {
  let release: (response: Response) => void = () => {};
  const answer = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}

describe("判据一 · Word 先读成字，再走 TXT 那一条", () => {
  it(".docx：先 extract，再拿读出来的字预览；导入发的是同一份", async () => {
    const { order, extracts, previews, imports } = stub();
    const panel = await openPanel();

    choose(panel, file(DOCX_BYTES, "稿子.docx"));

    // 屏幕上的章名只能来自 extract 那一份字：选的字节里一个汉字都没有。
    expect(await within(panel).findByText("第一章 起夜")).toBeInTheDocument();
    expect(order).toEqual(["extract", "preview"]);
    // 发给后端的是那份文件的原字节，文件名走查询串（编码过的）。
    expect(extracts[0].bytes).toEqual(Array.from(DOCX_BYTES));
    expect(extracts[0].url).toBe(
      `/api/import/manuscript/extract?filename=${encodeURIComponent("稿子.docx")}`,
    );
    // 带着写请求要的那个头（`api/writeHeader.ts`）：后端没见到它就 403（EXP-BATCH46 第 5 条，单子 WRITEHEADER 推到全部写接口）。
    expect(extracts[0].upload).toBe("1");
    // 预览的 body：字是读出来的那一份，文件名是作者选的那一个。
    expect(previews[0]).toEqual({ text: EXTRACTED, filename: "稿子.docx", overrides: {} });
    // 灰字那一行就是送出去的文件名。
    expect(within(panel).getByText("稿子.docx")).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: /章接在现有的/ }));
    await waitFor(() => expect(imports).toHaveLength(1));
    expect(imports[0]).toEqual(previews[0]);
    expect(order).toEqual(["extract", "preview", "import"]);
  });

  it.each(["旧稿.doc", "金山.wps"])(
    "%s 同一条路（.wps 和 .doc 是同一个格式，后端按内容认）",
    async (name) => {
      const { order, previews } = stub(() =>
        json(200, { text: EXTRACTED, filename: name, format: "doc" }),
      );
      const panel = await openPanel();

      choose(panel, file(DOC_BYTES, name));

      expect(await within(panel).findByText("第一章 起夜")).toBeInTheDocument();
      expect(order).toEqual(["extract", "preview"]);
      expect(previews[0].filename).toBe(name);
    },
  );

  it("先看内容：一份 docx 被改名成 .txt，照样走 Word 那条", async () => {
    const { order, previews } = stub();
    const panel = await openPanel();

    choose(panel, file(DOCX_BYTES, "改过名.txt", "text/plain"));

    expect(await within(panel).findByText("第一章 起夜")).toBeInTheDocument();
    expect(order).toEqual(["extract", "preview"]);
    expect(previews[0].text).toBe(EXTRACTED);
    // 文件名是作者选的那一个，不是后端回显的（桩回的是「稿子.docx」）：屏幕上那行灰字、没认出标题时的章名都从这一格来。
    expect(previews[0].filename).toBe("改过名.txt");
  });

  it("读的那几秒里有「正在读取」，读完就收", async () => {
    const pending = held();
    stub(() => pending.answer);
    const panel = await openPanel();

    choose(panel, file(DOCX_BYTES, "稿子.docx"));

    expect(await within(panel).findByText(WORD_READING)).toBeInTheDocument();
    pending.release(json(200, { text: EXTRACTED, filename: "稿子.docx", format: "docx" }));
    expect(await within(panel).findByText("第一章 起夜")).toBeInTheDocument();
    expect(within(panel).queryByText(WORD_READING)).toBeNull();
  });
});

describe("判据二 · 读不出来", () => {
  it("后端那句话原样摆出来，不往下发预览", async () => {
    const { order } = stub(() => json(400, { error: "encrypted", detail: ENCRYPTED }));
    const panel = await openPanel();

    choose(panel, file(DOCX_BYTES, "带密码.docx"));

    // 整句、一字不差：前面不套「没能读取：」，后面不补句号。
    const said = await within(panel).findByText(ENCRYPTED);
    expect(said.textContent).toBe(ENCRYPTED);
    expect(order).toEqual(["extract"]);
    expect(within(panel).queryByText(WORD_READING)).toBeNull();
    expect(within(panel).queryByRole("button", { name: /章接在现有的/ })).toBeNull();
  });

  it("连不上后端：说清是读 Word 这一步、什么都还没导进去", async () => {
    stub(() => {
      throw new TypeError("Failed to fetch");
    });
    const panel = await openPanel();

    choose(panel, file(DOCX_BYTES, "稿子.docx"));

    expect(
      await within(panel).findByText(
        "读取 Word 文档失败：无法连接本机服务。尚未导入任何内容。",
      ),
    ).toBeInTheDocument();
  });

  it("后缀是 .doc 内容却不是：交给后端去说，不拿 TXT 那一套悄悄解", async () => {
    const NOT_WORD = "这个文件不是 Word 文档，换成 TXT，或者在 Word / WPS 里另存为 docx 再导入。";
    const { order, extracts } = stub(() => json(400, { error: "not_word", detail: NOT_WORD }));
    const panel = await openPanel();

    choose(panel, file(TXT, "其实是网页.doc"));

    expect(await within(panel).findByText(NOT_WORD)).toBeInTheDocument();
    expect(order).toEqual(["extract"]);
    expect(extracts[0].bytes).toEqual(Array.from(new TextEncoder().encode(TXT)));
  });
});

describe("判据三 · TXT 那一条不碰 extract", () => {
  it(".txt：直接预览，一次 extract 都没有", async () => {
    const { order, previews } = stub();
    const panel = await openPanel();

    choose(panel, file(TXT, "灯下.txt", "text/plain"));

    expect(await within(panel).findByText("第一章 灯下")).toBeInTheDocument();
    expect(order).toEqual(["preview"]);
    expect(previews[0]).toEqual({ text: TXT, filename: "灯下.txt", overrides: {} });
  });
});

describe("判据四 · 换了一份", () => {
  it("Word 还在读时换成 TXT：晚回来的 Word 不许盖掉 TXT", async () => {
    const pending = held();
    const { order, previews } = stub(() => pending.answer);
    const panel = await openPanel();

    choose(panel, file(DOCX_BYTES, "慢.docx"));
    expect(await within(panel).findByText(WORD_READING)).toBeInTheDocument();

    choose(panel, file(TXT, "灯下.txt", "text/plain"));
    expect(await within(panel).findByText("第一章 灯下")).toBeInTheDocument();
    // TXT 已经上了屏，「正在读取」那句该收了。
    expect(within(panel).queryByText(WORD_READING)).toBeNull();

    pending.release(json(200, { text: EXTRACTED, filename: "慢.docx", format: "docx" }));
    // 等那一份真的回来、被读完（而不是还没到）——之后屏幕上还是 TXT。
    await waitFor(() => expect(order).toEqual(["extract", "preview"]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(previews).toHaveLength(1);
    expect(previews[0].filename).toBe("灯下.txt");
    expect(within(panel).getByText("第一章 灯下")).toBeInTheDocument();
    expect(within(panel).queryByText("第一章 起夜")).toBeNull();
  });

  it("读 Word 的时候，上一份稿子不留在屏幕上冒充这一份", async () => {
    const pending = held();
    stub(() => pending.answer);
    const panel = await openPanel();

    choose(panel, file(TXT, "灯下.txt", "text/plain"));
    expect(await within(panel).findByText("第一章 灯下")).toBeInTheDocument();

    choose(panel, file(DOCX_BYTES, "稿子.docx"));
    expect(await within(panel).findByText(WORD_READING)).toBeInTheDocument();
    expect(within(panel).queryByText("第一章 灯下")).toBeNull();
    expect(within(panel).queryByText("灯下.txt")).toBeNull();
    pending.release(json(200, { text: EXTRACTED, filename: "稿子.docx", format: "docx" }));
    expect(await within(panel).findByText("第一章 起夜")).toBeInTheDocument();
  });
});

describe("分路和文件选择框", () => {
  it("isWordFile：zip / OLE 打头的认，后缀是 .doc/.docx/.wps 的认（不分大小写），其余不认", () => {
    const buffer = (bytes: Uint8Array) => bytes.slice().buffer;
    const text = buffer(new TextEncoder().encode(TXT));
    expect(isWordFile("a.bin", buffer(DOCX_BYTES))).toBe(true);
    expect(isWordFile("a.bin", buffer(DOC_BYTES))).toBe(true);
    expect(isWordFile("稿子.DOCX", text)).toBe(true);
    expect(isWordFile("稿子.Doc", text)).toBe(true);
    expect(isWordFile("稿子.wps", text)).toBe(true);
    expect(isWordFile("稿子.txt", text)).toBe(false);
    expect(isWordFile("doc", text)).toBe(false);
    expect(isWordFile("稿子.docx.txt", text)).toBe(false);
    // 短得连魔数都放不下的，照后缀判，不越界。
    expect(isWordFile("a.txt", new Uint8Array([0x50, 0x4b]).buffer)).toBe(false);
    expect(isWordFile("a.txt", new ArrayBuffer(0))).toBe(false);
  });

  it("文件选择框收 .txt / .doc / .docx / .wps", async () => {
    stub();
    const panel = await openPanel();
    const input = within(panel).getByLabelText(TXT_CHOOSE_LABEL);
    expect(input.getAttribute("accept")).toBe(MANUSCRIPT_ACCEPT);
    for (const extension of [".txt", ".doc", ".docx", ".wps"]) {
      expect(MANUSCRIPT_ACCEPT.split(",")).toContain(extension);
    }
  });
});
