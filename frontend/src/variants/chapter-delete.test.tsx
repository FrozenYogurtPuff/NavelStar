import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChapterDeleteImpact } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread } from "../test-setup";
import { VariantA } from "./VariantA";

/**
 * 删一章 —— 创作页左栏那棵结构树上的入口，和它背后那四步。
 *
 * 作者的原话：「点删除时先告诉作者：这一章被多少条计划安排对应着、有多少个节拍、
 * 多少条协作脉络挂在上面。确认后一起清掉。和现在「删时间点」的做法一致。」
 *
 * **入口 2026-09-09 从大纲挪到了创作页。** 原先只在大纲那一格上放，理由是那里离
 * 「读完一章的全貌」最近、误触代价小。作者实测之后裁的是另一边：「大纲界面的章纲
 * 旁边去掉删除按钮。删除按钮转移到创作页左侧栏章名 ↗ 的下方。」——挪过去之后误触
 * 那条反对意见由**对角**回答（↗ 在右上、× 在右下，见 `VariantAWrite` 的
 * `OutlineJump`）。下面这一族一条没删，只是把手指落点换了地方：四步的账、确认框里
 * 那四个数、对账那两个方向，问的还是同一件事。
 *
 * 四步的**顺序**是这一族测试真正盯着的东西：
 *
 * 1. 先 `flush` —— 这一章上可能还压着一笔没发出去的章纲，先删后写那一笔回来是 404。
 * 2. 再 `await` 一次预检 —— 四个数里 `threads` 前端算不出来（脉络不在 `work` 里），
 *    所以这一条和删时刻那一条相反，必须真的往返一次。
 * 3. 拿到数才问作者 —— 取消之后一个字节都不许写。
 * 4. 点头才动手 —— 乐观清掉、发 `DELETE`、把回来的那两组账对一次。
 *
 * **这个文件必须自己桩 `fetch`。** `test-setup.ts` 的缺省桩对 GET 一律抛（除了登场
 * 区间那一条），删章的分支它也没有：不桩，第 2 步当场读失败，每一条都会走进「这次
 * 没能算出来」那一支——那种绿什么都没守住。下面这个桩记状态：`cleared` 按种子真数
 * 一遍，所以「对账对不上」是可以被造出来的，不是永远对得上
 * （`.trellis/spec/guides/can-this-check-fail.md`）。
 */

type Call = { url: string; method: string };

/** 删一章清掉的那两组：对应正文被删掉，节拍靠 `ON DELETE CASCADE` 跟着走。 */
type ChapterCleared = { textRefs: string[]; beats: string[] };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/**
 * 这一章身上真正挂着的那两组，**按种子数**。
 *
 * 和 `session.tsx` 乐观清掉的那一遍数的必须是同一件事：一处对应正文只要**两端任意
 * 一端**落在这一章上就算（样例书里 `ref-n8-3` 从第三章跨到第四章，删第三章它就得
 * 跟着走）。这里少数一组，删除当场判 cascade_mismatch——那正是下面两条对账测试用
 * 来造红的手，所以它平时必须是对的。
 */
function trueCleared(chapterId: string): ChapterCleared {
  return {
    textRefs: work.nodes.flatMap((node) =>
      node.textRefs
        .filter(
          (ref) =>
            ref.from.chapterId === chapterId || ref.to.chapterId === chapterId,
        )
        .map((ref) => ref.id),
    ),
    beats: (work.chapters.find((chapter) => chapter.id === chapterId)?.beats ??
      []).map((beat) => beat.id),
  };
}

/** 预检那四个数的缺省值。要别的数的测试自己给——数是这一族的题眼。 */
const IMPACT: ChapterDeleteImpact = {
  textRefs: 3,
  planNodes: 3,
  beats: 3,
  threads: 2,
};

/**
 * 一个会删章的假服务。回来的是**这一次真的发生了什么**，不是一律点头：
 *
 * - `impact` 换掉预检那四个数；`impactFails` 让那一次读砸掉。
 * - `cleared` / `deleted` 拿到按种子算出来的那一份，改完再回——对账那两条要的就是
 *   这个，两个方向各改一次。
 */
