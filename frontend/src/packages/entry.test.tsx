import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "../fixture";
import { RESTORE_NOTICE_KEY } from "../history/restoreNotice";
import { SessionProvider } from "../session";
import { VariantA } from "../variants/VariantA";
import {
  CHOOSE_LABEL,
  EXPORT_ACTION,
  IMPORT_ACTION,
  IMPORT_OVERWRITE_WARNING,
  IMPORT_SAFETY_NET,
  TRANSFER_TITLE,
} from "./transfer";

/**
 * 「导出 / 导入作品包」从入口点到底的验收。
 *
 * 这一格里破坏性最强的动作在这里：导入换掉的是整部作品。所以这个文件问的不是
 * 「按钮画出来了没有」，而是四件在真机上会伤到作者的事——
 *
 *  1. 那条路真的打到了 `GET /packages/export`（判据 5）；
 *  2. 没有确认，一个字节都不许发出去（判据 3）；
 *  3. 导入成功之后**屏幕上是新包那一份**，不是把回执贴在旧世界上（判据 2）；
 *  4. 后端说「这个包哪里不对」的那句中文原样到作者眼前（判据 4）。
 */

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 导出那条路回的是 zip，不是 JSON。
 *
 * 字节用 `Uint8Array` 不用 `Blob`：这个环境里 `Response` 是 Node 的、`Blob` 是
 * jsdom 的，后者没有 `stream()`，`new Response(blob)` 当场抛——而那一抛发生在**桩
 * 里**，会被 `attempt()` 的 try/catch 认成「连不上本机服务」，测试于是红在一个跟被
 * 测行为毫无关系的地方。
 */
const zip = (disposition?: string) =>
  new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      ...(disposition === undefined ? {} : { "Content-Disposition": disposition }),
    },
  });

/**
 * 导进来的那一份。
 *
 * **和 `fixture` 里那份必须内容不同，而且不同在屏幕上看得见**：作品名换了（顶栏），
 * 第一张设定卡换了名字（世界观页正中那个标题框）。只换 `revision` 的话，「真的重读
 * 了一次」和「什么都没做」在测试眼里长得一模一样。
 */
const IMPORTED = {
  ...work,
  revision: work.revision + 50,
  title: "导进来的青绫记",
  concepts: work.concepts.map((concept, index) =>
    index === 0 ? { ...concept, title: "导进来的那个人" } : concept,
  ),
};

/** 作者选的那个包。内容无所谓——这一层不解压。 */
const chosen = () => new File([new Uint8Array([0x50, 0x4b])], "青绫记.zip", { type: "application/zip" });

type Call = { method: string; url: string };
type Answers = {
  /** `reloadWork()` 那一次读回什么。缺省给导进来的那一份。 */
  onWork?: () => Response;
  /** `POST /packages/import` 回什么。缺省成功。 */
  onImport?: () => Response;
  /** `GET /packages/export` 回什么。缺省一个带文件名的 zip。 */
  onExport?: () => Response;
};

/** 存下来的那几次「浏览器，把这个存到磁盘上」。 */
const saved: { download: string; href: string }[] = [];

function stubTransfer(answers: Answers = {}) {
  const calls: Call[] = [];
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url });
      if (method === "GET" && url === "/api/work") {
        return (answers.onWork ?? (() => json(200, IMPORTED)))();
      }
      if (method === "GET" && url.endsWith("/history")) return json(200, []);
      if (method === "GET" && url.endsWith("/packages/export")) {
        return (answers.onExport ?? (() => zip('attachment; filename="xunyelu.zip"')))();
      }
      if (method === "POST" && url.endsWith("/packages/import")) {
        return (answers.onImport ?? (() => json(200, { imported: true })))();
      }
      throw new Error(`没有预料到的请求 ${method} ${url}`);
    }),
  );
  return { calls, reload };
}

/**
 * jsdom 里没有 `URL.createObjectURL`，`<a>` 也点不出一次真的下载。桩掉的同时把
 * 「浏览器被要求存了什么」记下来——那正是导出这条路最后一步的可观测出口。
 */
type ObjectURLs = {
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
};

function stubDownloads() {
  const urls = URL as unknown as ObjectURLs;
  urls.createObjectURL = vi.fn(() => "blob:navelstar-test");
  urls.revokeObjectURL = vi.fn();
  return vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ download: this.download, href: this.href });
    });
}

