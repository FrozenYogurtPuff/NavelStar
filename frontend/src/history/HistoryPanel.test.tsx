import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryRestoreResponse, HistoryVersion } from "../api/writes";
import { HistoryPanel } from "./HistoryPanel";

/**
 * 面板这一层的测试。**判断层的答案已经在 `versions.test.ts` 里钉住了**（怎么分段、签上写什么、默认名、回执那句话），这里
 * 只问组件独有的事：请求发到哪一条路由、哪些行画得出来、谁在谁上面、点下去 / 按下去之后发生了什么。
 *
 * 2026-09-30（H2a）面板重做之后，旧判据一条没删，改写成新样子：「手动的画出来、自动的默认折叠」→「不分组不折叠」；
 * 「存一份」→「手动保存」就地起名；「还原成功交给调用点」→ 另加「面板不关、多出还原前、那句话」。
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

/**
 * 面板眼里的「此刻」：2026-09-30 周三 01:20。整份文件只把 `Date` 钉住（计时器照真的走——`waitFor` 要用）：「今天 / 昨天」、
 * 默认名字、新存的那一份的时间，全都相对这一刻，跑在哪一天都是同一个答案。
 */
const NOW = new Date(2026, 8, 30, 1, 20);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
  // 单栏那几条把窗口改窄了；jsdom 的缺省是 1024。
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1024 });
});

const narrow = () => Object.defineProperty(window, "innerWidth", { configurable: true, value: 700 });

const at = (month: number, day: number, hour: number, minute: number): string =>
  new Date(2026, month - 1, day, hour, minute).toISOString();

const version = (over: Partial<HistoryVersion> & { id: string }): HistoryVersion => ({
  createdAt: at(9, 29, 9, 30),
  label: "",
  packageTitle: "列表行上的旧作品名",
  source: "session",
  ...over,
});

/** 两份都是昨天的；**自动那一份比手动的新**——不分组的列表里它排在手动的上面。 */
const manual = version({ id: "m1", source: "manual", label: "改结局之前", createdAt: at(9, 29, 9, 30) });
const auto = version({ id: "a1", source: "before-apply", createdAt: at(9, 29, 10, 30) });

const restored: HistoryRestoreResponse = {
  revision: 3,
  beforeRestoreId: "before-1",
  packageTitle: "巡夜司",
};
/** 还原时后端自己打的那一份。 */
const beforeRestoreRow = version({ id: "before-1", source: "before-restore", label: "还原前", createdAt: at(9, 30, 1, 20) });

/**
 * 默认服务：列表两条，预检说好，还原成功。**列表是活的**：存一份、还原之后再读，读到的是多了那一行的列表——面板要的
 * 「新的那一行出现在「当前」下面」「多出一份「还原前」」都靠这个。每一条都可以按请求覆盖。
 */
function service(
  over: (call: Call) => Response | null = () => null,
  list: HistoryVersion[] = [manual, auto],
) {
  const rows = [...list];
  return stubService((call) => {
    const custom = over(call);
    if (custom !== null) return custom;
    if (call.method === "GET" && call.url.endsWith("/history")) return json(200, rows);
    if (call.url.includes("/restore-impact")) {
      return json(200, {
        packageTitle: "快照里的真作品名",
        createdAt: at(9, 29, 9, 30),
        integrityOk: true,
      });
    }
    if (call.method === "POST" && call.url.includes("/restore")) {
      rows.unshift(beforeRestoreRow);
      return json(200, restored);
    }
    if (call.method === "POST" && call.url.endsWith("/history")) {
      const created = version({
        id: `new-${rows.length}`,
        source: "manual",
        label: String(call.body?.label ?? ""),
        createdAt: new Date().toISOString(),
      });
      rows.unshift(created);
      return json(200, created);
    }
    throw new Error(`没有预料到的请求 ${call.method} ${call.url}`);
  });
}

function open(
  props: {
    onClose?: () => void;
    onRestored?: (restored: HistoryRestoreResponse, message: string) => void;
  } = {},
) {
  render(
    <HistoryPanel
      onClose={props.onClose ?? (() => {})}
      onRestored={props.onRestored ?? (() => {})}
    />,
  );
}

