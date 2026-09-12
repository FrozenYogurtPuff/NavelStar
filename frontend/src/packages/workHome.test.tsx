import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PACKAGE_GENERATION_HEADER, rememberPackageGeneration } from "../api/client";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import {
  CREATE_ACTION,
  CREATE_LABEL,
  displayPackageName,
  EXIT_ACTION,
  EXIT_BLOCKED,
  EXIT_SAVING,
  HOME_TITLE,
  packageNameProblem,
  ROSTER_LABEL,
} from "./library";

/**
 * 作品选择主页 +「退出作品」（作者 2026-09-12）：
 *
 * > 「启动时默认加载上次选择，但也可以选择退出回到主页的作品选择界面。若未保存完成的作品退出时
 * > 会loading等待保存完成后退出到主界面。」
 *
 * 这里走的是**真的载入那一条路**（`SessionProvider` 不给 `work`，由 `LoadedSessionProvider` 去
 * 读 `/work`），桩是一个很小的后端：它记着「现在开着哪一部」，和 133-BE 的契约一样——
 *
 * - 一部都没开着，`GET /work` 回 409 `{"error":"no_package_selected",...}`；
 * - `POST /packages/select` 换掉「现在开着」（真后端顺带记下 `lastPackage`）；
 * - `GET /packages` 回 `{packages, current}`。
 *
 * 另外认一条 `PUT /api/settings`，body 里带 `lastPackage: null` 就把「现在开着」清掉——**这一条
 * 前端不该发**，桩认它只是为了让「退出时顺手清了上次那本」这种写法在「刷新之后回不回得去」上
 * 也红，而不只红在「不许发写入」那一句上。
 */

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const OTHER = "第二部.navelstar";
const GENERATION = "7";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function stubBackend(start: {
  current: string | null;
  /** 那一笔设定卡改动回什么。缺省落库成功。 */
  onPatch?: () => Response | Promise<Response>;
}) {
  const state = { current: start.current };
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      calls.push({ method, url, body });
      const path = url.split("?")[0];
      if (method === "GET" && path === "/api/work") {
        if (state.current === null) {
          return json(409, { error: "no_package_selected", detail: "还没有选择作品" });
        }
        return json(
          200,
          { ...work, packageName: state.current },
          { [PACKAGE_GENERATION_HEADER]: GENERATION },
        );
      }
      if (method === "GET" && path === "/api/packages") {
        return json(200, { packages: [work.packageName, OTHER], current: state.current });
      }
      if (method === "POST" && path === "/api/packages/select") {
        state.current = String(body?.name ?? "");
        return json(200, { name: state.current, generation: Number(GENERATION) });
      }
      if (method === "POST" && path === "/api/packages") {
        return json(200, { name: `${String(body?.name ?? "")}.navelstar` });
      }
      if (method === "PUT" && path === "/api/settings") {
        if (body !== null && "lastPackage" in body) {
          state.current = (body.lastPackage as string | null) ?? null;
        }
        return json(200, {});
      }
      if (method === "GET" && path.endsWith("/history")) return json(200, []);
      // 协作那一格一打开就发的模型探测：空请求体的 `POST /agent/chat`。回 400 = 「配过了」
      // （同 `VariantAWrite.test.tsx` 的 `stubChangeList` 缺省）。
      if (method === "POST" && path === "/api/agent/chat" && body === null) return json(400, {});
      if (method === "PATCH" && path.startsWith("/api/concepts/")) {
        return await (start.onPatch ?? (() => json(200, { revision: work.revision + 1 })))();
      }
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { calls, state };
}

afterEach(() => {
  // 代次是模块级的，活得比一条测试长（同 `entry.test.tsx`）。
  rememberPackageGeneration(null);
});

/** 真的载入那一条路：不给 `work`。停在世界观页——那一页一打开就有一张设定卡可改。 */
function openApp() {
  return render(
    <SessionProvider initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
}

const home = () => screen.queryByText(HOME_TITLE);
/** 进了那一本：世界观页正中那张卡的标题框在。 */
const cardTitle = () => screen.findByLabelText("设定标题");
/**
 * 会改后端状态的那几类请求：动作品、切作品、改设置。协作那一格载入后自己排时间发的模型探测
 * （空请求体的 `POST /agent/chat`）不算——它什么都不写，也不是退出发的。
 */
const isWrite = (call: Call) =>
  call.method !== "GET" && !(call.url.endsWith("/agent/chat") && call.body === null);
const selects = (calls: Call[]) =>
  calls.filter((call) => call.method === "POST" && call.url.endsWith("/packages/select"));

async function exitFromMenu() {
  fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
  fireEvent.click(screen.getByRole("button", { name: EXIT_ACTION }));
}

describe("启动", () => {
  it("后端一部都没开着（409 no_package_selected）：是作品选择主页，不是报错页", async () => {
    stubBackend({ current: null });
    openApp();

    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    const roster = await screen.findByRole("group", { name: ROSTER_LABEL });
    expect(
      within(roster).getByRole("button", { name: displayPackageName(work.packageName) }),
    ).toBeInTheDocument();
    expect(within(roster).getByRole("button", { name: "第二部" })).toBeInTheDocument();
    // 报错页那颗「重试」和它那几句说明都不在。
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByText("这个包比本程序新")).toBeNull();
  });

  it("后端开着一部：直接进去，不经过主页，也不替它 select", async () => {
    const { calls } = stubBackend({ current: work.packageName });
    openApp();

    expect(await cardTitle()).toBeInTheDocument();
    expect(home()).toBeNull();
    expect(selects(calls)).toEqual([]);
  });
});