afterEach(() => {
  const urls = URL as unknown as ObjectURLs;
  delete urls.createObjectURL;
  delete urls.revokeObjectURL;
  saved.length = 0;
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

function openWorld() {
  render(
    <SessionProvider work={work} initialSurface="world">
      <VariantA />
    </SessionProvider>,
  );
}

/** 从顶栏一路点到面板开着为止。 */
async function openTransferPanel() {
  openWorld();
  fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
  fireEvent.click(screen.getByRole("button", { name: new RegExp(TRANSFER_TITLE) }));
  return await screen.findByRole("dialog", { name: TRANSFER_TITLE });
}

/** 选文件 → 按「导入并覆盖」 → 确认框。**不按最后那一颗。** */
async function reachTheConfirmation(panel: HTMLElement) {
  fireEvent.change(within(panel).getByLabelText(CHOOSE_LABEL), {
    target: { files: [chosen()] },
  });
  fireEvent.click(within(panel).getByRole("button", { name: IMPORT_ACTION }));
  return await screen.findByRole("dialog", { name: "导入确认" });
}

const importCalls = (calls: Call[]) =>
  calls.filter((call) => call.url.endsWith("/packages/import"));

describe("入口", () => {
  it("藏在作品菜单里，不摆在作者天天点的那些地方", () => {
    stubTransfer();
    openWorld();

    // 覆盖整部作品这件事，不该在任何一个高频界面上伸手就够得着。
    expect(screen.queryByText(new RegExp(TRANSFER_TITLE))).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "作品菜单" }));
    expect(
      screen.getByRole("button", { name: new RegExp(TRANSFER_TITLE) }),
    ).toBeInTheDocument();
  });

  it("点进去开的是那个对话框，菜单收起来", async () => {
    stubTransfer();
    const panel = await openTransferPanel();

    expect(panel).toBeInTheDocument();
    // 菜单没了：入口是一次性的，不留一个悬着的浮层。
    expect(screen.queryByText("导出整书")).not.toBeInTheDocument();
  });

  it("一打开就把「会覆盖」那句话摆在作者眼前", async () => {
    stubTransfer();
    const panel = await openTransferPanel();

    // 在他还没选文件之前就说清楚——不是等到最后一步才吓他一跳。
    expect(within(panel).getByText(IMPORT_OVERWRITE_WARNING)).toBeInTheDocument();
  });
});

describe("导出", () => {
  it("打的是 GET /packages/export，取回来的包按服务器给的名字存下去", async () => {
    const { calls } = stubTransfer();
    const click = stubDownloads();
    const panel = await openTransferPanel();

    fireEvent.click(within(panel).getByRole("button", { name: EXPORT_ACTION }));

    await waitFor(() => expect(click).toHaveBeenCalled());
    // 判据 5：这一条就是「那颗按钮真的去要了那个包」。
    expect(calls).toContainEqual({ method: "GET", url: "/api/packages/export" });
    // 而且存下去的是**服务器自己起的名字**，不是前端那份兜底常量。
    expect(saved).toHaveLength(1);
    expect(saved[0].download).toBe("xunyelu.zip");
    expect(within(panel).getByRole("status")).toHaveTextContent("xunyelu.zip");
  });

  it("服务器没说名字才落到兜底那一个", async () => {
    stubTransfer({ onExport: () => zip() });
    const click = stubDownloads();
    const panel = await openTransferPanel();

    fireEvent.click(within(panel).getByRole("button", { name: EXPORT_ACTION }));

    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(saved[0].download).toBe("package.navelstar.zip");
  });

  it("导出失败时说出后端那句话，不往磁盘上存一个装着错误的 zip", async () => {
    stubTransfer({
      onExport: () =>
        json(422, { error: "invalid_package", detail: "导出产物打包失败" }),
    });
    const click = stubDownloads();
    const panel = await openTransferPanel();

    fireEvent.click(within(panel).getByRole("button", { name: EXPORT_ACTION }));

    await waitFor(() =>
      expect(within(panel).getByRole("status")).toHaveTextContent("导出产物打包失败"),
    );
    // 走 `<a href="/api/packages/export">` 直接下载的话，作者这时手里会多一个
    // 装着一行 JSON 的 .zip，而且什么提示都没有。
    expect(click).not.toHaveBeenCalled();
  });
});