const panel = () => screen.getByRole("dialog", { name: "历史版本" });
const list = () => within(panel()).getByRole("listbox");
const options = () => within(panel()).getAllByRole("option");
const rowIds = () => options().map((option) => option.getAttribute("data-version-id"));
const loaded = () => screen.findByRole("option", { name: /改结局之前/ });
const row = (name: RegExp) => screen.getByRole("option", { name });
const listPane = () => panel().querySelector<HTMLElement>("[data-history-pane='list']");
const detail = () => panel().querySelector<HTMLElement>("[data-history-pane='detail']");
const detailPane = () => {
  const pane = detail();
  if (pane === null) throw new Error("详情那一栏不在屏幕上");
  return within(pane);
};
/** 顶栏那颗「手动保存」。选中「当前」时详情里另有一颗、筛选里还有一颗同名的，按位置认。 */
const headerSave = () => {
  const button = panel().querySelector<HTMLButtonElement>("header [data-save-origin='header']");
  if (button === null) throw new Error("顶栏没有「手动保存」");
  return button;
};
const filter = (name: string) =>
  within(within(panel()).getByRole("group", { name: "筛选" })).getByRole("button", { name });
const nameBox = () => within(panel()).queryByRole("textbox", { name: "这一份叫什么" });
const headings = () =>
  [...panel().querySelectorAll("[data-day-heading]")].map(
    (heading) => heading.firstElementChild?.textContent ?? "",
  );
/** 每一个日期段里是哪几份，按屏幕上的顺序。 */
const sectionRows = () =>
  [...panel().querySelectorAll("[data-day]")].map((section) =>
    [...section.querySelectorAll("[role='option']")].map((option) =>
      option.getAttribute("data-version-id"),
    ),
  );

