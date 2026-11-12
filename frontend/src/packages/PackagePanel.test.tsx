import { useState, type ComponentProps } from "react";
import type { WriteStatus } from "../api/writeQueue";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { rememberPackageGeneration } from "../api/client";
import {
  CREATE_ACTION,
  CREATE_LABEL,
  createdNotice,
  RETRY_SAVE_ACTION,
  ROSTER_EMPTY,
  ROSTER_LABEL,
  SWITCH_ACTION,
  SWITCH_BLOCKED,
  SWITCH_SAVING,
} from "./library";
import { PackagePanel } from "./PackagePanel";
import { TRANSFER_TITLE } from "./transfer";

/**
 * 「当前作品」这一格在面板这一层的验收。
 *
 * **判断层的答案已经钉在 `library.test.ts` 里**（哪句话怎么说、那颗按钮什么时候该
 * 灰）。这个文件只问组件独有的几件事：请求打到哪条路由、**发出去的先后**、按钮在
 * 哪一刻真的按不动、屏幕上出现了哪些字。
 *
 * ## 排空那一条为什么在这一层问，还要一个会发请求的替身
 *
 * 判据 1 要的是**请求顺序**，不是「flush 被调用过」。可是 `queue.flush()` 自己**不
 * 发任何请求**——它做的是把合并器里那 300 毫秒的计时器停掉、把压着的几笔立刻推上
 * 链。于是在整机那一层，把 `beginSwitch` 里的 `flushAllWrites()` 删掉，请求顺序
 * **照样是对的**：第二拍那道闸（下面「排空落回来」那两条）拦着不发切换请求，而那
 * 300 毫秒的计时器在等的这段时间里自己就到点了，压着的那一笔仍旧排在切换请求前
 * 面。**那是一条杀不死的断言**——写出来只会让人以为这件事被守着。
 *
 * 所以这一条挪到组件边界上问：传进来的 `flushAllWrites` 是一个**真的会发一笔请
 * 求**的替身，于是「面板有没有在发切换请求之前推过那条链」变成 fetch 日志上可数的
 * 东西。删掉 `beginSwitch` 里那行 `flushAllWrites();`，日志中间那一条就没了。
 */

type Call = { method: string; url: string; body: Record<string, unknown> | null };

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 现在开着的那一部，形状同 `fixture.ts` 的 `packageName`：**带后缀**。 */
const CURRENT = "巡夜录.navelstar";
const OTHER = "第二部.navelstar";

/**
 * 那条写入链被推出去之后**真的会落到网络上的那一笔**的替身。
 *
 * 不是一条真路由，也不该是：这一条断言问的是「链有没有在切换之前被推过」，链上具体
 * 压着的是哪一笔（正文、卡片、计划）与这件事无关。取一个不可能和真路由撞名的路径，
 * 就是为了让日志里那一行只可能来自 `flushAllWrites`。
 */
const FLUSH_MARKER = "/api/__flushed__";

type Answers = {
  /** `GET /packages` 回什么。缺省两部。 */
  onList?: () => Response;
  /** `POST /packages` 回什么。缺省建成，回带后缀的名字。 */
  onCreate?: () => Response | Promise<Response>;
  /** `POST /packages/select` 回什么。缺省成功，把请求体里那个名字原样回过去。 */
  onSelect?: (call: Call) => Response | Promise<Response>;
};

function stubPackages(answers: Answers = {}) {
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const call: Call = {
        method: (init?.method ?? "GET").toUpperCase(),
        url,
        body:
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : null,
      };
      calls.push(call);
      // 按**去掉查询串**的路径分派。包名挪回查询串那个变异照样能被正确应答，于是
      // 那一条死在「URL 里不许有包名」那句断言上，而不是死在这个桩不认路上。
      const path = url.split("?")[0];
      if (path === FLUSH_MARKER) return json(200, {});
      if (call.method === "POST" && path.endsWith("/packages/select")) {
        const answer =
          answers.onSelect ??
          ((one: Call) =>
            json(200, { name: String(one.body?.name ?? ""), generation: 7 }));
        return await answer(call);
      }
      if (call.method === "GET" && path.endsWith("/packages")) {
        return (answers.onList ?? (() => json(200, { packages: [CURRENT, OTHER] })))();
      }
      if (call.method === "POST" && path.endsWith("/packages")) {
        return await (answers.onCreate ?? (() => json(200, { name: "第三部.navelstar" })))();
      }
      throw new Error(`没有预料到的请求 ${call.method} ${url}`);
    }),
  );
  return calls;
}