describe("导入之前的那道确认", () => {
  it("选了文件不会导入，按了「导入并覆盖」也不会——只有确认框里那颗会", async () => {
    const { calls } = stubTransfer();
    const panel = await openTransferPanel();

    fireEvent.change(within(panel).getByLabelText(CHOOSE_LABEL), {
      target: { files: [chosen()] },
    });
    // ① 选文件本身不是一个动作。
    expect(importCalls(calls)).toHaveLength(0);
    expect(within(panel).getByText(/青绫记\.zip/)).toBeInTheDocument();

    fireEvent.click(within(panel).getByRole("button", { name: IMPORT_ACTION }));
    const confirm = await screen.findByRole("dialog", { name: "导入确认" });
    // ② 按下去只是问了一句话，磁盘上还什么都没发生。
    expect(importCalls(calls)).toHaveLength(0);

    // ③ 问的这句话点名了两边：拿哪个文件、覆盖哪部作品。
    expect(confirm).toHaveTextContent("青绫记.zip");
    expect(confirm).toHaveTextContent(work.title);
    // ④ 「还回得来」那句就在最后这一步上。
    expect(within(confirm).getByText(IMPORT_SAFETY_NET)).toBeInTheDocument();
  });

  it("取消就是真的没发生", async () => {
    const { calls } = stubTransfer();
    const panel = await openTransferPanel();
    const confirm = await reachTheConfirmation(panel);

    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "导入确认" })).not.toBeInTheDocument(),
    );
    expect(importCalls(calls)).toHaveLength(0);
    // 作品还是原来那部。
    expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
      work.title,
    );
  });
});

/**
 * **判据 2 的正主。**
 *
 * 「导入前后内容不同」在这里是这样成立的：`SessionProvider` 拿到的是 `fixture` 的
 * `work`，导入那一次 `GET /api/work` 回的是 `IMPORTED`——两份包的**作品名**和**第一张
 * 设定卡的标题**都不一样。测试先在屏幕上读到旧的那两个字符串（阳性对照：证明这两处
 * 确实在渲染、而且渲染的是旧包），按下导入之后再要求同样两处变成新包那一份。
 *
 * 所以把 `session.reloadWork()` 删掉、或降级成「只把横幅摆出来」，这条一定红：屏幕
 * 上仍然是「巡夜录」和「沈砚」，而断言等的是「导进来的青绫记」和「导进来的那个人」。
 */
