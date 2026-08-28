import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { HistoryRestoreResponse, HistoryVersion } from "../api/writes";
import { HistoryPanel } from "./HistoryPanel";

/**
 * 面板这一层的测试。**判断层的答案已经在 `versions.test.ts` 里钉住了**，这里只问
 * 组件独有的三件事：请求发到哪一条路由、哪些行画得出来、点下去之后发生了什么。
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

const version = (over: Partial<HistoryVersion> & { id: string }): HistoryVersion => ({
  createdAt: at(1, 2, 9, 30),
  label: "",
  packageTitle: "列表行上的旧作品名",
  source: "session",
  ...over,
});

const manual = version({ id: "m1", source: "manual", label: "改结局之前" });
const auto = version({ id: "a1", source: "before-apply" });

const restored: HistoryRestoreResponse = {
  revision: 3,
  beforeRestoreId: "before-1",
  packageTitle: "巡夜司",
};

/** 默认服务：列表两条，预检说好，还原成功。每一条都可以按 URL 覆盖。 */
function service(over: (call: Call) => Response | null = () => null) {
  return stubService((call) => {
    const custom = over(call);
    if (custom !== null) return custom;
    if (call.method === "GET" && call.url.endsWith("/history")) {
      return json(200, [manual, auto]);
    }
    if (call.url.includes("/restore-impact")) {
      return json(200, {
        packageTitle: "快照里的真作品名",
        createdAt: at(1, 2, 9, 30),
        integrityOk: true,
      });
    }
    if (call.method === "POST" && call.url.includes("/restore")) return json(200, restored);
    if (call.method === "POST" && call.url.endsWith("/history")) {
      return json(200, version({ id: "new", source: "manual", label: "刚存的" }));
    }
    throw new Error(`没有预料到的请求 ${call.method} ${call.url}`);
  });
}

function open(onRestored: (r: HistoryRestoreResponse) => void = () => {}) {
  render(<HistoryPanel onClose={() => {}} onRestored={onRestored} />);
}

const panel = () => screen.getByRole("dialog", { name: "历史版本" });

describe("列表", () => {
  it("手动的画出来、自动的默认折叠起来", async () => {
    service();
    open();

    // 手动那条直接可见。
    expect(await screen.findByText("改结局之前")).toBeInTheDocument();
    // 自动那条的名字不在屏幕上，只有一条说有几份的折叠条。
    expect(screen.queryByText("应用变更前")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: /自动存下的（1 份）/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(toggle);
    expect(screen.getByText("应用变更前")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("手动那一组排在自动那条折叠条上面", async () => {
    service();
    open();
    await screen.findByText("改结局之前");

    const text = panel().textContent ?? "";
    expect(text).toContain("改结局之前");
    expect(text).toContain("自动存下的");
    expect(text.indexOf("改结局之前")).toBeLessThan(text.indexOf("自动存下的"));
  });

  it("列表里一处都不出现列表行上的 packageTitle", async () => {
    service();
    open();
    await screen.findByText("改结局之前");

    expect(panel().textContent ?? "").not.toContain("列表行上的旧作品名");
  });

  it("history/ 读不出来时说「暂时不可用」，不是白屏", async () => {
    // 交接第 7 条：历史面 500 不是卡点，作者照常写字。
    service((call) =>
      call.method === "GET" && call.url.endsWith("/history")
        ? json(500, { error: "invalid_package", detail: "history index unreadable" })
        : null,
    );
    open();

    expect(await screen.findByText(/历史版本暂时不可用/)).toBeInTheDocument();
    expect(screen.getByText(/写入不受影响/)).toBeInTheDocument();
  });
});

describe("存一份", () => {
  it("没起名字不许存", async () => {
    service();
    open();
    await screen.findByText("改结局之前");

    const save = screen.getByRole("button", { name: "存一份" });
    expect(save).toBeDisabled();

    fireEvent.change(screen.getByLabelText("这一份叫什么"), {
      target: { value: "改结局之前" },
    });
    expect(save).toBeEnabled();
  });

  it("存下去的是作者起的名字，source 是 manual", async () => {
    const calls = service();
    open();
    await screen.findByText("改结局之前");

    fireEvent.change(screen.getByLabelText("这一份叫什么"), {
      target: { value: "  改结局之前  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "存一份" }));

    await waitFor(() => {
      expect(
        calls.some((call) => call.method === "POST" && call.url.endsWith("/history")),
      ).toBe(true);
    });
    const posted = calls.find(
      (call) => call.method === "POST" && call.url.endsWith("/history"),
    );
    expect(posted?.body).toEqual({ label: "改结局之前", source: "manual" });
    expect(await screen.findByRole("status")).toHaveTextContent("已经存下一份");
  });
});

describe("还原", () => {
  const clickRestore = async () => {
    await screen.findByText("改结局之前");
    fireEvent.click(screen.getAllByRole("button", { name: "还原到这一份" })[0]);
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
            createdAt: at(1, 2, 9, 30),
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

  it("确认之后打 POST /history/{id}/restore，成功就把结果交给调用点", async () => {
    const onRestored = vi.fn();
    const calls = service();
    open(onRestored);
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const button = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await waitFor(() => expect(onRestored).toHaveBeenCalledWith(restored));
    expect(
      calls.some((call) => call.method === "POST" && call.url.endsWith("/history/m1/restore")),
    ).toBe(true);
    expect(await screen.findByRole("status")).toHaveTextContent("可以再撤销回去");
  });

  it("确认之后收到 404：说这一份被自动清理掉了，不交给调用点", async () => {
    // 交接第 5 条：保留策略会在存新版本时顺手清理，列表和确认框之间有这个窗口。
    const onRestored = vi.fn();
    service((call) =>
      call.method === "POST" && call.url.includes("/restore")
        ? json(404, { error: "not_found", detail: "history version does not exist" })
        : null,
    );
    open(onRestored);
    await clickRestore();

    const confirm = await screen.findByRole("dialog", { name: "还原确认" });
    const button = await within(confirm).findByRole("button", { name: "还原" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    expect(await screen.findByRole("status")).toHaveTextContent("自动清理");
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