describe("列表", () => {
  it("不按来源分组、不折叠：一份自动的比手动的新，它就排在手动的上面，同在一个日期段里", async () => {
    service();
    open();
    await loaded();

    // 两份都直接画出来了，一下都不用点；而且在同一段里——「谁在谁上面」这句话才有意义。
    expect(headings()).toEqual(["昨天"]);
    expect(sectionRows()).toEqual([["a1", "m1"]]);
    // 分组的样子（手动的在上）是 ["current", "m1", "a1"]；自动那一组折着是 ["current", "m1"]。
    expect(rowIds()).toEqual(["current", "a1", "m1"]);
    // 没有折叠条，也没有按来源起的组名。
    expect(within(panel()).queryByRole("button", { name: /自动存下的/ })).not.toBeInTheDocument();
    expect(panel().textContent ?? "").not.toContain("你自己存的");
  });

  it("按日期分段：今天 / 昨天 / 更早各落在对的段，段抬头写着那一天", async () => {
    service(() => null, [
      version({ id: "earlier", source: "before-restore", createdAt: at(9, 27, 21, 14) }),
      version({ id: "today", source: "manual", label: "凌晨那一版", createdAt: at(9, 30, 0, 40) }),
      // 23:50 离「此刻」不到两个小时，但它在昨天。
      version({ id: "yesterday", createdAt: at(9, 29, 23, 50) }),
    ]);
    open();
    await screen.findByRole("option", { name: /凌晨那一版/ });

    expect(headings()).toEqual(["今天", "昨天", "9月27日 周日"]);
    expect(sectionRows()).toEqual([["today"], ["yesterday"], ["earlier"]]);
    // 行里只写时分，日期在段抬头上。
    expect(row(/凌晨那一版/)).toHaveTextContent("00:40");
    expect(row(/凌晨那一版/).textContent ?? "").not.toContain("今天");
  });

  it("「当前」永远是第一行，带「未保存」；两档筛选都在", async () => {
    service();
    open();
    await loaded();

    const first = options()[0];
    expect(first).toHaveAttribute("data-version-id", "current");
    expect(first).toHaveTextContent("当前");
    expect(first).toHaveTextContent("未保存");

    fireEvent.click(filter("手动保存"));
    expect(options()[0]).toHaveAttribute("data-version-id", "current");
    expect(options()[0]).toHaveTextContent("未保存");
  });

  it("每一行名字后面有来源小签；手动的另有一枚别针", async () => {
    service();
    open();
    await loaded();

    expect(row(/改结局之前/)).toHaveTextContent("手动");
    expect(row(/改结局之前/)).toHaveTextContent("一直留着");
    expect(row(/应用变更前/)).toHaveTextContent("采纳前");
    expect(row(/应用变更前/).textContent ?? "").not.toContain("一直留着");
  });

  it("筛选「手动保存」只剩手动的；按回「全部」都回来", async () => {
    service();
    open();
    await loaded();

    fireEvent.click(filter("手动保存"));
    expect(filter("手动保存")).toHaveAttribute("aria-pressed", "true");
    expect(filter("全部")).toHaveAttribute("aria-pressed", "false");
    expect(rowIds()).toEqual(["current", "m1"]);

    fireEvent.click(filter("全部"));
    expect(rowIds()).toEqual(["current", "a1", "m1"]);
  });

  it("列表里一处都不出现列表行上的 packageTitle", async () => {
    service();
    open();
    await loaded();

    expect(panel().textContent ?? "").not.toContain("列表行上的旧作品名");
  });

  it("底部一行小字说清留多久", async () => {
    service();
    open();
    await loaded();

    expect(panel().querySelector("[data-retention-note]")).toHaveTextContent(
      "自动存下的：7 天内都在，之后每天留一份，一个月后每周一份。手动保存的一直留着。删除文件夹前那一份留 30 天。",
    );
  });

  it("读取中是几条灰条，不是一句「正在读…」", async () => {
    let release: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (release = resolve))),
    );
    open();

    expect(panel().querySelector("[data-history-skeleton]")).not.toBeNull();
    expect(list()).toHaveAttribute("aria-busy", "true");
    // 「正在读」只留给读屏（`sr-only`），屏幕上没有这一句。
    const visible = [...panel().querySelectorAll("p, span")].filter(
      (node) => !node.classList.contains("sr-only") && (node.textContent ?? "").includes("正在读"),
    );
    expect(visible).toEqual([]);
    // 「当前」那一行不等列表：它不是读回来的。
    expect(options()[0]).toHaveAttribute("data-version-id", "current");

    release(json(200, [manual]));
    await loaded();
    expect(panel().querySelector("[data-history-skeleton]")).toBeNull();
  });

  it("history/ 读不出来时列表那里一句人话 +「再试一次」，按了重读", async () => {
    // 交接第 7 条：历史面 500 不是卡点，作者照常写字。
    let broken = true;
    const calls = service((call) =>
      broken && call.method === "GET" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "history index unreadable" })
        : null,
    );
    open();

    expect(await screen.findByText(/历史版本暂时不可用/)).toBeInTheDocument();
    expect(screen.getByText(/写入不受影响/)).toBeInTheDocument();
    const reads = () => calls.filter((call) => call.method === "GET" && call.url.endsWith("/history")).length;
    expect(reads()).toBe(1);

    broken = false;
    fireEvent.click(within(panel()).getByRole("button", { name: "再试一次" }));
    await loaded();
    expect(reads()).toBe(2);
    expect(screen.queryByText(/历史版本暂时不可用/)).not.toBeInTheDocument();
  });
});