type Props = ComponentProps<typeof PackagePanel>;

function openPanel(over: Partial<Props> = {}) {
  const onSwitched = vi.fn();
  const onImported = vi.fn();
  const props = (extra: Partial<Props>): Props => ({
    workTitle: "巡夜录",
    currentPackage: CURRENT,
    saveStatus: "idle",
    flushAllWrites: () => {},
    settleWrites: () => null,
    retryWrite: null,
    onClose: () => {},
    onImported,
    onSwitched,
    ...over,
    ...extra,
  });
  const view = render(<PackagePanel {...props({})} />);
  return {
    onSwitched,
    onImported,
    /** 父组件换了一个 prop 之后重画。排空那两拍只能这样推着走。 */
    rerender: (next: Partial<Props>) => view.rerender(<PackagePanel {...props(next)} />),
  };
}

const pick = async (name: string) =>
  fireEvent.click(await screen.findByRole("radio", { name }));

/** 按外面那颗「切换」，再按确认框里那颗。两颗同名，所以分两步认。 */
async function confirmSwitch() {
  fireEvent.click(screen.getByRole("button", { name: SWITCH_ACTION }));
  const dialog = await screen.findByRole("dialog", { name: "切换确认" });
  fireEvent.click(within(dialog).getByRole("button", { name: SWITCH_ACTION }));
}

const selects = (calls: Call[]) =>
  calls.filter((call) => call.url.split("?")[0].endsWith("/packages/select"));

const notice = () => screen.getByRole("status");

beforeEach(() => {
  // 代次是**模块级**的（`api/client.ts`），活得比一条测试长：上一条里切换成功存下
  // 的那个数，会跟着下一条的每一笔请求发出去。清掉，让每条测试从「手里没有代次」
  // 那个真正的初始状态起步。
  rememberPackageGeneration(null);
});

describe("名单", () => {
  it("一打开就去读名单，屏幕上摆的是去掉后缀的名字", async () => {
    const calls = stubPackages();
    openPanel();

    expect(await screen.findByRole("radio", { name: "第二部" })).toBeInTheDocument();
    expect(calls.filter((call) => call.url === "/api/packages")).toHaveLength(1);

    // 磁盘上那截后缀不上屏——`displayPackageName` 存在的全部理由。
    const group = screen.getByRole("radiogroup", { name: ROSTER_LABEL });
    expect(group.textContent ?? "").not.toContain(".navelstar");
    // 现在开着的那一部认得出来，作者不用自己去数哪一行是自己。
    expect(within(group).getByText("现在开着")).toBeInTheDocument();
  });

  it("名单读不回来时说一句话，不是留一片空白", async () => {
    stubPackages({ onList: () => json(500, { detail: "boom" }) });
    openPanel();

    await waitFor(() =>
      expect(notice()).toHaveTextContent("读取作品列表失败"),
    );
    // 一行都画不出来的时候也得有话说：空着的名单和「还没读回来」在屏幕上一模一样。
    expect(screen.getByText(ROSTER_EMPTY)).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  });
});

