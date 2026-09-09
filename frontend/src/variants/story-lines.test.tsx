import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChapterDeleteImpact } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 故事计划页左边那一栏：删一条线、按线收窄这棵树、和空线上那颗添加按钮落在哪。
 *
 * 三件都是作者 2026-09-09 实测报回来的：
 *
 * - 「故事线支持删除，在左侧栏故事线标题旁添加删除 x 按钮」
 * - 「点击故事线标题胶囊后，下方只显示该线的相关节点，其它线隐藏。标题胶囊最左侧
 *   添加无颜色点标题胶囊『全部』」
 * - 「新建了故事线，在无节点需要添加节点时，添加按钮显示在容器的线最左侧而非容器
 *   线中央」
 *
 * 删线那一族在这里只问**界面**：× 长在哪、确认框里念哪几个数。四步的顺序、对账那份
 * 清单、选中落在哪，在 `plan.test.tsx` 的「计划树 · 删一条故事线」里——那几件在屏幕
 * 上看不出来。
 *
 * **这个文件必须自己桩 `fetch`。** `test-setup.ts` 的缺省桩对 GET 一律抛，删线的预检
 * 它没有：不桩，每一条都会走进「这次没能算出来」那一支，确认框里念几个数就再也测不
 * 到了。下面这个桩按种子真数一遍，所以「服务端报回来的数」和「屏幕上念出来的数」是
 * 两件可以对不上的事（`.trellis/spec/guides/can-this-check-fail.md`）。
 */

type Call = { url: string; method: string };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });

/** 这条线底下真正挂着的那两级，按种子数。 */
function trueImpact(lineId: string): ChapterDeleteImpact {
  const own = work.nodes.filter((node) => node.lineId === lineId);
  return {
    planNodes: own.length,
    textRefs: own.flatMap((node) => node.textRefs).length,
    // 后端 `story_line_delete_impact` 把这两个写死成 0：节拍只挂在章上，协作脉络的
    // 焦点也只有章那一种形状，两者都没有一条通到故事线的外键。
    beats: 0,
    threads: 0,
  };
}

/** 这一刀带走的全部 id：线 + 整批节点 + 整批对应正文，照后端列出来的顺序。 */
function trueDeleted(lineId: string): string[] {
  const own = work.nodes.filter((node) => node.lineId === lineId);
  return [
    lineId,
    ...own.map((node) => node.id),
    ...own.flatMap((node) => node.textRefs.map((ref) => ref.id)),
  ];
}

function stubServer(
  options: {
    impact?: Partial<ChapterDeleteImpact>;
    impactFails?: boolean;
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
        const line = /\/story-lines\/([^/?]+)\/delete-impact$/.exec(url);
        if (line !== null) {
          if (options.impactFails === true)
            return new Response("boom", { status: 500 });
          return json({
            ...trueImpact(decodeURIComponent(line[1])),
            ...options.impact,
          });
        }
        // 缺省桩里那条例外照搬：登场区间的预检回 0，那一支不弹框。
        if (url.includes("/existence-impact"))
          return json({ snapshotsOutsideRange: 0 });
        throw new Error(`story-lines.test: 没有预料到的读请求 ${method} ${url}。`);
      }

      revision += 1;
      const doomed = /\/story-lines\/([^/?]+)$/.exec(url);
      if (method === "DELETE" && doomed !== null)
        return json({
          revision,
          deleted: trueDeleted(decodeURIComponent(doomed[1])),
        });
      return json({ revision });
    }),
  );

  return calls;
}

/** 故事计划页，缺省就停在「故事线」那一格（`planPane` 的初值是 `tree`）。 */
function openPlan(source: Work = work) {
  render(
    <SessionProvider work={source} initialSurface="plan">
      <VariantA />
    </SessionProvider>,
  );
}

const rail = () => screen.getByRole("complementary", { name: "故事线" });

