import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vitest";
import { organizerStatus } from "./organizerStatus.fixture";
import {
  WORKS_CATEGORY_LABEL,
  WORKS_ROOT_EFFECTIVE_LABEL,
  WORKS_ROOT_ENV_NOTE,
  WORKS_ROOT_LABEL,
  WORKS_ROOT_MISSING,
} from "./panel";
import { SettingsModal } from "./SettingsModal";
import { WorksRootPanel } from "./WorksRootPanel";

/**
 * 「作品文件夹」这一格。
 *
 * 作者 2026-09-08 亲自裁的那一项：他的书在一个文件夹里，「切换作品」只认另一个，于
 * 是名单空了、连切回他正开着的那一部都是 404——**而屏幕上没有一个字说程序去哪儿找
 * 过**。这个文件问的全部是那一格在屏幕上到底成不成立，判断层那一半在
 * `panel.test.ts`，传输层那一半在 `api/settings.test.ts`。
 *
 * 同一句裁决的后半句是硬约束，也在这里守着：**这一轮不搬任何文件，不建任何文件夹。**
 */

type Answer = { payload: unknown; status?: number };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

type Call = { method: string; url: string; body: string | null };

/**
 * 只答 `/settings/works-root` 这一条路，别的一律抛。
 *
 * 「别的一律抛」不是洁癖：这一格**不许自己去建目录**，而一次 `POST …/mkdir` 在这个
 * 桩下会当场炸出来，不用等谁去数断言。下面那条判据还会再把整份清单钉死一遍。
 */
