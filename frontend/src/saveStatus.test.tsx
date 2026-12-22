import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { work } from "./fixture";
import { SessionProvider, useSession, type Session } from "./session";
import { VariantA } from "./variants/VariantA";

/**
 * 顶栏那颗点。**三档，一档都不多**：保存中 / 已保存 / 未保存。
 *
 * 这个文件不测链的状态机——那是 `api/writeQueue.test.ts` 的活，而且那里不需要
 * DOM。这里问的只有一件事：**屏幕上那颗点说的是不是链算出来的那一档**。它在这
 * 一波之前是写死的 `bg-emerald-500 已保存`，一颗永远说「都好」的绿点，比没有还
 * 糟：作者据它相信自己的字已经进了包里。
 *
 * 所以每一条都得能证伪。把 `SaveDot` 改回写死的「已保存」，下面「保存中」与
 * 「未保存」那几条必须当场红——只断言「三档渲染得出来」是不够的，那种断言在写死
 * 的实现上照样绿。
 */

const dot = () => screen.getByTestId("save-status").textContent ?? "";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 真的**往包里写**的那一笔。
 *
 * 侧边栏从三格页签改成折叠段落之后，几段一进来就都是摊开的，创作页一挂载「协作」
 * 和「正在参考」就各自去拉自己那份东西：`GET /api/settings/model`、这条脉络的
 * 历史，外加 `transport.ts` 里那次不落库的空体 `POST /api/agent/chat` 探测。
 * `GET /api/change-sets` 也还在：2026-09-09 撤掉的是右栏「变更清单」那一格，清单
 * 面板本身跟着提议卡长在「协作」身体里，一挂上来照样去拉。
 *
 * 那几笔跟这个文件问的事是两回事——这里问的自始至终是
 * 「作者的字有没有落进包里、那颗点在这段时间里说什么」。
 *
 * 所以口径写明：非 GET，且不是对话那条通道。资料、设定卡、章正文……每一种真写入
 * 一条都不会被它滤掉。（与 `manuscript.test.tsx` 的 `written` 是同一条口径。）
 */
const isPackageWrite = (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const method = (init?.method ?? "GET").toUpperCase();
  return method !== "GET" && !url.startsWith("/api/agent/");
};

/**
 * 一次卡住不回的写入，好让「保存中」是可观察的，而不是一闪而过。
 *
 * **只卡写入那一笔。** 原来这里所有请求共用同一个 `Response`；侧边栏那几笔读一
 * 挂载就发出去，`release` 一放它们先把那个 body 读掉，轮到真正那一笔写入去
 * `.json()` 时 body 已经用过了，写入当场判失败——那颗点停在「未保存」，这一条
 * 后半句问的「落库之后它说什么」根本没被问到。侧边栏的读在这里各自当场拿到自己的
 * 回应，卡住的只有写入那条链。
 */
function heldService() {
  let release: (response: Response) => void = () => {};
  const answered = new Promise<Response>((resolve) => {
    release = resolve;
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      isPackageWrite(input, init)
        ? answered
        : json(500, { error: "not_this_test", detail: "侧边栏那几笔不归这里问" }),
    ),
  );
  return { release };
}

/** 一次失败的写入，谁发的都一样。 */
function refusingService() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json(500, { error: "package_error", detail: "磁盘满了" }),
    ),
  );
}

/**
 * jsdom 没有实现 `scrollIntoView`，所以这里自己装一个——顺便把它是**在哪个元素
 * 上**被调用的记下来。只断言「被调用过」是不够的：滚到一个别的东西上，那种断言
 * 照样绿。
 */
function recordScrolls(): Element[] {
  const scrolled: Element[] = [];
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    value: function (this: Element) {
      scrolled.push(this);
    },
    writable: true,
    configurable: true,
  });
  return scrolled;
}

afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function mount(): () => Session {
  let captured: Session | null = null;
  function Probe() {
    captured = useSession();
    return null;
  }
  render(
    <SessionProvider work={work}>
      <Probe />
      <VariantA />
    </SessionProvider>,
  );
  return () => {
    if (captured === null) throw new Error("session missing");
    return captured;
  };
}