/** 左栏最上面那一排胶囊。拿「全部」当锚点找它——那一颗永远在，且永远在最左边。 */
const capsuleRow = (): HTMLElement => {
  const all = within(rail()).getByRole("button", { name: "全部" });
  if (all.parentElement === null) throw new Error("「全部」没有落在一行里");
  return all.parentElement;
};

const capsules = () =>
  within(capsuleRow()).getAllByRole("button") as HTMLButtonElement[];

const capsule = (name: string) =>
  within(capsuleRow()).getByRole("button", { name });

/** 左栏里这条线那一段的段头（那颗 × 就长在它上面）。 */
const lineDelete = (title: string) =>
  within(rail()).getByRole("button", { name: `删除故事线「${title}」` });

const lineSections = () =>
  within(rail())
    .queryAllByRole("button", { name: /^删除故事线「/ })
    .map((button) => button.getAttribute("aria-label"));

const asked = () => vi.mocked(window.confirm);
const promptSaid = () => String(asked().mock.calls[0][0]);

/** 按下 × 到确认框弹出来中间隔着一次真的往返（预检）。 */
async function clickDelete(title: string) {
  fireEvent.click(lineDelete(title));
  await waitFor(() => expect(asked()).toHaveBeenCalled());
}

const dot = () => screen.getByTestId("save-status").textContent ?? "";
const settled = () => waitFor(() => expect(dot()).not.toContain("保存中"));
const deletionsSent = (calls: Call[]) =>
  calls.filter((call) => call.method === "DELETE").map((call) => call.url);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("故事计划 · 左栏 · 删一条线", () => {
  /**
   * × 长在**段头那一行**上，不在上面那排胶囊上。
   *
   * 作者指的是「左侧栏故事线标题旁」，而胶囊那一排现在是过滤器（见下面那一族）：
   * 把删混进去，一次滑过去点过滤就可能删掉一条线。另一半是 DOM 的老规矩——× 不许
   * 是另一颗按钮的孩子，浏览器里没有「按钮套按钮」这回事，同创作页那颗 ↗ 与 ×。
   */
  it("× 在段头上，胶囊那一排一颗都没有，而且不套在别的按钮里", () => {
    stubServer();
    openPlan();

    expect(lineSections()).toEqual([
      "删除故事线「主线」",
      "删除故事线「北衙旧案」",
    ]);
    expect(
      within(capsuleRow()).queryByRole("button", { name: /^删除故事线/ }),
    ).toBeNull();

    const button = lineDelete("主线");
    // `closest("button")` 从自己开始往上找：找回它自己就是「上头没有别的按钮」。
    expect(button.closest("button")).toBe(button);
    expect(button.parentElement?.textContent).toContain("主线");
  });

  it("点头之后这条线和它底下的节点一起从左栏消失", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();
    expect(within(rail()).getByText("北衙抄档旧事")).toBeInTheDocument();

    await clickDelete("北衙旧案");
    await settled();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(lineSections()).toEqual(["删除故事线「主线」"]);
    expect(within(rail()).queryByText("北衙抄档旧事")).toBeNull();
    expect(within(rail()).queryByText("核心诡计 · 青绫辨伪")).toBeNull();
    expect(deletionsSent(calls)).toEqual(["/api/story-lines/l2"]);
  });

  /**
   * 取消是一个**缺席**，缺席本身不是证据：「线还在屏幕上」在「答了否」和「照删了、
   * 回滚又把它放回来」这两种情况下长得一样。所以问的是有没有 `DELETE` 出去过。
   */
  it("按了取消，一个 DELETE 都没发出去", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openPlan();

    await clickDelete("北衙旧案");
    await settled();

    expect(deletionsSent(calls)).toEqual([]);
    expect(lineSections()).toHaveLength(2);
  });

  /**
   * **确认框里只念两个数。**
   *
   * 回包复用的是 `ChapterDeleteImpact` 那四个键，但删线这一侧 `beats` 与 `threads`
   * **结构上恒为 0**（后端那两条外键根本没有通到故事线的路）。把它们印出来，作者读
   * 到的是「这两项查过了、是 0」——那是一个永远不会变的数在冒充一次检查。
   *
   * 这里让桩**谎报**这两个数：屏幕上照抄回包的话，「4 个节拍」「7 条协作脉络」当场
   * 会出现在框里。谎报是唯一能把这条测成非空的办法——都填 0 的话，「不印」和「印了
   * 个 0」在这条断言下分不开。
   */
  it("只念计划节点与对应正文，节拍与协作脉络一个字都不提", async () => {
    stubServer({ impact: { beats: 4, threads: 7 } });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openPlan();

    await clickDelete("北衙旧案");

    expect(promptSaid()).toContain("删除「北衙旧案」？");
    expect(promptSaid()).toContain("2 个计划节点会跟着删掉");
    expect(promptSaid()).toContain("6 处对应正文会消失");
    expect(promptSaid()).not.toContain("节拍");
    expect(promptSaid()).not.toContain("脉络");
    expect(promptSaid()).not.toContain("4");
    expect(promptSaid()).not.toContain("7");
  });

  /**
   * 两个真数里是 0 的那一行也不印。这两个是一条链上的两级——节点没了，挂在节点身上
   * 的对应才跟着没——所以「0 处对应正文」在有节点要删的时候是句废话，在没节点的时候
   * 是把同一句话说两遍。删章那四个数是四种互不相干的后果，那边 0 要印，这边不印。
   */
  it("对应正文是 0，那一行不印", async () => {
    stubServer({ impact: { textRefs: 0 } });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openPlan();

    await clickDelete("北衙旧案");

    expect(promptSaid()).toContain("2 个计划节点会跟着删掉");
    expect(promptSaid()).not.toContain("对应正文会消失");
    expect(promptSaid()).not.toContain("0 处");
  });

  /** 两个都是 0（空线）就明说这一句，不许留一个「会受影响：」底下空着。 */
  it("空线上删，明说这条线上还没有节点", async () => {
    stubServer({ impact: { planNodes: 0, textRefs: 0 } });
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openPlan();

    await clickDelete("北衙旧案");

    expect(promptSaid()).toContain("这条线上还没有节点。");
    expect(promptSaid()).not.toContain("0 个");
    expect(promptSaid()).not.toContain("0 处");
  });

  /**
   * 预检读不回来：**不许当成 0 放行，也不许拦住不让删**。照样摆确认，在框里明说这次
   * 没算出来，让作者自己决定——同删章、同 `ExistenceHost` 那道门。
   */
  it("预检读失败照样弹框，框里明说这次没算出来，点头照删", async () => {
    const calls = stubServer({ impactFails: true });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();

    await clickDelete("北衙旧案");
    await settled();

    expect(promptSaid()).toContain("这次没能算出来会带走多少东西。");
    expect(promptSaid()).not.toContain("计划节点会跟着删掉");
    expect(deletionsSent(calls)).toEqual(["/api/story-lines/l2"]);
  });
});

