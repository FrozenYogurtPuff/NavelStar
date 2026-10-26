import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OrganizerStatus } from "../api/organizer";
import { IndexSection } from "./IndexSection";
import { organizerStatus } from "./organizerStatus.fixture";
import {
  INDEX_BOOK_BOUND_ON_HOME,
  INDEX_MODEL_NONE,
  ledgerErrorLine,
  NO_INDEX_MODEL,
  ORGANIZER_POLL_MS,
  organizerTimeLabel,
  rebuildConfirmLine,
} from "./panel";

/*
  设置「模型」那一页的「索引层」那一节（作者 10-26，单子 order-fe-step1c-index-ui）：选索引模型（照对话模型那一套）、进度、暂停 / 继续 /
  全部重建、开着才刷新。回包形状照 be 1a 报告第二节那几份真回包（`organizerStatus.fixture.ts`、`api/organizer.test.ts`）。只读翻看那一窗在
  `IndexViewer.test.tsx`。
*/

type Call = { method: string; url: string; body: unknown };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PROFILE = {
  id: "p1",
  name: "便宜那一家",
  baseUrl: "https://api.example.com/v1",
  apiKey: { configured: true, hint: "…abcd" },
  enabledModels: ["chat-big", "tidy-mini"],
  availableModels: ["chat-big", "tidy-mini"],
  keyless: false,
  enabled: true,
  protocol: "openai",
};

const SETTINGS = {
  models: [
    { qualified: "p1:chat-big", profileId: "p1", providerName: PROFILE.name, model: "chat-big" },
    { qualified: "p1:tidy-mini", profileId: "p1", providerName: PROFILE.name, model: "tidy-mini" },
  ],
  model: "p1:chat-big",
  modelStatus: { usable: true, reason: null },
  organizerModel: null as string | null,
  organizerReasoningEffort: null as string | null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" as string | null },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: null,
  profiles: [PROFILE],
};

type Settings = typeof SETTINGS;

const CHOSEN: Partial<Settings> = {
  organizerModel: "p1:tidy-mini",
  organizerModelStatus: { usable: true, reason: null },
};

/** 指定了索引模型、后台在跑的一本书。 */
const RUNNING = organizerStatus({
  modelConfigured: true,
  modelStatus: { usable: true, reason: null },
  running: true,
  reason: null,
  done: 1,
  stale: 1,
  pending: 1,
  progress: "已索引 1 / 3 章",
  current: { chapterId: "c2", title: "名册", index: 2 },
  pendingChars: 85,
});

/** 一串答复按次序发出去，发完了就一直重复最后那一份。 */
function sequence<T>(list: readonly T[]): () => T {
  let at = 0;
  return () => list[Math.min(at++, list.length - 1)];
}

type Options = {
  settings?: readonly Partial<Settings>[];
  status?: readonly OrganizerStatus[];
  /** 三颗按钮回什么（缺省：照 `status` 那一串的下一份，暂停 / 继续把 `paused` 翻过去）。 */
  action?: (which: "pause" | "resume" | "rebuild") => Response;
  organizerPut?: () => Response;
  /** 读进度回包之前先等它（拿来把一次请求攥在半路上）。 */
  beforeStatus?: () => Promise<void>;
};