describe("切之前先把写入链推出去", () => {
  /**
   * **判据 1。** 断的是顺序，不是「那个函数被调用过」——理由写在文件抬头。
   */
  it("排空那一笔真的排在切换请求前面", async () => {
    const calls = stubPackages();
    openPanel({
      flushAllWrites: () => {
        void fetch(FLUSH_MARKER, { method: "POST" });
      },
    });

    await pick("第二部");
    await confirmSwitch();

    await waitFor(() => expect(selects(calls)).toHaveLength(1));
    // 整份日志逐条对，不是「包含」：中间那一条要是挪到切换后面去，`toContainEqual`
    // 照样绿。
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "GET /api/packages",
      `POST ${FLUSH_MARKER}`,
      "POST /api/packages/select",
    ]);
  });

  /**
   * **判据 2。** 排空那段时间按不动。
   *
   * 这一条必须落在**第二拍**（切换请求已经发出去、还没回来），而且
   * `saveStatus` 得是 `idle`~~：`saving` 那一格自己就把按钮挡住了，拿它验等于验了
   * `canSwitchTo` 的第 4 条，把 `busy` 那一条拆掉照样绿~~（2026-09-12 起 `saving` 不再挡按钮，这半句
   * 的理由作废；`idle` 仍是最干净的那一格：没有等、没有停，挡住按钮的只剩 `busy`）。
   */
  it("切换请求还在飞的时候按不动，而且按钮自己说得出在忙什么", async () => {
    stubPackages({ onSelect: () => new Promise<Response>(() => {}) });
    openPanel();

    await pick("第二部");
    await confirmSwitch();

    const button = await screen.findByRole("button", { name: "正在切换…" });
    expect(button).toBeDisabled();
    // 灰着的按钮必须带着理由。
    expect(screen.getByText("正在切换，等这一次切完。")).toBeInTheDocument();
  });

  /**
   * ~~**判据 3。** `saveStatus === "error"` 这一条是**作者裁的**（2026-09-08）。他看~~
   * ~~的是这一幕：正在写稿，屏幕上提示「保存失败」，这时候去点「切换作品」，那颗按钮~~
   * ~~是灰的——这样对吗？另外两条「让我切，但切之前警告我」和「直接让我切，什么都别~~
   * ~~拦」他一并看过，选的是保持不让切：按钮灰着，旁边写明为什么。~~
   *
   * ~~理由写在 `library.ts` 的 `canSwitchTo` 注释里（切完 `resetConfirmed()` 会把那笔~~
   * ~~没存住的改动从屏幕上一并收走，三头都没有，而且没有一句话）。~~
   *
   * **2026-09-12 作者推翻了「保持不让切」**：「切换作品也和退出一样：没存完就显示『正在保存…』，存完
   * 自动切过去；存失败就停下、留在这本书里。」下面这几条守的是新规矩；等、停、走的判断在 `leaveGate`，
   * 和「退出作品」是同一个函数。
   */
  it("有改动没保存成功时切换按得下：按了先推写入，停下、说为什么，给「重试保存」——就是递进来的那个 retryWrite", async () => {
    const calls = stubPackages();
    const flushed = vi.fn();
    const retryWrite = vi.fn();
    const { onSwitched } = openPanel({ saveStatus: "error", retryWrite, flushAllWrites: flushed });

    await pick("第二部");
    expect(screen.getByRole("button", { name: SWITCH_ACTION })).not.toBeDisabled();
    await confirmSwitch();

    const blocked = await screen.findByRole("alert");
    expect(blocked).toHaveTextContent(SWITCH_BLOCKED);
    expect(flushed).toHaveBeenCalledTimes(1);
    fireEvent.click(within(blocked).getByRole("button", { name: RETRY_SAVE_ACTION }));
    expect(retryWrite).toHaveBeenCalledTimes(1);
    expect(selects(calls)).toHaveLength(0);
    expect(onSwitched).not.toHaveBeenCalled();
  });

  it("还有改动正在保存时切换按得下：先盖「正在保存…」，存完自动切过去", async () => {
    const calls = stubPackages();
    const { rerender, onSwitched } = openPanel({ saveStatus: "saving" });

    await pick("第二部");
    expect(screen.getByRole("button", { name: SWITCH_ACTION })).not.toBeDisabled();
    await confirmSwitch();

    expect(await screen.findByText(SWITCH_SAVING)).toBeInTheDocument();
    expect(selects(calls)).toHaveLength(0);

    rerender({ saveStatus: "saved" });

    await waitFor(() => expect(selects(calls)).toHaveLength(1));
    expect(selects(calls)[0].body).toEqual({ name: OTHER });
    await waitFor(() => expect(onSwitched).toHaveBeenCalled());
    expect(screen.queryByText(SWITCH_SAVING)).toBeNull();
  });

  it("按下之前就挂着的旧失败、而且没有可重发的（那一笔早已退回）：照样切过去", async () => {
    const calls = stubPackages();
    openPanel({ saveStatus: "error", retryWrite: null });

    await pick("第二部");
    await confirmSwitch();

    await waitFor(() => expect(selects(calls)).toHaveLength(1));
    expect(screen.queryByText(SWITCH_BLOCKED)).toBeNull();
  });

  it("等的途中失败了，就算没有可重发的也停下——作者得看见刚改的那一笔没存上", async () => {
    const calls = stubPackages();
    const { rerender, onSwitched } = openPanel({ saveStatus: "saving" });

    await pick("第二部");
    await confirmSwitch();
    await screen.findByText(SWITCH_SAVING);

    rerender({ saveStatus: "error", retryWrite: null });

    expect(await screen.findByRole("alert")).toHaveTextContent(SWITCH_BLOCKED);
    expect(screen.queryByRole("button", { name: RETRY_SAVE_ACTION })).toBeNull();
    expect(selects(calls)).toHaveLength(0);
    expect(onSwitched).not.toHaveBeenCalled();
  });

  /**
   * 排空落回来之后**重新问一次**那一格。
   *
   * 走的是新建那条路~~，不是「切换」那颗按钮——`saveStatus === "saving"` 时那颗按钮
   * 本来就按不动，从它进不了 `draining`~~（2026-09-12 起那颗按钮也按得下了，见上面几条）。新建那颗**不看 `saveStatus`**（它自己不
   * 换世界，换世界的是紧跟着的那一次切换），所以「一边还在保存、一边已经建好要切
   * 过去」是真会发生的一种，也正是这道重问存在的理由。
   */
  it("排空落回来是 error 就停下说话，一条切换请求都不发", async () => {
    // fe-frozen ④ 起新建那条路等的是写入链自己的落定（`settleWrites`），不再看档位跳变：~~`rerender({ saveStatus: "error" })`
    // 推着走~~。规矩没变——途中失败的，不管能不能重发都停。
    const calls = stubPackages();
    let land: (ok: boolean) => void = () => {};
    const { rerender, onSwitched } = openPanel({
      saveStatus: "saving",
      retryWrite: vi.fn(),
      settleWrites: () =>
        new Promise<boolean>((resolve) => {
          land = resolve;
        }),
    });
    await screen.findByRole("radio", { name: "第二部" });

    fireEvent.change(screen.getByLabelText(CREATE_LABEL), {
      target: { value: "第三部" },
    });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));

    await waitFor(() =>
      expect(
        calls.filter((call) => call.method === "POST" && call.url === "/api/packages"),
      ).toHaveLength(1),
    );
    // 还压在排空里：盖着「正在保存…」。
    expect(await screen.findByText(SWITCH_SAVING)).toBeInTheDocument();
    expect(selects(calls)).toHaveLength(0);

    // 途中失败的：不管能不能重发都停（见 `leaveGate`）。
    rerender({ saveStatus: "error" });
    land(false);

    expect(await screen.findByRole("alert")).toHaveTextContent(SWITCH_BLOCKED);
    expect(selects(calls)).toHaveLength(0);
    expect(onSwitched).not.toHaveBeenCalled();
  });

  it("排空落回来是干净的，这才把切换请求发出去", async () => {
    const calls = stubPackages();
    let land: (ok: boolean) => void = () => {};
    const { rerender, onSwitched } = openPanel({
      saveStatus: "saving",
      settleWrites: () =>
        new Promise<boolean>((resolve) => {
          land = resolve;
        }),
    });
    await screen.findByRole("radio", { name: "第二部" });

    fireEvent.change(screen.getByLabelText(CREATE_LABEL), {
      target: { value: "第三部" },
    });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.method === "POST" && call.url === "/api/packages"),
      ).toHaveLength(1),
    );
    expect(selects(calls)).toHaveLength(0);

    rerender({ saveStatus: "idle" });
    // 档位落回来还不算：等的是链交回的那一下。
    expect(selects(calls)).toHaveLength(0);
    land(true);

    await waitFor(() => expect(selects(calls)).toHaveLength(1));
    await waitFor(() =>
      expect(onSwitched).toHaveBeenCalledWith(createdNotice("第三部.navelstar")),
    );
  });
});