describe("顶栏那颗点 · 三档", () => {
  it("says 已保存 before anything has been written", () => {
    mount();
    // 刚载入的包，屏幕上每一个字都是从包里读出来的。说它「未保存」是撒谎。
    expect(dot()).toContain("已保存");
  });

  it("says 保存中 while the write is still out, and 已保存 once it lands", async () => {
    const { release } = heldService();
    const session = mount();

    act(() => {
      session().insertMaterial();
    });
    // 请求还没回来。这一档必须在这段时间里看得见——否则作者点了「新建」之后，
    // 屏幕上那颗绿点正在替一次还没落库的写入打包票。
    await waitFor(() => expect(dot()).toContain("保存中"));

    await act(async () => {
      release(json(200, { revision: 8 }));
      await Promise.resolve();
    });
    await waitFor(() => expect(dot()).toContain("已保存"));
  });

  it("says 未保存 when the write did not land, and keeps saying it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(500, { error: "package_error", detail: "磁盘满了" }),
      ),
    );
    const session = mount();

    act(() => {
      session().insertMaterial();
    });
    await waitFor(() => expect(dot()).toContain("未保存"));

    // 失败之后链上再没有别的写入了，但那一档不会自己好起来：它说的是「屏幕上
    // 的东西和磁盘上的不一样」，而这件事还没有解决。
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(dot()).toContain("未保存");
  });

  /**
   * **没有「冲突」这一档**（规格 4.2、父设计 3.2，用户 2026-08-23 已定）。
   *
   * 409 在这个项目里只有一个意思：新建时 id 撞了，那是唯一性校验，不是两个人同
   * 时改了同一样东西。多造一档出来，等于让顶栏说一件应用无从知道的事。
   */
  it("reads a 409 as 未保存 rather than inventing a 冲突 band", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json(409, { error: "duplicate_id", detail: "id already exists" }),
      ),
    );
    const session = mount();

    act(() => {
      session().insertMaterial();
    });
    await waitFor(() => expect(dot()).toContain("未保存"));
    expect(dot()).not.toContain("冲突");
  });
});

/**
 * `design.md:164`：`saving` 是「链上有未完成的写入，**或防抖里有待发的补丁**」。
 *
 * 后半句才是难的那一半。作者敲完一句话、手停下来，那 300 毫秒里请求一个都还没
 * 发出去——链上空空如也，可屏幕上那句话磁盘上没有。顶栏在这段窗口里说「已保存」
 * 就是**在它最该说实话的时候说了假话**，而这正是接它上去要消灭的那件事。
 *
 * 所以这一节驱的不是「saving 这一档渲染得出来」（上面那条已经驱过了），是
 * **防抖窗口内顶栏说什么**。
 */