function stubServer(
  options: {
    impact?: ChapterDeleteImpact;
    impactFails?: boolean;
    cleared?: (real: ChapterCleared) => ChapterCleared;
    deleted?: (real: string[]) => string[];
  } = {},
): Call[] {
  const calls: Call[] = [];
  let revision = 0;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method });

      if (method === "GET") {
        if (/\/chapters\/[^/?]+\/delete-impact$/.test(url)) {
          if (options.impactFails === true)
            return new Response("boom", { status: 500 });
          return json(options.impact ?? IMPACT);
        }
        // 缺省桩里那条例外照搬：登场区间的预检回 0，那一支不弹框。
        if (url.includes("/existence-impact"))
          return json({ snapshotsOutsideRange: 0 });
        throw new Error(
          `chapter-delete.test: 没有预料到的读请求 ${method} ${url}。`,
        );
      }

      revision += 1;
      const chapter = /\/chapters\/([^/?]+)$/.exec(url.split("?")[0]);
      if (method === "DELETE" && chapter !== null) {
        const id = decodeURIComponent(chapter[1]);
        const real = trueCleared(id);
        return json({
          revision,
          deleted: options.deleted?.([id]) ?? [id],
          cleared: options.cleared?.(real) ?? real,
        });
      }
      return json({ revision });
    }),
  );

  return calls;
}

/** 创作页——删章的入口只有这一处（左栏结构树里每一章的 ↗ 底下那颗 ×）。 */
function openWrite() {
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  // ⑤-3c 起开页停在目录：删章那一条要看正在说的那一条里的清单（理由见 `test-setup`）。
  enterLiveThread();
}