describe("故事计划 · 左栏 · 线胶囊按线收窄", () => {
  /**
   * 「全部」在**最左边**，而且**不带颜色点**（作者的原话）。点是「这是哪一条线」的
   * 记号，给它一个点，它就成了名单上的第 N+1 条线。
   *
   * 「有没有点」在 jsdom 里看得见：点是段头与胶囊里那个 `background-color` 写在
   * `style` 上的小方块，颜色来自 `line.color`。
   */
  it("「全部」排在最左边，且没有颜色点", () => {
    stubServer();
    openPlan();

    expect(capsules().map((button) => button.textContent)).toEqual([
      "全部",
      "主线",
      "北衙旧案",
    ]);
    const dots = (button: HTMLElement) =>
      [...button.querySelectorAll("span")].filter(
        (span) => span.style.backgroundColor !== "",
      );
    expect(dots(capsule("全部"))).toHaveLength(0);
    expect(dots(capsule("主线"))).toHaveLength(1);
  });

  it("点一条线的胶囊，下面只剩这条线的段头与节点", () => {
    stubServer();
    openPlan();
    expect(lineSections()).toHaveLength(2);

    fireEvent.click(capsule("北衙旧案"));

    expect(lineSections()).toEqual(["删除故事线「北衙旧案」"]);
    expect(within(rail()).getByText("北衙抄档旧事")).toBeInTheDocument();
    // 另一条线的节点连着段头一起收起来——胶囊本身留着，不然就切不回去了。
    expect(within(rail()).queryByText("沈砚入巡夜司")).toBeNull();
    expect(capsule("主线")).toBeInTheDocument();
  });

  it("再点「全部」，两条线连节点一起回来", () => {
    stubServer();
    openPlan();
    fireEvent.click(capsule("北衙旧案"));

    fireEvent.click(capsule("全部"));

    expect(lineSections()).toHaveLength(2);
    expect(within(rail()).getByText("沈砚入巡夜司")).toBeInTheDocument();
    expect(within(rail()).getByText("北衙抄档旧事")).toBeInTheDocument();
  });

  /**
   * 「全部」和「只看这一条」在屏幕上必须分得开。深色那一件是**过滤选中**，一排里
   * 只该有一件——两个状态都不深、或者都深，作者就读不出现在收到多窄了。
   *
   * 这里量的是 `aria-pressed` 与**样式确实不同**两样：只看 `aria-pressed`，把三种
   * 样式写成同一件也照样绿；只看样式，屏幕读者那一侧就没人管了。
   */
  it("按下的永远只有一颗，而且它那件衣服和别人不一样", () => {
    stubServer();
    openPlan();

    const pressed = () =>
      capsules().filter((button) => button.getAttribute("aria-pressed") === "true");
    expect(pressed().map((button) => button.textContent)).toEqual(["全部"]);

    fireEvent.click(capsule("北衙旧案"));

    expect(pressed().map((button) => button.textContent)).toEqual(["北衙旧案"]);
    const others = capsules().filter(
      (button) => button.getAttribute("aria-pressed") !== "true",
    );
    expect(others).not.toHaveLength(0);
    others.forEach((button) =>
      expect(button.className).not.toBe(capsule("北衙旧案").className),
    );
  });

  /**
   * **过滤不是切线。** 会话那一份 `lineId` 回答的是「作者正在排哪条线」——中间那一
   * 栏、面包屑、插入位发不发请求全挂在它身上；左栏这一份只回答「这棵树现在收到多
   * 窄」。把过滤搭在 `lineId` 上，「我只想看这一条」就顺手改掉了「我正在排哪一条」，
   * 而点「全部」还会把作者踢回另一条线上。
   */
  it("点「全部」只松开过滤，中间那一栏还停在刚才那条线上", () => {
    stubServer();
    openPlan();
    fireEvent.click(capsule("北衙旧案"));
    expect(screen.getByText("北衙旧案 · 根层")).toBeInTheDocument();

    fireEvent.click(capsule("全部"));

    expect(screen.getByText("北衙旧案 · 根层")).toBeInTheDocument();
    expect(lineSections()).toHaveLength(2);
  });

  /**
   * 新建一条线的时候过滤要自己松开：`createStoryLine` 当场把 `lineId` 指到新线上，
   * 过滤还卡在旧线上的话，作者刚建的线不在屏幕上——而他按的正是「新建故事线」。
   */
  it("滤着一条线的时候新建，新建的那条立刻看得见", async () => {
    stubServer();
    openPlan();
    fireEvent.click(capsule("北衙旧案"));
    expect(lineSections()).toHaveLength(1);

    const field = within(rail()).getByRole("textbox", { name: "新建故事线" });
    fireEvent.change(field, { target: { value: "京兆府那条" } });
    fireEvent.keyDown(field, { key: "Enter" });

    await waitFor(() => expect(lineSections()).toHaveLength(3));
    expect(lineSections()).toContain("删除故事线「京兆府那条」");
    expect(within(rail()).getByText("沈砚入巡夜司")).toBeInTheDocument();
  });

  /** 删掉的正是被滤住的那一条时同理：过滤跟着松开，屏幕上不会只剩一片空白。 */
  it("删掉正被滤住的那条线，剩下的那条自己回来", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();
    fireEvent.click(capsule("北衙旧案"));
    expect(lineSections()).toEqual(["删除故事线「北衙旧案」"]);

    await clickDelete("北衙旧案");
    await settled();

    expect(lineSections()).toEqual(["删除故事线「主线」"]);
    expect(within(rail()).getByText("沈砚入巡夜司")).toBeInTheDocument();
  });
});