function stubBackend(options: Options = {}): Call[] {
  const calls: Call[] = [];
  const nextSettings = sequence(options.settings ?? [{}]);
  const nextStatus = sequence(options.status ?? [organizerStatus()]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
      if (url.endsWith("/settings/model")) return json(200, { ...SETTINGS, ...nextSettings() });
      if (url.endsWith("/settings/organizer") && method === "PUT") return (options.organizerPut ?? (() => json(200, { saved: true })))();
      if (url.endsWith("/organizer/status")) {
        if (options.beforeStatus !== undefined) await options.beforeStatus();
        return json(200, nextStatus());
      }
      const action = /\/organizer\/(pause|resume|rebuild)$/.exec(url);
      if (action !== null && method === "POST") {
        const which = action[1] as "pause" | "resume" | "rebuild";
        if (options.action !== undefined) return options.action(which);
        return json(200, { ...nextStatus(), paused: which === "pause", reason: which === "pause" ? "索引已暂停" : null });
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

afterEach(() => {
  vi.useRealTimers();
});

const statusReads = (calls: Call[]) => calls.filter((call) => call.method === "GET" && call.url.endsWith("/organizer/status")).length;
const writes = (calls: Call[]) => calls.filter((call) => call.method !== "GET");
const modelSelect = () => screen.getByLabelText("索引模型") as HTMLSelectElement;
const section = () => document.querySelector<HTMLElement>("[data-index-layer-section]") as HTMLElement;

/** 挂上去，等设置和进度都读回来（下拉出现、进度那一行出现）。 */
async function renderSection(options: Options = {}) {
  const calls = stubBackend(options);
  const view = render(<IndexSection />);
  await screen.findByLabelText("索引模型");
  await waitFor(() => expect(document.querySelector("[data-organizer-progress-line]")).not.toBeNull());
  return { calls, view };
}

describe("没指定 / 指定了：两种样子", () => {
  it("没指定：明说「还没指定索引模型，索引不会开始」；下拉停在「不指定」，不替作者预选；没有思考深度、暂停、全部重建；一笔都不写", async () => {
    const { calls } = await renderSection();

    expect(within(section()).getAllByText(NO_INDEX_MODEL)).toHaveLength(1);
    expect(modelSelect()).toHaveValue("");
    expect(modelSelect().options[0].textContent).toBe(INDEX_MODEL_NONE);
    // 对话模型选着（`p1:chat-big`），也不拿它顶：下拉不停在它上面。
    expect(modelSelect().value).not.toBe(SETTINGS.model);
    expect(screen.queryByRole("button", { name: /索引模型的思考深度/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "暂停索引" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部重建" })).toBeNull();
    // 后端那一句「还没指定索引模型」不另印一遍：同一屏上一句就够。
    expect(within(section()).queryByText("还没指定索引模型")).toBeNull();
    expect(screen.getByRole("button", { name: "翻看索引层" })).toBeInTheDocument();
    expect(writes(calls)).toEqual([]);
  });

  it("指定了：下拉停在那一个、「还没指定」那句不在；思考深度在（`null` 读成「不指定」）；暂停、全部重建在", async () => {
    await renderSection({ settings: [CHOSEN], status: [RUNNING] });

    expect(modelSelect()).toHaveValue("p1:tidy-mini");
    expect(within(section()).queryByText(NO_INDEX_MODEL)).toBeNull();
    expect(screen.getByRole("button", { name: "索引模型的思考深度：不指定" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "暂停索引" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "全部重建" })).toBeInTheDocument();
    expect(screen.getByText("索引请求发往：https://api.example.com/v1")).toBeInTheDocument();
  });

  it("指定了但用不了（档案停用）：后端那句原样，不说「还没指定」", async () => {
    const reason = "索引模型“tidy-mini”所在的档案“便宜那一家”已停用";
    await renderSection({
      settings: [{ organizerModel: "p1:tidy-mini", organizerModelStatus: { usable: false, reason } }],
      status: [organizerStatus({ modelConfigured: true, modelStatus: { usable: false, reason }, reason })],
    });

    expect(within(section()).getAllByText(reason)).toHaveLength(1);
    expect(within(section()).queryByText(NO_INDEX_MODEL)).toBeNull();
  });

  it("落库的那个不在表里：照实列出来，标签是后端那一句，不替作者换一个", async () => {
    const reason = "索引模型所在的档案已删除";
    const { calls } = await renderSection({
      settings: [{ organizerModel: "gone:tidy", organizerModelStatus: { usable: false, reason } }],
    });

    expect(modelSelect()).toHaveValue("gone:tidy");
    expect([...modelSelect().options].map((one) => one.textContent)).toContain(reason);
    expect(writes(calls)).toEqual([]);
  });
});

describe("选索引模型、思考深度：照对话模型那一套", () => {
  it("选一个：发限定名和思考深度（没动过就是 `null`），存完重读设置和进度", async () => {
    const { calls } = await renderSection({ settings: [{}, CHOSEN], status: [organizerStatus(), RUNNING] });
    const before = calls.length;

    fireEvent.change(modelSelect(), { target: { value: "p1:tidy-mini" } });

    await waitFor(() => expect(screen.getByRole("button", { name: "暂停索引" })).toBeInTheDocument());
    const after = calls.slice(before).map((call) => [call.method, call.url, call.body]);
    expect(after).toEqual([
      ["PUT", "/api/settings/organizer", { model: "p1:tidy-mini", reasoningEffort: null }],
      ["GET", "/api/settings/model", undefined],
      ["GET", "/api/organizer/status", undefined],
    ]);
    expect(within(section()).queryByText(NO_INDEX_MODEL)).toBeNull();
  });

  it("选「不指定（不索引）」：发 `model: null`", async () => {
    const { calls } = await renderSection({ settings: [CHOSEN, {}], status: [RUNNING, organizerStatus()] });

    fireEvent.change(modelSelect(), { target: { value: "" } });

    await waitFor(() => expect(within(section()).getByText(NO_INDEX_MODEL)).toBeInTheDocument());
    expect(writes(calls).map((call) => call.body)).toEqual([{ model: null, reasoningEffort: null }]);
  });

  it("思考深度：滑动条多一档「不指定」在最左；拨到 high 发 `high`，拨回「不指定」发 `null`，模型那一格照带", async () => {
    const { calls } = await renderSection({
      settings: [CHOSEN, { ...CHOSEN, organizerReasoningEffort: "high" }, CHOSEN],
      status: [RUNNING],
    });

    fireEvent.click(screen.getByRole("button", { name: "索引模型的思考深度：不指定" }));
    const slider = screen.getByRole("slider", { name: "索引模型的思考深度" });
    expect(slider).toHaveAttribute("max", "5");
    expect(slider).toHaveValue("0");
    fireEvent.change(slider, { target: { value: "3" } });
    expect(screen.getByRole("button", { name: "索引模型的思考深度：high" })).toBeInTheDocument();
    await waitFor(() => expect(writes(calls)).toHaveLength(1));

    fireEvent.change(screen.getByRole("slider", { name: "索引模型的思考深度" }), { target: { value: "0" } });
    await waitFor(() => expect(writes(calls)).toHaveLength(2));
    expect(writes(calls).map((call) => call.body)).toEqual([
      { model: "p1:tidy-mini", reasoningEffort: "high" },
      { model: "p1:tidy-mini", reasoningEffort: null },
    ]);
  });

  it("没存进去：下拉退回去，那一句留着", async () => {
    await renderSection({ organizerPut: () => json(500, { error: "boom", detail: "写不进去" }) });

    fireEvent.change(modelSelect(), { target: { value: "p1:tidy-mini" } });

    expect(await screen.findByText("没能换索引模型：写不进去")).toBeInTheDocument();
    expect(modelSelect()).toHaveValue("");
  });
});

describe("进度那几个数照回包画", () => {
  it("「已索引 N / M 章」是后端那一句原样；过期 / 待索引 / 失败的章数、正在索引第几章、待索引的字数、最近一次错误（原文进详情）都照回包", async () => {
    const at = "2026-10-25T17:28:55+00:00";
    await renderSection({
      settings: [CHOSEN],
      status: [
        organizerStatus({
          ...RUNNING,
          // 故意和下面几个数对不上：这一句是后端拼的，这一侧不拿 `done` / `chapters` 自己再拼一句。
          progress: "已索引 7 / 9 章",
          stale: 4,
          pending: 5,
          failed: 6,
          empty: 1,
          current: { chapterId: "c3", title: "青绫纸", index: 5 },
          pendingChars: 23456,
          lastError: { chapterId: "c3", title: "青绫纸", code: "rate_limited", message: "服务商让慢一点。", detail: "error=ModelHTTPError status=429", at },
        }),
      ],
    });

    expect(document.querySelector("[data-organizer-progress-line]")?.textContent).toBe("已索引 7 / 9 章");
    expect(document.querySelector("[data-organizer-counts]")?.textContent).toBe("过期 4 章 · 待索引 5 章 · 失败 6 章（另有 1 章空章，不用索引）");
    expect(document.querySelector("[data-organizer-activity]")?.textContent).toBe("正在索引第 5 章「青绫纸」。");
    expect(document.querySelector("[data-organizer-pending-chars]")?.textContent).toBe("待索引的章还有约 2.3 万字（含过期的章），会按这些字数花额度。");
    const lastError = document.querySelector<HTMLElement>("[data-organizer-last-error]") as HTMLElement;
    expect(within(lastError).getByText(`最近一次出错（「青绫纸」，${organizerTimeLabel(at)}）：服务商让慢一点。`)).toBeInTheDocument();
    // 原文收在「详情」里（同协作栏「出错说人话」那一套 `FailureDetail`）。
    expect(lastError.querySelector("[data-failure-detail] pre")?.textContent).toBe("error=ModelHTTPError status=429");
  });

  it("「已索引 N / M 章」下面两行：账记到第几章（或「账还没开始记」）、地图做了几段，都是后端那一句原样；账出过错给那句人话", async () => {
    // 缺省那一份：还没开始记、地图一段没做。
    const fresh = await renderSection();
    const lines = () => [...document.querySelectorAll<HTMLElement>("[data-organizer-progress] > p")].map((one) => one.textContent);
    expect(lines().slice(0, 3)).toEqual(["已索引 0 / 3 章", "账还没开始记", "地图做了 0 / 1 段"]);
    expect(document.querySelector("[data-organizer-threads-error]")).toBeNull();
    fresh.view.unmount();

    const message = "记伏笔时索引模型交回的格式不对，过一会儿再试。";
    await renderSection({
      settings: [CHOSEN],
      status: [
        organizerStatus({
          ...RUNNING,
          progress: "已索引 4 / 4 章",
          threads: {
            through: { chapterNumber: 4, chapterId: "c4", title: "拆信" }, stoppedAt: null, open: 2, resolved: 1, progress: "账记到第 4 章",
            lastError: { code: "bad_output", message, detail: "error=UnexpectedModelBehavior", at: null, attempts: 2 },
          },
          map: { done: 2, stale: 0, pending: 0, total: 2, progress: "地图做了 2 / 2 段" },
        }),
      ],
    });
    expect(lines().slice(0, 3)).toEqual(["已索引 4 / 4 章", "账记到第 4 章", "地图做了 2 / 2 段"]);
    const error = document.querySelector<HTMLElement>("[data-organizer-threads-error]") as HTMLElement;
    expect(within(error).getByText(ledgerErrorLine(message))).toBeInTheDocument();
    expect(error.querySelector("[data-failure-detail] pre")?.textContent).toBe("error=UnexpectedModelBehavior");
  });

  it.each([
    ["暂停着：后端那句「索引已暂停」，按钮是「继续索引」", { paused: true, reason: "索引已暂停", current: null }, "索引已暂停", "继续索引"],
    [
      "出错停下（没暂停）：停下那一句人话，按钮也是「继续索引」",
      { blocked: { code: "provider_auth", message: "服务商拒绝了索引请求。" }, reason: "服务商拒绝了索引请求。", current: null },
      "服务商拒绝了索引请求。",
      "继续索引",
    ],
    ["出错以后在退避：约几秒后再试", { retryInSeconds: 30, current: null }, "上一次出错了，约 30 秒后再试。", "暂停索引"],
  ] as const)("%s", async (_name, change, line, button) => {
    await renderSection({ settings: [CHOSEN], status: [organizerStatus({ ...RUNNING, ...change })] });

    expect(document.querySelector("[data-organizer-activity]")?.textContent).toBe(line);
    expect(screen.getByRole("button", { name: button })).toBeInTheDocument();
  });

  it("暂停着又出错停下了：两句都在（后端的 `reason` 说暂停，停下那一句另起一行）", async () => {
    await renderSection({
      settings: [CHOSEN],
      status: [organizerStatus({ ...RUNNING, paused: true, reason: "索引已暂停", current: null, blocked: { code: "provider_auth", message: "服务商拒绝了索引请求。" } })],
    });

    expect(within(section()).getByText("索引已暂停")).toBeInTheDocument();
    expect(within(section()).getByText("服务商拒绝了索引请求。")).toBeInTheDocument();
  });

  it("没有待索引的字就不说那一句", async () => {
    await renderSection({ settings: [CHOSEN], status: [organizerStatus({ ...RUNNING, pending: 0, stale: 0, pendingChars: 0, current: null })] });

    expect(document.querySelector("[data-organizer-pending-chars]")).toBeNull();
  });
});

describe("暂停 / 继续 / 全部重建：调对接口，重建先确认", () => {
  it("暂停：发 POST /organizer/pause，屏幕照回包换成暂停着的样子", async () => {
    const { calls } = await renderSection({ settings: [CHOSEN], status: [RUNNING] });

    fireEvent.click(screen.getByRole("button", { name: "暂停索引" }));

    expect(await screen.findByRole("button", { name: "继续索引" })).toBeInTheDocument();
    expect(writes(calls).map((call) => [call.method, call.url])).toEqual([["POST", "/api/organizer/pause"]]);
    expect(document.querySelector("[data-organizer-activity]")?.textContent).toBe("索引已暂停");
  });

  it("继续：发 POST /organizer/resume", async () => {
    const { calls } = await renderSection({ settings: [CHOSEN], status: [organizerStatus({ ...RUNNING, paused: true, reason: "索引已暂停" })] });

    fireEvent.click(screen.getByRole("button", { name: "继续索引" }));

    expect(await screen.findByRole("button", { name: "暂停索引" })).toBeInTheDocument();
    expect(writes(calls).map((call) => [call.method, call.url])).toEqual([["POST", "/api/organizer/resume"]]);
  });

  it("全部重建：先说清会重新花一遍额度、不发请求；「不重建了」收回去；「确定全部重建」才发一次 POST /organizer/rebuild", async () => {
    const { calls } = await renderSection({ settings: [CHOSEN], status: [RUNNING] });

    fireEvent.click(screen.getByRole("button", { name: "全部重建" }));
    const confirm = document.querySelector<HTMLElement>("[data-organizer-rebuild-confirm]") as HTMLElement;
    expect(within(confirm).getByText(rebuildConfirmLine(RUNNING))).toBeInTheDocument();
    expect(rebuildConfirmLine(RUNNING)).toBe("全部重建会清掉这本书已有的索引，把 3 章从头再索引一遍，会重新花一遍额度。");
    expect(writes(calls)).toEqual([]);

    fireEvent.click(within(confirm).getByRole("button", { name: "不重建了" }));
    expect(document.querySelector("[data-organizer-rebuild-confirm]")).toBeNull();
    expect(writes(calls)).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "全部重建" }));
    fireEvent.click(screen.getByRole("button", { name: "确定全部重建" }));
    await waitFor(() => expect(document.querySelector("[data-organizer-rebuild-confirm]")).toBeNull());
    expect(writes(calls).map((call) => [call.method, call.url])).toEqual([["POST", "/api/organizer/rebuild"]]);
  });

  it("没成：「没能全部重建：<后端那句>」留着", async () => {
    await renderSection({
      settings: [CHOSEN],
      status: [RUNNING],
      action: () => json(500, { error: "boom", detail: "库是新版本的程序写的" }),
    });

    fireEvent.click(screen.getByRole("button", { name: "全部重建" }));
    fireEvent.click(screen.getByRole("button", { name: "确定全部重建" }));

    expect(await screen.findByText("没能全部重建：库是新版本的程序写的")).toBeInTheDocument();
  });
});

describe("进度会动：开着才刷", () => {
  it(`挂着每 ${ORGANIZER_POLL_MS} 毫秒问一次、屏幕跟着换；卸掉（关了设置、换了分类）就一次都不再问，定时器一个不剩`, async () => {
    /*
      假定时器装在挂上去**之前**：轮询那一个定时器是第一次读回来之后排的，装晚了它排在真计时器上，下面数不到。代价是这一格不许用 `findBy` /
      `waitFor`（RTL 自己要真计时器），从挂上到读回来全是 promise，`act` 冲几遍就够。
    */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const calls = stubBackend({
      settings: [CHOSEN],
      status: [RUNNING, organizerStatus({ ...RUNNING, done: 2, stale: 0, progress: "已索引 2 / 3 章", current: { chapterId: "c3", title: "青绫纸", index: 3 } })],
    });
    const flush = async () => {
      for (let n = 0; n < 5; n += 1) await act(async () => {});
    };
    const view = render(<IndexSection />);
    await flush();
    expect(statusReads(calls)).toBe(1);
    expect(document.querySelector("[data-organizer-progress-line]")?.textContent).toBe("已索引 1 / 3 章");

    await act(async () => void vi.advanceTimersByTime(ORGANIZER_POLL_MS - 1));
    await flush();
    expect(statusReads(calls)).toBe(1);

    await act(async () => void vi.advanceTimersByTime(1));
    await flush();
    expect(statusReads(calls)).toBe(2);
    expect(document.querySelector("[data-organizer-progress-line]")?.textContent).toBe("已索引 2 / 3 章");
    expect(document.querySelector("[data-organizer-activity]")?.textContent).toBe("正在索引第 3 章「青绫纸」。");

    await act(async () => void vi.advanceTimersByTime(ORGANIZER_POLL_MS));
    await flush();
    expect(statusReads(calls)).toBe(3);

    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => void vi.advanceTimersByTime(ORGANIZER_POLL_MS * 3));
    await flush();
    expect(statusReads(calls)).toBe(3);
  });

  it("关设置那一下进度请求还在路上：卸掉以后它才回来，也不再排下一次（一直每 5 秒问下去的那种漏）", async () => {
    /*
      上一条卸掉时请求都已经回来了，定时器清掉就够；这一条是请求还没回来就卸掉——回来那一下要认出「已经卸掉了」，不许再排下一次。
      CONTROL 10-26 的刀 U1（拿掉 `tick` 里那句 `if (stopped) return;`）在上一条下面是绿的，这一条要红。
    */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let holding = false;
    const waiting: (() => void)[] = [];
    const calls = stubBackend({
      settings: [CHOSEN],
      status: [RUNNING],
      beforeStatus: () => (holding ? new Promise<void>((done) => waiting.push(done)) : Promise.resolve()),
    });
    const flush = async () => {
      for (let n = 0; n < 5; n += 1) await act(async () => {});
    };
    const view = render(<IndexSection />);
    await flush();
    expect(statusReads(calls)).toBe(1);

    // 第二次读进度攥在半路上，这时关掉设置。
    holding = true;
    await act(async () => void vi.advanceTimersByTime(ORGANIZER_POLL_MS));
    await flush();
    expect(statusReads(calls)).toBe(2);
    expect(waiting).toHaveLength(1);
    view.unmount();

    // 放它回来，再过好几个周期：一次都不再问，定时器一个不剩。
    holding = false;
    for (const done of waiting.splice(0)) done();
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => void vi.advanceTimersByTime(ORGANIZER_POLL_MS * 4));
    await flush();
    expect(statusReads(calls)).toBe(2);
  });

  it("主页上（没有打开的书）：只摆索引模型的选择，进度一次都不问", async () => {
    const calls = stubBackend();
    render(<IndexSection scope="home" />);
    await screen.findByLabelText("索引模型");

    expect(screen.getByText(INDEX_BOOK_BOUND_ON_HOME)).toBeInTheDocument();
    expect(within(section()).getByText(NO_INDEX_MODEL)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "翻看索引层" })).toBeNull();
    expect(calls.some((call) => call.url.includes("/organizer/"))).toBe(false);
  });
});