describe("新建", () => {
  it("名字有毛病时按不动，而且当场说清哪儿不对", async () => {
    stubPackages();
    openPanel();
    await screen.findByRole("radio", { name: "第二部" });

    const box = screen.getByLabelText(CREATE_LABEL);
    // 空的时候就按不动——不给一颗按下去只会被后端骂回来的按钮。
    expect(screen.getByRole("button", { name: CREATE_ACTION })).toBeDisabled();

    fireEvent.change(box, { target: { value: "第三部.navelstar" } });
    expect(screen.getByRole("button", { name: CREATE_ACTION })).toBeDisabled();
    // 说的是「不用自己写」，不是静悄悄替他去掉。
    expect(screen.getByText(/后缀由程序加上/)).toBeInTheDocument();

    fireEvent.change(box, { target: { value: "第三部" } });
    expect(screen.getByRole("button", { name: CREATE_ACTION })).toBeEnabled();
  });

  it("建完直接切过去，切的是后端回来的那个名字，不是作者打的那个", async () => {
    const calls = stubPackages();
    const { onSwitched } = openPanel();
    await screen.findByRole("radio", { name: "第二部" });

    fireEvent.change(screen.getByLabelText(CREATE_LABEL), {
      target: { value: "第三部" },
    });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));

    await waitFor(() => expect(onSwitched).toHaveBeenCalled());
    // 建的时候送出去的是作者打的字（**不带后缀，也没被 trim**）。
    expect(
      calls.find((call) => call.method === "POST" && call.url === "/api/packages")?.body,
    ).toEqual({ name: "第三部" });
    // 切的时候送出去的是后端回来的那个（**带后缀**）。这一侧一个字都没有自己拼。
    expect(selects(calls)[0].body).toEqual({ name: "第三部.navelstar" });
    // 「建好了」这句话由横幅说，因为世界这时候才换完。
    expect(onSwitched).toHaveBeenCalledWith(createdNotice("第三部.navelstar"));
  });

  /**
   * 建的那一刻起，那颗「切换」就得按不动。
   *
   * `switchBusy` 是 `switching !== null || creating`，**`creating` 这一半不是顺手写
   * 的**：建成之后紧接着自己切过去，从按下「新建」到世界换完是一段连着的时间。这段
   * 时间里那颗「切换」要是活的，作者按下去就是第二条切换请求，落在第一条已经换掉的
   * 世界上——而他自己看到的还是旧那一部的名单。
   */
  it("新建还在飞的时候，那颗「切换」也按不动", async () => {
    let finish: (answer: Response) => void = () => {};
    const calls = stubPackages({
      onCreate: () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    });
    openPanel();
    await pick("第二部");

    // 先证明它本来是活的——不然下面那句 `toBeDisabled` 可能一直都成立。
    expect(screen.getByRole("button", { name: SWITCH_ACTION })).toBeEnabled();

    fireEvent.change(screen.getByLabelText(CREATE_LABEL), {
      target: { value: "第三部" },
    });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "正在新建…" })).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: SWITCH_ACTION })).toBeDisabled();

    // 放它走完，别把一次没落地的状态更新留在测试结束之后。
    finish(json(200, { name: "第三部.navelstar" }));
    await waitFor(() => expect(selects(calls)).toHaveLength(1));
  });

  it("撞了重名说人话，不把后端那句英文搬上屏", async () => {
    const calls = stubPackages({
      onCreate: () =>
        json(422, { error: "invalid_package", detail: "package already exists" }),
    });
    const { onSwitched } = openPanel();
    await screen.findByRole("radio", { name: "第二部" });

    fireEvent.change(screen.getByLabelText(CREATE_LABEL), {
      target: { value: "巡夜录" },
    });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));

    await waitFor(() =>
      expect(notice()).toHaveTextContent("这个名字已经有一部作品了，换一个。"),
    );
    // 后端 400/422 的 detail 是英文内部话，一个字都不上屏。
    expect(notice().textContent ?? "").not.toContain("package already exists");
    expect(notice().textContent ?? "").not.toContain("invalid_package");
    // 没建成就不许切——世界还是原来那一个。
    expect(selects(calls)).toHaveLength(0);
    expect(onSwitched).not.toHaveBeenCalled();
    // 按钮活过来了，换个名字可以再试。
    expect(screen.getByRole("button", { name: CREATE_ACTION })).toBeEnabled();
  });
});