describe("两栏 / 单栏", () => {
  it("宽窗口两栏：列表和详情同时在；打开时选中「当前」，点一行右边换成那一份（名字、完整时间、来源小签）", async () => {
    service();
    open();
    await loaded();

    expect(panel()).toHaveAttribute("data-layout", "split");
    expect(listPane()).not.toBeNull();
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
    expect(detailPane().getByRole("heading", { name: "当前" })).toBeInTheDocument();

    fireEvent.click(row(/改结局之前/));
    expect(row(/改结局之前/)).toHaveAttribute("aria-selected", "true");
    expect(options()[0]).toHaveAttribute("aria-selected", "false");
    expect(detailPane().getByRole("heading", { name: "改结局之前" })).toBeInTheDocument();
    expect(detailPane().getByText("2026-09-29 09:30")).toBeInTheDocument();
    expect(detailPane().getByText("手动")).toBeInTheDocument();
    expect(detailPane().getByRole("button", { name: "还原到这一份" })).toBeInTheDocument();
    // 列表还在：两栏时点一行不离开列表。
    expect(listPane()).not.toBeNull();
  });

  it("窄窗口（700 宽）单栏：先只有列表；点一行进详情、列表收起；左上「←」回列表，选中还在那一行", async () => {
    narrow();
    service();
    open();
    await loaded();

    expect(panel()).toHaveAttribute("data-layout", "single");
    expect(detail()).toBeNull();
    expect(within(panel()).queryByRole("button", { name: "回到列表" })).not.toBeInTheDocument();

    fireEvent.click(row(/改结局之前/));
    expect(listPane()).toBeNull();
    expect(detailPane().getByRole("heading", { name: "改结局之前" })).toBeInTheDocument();

    fireEvent.click(within(panel()).getByRole("button", { name: "回到列表" }));
    expect(detail()).toBeNull();
    expect(row(/改结局之前/)).toHaveAttribute("aria-selected", "true");
    // 列表是重新挂上的，焦点回到它身上，↑ / ↓ 接着走。
    await waitFor(() => expect(document.activeElement).toBe(list()));
  });
});

describe("手动保存", () => {
  it("点它在按钮下面就地展开名字输入框：默认名字按本机时钟填好、全选着、光标在里面（固定时钟）", async () => {
    service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    expect(headerSave()).toHaveAttribute("aria-expanded", "true");
    const input = nameBox() as HTMLInputElement;
    expect(input.value).toBe("手动保存 · 9月30日 01:20");
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length]);
    // 就地：输入框挂在顶栏那颗按钮所在的那一格里，不在详情里。
    expect(headerSave().parentElement?.contains(input)).toBe(true);
    expect(detail()?.contains(input)).toBe(false);
  });

  it("默认名字里的时间取按下「手动保存」那一刻，不取面板打开那一刻（面板可能开了半小时）", async () => {
    service();
    open();
    await loaded();

    // 面板 01:20 打开，作者 01:47 才按下去。
    vi.setSystemTime(new Date(2026, 8, 30, 1, 47));
    fireEvent.click(headerSave());
    expect((nameBox() as HTMLInputElement).value).toBe("手动保存 · 9月30日 01:47");
  });

  it("回车就存：POST /history 带这个名字；新的那一行出现在「当前」下面、被选中；一句「存好了」", async () => {
    const calls = service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    // 回车 = 表单提交（jsdom 不做隐式提交；真按回车在 e2e 那一条里）。
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);

    expect(await within(panel()).findByRole("status")).toHaveTextContent("存好了");
    const posts = calls.filter((call) => call.method === "POST" && call.url.endsWith("/history"));
    expect(posts.map((call) => call.body)).toEqual([
      { label: "手动保存 · 9月30日 01:20", source: "manual" },
    ]);
    // 新的那一行紧挨着「当前」，选中着，详情换成了它。
    expect(rowIds().slice(0, 2)).toEqual(["current", "new-2"]);
    expect(options()[1]).toHaveTextContent("手动保存 · 9月30日 01:20");
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    expect(detailPane().getByRole("heading", { name: "手动保存 · 9月30日 01:20" })).toBeInTheDocument();
    expect(nameBox()).not.toBeInTheDocument();
    // 它在「今天」那一段：昨天那两份在下一段。
    expect(sectionRows()).toEqual([["new-2"], ["a1", "m1"]]);
  });

  it("改掉默认名：存下去的是作者打的名字（去掉首尾空白），source 是 manual", async () => {
    const calls = service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    fireEvent.change(nameBox() as HTMLInputElement, { target: { value: "  改结局之后  " } });
    fireEvent.click(within(panel()).getByRole("button", { name: "存下来" }));

    await within(panel()).findByRole("status");
    const posted = calls.find((call) => call.method === "POST" && call.url.endsWith("/history"));
    expect(posted?.body).toEqual({ label: "改结局之后", source: "manual" });
  });

  it("Esc 收起、一个请求都不发，面板还开着，焦点回到那颗按钮", async () => {
    const onClose = vi.fn();
    const calls = service();
    open({ onClose });
    await loaded();
    const before = calls.length;

    fireEvent.click(headerSave());
    fireEvent.keyDown(nameBox() as HTMLInputElement, { key: "Escape" });

    expect(nameBox()).not.toBeInTheDocument();
    expect(headerSave()).toHaveAttribute("aria-expanded", "false");
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(headerSave());
    // 让一个可能发出去的请求有机会发出去，再数。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.slice(before)).toEqual([]);
  });

  it("名字清空了存不了：按钮点不下去，提交也不发请求（照 `canSave`）", async () => {
    const calls = service();
    open();
    await loaded();

    fireEvent.click(headerSave());
    const input = nameBox() as HTMLInputElement;
    fireEvent.change(input, { target: { value: "   " } });
    expect(within(panel()).getByRole("button", { name: "存下来" })).toBeDisabled();
    fireEvent.submit(input.form as HTMLFormElement);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("存失败：说出原因，起名框和名字都还在", async () => {
    service((call) =>
      call.method === "POST" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "磁盘满了" })
        : null,
    );
    open();
    await loaded();

    fireEvent.click(headerSave());
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);

    expect(await within(panel()).findByRole("status")).toHaveTextContent("没能存下这一份");
    expect((nameBox() as HTMLInputElement).value).toBe("手动保存 · 9月30日 01:20");
    expect(rowIds()).toEqual(["current", "a1", "m1"]);
  });

  it("选中「当前」时详情只有「手动保存」；点它在它下面展开，同顶上那颗", async () => {
    const calls = service();
    open();
    await loaded();

    // 打开时选中的就是「当前」。详情里只有一颗按钮。
    expect(detailPane().getAllByRole("button").map((button) => button.textContent)).toEqual(["手动保存"]);
    fireEvent.click(detailPane().getByRole("button", { name: "手动保存" }));
    const input = nameBox() as HTMLInputElement;
    expect(detail()?.contains(input)).toBe(true);
    expect(input.value).toBe("手动保存 · 9月30日 01:20");

    fireEvent.submit(input.form as HTMLFormElement);
    expect(await within(panel()).findByRole("status")).toHaveTextContent("存好了");
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
  });
});