/**
 * 空线上那颗添加按钮落在哪（作者：「添加按钮显示在容器的线最左侧而非容器线中央」）。
 *
 * **量的是结构，不是像素。** jsdom 没有排版，`getBoundingClientRect` 全是 0，拿它比
 * 中线只会得到一条永远绿的测试。病根本来也不在按钮身上，在这一行的宽度分配上：空线
 * 时这一行原本恰好两个孩子——一个 `w-10 flex-none` 的插入位和一个 `flex-1` 的虚线
 * 框，`flex-1` 把剩下的宽度全吃掉，外面那个 `justify-center` 就没有余量可分，按钮于
 * 是被顶到最左边。所以这里问的正是那两条：**这一行只有一个占宽的孩子**，而且**按钮
 * 长在它里面**。
 */
describe("故事计划 · 空线上的添加按钮", () => {
  /** 一条刚建出来、底下一个节点都没有的线。 */
  const freshLine: Work = { ...work, lines: [work.lines[0]], nodes: [] };

  const insertButton = () =>
    screen.getByRole("button", { name: "在第 1 个位置插入节点" });

  /**
   * 按钮所在的那一行。**拿容器线自己当锚点**：那道横贯整行的虚线是一个空的
   * `aria-hidden` `<span>`，画在行上，改版前后都在——不靠一个专为这条测试贴上去的
   * `data-testid` 认路（那种钩子最后连贴都没贴），这一条才是在量结构，不是在量我自
   * 己刚贴的标签。
   */
  function rowOf(node: HTMLElement): HTMLElement {
    const isRule = (child: Element) =>
      child.tagName === "SPAN" &&
      child.getAttribute("aria-hidden") === "true" &&
      child.textContent === "";
    for (
      let walk = node.parentElement;
      walk !== null;
      walk = walk.parentElement
    ) {
      if ([...walk.children].some(isRule)) return walk;
    }
    throw new Error("没找到画着容器线的那一行");
  }

  /** 这一行里真正占宽度的孩子。容器线是绝对定位的装饰，不算。 */
  const boxesIn = (row: HTMLElement) =>
    [...row.children].filter(
      (child) => child.getAttribute("aria-hidden") !== "true",
    );

  it("按钮长在铺满整行的那一块里，不是行里第一个占宽的孩子", () => {
    stubServer();
    openPlan(freshLine);

    const button = insertButton();
    const row = rowOf(button);
    const boxes = boxesIn(row);

    // 病根这一条：一行两个孩子，其中一个 `flex-1`，`justify-center` 就没了余量。
    expect(boxes).toHaveLength(1);
    expect(boxes[0].contains(button)).toBe(true);
    expect(boxes[0]).not.toBe(button.parentElement);
    // 铺满整行的是那块虚线框，按钮在框的正中——框的正中就是「容器线中央」。
    expect(boxes[0].className).toContain("flex-1");
    expect(boxes[0].className).toContain("justify-center");
  });

  /** 提示语让开中心那一格，钉在按钮下方：两样不许再抢同一个位置。 */
  it("「从这里开始添加节点」和按钮在同一块里，且不裹着按钮", () => {
    stubServer();
    openPlan(freshLine);

    const hint = screen.getByText("从这里开始添加节点");
    const button = insertButton();
    expect(rowOf(button).contains(hint)).toBe(true);
    expect(hint.contains(button)).toBe(false);
  });
});