/*
  fe-frozen ④（`library.ts` 的 `leaveGate` 抬头那一段）。新建之后紧跟的那次切换是在 `await createPackage` 之后才开始的——不在
  作者那一次点击里，React 不保证先画出「保存中」那一拍：推出去的那一笔要是在下一次渲染之前就失败收场，两档并成一次，
  这一格只见到 `error`、没等过（`waited` 是假），回滚型的失败（没有可重发的）就被当成按下之前的旧失败，照走不停——横条
  跟着这一部一起没了。

  探针：父组件在一次推写入里连着把档位设成 `saving` 再设成 `error`（同一拍里两次 setState，React 并成一次渲染），
  `retryWrite` 始终是 `null`；`settleWrites` 交回的是写入链自己说的「这几笔里有失败」（`false`）。
*/
function MergedFailureHost({ onSwitched }: { onSwitched: (message: string) => void }) {
  const [saveStatus, setSaveStatus] = useState<WriteStatus>("idle");
  const failInOneRender = () => {
    setSaveStatus("saving");
    setSaveStatus("error");
  };
  return (
    <PackagePanel
      workTitle="巡夜录"
      currentPackage={CURRENT}
      saveStatus={saveStatus}
      flushAllWrites={failInOneRender}
      settleWrites={() => {
        failInOneRender();
        return Promise.resolve(false);
      }}
      retryWrite={null}
      onClose={() => {}}
      onImported={() => {}}
      onSwitched={onSwitched}
    />
  );
}