/** 故事计划页的「大纲」那一格。删章不在这里了，改章纲还在。 */
function openVolumes() {
  render(
    <SessionProvider work={work} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
  goToPane("大纲");
}

/** 顶栏那一排。限定在顶栏里：页面内同名的按钮不止一颗。 */
function goToPane(label: string) {
  fireEvent.click(
    within(screen.getAllByRole("banner")[0]).getByRole("button", {
      name: label,
    }),
  );
}

/** 创作页左栏那棵结构树。章名、↗、× 都在它里面。 */
const structureTree = () => screen.getAllByRole("complementary")[0];

/** 创作页，光标停在指定的那一章。同 `VariantAWrite.test.tsx` 的 `goToChapter`。 */
function openWriteAt(shortTitle: string) {
  openWrite();
  const row = within(structureTree()).getByText(shortTitle).closest("button");
  if (row === null) throw new Error(`章名「${shortTitle}」不在一颗按钮里`);
  fireEvent.click(row);
}

const deleteButton = (title: string) =>
  screen.getByRole("button", { name: `删除「${title}」` });

const outlineBox = (title: string) =>
  screen.getByRole("textbox", {
    name: `章纲 · ${title}`,
  }) as HTMLTextAreaElement;

const asked = () => vi.mocked(window.confirm);

/** 作者按下删除，确认框弹出来之前这一步还没走完——它中间隔着一次真的往返。 */
async function clickDelete(title: string) {
  fireEvent.click(deleteButton(title));
  await waitFor(() => expect(asked()).toHaveBeenCalled());
}

/** 确认框里那一整段话。 */
const promptSaid = () => String(asked().mock.calls[0][0]);

/** 顶栏那颗点念出来的那个词。同 `TimelineWorkbench.test.tsx`。 */
const dot = () => screen.getByTestId("save-status").textContent ?? "";

/**
 * 等这一笔走完一个来回再断言。回滚是 `.then()` 里跑的，同步断言「那一章不在屏幕上
 * 了」会在回滚把它放回来之前就看过一眼——桩回什么它都绿。
 */
const settled = () => waitFor(() => expect(dot()).not.toContain("保存中"));

/** 横条上那句话，没有横条就是 `null`。 */
const writeErrorText = () => screen.queryByRole("alert")?.textContent ?? null;

const deletionsSent = (calls: Call[]) =>
  calls.filter((call) => call.method === "DELETE").map((call) => call.url);

afterEach(() => {
  // 断言中途炸掉时 `confirm` 也要还回去，否则后面每一条都在一个被改过的 window 上跑。
  vi.restoreAllMocks();
});

describe("创作 · 删一章", () => {
  /**
   * 「那一章不在了」问的是**结构树里那一行**，不是别处那个同名的抽屉。挪到创作页
   * 之后，原先那句「章纲 · 第三章 青绫纸 这个输入框没有了」是一句永远成立的话——
   * 那个输入框本来就在大纲那一格上，创作页从头到尾没有过它。换成树里的章名和它那
   * 颗 ×：删之前两样都在，删之后两样都得没。
   */
  it("点头之后那一章从结构树里消失，没有失败横条", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();
    expect(within(structureTree()).getByText("青绫纸")).toBeInTheDocument();

    await clickDelete("第3章 青绫纸");
    await settled();

    expect(writeErrorText()).toBeNull();
    expect(within(structureTree()).queryByText("青绫纸")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "删除「第3章 青绫纸」" }),
    ).toBeNull();
    expect(deletionsSent(calls)).toEqual(["/api/chapters/c3?tombstone=1"]);
  });

  /**
   * 取消就什么都不做——而「什么都不做」是一个**缺席**，缺席本身不是证据。「那一章
   * 还在屏幕上」在「答了否」和「答了否却照删、只是回滚又把它放了回来」这两种情况下
   * 长得一模一样，所以这里问的是**有没有请求发出去**：那是这两件事唯一分得开的地方。
   * 同 `TimelineWorkbench.test.tsx` 里删时刻那一条。
   */
  it("按了取消，一个 DELETE 都没发出去", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openWrite();

    await clickDelete("第3章 青绫纸");
    await settled();

    expect(deletionsSent(calls)).toEqual([]);
    expect(writeErrorText()).toBeNull();
    expect(deleteButton("第3章 青绫纸")).toBeInTheDocument();
  });

  /**
   * 四个数照预检报的印，一个不少。
   *
   * **协作脉络那一个是这条测试的重点。** 另外三个数前端自己就能数出来，唯独它不能
   * ——脉络不在 `work` 里。把它写成 0、或者干脆不印那一行，屏幕上看不出任何异样，
   * 而作者恰恰是靠它决定要不要按下去的。
   */
  it("四个数照预检报的印，协作脉络那一行也在", async () => {
    stubServer({
      impact: { textRefs: 3, planNodes: 2, beats: 3, threads: 2 },
    });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openWrite();

    await clickDelete("第3章 青绫纸");

    const said = promptSaid();
    expect(said).toContain("删除「第3章 青绫纸」？");
    expect(said).toContain("3 处对应正文会消失");
    expect(said).toContain("2 条计划安排会少掉它们的对应处");
    expect(said).toContain("3 个节拍会跟着删掉");
    expect(said).toContain("2 条协作脉络会失去它钉着的这一章");
  });

  /**
   * **数是 0 的那一行照样印。**「0 处对应正文会消失」是一句有用的话：它回答的正是
   * 作者按下去之前心里的那个问题，答案是「这一项不用担心」。少印一行，作者得自己数
   * 缺了哪一项才知道那一项是 0——而他多半不会去数。
   *
   * （这一句是调度端拍的，不是 PRD 写的。）
   */
  it("数是 0 的那几行照样印，四行一行不少", async () => {
    stubServer({
      impact: { textRefs: 0, planNodes: 0, beats: 0, threads: 0 },
    });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openWrite();

    await clickDelete("第5章 火班");

    const said = promptSaid();
    expect(said).toContain("0 处对应正文会消失");
    expect(said).toContain("0 条计划安排会少掉它们的对应处");
    expect(said).toContain("0 个节拍会跟着删掉");
    expect(said).toContain("0 条协作脉络会失去它钉着的这一章");
  });

  /**
   * **最后那一句不许删。** 协作脉络本身不跟着删：`CollabHistory` 里那条脉络照样列
   * 出来，写明「已删除的章」，记录还在、能读不能接着说。不说这一句，作者会以为自己
   * 刚刚顺手删掉了一段谈过的话——而那是一件他做不了撤销的事。
   */
  it("末尾写明协作脉络本身不删，还能读", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openWrite();

    await clickDelete("第3章 青绫纸");

    expect(promptSaid()).toContain(
      "这一章的正文会一起删掉。协作脉络本身不删，还能读。",
    );
  });

  /**
   * 预检读不回来是**「不知道」，不是「没事」**：不许当成 0 放行，也不许拦住不让删。
   * 摆确认，在框里明说这次没算出来，作者自己决定（同 `ExistenceHost` 那道门）。
   */
  it("预检读砸了照样能删，框里明说这次没算出来", async () => {
    const calls = stubServer({ impactFails: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();

    await clickDelete("第3章 青绫纸");
    const said = promptSaid();
    expect(said).toContain("这次没能算出来会带走多少东西。");
    expect(said).not.toContain("0 处对应正文会消失");

    await settled();
    expect(deletionsSent(calls)).toEqual(["/api/chapters/c3?tombstone=1"]);
  });

  /**
   * 正在读的正好是被删的那一章时，`chapterId` 不许留在一个已经不存在的 id 上。
   *
   * **留在原地不会炸，所以更该测。** `chapterOf` 查不到会退回第一章，屏幕上于是安静
   * 地跳到「入司」——作者删的是第三章，光标却落在第一章，没有任何一句话解释
   * 这是为什么。落点是接在它后面的那一章：作者删完一章，眼睛本来就在往下走。
   *
   * 按钮挪到创作页之后这一条**不再需要绕两趟顶栏**：手按下去的地方和光标落下去的
   * 地方现在是同一页，作者是**当场**看着它跳的。原先那两次 `goToPane` 借着换页顺手
   * 重挂了一遍选区那一格——去掉之后，这条测的才真是「删完光标自己挪了」。
   */
  it("删的正是正在读的那一章，光标挪到接在后面的那一章", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWriteAt("青绫纸");
    // 「当前选区」在「下一轮」卡里，默认收着（B8-4，D64）。
    fireEvent.click(screen.getByRole("button", { name: /^上下文/ }));
    const selection = () => screen.getByRole("region", { name: "当前选区" });
    expect(within(selection()).getByText("第3章 青绫纸")).toBeInTheDocument();

    await clickDelete("第3章 青绫纸");
    await settled();

    // 「**第3章** 南市」不是笔误：号归系统管、按位置现算，删掉原来的第三章之后
    // 南市 就是第三章了。写成「第4章 南市」这一条会红——而那正是号不再搭标题便车
    // 之后想要的。
    expect(within(selection()).getByText("第3章 南市")).toBeInTheDocument();
    expect(within(selection()).queryByText("第3章 青绫纸")).toBeNull();
  });

  /**
   * 对账**两个方向都要看**。
   *
   * 服务端少删了一组里的一条：包里那一行其实还在，而屏幕上已经没有了——这一端接着
   * 往下写，写的就是一份和磁盘对不上的东西。**不许改成「以服务端为准」**：那等于把
   * 一次对不上的账当成对上了，只是把撒谎的地方从屏幕换到了磁盘。
   */
  it("服务端少删了一个节拍，这一笔判失败并还原", async () => {
    stubServer({
      cleared: (real) => ({ ...real, beats: real.beats.slice(1) }),
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();

    await clickDelete("第3章 青绫纸");
    await settled();

    const said = writeErrorText();
    expect(said).toContain("卷章「第3章 青绫纸」没能从包里删掉");
    // 说清是哪一组、两边各是什么——只说「对不上」分不出是谁算错了。
    expect(said).toContain("节拍：服务端删掉的是");
    expect(deleteButton("第3章 青绫纸")).toBeInTheDocument();
  });

  /** 反过来那一半：服务端删掉了一个这一端没算进去的节拍，同样是两边对不上。 */
  it("服务端多删了一个节拍，这一笔同样判失败", async () => {
    stubServer({
      cleared: (real) => ({ ...real, beats: [...real.beats, "b-没算到的"] }),
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();

    await clickDelete("第3章 青绫纸");
    await settled();

    const said = writeErrorText();
    expect(said).toContain("卷章「第3章 青绫纸」没能从包里删掉");
    expect(said).toContain("b-没算到的");
    expect(deleteButton("第3章 青绫纸")).toBeInTheDocument();
  });

  /** 那一章自己也在账上：服务端说删掉的是别的章，这一笔不许算成功。 */
  it("服务端说删掉的是另一章，这一笔判失败", async () => {
    stubServer({ deleted: () => ["c5"] });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openWrite();

    await clickDelete("第3章 青绫纸");
    await settled();

    expect(writeErrorText()).toContain("删掉的章：服务端是");
    expect(deleteButton("第3章 青绫纸")).toBeInTheDocument();
  });

  /**
   * 章纲走的是 300 毫秒的防抖：作者敲完最后一个字随手点删除，那一笔还压在合并器里。
   * 不先 `flush` 就是「先删后写」——那一笔发出去的时候章已经不在包里了，回来是 404，
   * 而**顺序不对和内容不对在横条上长得一模一样**。
   *
   * 问的是**两个请求的先后**，不是「有没有发过 PUT」：少了 `flush`，防抖照样会在
   * 300 毫秒后把它发出去，只是那时候已经晚了。
   *
   * 按钮挪走之后这一条要走两页：章纲还在大纲那一格上改，删除在创作页按。**中间那次
   * 换页不许把它冲掉**——换页只是 `setSurface`，不 flush；那个输入框也从没拿到过焦点，
   * 所以卸载时 `onBlur` 那一路的 flush 同样不会响。这一笔就这么原样压到点删除的那一
   * 刻，正是这条测试要的那个局面。
   */
  it("防抖里还压着一笔章纲，DELETE 之前先把它发出去", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openVolumes();

    fireEvent.change(outlineBox("第3章 青绫纸"), {
      target: { value: "雨停之后才发现信没拆。" },
    });
    goToPane("创作");
    await clickDelete("第3章 青绫纸");
    await settled();

    const at = (method: string, path: string) =>
      calls.findIndex((call) => call.method === method && call.url === path);
    const outline = at("PUT", "/api/chapters/c3/outline");
    const removal = at("DELETE", "/api/chapters/c3?tombstone=1");
    expect(outline).toBeGreaterThanOrEqual(0);
    expect(removal).toBeGreaterThanOrEqual(0);
    expect(outline).toBeLessThan(removal);
    expect(writeErrorText()).toBeNull();
  });
});