describe("主页上点一本", () => {
  it("先 select、后端点了头才进；进去读的那一次 /work 排在 select 后面，读回来的就是那一本", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    fireEvent.click(await screen.findByRole("button", { name: "第二部" }));
    expect(await cardTitle()).toBeInTheDocument();

    expect(selects(calls)).toHaveLength(1);
    expect(selects(calls)[0].body).toEqual({ name: OTHER });
    const selectAt = calls.indexOf(selects(calls)[0]);
    const lastWorkAt = calls.map((call) => `${call.method} ${call.url}`).lastIndexOf("GET /api/work");
    expect(lastWorkAt).toBeGreaterThan(selectAt);
    expect(home()).toBeNull();
  });
});

describe("主页上的新建：和「作品包」对话框同一套名单 / 新建 / 名字校验", () => {
  it("名字有毛病时按不动，当场说的就是 packageNameProblem 那一句，一个请求都不发", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    const field = await screen.findByLabelText(CREATE_LABEL);
    fireEvent.change(field, { target: { value: "上卷/下卷" } });
    const create = screen.getByRole("button", { name: CREATE_ACTION });

    expect(create).toBeDisabled();
    // 尺是 `library.ts` 那一个函数本身，不抄它的字。
    expect(screen.getByText(packageNameProblem("上卷/下卷") ?? "")).toBeInTheDocument();
    fireEvent.click(create);
    expect(calls.filter((call) => call.method === "POST")).toEqual([]);
  });

  it("名字没毛病：建好就打开——select 的是后端回来那个带后缀的名字", async () => {
    const { calls } = stubBackend({ current: null });
    openApp();

    fireEvent.change(await screen.findByLabelText(CREATE_LABEL), { target: { value: "第三部" } });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));
    expect(await cardTitle()).toBeInTheDocument();

    const created = calls.filter((call) => call.method === "POST" && call.url.endsWith("/api/packages"));
    expect(created.map((call) => call.body)).toEqual([{ name: "第三部" }]);
    expect(selects(calls).map((call) => call.body)).toEqual([{ name: "第三部.navelstar" }]);
  });
});

describe("退出作品", () => {
  it("没有待写入：直接回主页，一笔写入都不发（不 select、不动 lastPackage）", async () => {
    const { calls } = stubBackend({ current: work.packageName });
    openApp();
    await cardTitle();
    const before = calls.length;

    await exitFromMenu();

    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    expect(calls.slice(before).filter(isWrite)).toEqual([]);
  });

  it("退出之后刷新页面：打开的还是刚才那一本（后端的 lastPackage 没被清）", async () => {
    stubBackend({ current: work.packageName });
    const view = openApp();
    await cardTitle();
    await exitFromMenu();
    await screen.findByText(HOME_TITLE);

    // 刷新：整棵树卸掉重挂，从头读一次 /work。
    view.unmount();
    openApp();

    expect(await cardTitle()).toBeInTheDocument();
    expect(home()).toBeNull();
  });

  it("正在保存：先盖一层「正在保存…」，那一笔落了地才回主页", async () => {
    const landed = deferred<Response>();
    const { calls } = stubBackend({ current: work.packageName, onPatch: () => landed.promise });
    openApp();
    fireEvent.change(await cardTitle(), { target: { value: "沈砚之" } });

    await exitFromMenu();

    // 退出那一下把合并器推了出去：那一笔已经在飞，还没回来。
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    expect(screen.getByText(EXIT_SAVING)).toBeInTheDocument();
    expect(home()).toBeNull();

    await act(async () => {
      landed.resolve(json(200, { revision: work.revision + 1 }));
    });
    expect(await screen.findByText(HOME_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(EXIT_SAVING)).toBeNull();
  });

  it("保存失败：停下，留在这本书里，现成的保存失败横条还在，另说一句为什么没退", async () => {
    stubBackend({
      current: work.packageName,
      onPatch: () => json(500, { error: "disk_full", detail: "磁盘满了" }),
    });
    openApp();
    fireEvent.change(await cardTitle(), { target: { value: "沈砚之" } });

    await exitFromMenu();

    expect(await screen.findByText(EXIT_BLOCKED)).toBeInTheDocument();
    expect(home()).toBeNull();
    expect(screen.getByLabelText("设定标题")).toBeInTheDocument();
    // 现成那条横条（`VariantA` 的 `WriteErrorNotice`）——带「重试保存」的那一条——仍在屏幕上。
    expect(document.getElementById("write-error-notice")).not.toBeNull();
  });
});