describe("新建之后紧跟的切换：途中失败看写入链自己的落定，不看档位跳没跳过「保存中」", () => {
  const createThird = async () => {
    await screen.findByRole("radio", { name: "第二部" });
    fireEvent.change(screen.getByLabelText(CREATE_LABEL), { target: { value: "第三部" } });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));
  };

  it("两档并成一次渲染、途中一次回滚型失败：切换被拦下并说明，横条那句留在这本书里", async () => {
    const calls = stubPackages();
    const onSwitched = vi.fn();
    render(<MergedFailureHost onSwitched={onSwitched} />);
    await createThird();

    expect(await screen.findByRole("alert")).toHaveTextContent(SWITCH_BLOCKED);
    // 回滚型：没有可重发的，那颗「重试保存」不摆（横条那句说清退回了什么）。
    expect(screen.queryByRole("button", { name: RETRY_SAVE_ACTION })).toBeNull();
    expect(selects(calls)).toHaveLength(0);
    expect(onSwitched).not.toHaveBeenCalled();
  });

  it("链上什么都没有（`settleWrites` 交回 null）：不凭空多等，直接切", async () => {
    const calls = stubPackages();
    const { onSwitched } = openPanel({ settleWrites: () => null });
    await createThird();

    await waitFor(() => expect(selects(calls)).toHaveLength(1));
    await waitFor(() => expect(onSwitched).toHaveBeenCalled());
  });

});

/*
  fe-stale ③（fe-frozen2 C 的连带影响）。新建之后等写入链落定的途中作品被整个换过一次（还原、导入之后重读）：在途的作废、排着的
  不发，`settleWrites` 交回 `false`；可保存状态被那一下清成了 `idle`，~~拦下的那句只在 `error` 时才画~~——安静地不切、一句话都没有。
  探针：父组件在推写入的那一下把「换过几次」加一（`workGeneration`），交回 `false`，档位一直是 `idle`。
*/
function ReplacedMidwayHost({ onSwitched }: { onSwitched: (message: string) => void }) {
  const [generation, setGeneration] = useState(0);
  return (
    <PackagePanel
      workTitle="巡夜录"
      currentPackage={CURRENT}
      saveStatus="idle"
      flushAllWrites={() => {}}
      settleWrites={() => {
        setGeneration((held) => held + 1);
        return Promise.resolve(false);
      }}
      workGeneration={generation}
      retryWrite={null}
      onClose={() => {}}
      onImported={() => {}}
      onSwitched={onSwitched}
    />
  );
}

describe("新建之后紧跟的切换：等的途中这本书被整个换过一次", () => {
  it("拦下、说清是怎么回事、名单里那一部已经建好；不发切换", async () => {
    const calls = stubPackages();
    const onSwitched = vi.fn();
    render(<ReplacedMidwayHost onSwitched={onSwitched} />);
    await screen.findByRole("radio", { name: "第二部" });
    fireEvent.change(screen.getByLabelText(CREATE_LABEL), { target: { value: "第三部" } });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "没有切过去：新建的这会儿，这本书被整个换过一次（还原或导入）。「第三部」已经建好，在上面的名单里，看一眼这本书再切过去。",
    );
    expect(screen.queryByRole("button", { name: RETRY_SAVE_ACTION })).toBeNull();
    expect(selects(calls)).toHaveLength(0);
    expect(onSwitched).not.toHaveBeenCalled();
  });
});