function stubWorksRoot(get: Answer, put?: Answer): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, body: init?.body === undefined ? null : String(init.body) });
      if (url.endsWith("/settings/works-root")) {
        if (method === "GET") return json(get.status ?? 200, get.payload);
        if (method === "PUT" && put !== undefined) return json(put.status ?? 200, put.payload);
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

/** 一份好的响应，五个字段齐。每条测试只改自己要问的那几个。 */
const STORED = {
  worksRoot: "/Users/x/书",
  effective: "/Users/x/书",
  source: "settings",
  exists: true,
  defaultPackageCount: 0,
};

const input = () => screen.getByLabelText(WORKS_ROOT_LABEL) as HTMLInputElement;
const saveButton = () => screen.getByRole("button", { name: "保存" });

describe("作品文件夹这一格", () => {
  it("首读晚到不冲掉作者已经打的字（BACKUP2 收尾，同「备份文件夹」那一格）：两次首读里后一次压住 → 打字 → 放行 → 字还在", async () => {
    // 开发版是 StrictMode：挂上时读两次。变异点：~~读回来一律 setTyped~~。
    let release: () => void = () => undefined;
    const held = new Promise<void>((done) => (release = done));
    let gets = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL, init?: RequestInit) => {
        const url = String(request instanceof Request ? request.url : request);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.endsWith("/settings/works-root") && method === "GET") {
          gets += 1;
          if (gets === 2) await held;
          return json(200, STORED);
        }
        throw new Error(`没有预料到的请求：${method} ${url}`);
      }),
    );
    render(
      <StrictMode>
        <WorksRootPanel />
      </StrictMode>,
    );
    await screen.findByLabelText(WORKS_ROOT_LABEL);
    expect(gets).toBe(2);
    fireEvent.change(input(), { target: { value: "/Volumes/新盘/书" } });
    await act(async () => {
      release();
      await held;
    });
    expect(input()).toHaveValue("/Volumes/新盘/书");
  });

  /**
   * **判据 F2。** 点左边那一项，右边真的换成这一格。
   *
   * 守的是 `SettingsModal` 里 `{active === "works" && <WorksRootPanel />}` 那一行：
   * 把它删掉，左边那颗按钮照旧点得动、`aria-current` 照旧会挪过去，而右边是一片空
   * 白——「点得开但里面什么都没有」正是 `SETTINGS_CATEGORIES` 那条「不预置灰掉的占
   * 位」要拦的东西。所以这一条断言的是**面板里的输入框**，不是那颗按钮的状态。
   */
  it("点「作品文件夹」，右边换成这一格——不是一片空白", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (request: RequestInfo | URL) => {
        const url = String(request instanceof Request ? request.url : request);
        if (url.endsWith("/settings/works-root")) return json(200, STORED);
        if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
        if (url.endsWith("/settings/model")) {
          return json(200, {
            models: [],
            model: null,
            modelStatus: { usable: false, reason: "还没配模型" },
            organizerModel: null,
            organizerReasoningEffort: null,
            organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
            writerModel: null,
            writerReasoningEffort: null,
            writerModelStatus: { usable: true, reason: null },
            reasoningEffort: "medium",
            configPath: "/Users/an/.config/navelstar/settings.json",
            profiles: [],
          });
        }
        throw new Error(`没有预料到的请求：${url}`);
      }),
    );

    // 书架上那个框（书里那一支 11-15 删了；书里的设置页「作品文件夹」那一类同一个面板，e2e history-settings-pages 五类都点开过）。
    render(<SettingsModal onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "设置" });
    fireEvent.click(within(dialog).getByRole("button", { name: WORKS_CATEGORY_LABEL }));

    expect(await within(dialog).findByLabelText(WORKS_ROOT_LABEL)).toBeInTheDocument();
    expect(within(dialog).getByText(WORKS_ROOT_EFFECTIVE_LABEL)).toBeInTheDocument();
  });

  /**
   * **判据 F3。** 文件夹不存在 → 说一声；**不拦保存，也不去建**。
   *
   * 作者的裁决后半句是硬的：磁盘上一个文件都不动。他可能是先填好路径再去 Finder 里
   * 建那个文件夹，也可能是外接盘还没插——这两种情况下弹一个「要不要建」都是替他动磁
   * 盘。所以这一条同时钉三件事：那句话在屏幕上、保存照样成功、**整份请求清单里只有
   * 一读一写**，没有第三条。
   */
  it("文件夹还不存在时只说一声：保存照样成功，一条建目录的请求都没发", async () => {
    const missing = { ...STORED, worksRoot: "~/还没建的书", effective: "/Users/x/还没建的书", exists: false };
    const calls = stubWorksRoot({ payload: missing }, { payload: missing });

    render(<WorksRootPanel />);
    expect(await screen.findByText(WORKS_ROOT_MISSING)).toBeInTheDocument();

    fireEvent.click(saveButton());
    expect(await screen.findByText("已保存。")).toBeInTheDocument();
    // 存完那句话还在——「不存在」不是一次保存就能变的事，后端说的还是 false。
    expect(screen.getByText(WORKS_ROOT_MISSING)).toBeInTheDocument();

    /*
      整份清单钉死。多出**任何**第三条——`POST …/mkdir`、一次「顺手建一下」的
      PUT——这里就红。断言写成「没有 POST」挡不住换个动词的同一件事。
    */
    expect(calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", "/api/settings/works-root"],
      ["PUT", "/api/settings/works-root"],
    ]);
  });

  /**
   * **判据 F4。** 环境变量顶着的时候，这一格只能看。
   *
   * 能打字而改完不生效，比不让打更坏：作者会以为自己已经改好了，而名单还是空的。
   * 把 `readOnly` 拆掉，这一条红。
   */
  it("被环境变量顶着时，输入框只读，并且说清楚在这儿改不生效", async () => {
    stubWorksRoot({ payload: { ...STORED, source: "env" } });

    render(<WorksRootPanel />);

    expect(await screen.findByText(WORKS_ROOT_ENV_NOTE)).toBeInTheDocument();
    expect(input()).toHaveAttribute("readonly");
    // 不显示环境变量的值：真正生效的那条路径已经在「现在去这儿找」那一行了，再印一
    // 遍只是多一处会和真相分家的地方。
    expect(WORKS_ROOT_ENV_NOTE).toContain("NAVELSTAR_WORKS_HOME");
  });

  /**
   * **判据 F5。** 保存成功之后，屏幕上的 `effective` 用的是**响应里那一份**。
   *
   * `~` 只有后端展开得了。改成「拿输入框里的原文回写」，作者填 `~/书` 就会看见
   * `~/书`——那不是程序去找的那个地方，而这一行的全部作用就是回答「到底去哪儿」。
   */
  it("保存后「现在去这儿找」是后端展开过的那条路径，不是输入框里的原文", async () => {
    stubWorksRoot(
      { payload: { worksRoot: "", effective: "/Users/x/NavelStar", source: "default", exists: true, defaultPackageCount: 0 } },
      { payload: { worksRoot: "~/书", effective: "/Users/x/书", source: "settings", exists: true, defaultPackageCount: 0 } },
    );

    render(<WorksRootPanel />);
    await screen.findByLabelText(WORKS_ROOT_LABEL);
    fireEvent.change(input(), { target: { value: "~/书" } });
    fireEvent.click(saveButton());

    expect(await screen.findByText("/Users/x/书")).toBeInTheDocument();
    // 输入框里留着原文（那是作者填的），但**屏幕上没有第二个地方**把 `~/书` 当成
    // 一条真路径显示出来。
    expect(screen.queryByText("~/书")).toBeNull();
    expect(input().value).toBe("~/书");
  });

  /**
   * **判据 F6。** 清空输入框再保存，发出去的是 `{"worksRoot": ""}`。
   *
   * 空串的意思是「把这一项删掉、退回默认」。写成「空的就不发这个键」或者发一个
   * `null`，作者按完保存会看到「已保存」，而磁盘上那条路径一个字节都没变——他下一次
   * 打开设置看到的还是它。
   */
  it("清空再保存，body 里带着一个空串——不是省略这个键，也不是 null", async () => {
    const calls = stubWorksRoot(
      { payload: STORED },
      { payload: { worksRoot: "", effective: "/Users/x/NavelStar", source: "default", exists: true, defaultPackageCount: 0 } },
    );

    render(<WorksRootPanel />);
    await screen.findByLabelText(WORKS_ROOT_LABEL);
    fireEvent.change(input(), { target: { value: "" } });
    fireEvent.click(saveButton());

    await screen.findByText("已保存。");
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.body).toBe(JSON.stringify({ worksRoot: "" }));
    // 「这个键在不在」单独问一遍：`{}` 和 `{"worksRoot": null}` 在上面那个等式里都
    // 会红，但红在哪儿看不出来。
    const sent = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(Object.hasOwn(sent, "worksRoot")).toBe(true);
    expect(sent.worksRoot).toBe("");
  });

  /**
   * **判据 F7。** 后端 400 → 屏幕上是后端那句人话，**输入框里的字一个不许清**。
   *
   * 相对路径那一条回来的时候，作者手里那条路径只差一个前缀。清掉它，他得从头再打
   * 一遍——而这一格的输入框正是他这一轮唯一要打的字。
   */
  it("保存被后端挡回来时，显示后端那句话，输入框里的原文还在", async () => {
    const detail = "作品文件夹要填一条绝对路径。";
    stubWorksRoot(
      { payload: STORED },
      { payload: { error: "invalid_works_root", detail }, status: 400 },
    );

    render(<WorksRootPanel />);
    await screen.findByLabelText(WORKS_ROOT_LABEL);
    fireEvent.change(input(), { target: { value: "书" } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByRole("status").textContent).toContain(detail));
    expect(input().value).toBe("书");
    // 屏幕上那条生效路径也没动：这一次什么都没存进去。
    expect(screen.getByText(STORED.effective)).toBeInTheDocument();
  });
});