describe("顶栏那颗点 · 防抖窗口里也得说实话", () => {
  it("says 保存中 the moment the keystroke lands, before any request goes out", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        json(200, { revision: 9 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = mount();
    const [first] = session().planWork.materials;

    /*
      **防抖那 300 毫秒用假的计时器钉住**（同下一条；FINDWRITE 第 7 节）。~~按真时钟等~~：机器慢过 300 毫秒（改资料到下面那句断言之间墙上走过 300 毫秒），
      合并器到点自己把那一笔发出去了，「一个请求都还没发」这个前提不成立、这一条就红（GATEFAST 复核，改资料之后同步空转 400 毫秒复现）。钉住以后
      「还等在防抖里」由测试说了算：不推时间它就一直等着，到 `flushMaterialWrites()` 才发。挂载照旧用真计时器，钉在挂载之后。
    */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
    act(() => {
      session().updateMaterial(first.id, { body: "刚敲进去的一句" });
    });

    // 300 毫秒还没到：这一笔还躺在合并器里，一个请求都没发出去。
    //
    // **微任务要先排干净再问这句话。** `send` 走的是 promise 链，同步断言会在
    // 请求真的发出去之前就跑完——那样的话，防抖被整个拆掉这条也照样绿，而它名字
    // 里那半句 "before any request goes out" 正是它该管的事（评审记录在案）。
    //
    // 数的是**往包里写**的那些（`isPackageWrite`）：折叠段落一挂载就摊开，侧边栏
    // 自己那几笔读和一次空体探测跟这一句里的 "request" 不是一回事——那半句的主语
    // 是刚敲进去的这一笔资料补丁。防抖被拆掉，它当场就发出去，这条照样红。
    await act(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    expect(
      fetchMock.mock.calls.filter(([input, init]) => isPackageWrite(input, init)),
    ).toEqual([]);
    // 但屏幕上这句话，磁盘上没有。
    expect(dot()).toContain("保存中");

    // 收尾：把它发出去，别把一个定时器留给下一条测试。
    await act(async () => {
      session().flushMaterialWrites();
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(dot()).toContain("已保存"));
  });

  it("does not let an unrelated write's success speak for the edit still waiting", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => json(200, { revision: 9 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const session = mount();
    const [first] = session().planWork.materials;

    /*
      **防抖那 300 毫秒用假的计时器钉住**（只假 `setTimeout` / `clearTimeout`，同 `live-scrubber.test.tsx`）。这一条问的是「那一笔**还等在
      防抖里**的时候」顶栏说什么；~~按真时钟等~~，满负载时从改资料那一下到下面那句断言之间墙上走过 300 毫秒，合并器到点把那一笔发出去、
      落库，那一刻说「已保存」是真话，这一条却红了（10-05 撞到过；改资料之后同步空转 400 毫秒，改前 5/5 红在「保存中」那一句）。
      钉住之后「还等在防抖里」由测试说了算：不推时间它就一直等着，到 `flushMaterialWrites()` 才发。挂载照旧用真计时器，钉在挂载之后。
    */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => {
        session().updateMaterial(first.id, { body: "还等在防抖里" });
      });
      // 另一笔立刻发出去的写入落库了——它不是刚才那一笔，它替不了刚才那一笔说话。
      await act(async () => {
        session().insertConcept();
        for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
      });

      // 前提：往包里写的只发出去这一笔（设定卡），资料那一笔还在合并器里——不然下面那句问的不是「还等着的那一笔」。
      expect(fetchMock.mock.calls.filter(([input, init]) => isPackageWrite(input, init))).toHaveLength(1);
      expect(dot()).toContain("保存中");

      await act(async () => {
        session().flushMaterialWrites();
        for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }
    await waitFor(() => expect(dot()).toContain("已保存"));
  });
});

/**
 * `design.md:170`：现有的资料专用横条**扩成四片共用**；`design.md:166`：红点
 * 「未保存（可点）」，点它滚到横条。
 *
 * 顶栏只放得下一个词。作者读到「未保存」之后的下一个问题一定是「什么没保存、
 * 我的东西还在不在」，而那句话在横条上——横条要是只挂在资料页，作者在设定页把
 * 卡片改坏了，就只剩一个红点和无处可去。
 */
describe("失败横条 · 四片共用的那一条", () => {
  it("shows the whole sentence on the page the author is actually on", async () => {
    refusingService();
    const session = mount();
    // 世界观 · 设定页，不是资料页。
    act(() => {
      session().setSurface("world");
      session().setWorldPane("setting");
    });

    act(() => {
      session().insertConcept();
    });

    const alert = await screen.findByRole("alert");
    // 「哪一样 · 什么状态 · 为什么」三件都在。
    expect(alert.textContent).toContain("设定卡");
    expect(alert.textContent).toContain("已经还原");
    expect(alert.textContent).toContain("磁盘满了");
  });

  it("takes the author from the red dot to that sentence", async () => {
    const scrolled = recordScrolls();
    refusingService();
    const session = mount();

    act(() => {
      session().insertConcept();
    });
    await waitFor(() => expect(dot()).toContain("未保存"));

    fireEvent.click(screen.getByTestId("save-status"));

    // 滚到的必须是横条本身，不是「滚了一下」而已。
    expect(scrolled).toEqual([screen.getByRole("alert")]);
  });

  it("offers nothing to click when there is nowhere to go", () => {
    mount();
    expect(dot()).toContain("已保存");
    expect(screen.getByTestId("save-status").tagName).toBe("SPAN");
  });

  /**
   * 「未保存」这一档要等下一次写入成功才会离开，而横条按一下「知道了」就没了。
   * 中间那段时间**两句话只剩一句还是真的**：「未保存」仍然属实，「去看是哪一笔
   * 没存住」已经无处可去——点下去只会静默地什么都不发生，读屏用户听到的却是
   * 「……按钮」。
   *
   * 这一条同时钉住反方向：让「知道了」顺手把那一档也收掉的话，顶栏会对着一次没
   * 恢复的失败说「已保存」，`未保存` 那句断言当场红。
   */
  it("stops offering the trip once the author has put the sentence away", async () => {
    refusingService();
    const session = mount();

    act(() => {
      session().insertConcept();
    });
    await waitFor(() =>
      expect(screen.getByTestId("save-status").tagName).toBe("BUTTON"),
    );

    fireEvent.click(screen.getByRole("button", { name: "知道了" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

    // 那件事还没解决，所以这一档不许改口。
    expect(dot()).toContain("未保存");
    // 但那句话已经不在屏幕上了，顶栏就不该再承诺带谁去看它。
    expect(screen.getByTestId("save-status").tagName).toBe("SPAN");
  });
});

/**
 * `queue.retry` 从链落成那天起就在（`api/writeQueue.ts` 的 `retry`，注释里写着
 * 「横条上〔重试保存〕调它」），**可产品代码一次都没调过**——注释比实现早了一整
 * 波。横条上只有「知道了」：保存一失败，作者唯一能做的事是把那句话关掉，关掉之
 * 后顶栏还挂着「未保存」，却连一条回得去的路都没有。
 *
 * 这一节问的是这颗按钮**说不说实话**。链上能重发的只有还压在合并器里的那些：
 * `keep` 失败把项放回合并器，回滚把它删掉。所以一颗永远挂着的按钮，在绝大多数
 * 失败上按下去都是静默地什么都不发生——和上面那条「知道了之后顶栏不再承诺带谁
 * 去看那句话」防的是同一种谎。
 */
describe("失败横条 · 真能重发的时候才给「重试保存」", () => {
  const retryButton = () => screen.queryByRole("button", { name: "重试保存" });

  const textOf = (chapterId: string) =>
    work.chapters.find((chapter) => chapter.id === chapterId)?.text ?? "";

  /**
   * **第一笔**往包里写的失败，之后的都收下。
   *
   * 一个永远拒绝的桩问不出「重试」这件事：那样的话「按钮点了以后横条没了」根本
   * 不会发生，而「又发出去一笔」和「什么都没发」在断言上也分不开。
   */
  function refusingOnceService() {
    const written: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (!isPackageWrite(input, init)) {
          return json(500, {
            error: "not_this_test",
            detail: "侧边栏那几笔不归这里问",
          });
        }
        written.push(String(input instanceof Request ? input.url : input));
        return written.length === 1
          ? json(503, { error: "backend_unreachable", detail: "" })
          : json(200, { revision: 20 + written.length });
      }),
    );
    return written;
  }

  it("回滚掉的那一种不给按钮：合并器已经空了，按下去什么都不会发生", async () => {
    refusingService();
    const session = mount();

    // 设定卡是回滚（`session.tsx` 里配 `failureMode: "keep"` 的只有正文那一个
    // job）：失败的那一刻合并器就被清空了，手上没有任何可以重发的东西。
    act(() => {
      session().insertConcept();
    });

    await screen.findByRole("alert");
    // 横条确实挂上来了——这一条问的是「按钮不该在」，不是「横条没出来」。
    expect(screen.getByRole("button", { name: "知道了" })).toBeTruthy();
    expect(retryButton()).toBeNull();
  });

  it("正文没存住就给按钮：那一项还在合并器里等着重发", async () => {
    refusingService();
    const session = mount();

    // 正文是**唯一**配 `failureMode: "keep"` 的一片（`session.tsx` 的
    // `writeManuscript`，用户 2026-08-26 批准）：失败之后这一项回到合并器，
    // `retry()` 发的就是它。
    act(() => {
      session().setDraftText("c3", `${textOf("c3")}\n\n磁盘满的时候写下的一句。`);
    });

    await screen.findByRole("alert");
    await waitFor(() => expect(retryButton()).not.toBeNull());
  });

  it("按下去真的又发出一笔写入，落了库就把横条收掉、顶栏也回去", async () => {
    const written = refusingOnceService();
    const session = mount();
    const longer = `${textOf("c3")}\n\n第一次没发出去的那一句。`;

    act(() => {
      session().setDraftText("c3", longer);
    });

    await screen.findByRole("alert");
    await waitFor(() => expect(dot()).toContain("未保存"));
    const retry = retryButton();
    expect(retry).not.toBeNull();
    // 第一笔正文失败，范围那一步按规格 5B 压根没走。
    expect(written.filter((url) => url.endsWith("/c3/text"))).toHaveLength(1);

    fireEvent.click(retry as HTMLElement);

    // 一、**真的又发出去一笔正文写入**。少了这一条，把 onClick 换成空函数、
    // 只靠别处把横条收掉，这条测试照样绿——那正是这颗按钮会退化成装饰的路。
    await waitFor(() =>
      expect(written.filter((url) => url.endsWith("/c3/text"))).toHaveLength(2),
    );
    // 二、这一次落了库，所以那句话不该再挂在屏幕上。
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    // 三、顶栏跟着回去——横条和那颗点说的是同一件事有没有解决。
    await waitFor(() => expect(dot()).toContain("已保存"));
  });
});