describe("还原", () => {
  const clickRestore = async () => {
    await loaded();
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到这一份" }));
  };

  const confirmRestore = async () => {
    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const button = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
  };

  it("确认框问的是 restore-impact，作品名用它回的、不用列表行上的", async () => {
    const calls = service();
    open();
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => {
      expect(within(confirm).getByText(/快照里的真作品名/)).toBeInTheDocument();
    });

    // 交接第 1 条：这一条路由必须被调到，而且确认框里不许出现列表行那个旧名字。
    expect(
      calls.some(
        (call) => call.method === "GET" && call.url.includes("/history/m1/restore-impact"),
      ),
    ).toBe(true);
    expect(confirm.textContent ?? "").not.toContain("列表行上的旧作品名");
  });

  it("integrityOk 为假时还原按钮点不下去", async () => {
    service((call) =>
      call.url.includes("/restore-impact")
        ? json(200, {
            packageTitle: "巡夜司",
            createdAt: at(9, 29, 9, 30),
            integrityOk: false,
          })
        : null,
    );
    open();
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => {
      expect(within(confirm).getByRole("button", { name: "还原" })).toBeDisabled();
    });
  });

  it("确认之后打 POST /history/{id}/restore；面板不关、列表刷新、「当前」下面多出「还原前」、那句话在，回执交给调用点", async () => {
    const onRestored = vi.fn();
    const onClose = vi.fn();
    const calls = service();
    open({ onRestored, onClose });
    await clickRestore();
    await confirmRestore();

    await waitFor(() => expect(onRestored).toHaveBeenCalled());
    expect(
      calls.some((call) => call.method === "POST" && call.url.endsWith("/history/m1/restore")),
    ).toBe(true);

    const sentence = "已还原到「改结局之前」，还原前的样子存在「还原前 · 01:20」。";
    // 回执**交到调用点手上**：读不回来要整页重载的那条兜底路、还原在路上面板被关了的那一次，都靠它（`VariantA`）。
    expect(onRestored).toHaveBeenCalledWith(restored, sentence);
    // 面板不关，确认框收了。
    expect(onClose).not.toHaveBeenCalled();
    expect(panel()).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "还原确认" })).not.toBeInTheDocument();
    // 列表重读了：「当前」下面就是那一份「还原前」，那句话点名的就是它。
    expect(rowIds().slice(0, 2)).toEqual(["current", "before-1"]);
    expect(options()[1]).toHaveTextContent("01:20");
    expect(options()[1]).toHaveTextContent("还原前");
    expect(within(panel()).getByRole("status")).toHaveTextContent(sentence);
  });

  it("按着「手动保存」那一档还原：回到「全部」，好让那句话点名的「还原前」看得见", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(filter("手动保存"));
    await clickRestore();
    await confirmRestore();

    await within(panel()).findByText(/还原前的样子存在/);
    expect(filter("全部")).toHaveAttribute("aria-pressed", "true");
    expect(rowIds()).toContain("before-1");
  });

  it("确认之后收到 404：说这一份被自动清理掉了，不交给调用点", async () => {
    // 交接第 5 条：保留策略会在存新的一份时顺手清理，列表和确认框之间有这个窗口。
    const onRestored = vi.fn();
    service((call) =>
      call.method === "POST" && call.url.includes("/restore")
        ? json(404, { error: "not_found", detail: "history version does not exist" })
        : null,
    );
    open({ onRestored });
    await clickRestore();
    await confirmRestore();

    expect(await within(panel()).findByRole("status")).toHaveTextContent("自动清理");
    expect(onRestored).not.toHaveBeenCalled();
  });

  it("预检就 404 时不给还原按钮", async () => {
    service((call) =>
      call.url.includes("/restore-impact")
        ? json(404, { error: "not_found", detail: "history version does not exist" })
        : null,
    );
    open();
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => {
      expect(within(confirm).getByText(/自动清理/)).toBeInTheDocument();
    });
    expect(within(confirm).queryByRole("button", { name: "还原" })).not.toBeInTheDocument();
  });
});