describe("导入成功之后：屏幕上得是新包那一份", () => {
  it("作品名和设定卡都换掉了，回执当场出现，面板关掉，整页一次都不重载", async () => {
    const { reload } = stubTransfer();
    const panel = await openTransferPanel();

    // 阳性对照：这两处现在显示的是**导入前**那一份。
    expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
      work.title,
    );
    expect(screen.getByLabelText("设定标题")).toHaveValue(work.concepts[0].title);
    expect(screen.queryByDisplayValue("导进来的那个人")).not.toBeInTheDocument();

    const confirm = await reachTheConfirmation(panel);
    fireEvent.click(within(confirm).getByRole("button", { name: "导入" }));

    // ① 作品名换了。
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
        "导进来的青绫记",
      ),
    );
    // ② 正文之外的内容也换了——顶栏那一个字符串可能来自任何地方，这一个来自包里。
    expect(screen.getByLabelText("设定标题")).toHaveValue("导进来的那个人");
    // ③ 旧包那两个字符串在屏幕上已经不在了。
    expect(screen.queryByText(work.title)).not.toBeInTheDocument();
    expect(screen.queryByDisplayValue(work.concepts[0].title)).not.toBeInTheDocument();

    // ④ 回执当场在作者眼前，而且只有一处（`getByRole` 找到两个就抛）。认的是导入
    //    成功那句里的字：旧的那部整个留成了一份备份。**这里不再认「可以再撤销回
    //    去」**——那条路已经不在应用里了，句子钉在 `transfer.test.ts`。
    const notice = screen.getByRole("status");
    expect(notice).toHaveTextContent("已经导入这个作品包");
    expect(notice).toHaveTextContent("备份");
    // ⑤ 面板关掉了：同一句话不该同时挂在两个地方。
    expect(screen.queryByRole("dialog", { name: TRANSFER_TITLE })).not.toBeInTheDocument();
    // ⑥ 上面五条成立的前提：**没有重载**。真重载了，jsdom 里什么都不会发生，这一屏
    //    照样绿——而在真浏览器里作者失去的是整棵树和他没进包的一切。
    expect(reload).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(RESTORE_NOTICE_KEY)).toBeNull();
  });

  /**
   * **回执上没有通向别处的按钮。** 作者 2026-09-08 裁的。
   *
   * 导入成功那一刻，历史版本面板里已经全是新包的那一份；旧的那部整个改名挪成了同一层
   * 的备份目录，屏幕上没有一颗按钮通得到它。此刻在回执上摆一颗「打开历史版本」，作者
   * 会把它读成「点这儿能反悔」——而那正是同一轮里刚从 `IMPORT_SAFETY_NET` 那句话里拆
   * 掉的假话。
   *
   * 「没有按钮」说的是**没有通向别处的去处**，不是「这条横幅撤不掉」：「收起」那颗 ✕
   * 还在，一条赶不走的回执比一条能收起的更烦人（这一句是调度员的判断，不是作者原话）。
   * 所以这里数的是按钮的**个数**——只剩收起那一颗；换个名字再挂一颗通向别处的，照红。
   */
  it("回执上没有通向历史版本的按钮：旧的那部不在那儿", async () => {
    stubTransfer();
    const panel = await openTransferPanel();
    const confirm = await reachTheConfirmation(panel);
    fireEvent.click(within(confirm).getByRole("button", { name: "导入" }));

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("已经导入这个作品包");
    expect(
      within(notice).queryByRole("button", { name: "打开历史版本" }),
    ).not.toBeInTheDocument();
    expect(within(notice).getAllByRole("button")).toHaveLength(1);
    expect(
      within(notice).getByRole("button", { name: "收起这条提示" }),
    ).toBeInTheDocument();
  });

  it("读不回来就走兜底：回执先存下，然后整页重载", async () => {
    // 磁盘上已经换成另一部作品了，可这一次 `GET /work` 没读回来——屏幕和写入链手里
    // 都还停在导入前那个世界。此刻进程重来一次是唯一确定正确的路。
    const { reload } = stubTransfer({ onWork: () => json(503, { detail: "后端没应答" }) });
    const panel = await openTransferPanel();
    const confirm = await reachTheConfirmation(panel);
    fireEvent.click(within(confirm).getByRole("button", { name: "导入" }));

    await waitFor(() => expect(reload).toHaveBeenCalled());
    const stashed = window.sessionStorage.getItem(RESTORE_NOTICE_KEY);
    expect(stashed).not.toBeNull();
    // 存下去的得是**导入成功那一句**，不是随便一句什么话——重载之后作者只剩它了。
    expect(stashed ?? "").toContain("已经导入这个作品包");
    expect(stashed ?? "").toContain("备份");
  });

  /**
   * **兜底重载之后那一屏，也没有那颗按钮。**
   *
   * 上面那条走到「存下来了」为止，它对重载**之后**长什么样一个字都没说——而那一屏正
   * 是作者在这条路上唯一看得见的东西。存下去的只有一句话的时候，重载之后没有任何人知
   * 道这句话是还原说的还是导入说的，于是那颗按钮在这里重新长出来，上面每一条照样全绿。
   *
   * 所以这一条把两半接起来：真走一次兜底（`GET /work` 读不回来），让它自己把话存进
   * `sessionStorage`，然后卸载重挂——那就是重载之后作者看到的第一屏。**不自己往
   * `sessionStorage` 里塞东西**：塞进去的话，这条测的就是我塞的那个形状，而不是应用
   * 真的存了什么。
   */
  it("兜底重载之后那句回执回来了，那颗按钮没有跟着回来", async () => {
    const { reload } = stubTransfer({ onWork: () => json(503, { detail: "后端没应答" }) });
    const panel = await openTransferPanel();
    const confirm = await reachTheConfirmation(panel);
    fireEvent.click(within(confirm).getByRole("button", { name: "导入" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());

    // 重载：整棵树连同它手里那点 state 一起没了，`sessionStorage` 留下。
    cleanup();
    openWorld();

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent("已经导入这个作品包");
    expect(
      within(notice).queryByRole("button", { name: "打开历史版本" }),
    ).not.toBeInTheDocument();
    expect(within(notice).getAllByRole("button")).toHaveLength(1);
  });
});

/**
 * **判据 4。** 后端那几句中文说的是「你这个包哪里不对」，作者手上就是那个文件。
 */
describe("导入失败", () => {
  it("422 那句中文原样出现，没被吞成一句「导入失败」", async () => {
    const { reload } = stubTransfer({
      onImport: () =>
        json(422, { error: "invalid_package", detail: "导入产物缺少 work.sqlite3" }),
    });
    const panel = await openTransferPanel();
    const confirm = await reachTheConfirmation(panel);
    fireEvent.click(within(confirm).getByRole("button", { name: "导入" }));

    await waitFor(() =>
      expect(within(panel).getByRole("status")).toHaveTextContent(
        "导入产物缺少 work.sqlite3",
      ),
    );

    // 面板留在原地：作者要换一个文件再来一次，就在这里。
    expect(panel).toBeInTheDocument();
    // 屏幕上还是原来那部作品，也没有整页重载。
    expect(screen.getByRole("button", { name: "给作品起名" })).toHaveTextContent(
      work.title,
    );
    expect(reload).not.toHaveBeenCalled();
  });
});