describe("切换失败", () => {
  it("盘上没有这一部了：给下一步，而且点明仍停留在当前作品", async () => {
    stubPackages({
      onSelect: () => json(404, { error: "package_not_found", detail: "no such package" }),
    });
    const { onSwitched } = openPanel();

    await pick("第二部");
    await confirmSwitch();

    await waitFor(() => expect(notice()).toHaveTextContent("盘上没有这一部作品了"));
    // 名单是打开面板那一刻读的，所以下一步是「关掉再打开一次」。
    expect(notice()).toHaveTextContent("关掉这块面板再打开一次");
    // 屏幕上那一部没有变，这句话得说出来——不然作者不知道自己现在在哪一部里。
    expect(notice()).toHaveTextContent("仍停留在当前作品");
    expect(notice().textContent ?? "").not.toContain("no such package");
    expect(onSwitched).not.toHaveBeenCalled();
    // 按钮活过来了，作者可以再试一次。
    expect(screen.getByRole("button", { name: SWITCH_ACTION })).toBeEnabled();
  });
});

/**
 * **判据 9 与判据 10：这一波钉死的那两条边界。**
 *
 * 作者裁的是 2 乙：限定在一个固定的「作品根目录」下，body 只给名字。所以这一波不做
 * `<input type="file" webkitdirectory>`、不做任何路径输入框，**屏幕上任何地方都不许
 * 出现绝对路径**；包名走 body、一处都不进 URL（design 8.4）。
 */
describe("这一波钉死的两条边界", () => {
  it("屏幕上没有路径，也没有挑文件夹的那种输入框", async () => {
    stubPackages();
    openPanel();
    await pick("第二部");
    // 确认框那一屏也一起看：它是这一格里字最多的一处。
    fireEvent.click(screen.getByRole("button", { name: SWITCH_ACTION }));
    await screen.findByRole("dialog", { name: "切换确认" });

    const panel = screen.getByRole("dialog", { name: TRANSFER_TITLE });
    const words = panel.textContent ?? "";
    // 「有两个斜杠夹着一段」是路径最短的样子：`/Users/`、`/tmp/`、`作品/巡夜录/`。
    expect(words).not.toMatch(/\/[^\s/]+\//);
    expect(words).not.toMatch(/[A-Za-z]:\\/);
    // works root 是**这一侧的行话**，不是作者屏幕上该有的词。
    expect(words.toLowerCase()).not.toContain("works");

    expect(panel.querySelectorAll("[webkitdirectory]")).toHaveLength(0);
    expect(panel.querySelectorAll("[directory]")).toHaveLength(0);
  });

  it("包名走 body，一处都不进 URL", async () => {
    const calls = stubPackages();
    openPanel();

    await pick("第二部");
    await confirmSwitch();
    await waitFor(() => expect(selects(calls)).toHaveLength(1));

    const select = selects(calls)[0];
    // 路径是一个写死的字面量，一个模板串都没有。
    expect(select.url).toBe("/api/packages/select");
    expect(select.body).toEqual({ name: OTHER });

    // 三条路由一条都不许漏：名字既不许原样出现在 URL 里，也不许编码之后出现。
    for (const call of calls) {
      expect(call.url).not.toContain("第二部");
      expect(call.url).not.toContain(encodeURIComponent("第二部"));
      expect(call.url).not.toContain("navelstar");
      expect(call.url).not.toContain("?");
    }
  });

  it("新建那条路也一样：名字在 body 里，URL 是光的", async () => {
    const calls = stubPackages();
    const { onSwitched } = openPanel();
    await screen.findByRole("radio", { name: "第二部" });

    fireEvent.change(screen.getByLabelText(CREATE_LABEL), {
      target: { value: "第三部" },
    });
    fireEvent.click(screen.getByRole("button", { name: CREATE_ACTION }));
    await waitFor(() => expect(onSwitched).toHaveBeenCalled());

    const created = calls.find(
      (call) => call.method === "POST" && call.url.split("?")[0].endsWith("/packages"),
    );
    expect(created?.url).toBe("/api/packages");
    expect(created?.body).toEqual({ name: "第三部" });
    for (const call of calls) {
      expect(call.url).not.toContain("第三部");
      expect(call.url).not.toContain(encodeURIComponent("第三部"));
    }
  });
});