describe("键盘", () => {
  it("↓ / ↑ 在列表里走：选中跟着走、详情跟着换、每一步都把那一行滚进可视区；走到头停住", async () => {
    const proto = Element.prototype as unknown as { scrollIntoView?: (options?: unknown) => void };
    const held = proto.scrollIntoView;
    const scrolled: (string | null)[] = [];
    proto.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute("data-version-id"));
    };
    try {
      service();
      open();
      await loaded();
      // 打开时焦点就在列表上：不用先点一下。
      expect(document.activeElement).toBe(list());

      fireEvent.keyDown(list(), { key: "ArrowDown" });
      expect(options()[1]).toHaveAttribute("aria-selected", "true");
      expect(list()).toHaveAttribute("aria-activedescendant", options()[1].id);
      expect(detailPane().getByRole("heading", { name: "应用变更前" })).toBeInTheDocument();
      expect(scrolled.at(-1)).toBe("a1");

      fireEvent.keyDown(list(), { key: "ArrowDown" });
      expect(options()[2]).toHaveAttribute("aria-selected", "true");
      expect(scrolled.at(-1)).toBe("m1");

      // 到底了：不绕回顶上。
      fireEvent.keyDown(list(), { key: "ArrowDown" });
      expect(options()[2]).toHaveAttribute("aria-selected", "true");

      fireEvent.keyDown(list(), { key: "ArrowUp" });
      fireEvent.keyDown(list(), { key: "ArrowUp" });
      expect(options()[0]).toHaveAttribute("aria-selected", "true");
      expect(scrolled.at(-1)).toBe("current");
    } finally {
      proto.scrollIntoView = held;
    }
  });

  it("在起名框里 ↑ / ↓ 不动列表的选中", async () => {
    service();
    open();
    await loaded();
    fireEvent.click(headerSave());

    fireEvent.keyDown(nameBox() as HTMLInputElement, { key: "ArrowDown" });
    expect(options()[0]).toHaveAttribute("aria-selected", "true");
  });

  it("单栏时回车进详情", async () => {
    narrow();
    service();
    open();
    await loaded();

    fireEvent.keyDown(list(), { key: "ArrowDown" });
    expect(detail()).toBeNull();
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(detailPane().getByRole("heading", { name: "应用变更前" })).toBeInTheDocument();
    expect(listPane()).toBeNull();
  });

  it("两栏时回车不换什么：详情本来就在右边，列表、选中、面板都照旧", async () => {
    const onClose = vi.fn();
    service();
    open({ onClose });
    await loaded();

    fireEvent.keyDown(list(), { key: "ArrowDown" });
    fireEvent.keyDown(list(), { key: "Enter" });
    expect(panel()).toHaveAttribute("data-layout", "split");
    expect(listPane()).not.toBeNull();
    expect(options()[1]).toHaveAttribute("aria-selected", "true");
    expect(detailPane().getByRole("heading", { name: "应用变更前" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Esc 一层一层收（单栏）：起名框 → 详情回列表 → 关面板", async () => {
    narrow();
    const onClose = vi.fn();
    service();
    open({ onClose });
    await loaded();

    fireEvent.click(row(/改结局之前/));
    fireEvent.click(headerSave());
    expect(nameBox()).toBeInTheDocument();

    fireEvent.keyDown(nameBox() as HTMLInputElement, { key: "Escape" });
    expect(nameBox()).not.toBeInTheDocument();
    expect(detail()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(detail()).toBeNull();
    expect(listPane()).not.toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Tab 圈在面板里：最后一个往后回到第一个，第一个往前到最后一个（同 `SettingsModal` 那一套）", async () => {
    service();
    open();
    await loaded();

    // 选中「当前」时，面板里第一个能停的是顶栏那颗「手动保存」，最后一个是详情里那颗。
    const detailSave = detailPane().getByRole("button", { name: "手动保存" });
    detailSave.focus();
    fireEvent.keyDown(detailSave, { key: "Tab" });
    expect(document.activeElement).toBe(headerSave());
    fireEvent.keyDown(headerSave(), { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(detailSave);
  });

  it("Esc：还原确认框开着时先收确认框；两栏时没有别的可收就关面板", async () => {
    const onClose = vi.fn();
    service();
    open({ onClose });
    await loaded();
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到这一份" }));
    await screen.findByRole("dialog", { name: "还原确认" });

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "还原确认" })).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

/**
 * 防混第 4 条在**组件层**的那一半。
 *
 * `versions.test.ts` 那条只对 `versions.ts` 的导出求值，`HistoryPanel.tsx` 自己那些字面量一条都不在它的集合里——把
 * 「正在读历史版本…」改成「正在读版本…」，那边照样全绿。这一条把面板真正画出来的字（含 `aria-label` 和 `title`）一屏一屏
 * 扫一遍，堵上那一半。2026-09-30 面板重做之后扩到新画的每一屏：两栏 / 单栏、「当前」的详情、一份的详情、起名框、存好 /
 * 还原之后那两句、筛选「手动保存」那一档。
 */
describe("防混第 4 条 · 组件层文案", () => {
  /** 面板此刻画出来的全部人话：正文 + 每一个 aria-label + 每一个 title。 */
  const wordsOnScreen = (): string => {
    const attributes = [...document.body.querySelectorAll("[aria-label], [title]")]
      .flatMap((node) => [node.getAttribute("aria-label") ?? "", node.getAttribute("title") ?? ""])
      .join(" ");
    return `${document.body.textContent ?? ""} ${attributes}`;
  };

  const bareVersionIn = (text: string): boolean =>
    text.split("历史版本").join("").includes("版本");

  it("面板每一屏都不出现单独的「版本」二字", async () => {
    const seen: Record<string, string> = {};

    // 〇 · 还在读（几条灰条）；一 · 一份都没有；二 · 一份都没有、按着「手动保存」。
    let release: (response: Response) => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>((resolve) => (release = resolve))),
    );
    open();
    seen.loading = wordsOnScreen();
    release(json(200, []));
    await within(panel()).findByText("还没有存下任何一份。");
    seen.empty = wordsOnScreen();
    fireEvent.click(filter("手动保存"));
    seen.emptyManual = wordsOnScreen();
    cleanup();

    // 三 · 两栏：列表 +「当前」的详情；四 · 起名框开着；五 · 存好了。
    service();
    open();
    await loaded();
    seen.split = wordsOnScreen();
    fireEvent.click(headerSave());
    seen.naming = wordsOnScreen();
    fireEvent.submit((nameBox() as HTMLInputElement).form as HTMLFormElement);
    await within(panel()).findByText("存好了。");
    seen.saved = wordsOnScreen();

    // 六 · 一份的详情；七 · 确认框（可还原）；八 · 还原之后那句话。
    fireEvent.click(row(/改结局之前/));
    seen.detail = wordsOnScreen();
    fireEvent.click(detailPane().getByRole("button", { name: "还原到这一份" }));
    await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => expect(screen.getByRole("button", { name: "还原" })).toBeEnabled());
    seen.confirm = wordsOnScreen();
    fireEvent.click(screen.getByRole("button", { name: "还原" }));
    await within(panel()).findByText(/还原前的样子存在/);
    seen.restored = wordsOnScreen();
    cleanup();

    // 九 · 确认框（快照损坏）。
    service((call) =>
      call.url.includes("/restore-impact")
        ? json(200, { packageTitle: "巡夜司", createdAt: at(9, 29, 9, 30), integrityOk: false })
        : null,
    );
    open();
    await loaded();
    fireEvent.click(row(/改结局之前/));
    fireEvent.click(detailPane().getByRole("button", { name: "还原到这一份" }));
    await screen.findByRole("dialog", { name: "还原确认" });
    await waitFor(() => expect(screen.getByRole("button", { name: "还原" })).toBeDisabled());
    seen.damaged = wordsOnScreen();
    cleanup();

    // 十 · 单栏的列表；十一 · 单栏的详情。
    narrow();
    service();
    open();
    await loaded();
    seen.singleList = wordsOnScreen();
    fireEvent.click(row(/改结局之前/));
    seen.singleDetail = wordsOnScreen();
    cleanup();

    // 十二 · 历史面不可用。
    service((call) =>
      call.method === "GET" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "history index unreadable" })
        : null,
    );
    open();
    await screen.findByText(/历史版本暂时不可用/);
    seen.unavailable = wordsOnScreen();

    // 断言是对集合求值的：先把集合钉成非空、而且每一屏确实是它该是的那一屏。
    expect(Object.keys(seen)).toHaveLength(13);
    expect(seen.loading).toContain("正在读");
    expect(seen.empty).toContain("还没有存下任何一份");
    expect(seen.emptyManual).toContain("还没有手动保存过");
    expect(seen.split).toContain("未保存");
    expect(seen.split).toContain("自动存下的：7 天内都在");
    expect(seen.naming).toContain("这一份叫什么");
    expect(seen.saved).toContain("存好了");
    expect(seen.detail).toContain("还原到这一份");
    expect(seen.confirm).toContain("还能再撤销回来");
    expect(seen.restored).toContain("还原前的样子存在");
    expect(seen.damaged).toContain("损坏");
    expect(seen.singleList).toContain("当前");
    expect(seen.singleDetail).toContain("回到列表");
    expect(seen.unavailable).toContain("写入不受影响");
    // 每一屏都确实被扫到了，而且这个扫描看得见「版本」二字——面板标题就含它。没有这一句，下面那条过滤器在扫到空串时
    // 也会说「合规」。
    expect(Object.values(seen).every((text) => text.includes("历史版本"))).toBe(true);

    expect(Object.entries(seen).filter(([, text]) => bareVersionIn(text))).toEqual([]);
  });
});
