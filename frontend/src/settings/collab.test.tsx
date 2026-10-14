import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollabPanel } from "./CollabPanel";
import {
  COLLAB_CROSS_CHAPTER_LABEL,
  COLLAB_TIMEOUT_LABEL,
  COLLAB_TIMEOUT_PROBLEM,
} from "./panel";

/**
 * 设置里「协作」那一格（⑤：接着哪条对话）。
 *
 * 直接渲染这一格、不绕模态框：框本身（分类由数组渲染、没有灰掉的占位、键盘那四件）在
 * `SettingsModal.test.tsx` 有自己的守卫，这里问的是这一格自己的四件事——读回来什么屏幕上就是
 * 什么、存下去的是两项一起、填了不是整数就存不下去、失败时框里的字不清。
 *
 * 模块级 store 由 `test-setup.ts` 的 `beforeEach` 清（`resetCollabSettingsStore`）：不清的话第二个
 * 用例一挂上就拿到上一个用例的设置，而它自己桩的那份后端一次都没被问过——那种绿是假的。
 */

type Sent = { url: string; method: string; body: string | null };

function stubBackend(
  get: { status: number; body?: unknown },
  put: { status: number; body?: unknown } = { status: 200, body: { saved: true } },
): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined || init.body === null ? null : String(init.body);
      sent.push({ url, method, body });
      if (!url.includes("/settings/collaboration")) throw new Error(`没有预料到的请求：${url}`);
      const chosen = method === "GET" ? get : put;
      return new Response(JSON.stringify(chosen.body ?? {}), {
        status: chosen.status,
        headers: { "Content-Type": "application/json" },
      });
    }),
  );
  return sent;
}

const READY = {
  collabNewThreadTimeoutMinutes: 75,
  collabNewThreadOnCrossChapterTimeout: false,
  // ~~L9 起这个回包是三格（`liveModeEnabled`）~~：作者 2026-10-15 拿掉了 live mode 开关，回包两格；缺一格就是畸形（`parseCollaborationSettings`）。
};

const timeoutBox = () => screen.getByLabelText(COLLAB_TIMEOUT_LABEL);
const crossChapterBox = () => screen.getByLabelText(COLLAB_CROSS_CHAPTER_LABEL);
const saveButton = () => screen.getByRole("button", { name: "保存" });

describe("设置 · 协作", () => {
  it("读回来什么，屏幕上就是什么", async () => {
    stubBackend({ status: 200, body: READY });
    render(<CollabPanel />);

    await waitFor(() => expect(timeoutBox()).toHaveValue(75));
    expect(crossChapterBox()).not.toBeChecked();
  });

  it("存下去的是两项一起——不是「只发改过的那个」", async () => {
    // 后端那个请求体是 StrictRequest，少一个键就是 422；而且两个键本来就是一起读一起写的一份（~~三个~~：live 那一格 10-15 拿掉了）。
    const sent = stubBackend({ status: 200, body: READY });
    render(<CollabPanel />);
    await waitFor(() => expect(timeoutBox()).toHaveValue(75));

    fireEvent.change(timeoutBox(), { target: { value: "12" } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(sent.some((one) => one.method === "PUT")).toBe(true));
    const put = sent.find((one) => one.method === "PUT");
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      collabNewThreadTimeoutMinutes: 12,
      collabNewThreadOnCrossChapterTimeout: false,
    });
  });

  it("填了不是整数就存不下去，而且说了是什么毛病", async () => {
    stubBackend({ status: 200, body: READY });
    render(<CollabPanel />);
    await waitFor(() => expect(timeoutBox()).toHaveValue(75));

    for (const bad of ["1.5", "-1", ""]) {
      fireEvent.change(timeoutBox(), { target: { value: bad } });
      expect(saveButton()).toBeDisabled();
      expect(screen.getByText(COLLAB_TIMEOUT_PROBLEM)).toBeInTheDocument();
    }

    // `0` 是个有意义的设置（「跨章就一定换对话」），**不许**被这道校验拦下——
    // 后端下限取 ge=0 而不是 ge=1 就是为了它。
    fireEvent.change(timeoutBox(), { target: { value: "0" } });
    expect(saveButton()).not.toBeDisabled();
    expect(screen.queryByText(COLLAB_TIMEOUT_PROBLEM)).toBeNull();
  });

  it("保存失败：说一声，而且框里的字一个都不清", async () => {
    stubBackend({ status: 200, body: READY }, { status: 400, body: { detail: "写不进去" } });
    render(<CollabPanel />);
    await waitFor(() => expect(timeoutBox()).toHaveValue(75));

    fireEvent.change(timeoutBox(), { target: { value: "12" } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(screen.getByText(/没能保存/)).toBeInTheDocument());
    // 他手里那串只差一点，清掉等于让他重打一遍。
    expect(timeoutBox()).toHaveValue(12);
  });

  it("读不回来：说一声，控件不画", async () => {
    stubBackend({ status: 500, body: {} });
    render(<CollabPanel />);

    await waitFor(() => expect(screen.getByText(/没能读到协作设置/)).toBeInTheDocument());
    // 没有可编辑的东西就不画框：画一个空框等于请作者去改一份不存在的设置。
    expect(screen.queryByLabelText(COLLAB_TIMEOUT_LABEL)).toBeNull();
    expect(saveButton()).toBeDisabled();
  });
});

/* ==========================================================================
 * ~~L9：live mode 那个全局开关~~（作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的默认启用项，
 * 不再支持禁用。」）
 * ========================================================================== */

/*
 * ~~「读回来什么，勾就是什么」「勾一下就存一次，三格一起发」「存超时分钟数时把 live 那一格原样带上，不冲掉它」~~：开关拿掉了，这三条问的东西
 * 不在了。换成下面两条：设置里找不到它；老后端（或者老设置文件）多回一个 `liveModeEnabled: false` 也照样读得起来、存的时候不带它。
 */
describe("设置 · live mode 开关拿掉了（作者 2026-10-15）", () => {
  it("这一格里没有 live mode 的开关：勾选框只剩「跨章超过超时时间……」那一个", async () => {
    stubBackend({ status: 200, body: READY });
    render(<CollabPanel />);
    await waitFor(() => expect(timeoutBox()).toHaveValue(75));
    expect(screen.getAllByRole("checkbox")).toEqual([crossChapterBox()]);
    expect(screen.queryByText(/live mode/)).toBeNull();
  });

  it("回包里多一个 `liveModeEnabled: false`：照样读得起来；存的时候不带它", async () => {
    const sent = stubBackend({ status: 200, body: { ...READY, liveModeEnabled: false } });
    render(<CollabPanel />);
    await waitFor(() => expect(timeoutBox()).toHaveValue(75));

    fireEvent.change(timeoutBox(), { target: { value: "12" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(sent.some((one) => one.method === "PUT")).toBe(true));
    expect(JSON.parse(sent.find((one) => one.method === "PUT")?.body ?? "{}")).toEqual({
      collabNewThreadTimeoutMinutes: 12,
      collabNewThreadOnCrossChapterTimeout: false,
    });
  });
});
