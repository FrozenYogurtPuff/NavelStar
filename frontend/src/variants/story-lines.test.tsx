import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StoryLineDeleteImpact } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider, useSession, type Session } from "../session";
import type { Work } from "../types";
import { VariantA } from "./VariantA";

/**
 * 故事计划页左边那一栏：删一条线、按线收窄这棵树、和空线上那颗添加按钮落在哪。
 *
 * **2026-10-06 起「故事线」那一格是竖向大纲**（`outline/OutlineWorkbench.tsx`）：左栏只剩线的胶囊和建线框，每条线的段头（连同删线的
 * ×）和底下的节点挪进了中间那棵大纲；节点标题是可以直接改的框，所以认节点认的是框里的值（`displayed`），不是一段字。判据照旧。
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
function trueImpact(lineId: string): StoryLineDeleteImpact {
  const own = work.nodes.filter((node) => node.lineId === lineId);
  return {
    planNodes: own.length,
    textRefs: own.flatMap((node) => node.textRefs).length,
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
    impact?: Partial<StoryLineDeleteImpact>;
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
      const doomed = /\/story-lines\/([^/?]+)$/.exec(url.split("?")[0]);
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

/** 同上，另把会话交出来（问「会话里正在排哪条线」用）。 */
function openPlanCapturing(source: Work = work): () => Session {
  const seen: { current: Session | null } = { current: null };
  function Capture() {
    seen.current = useSession();
    return null;
  }
  render(
    <SessionProvider work={source} initialSurface="plan">
      <Capture />
      <VariantA />
    </SessionProvider>,
  );
  return () => seen.current!;
}

const rail = () => screen.getByRole("complementary", { name: "故事线" });

/** 中间那棵大纲：每条线一段（段头 + 节点）。 */
const outline = () => screen.getByRole("tree", { name: "故事线大纲" });

/** 左栏那一列胶囊。拿「全部」当锚点找它——那一颗永远在，且永远在最上面。 */
const capsuleRow = (): HTMLElement => {
  const all = within(rail()).getByRole("button", { name: /^全部\d*$/ });
  if (all.parentElement === null) throw new Error("「全部」没有落在一列里");
  return all.parentElement;
};

/**
 * 那一列里选线的那几行（带 `aria-pressed` 的那几颗）。~~那一列里的全部按钮~~：BATCHDELETE 第 1 步起每条线那一行旁边挂着 × 和锁（锁也带 `aria-pressed`，
 * 另有 `data-lock`），它们不是「选哪条线」的那一行。
 */
const capsules = () =>
  (within(capsuleRow()).getAllByRole("button") as HTMLButtonElement[]).filter(
    (button) => button.hasAttribute("aria-pressed") && !button.hasAttribute("data-lock"),
  );

/**
 * 那一行的名字后面跟着这条线有几个节点（~~「主线6」~~ → 「主线6 个节点」：作者 11-14 批的左侧导航，列表行右边写「N 个节点」；「全部」那一行还是
 * 只有数），按名字开头认。
 */
const capsule = (name: string) =>
  within(capsuleRow()).getByRole("button", { name: new RegExp(`^${name}\\d*( 个节点)?$`) });

/** 那一行印的线名（去掉后面那个数、「个节点」）。 */
const capsuleName = (button: HTMLElement) => (button.textContent ?? "").replace(/\d+( 个节点)?$/, "");

/** 大纲里这条线那一段的段头（那颗 × 就长在它上面）。 */
const lineDelete = (title: string) =>
  within(outline()).getByRole("button", { name: `删除故事线「${title}」` });

const lineSections = () =>
  within(outline())
    .queryAllByRole("button", { name: /^删除故事线「/ })
    .map((button) => button.getAttribute("aria-label"));

/** 大纲里有没有这个节点（标题在框里，认框里的值）。 */
const displayed = (title: string) => within(outline()).queryByDisplayValue(title);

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
   * × 长在**段头那一行**上；左栏每条线那一行也有一颗（BATCHDELETE 第 1 步，作者「故事线侧栏每条线悬停出「删除」「锁」两颗……侧栏只摆按钮、调正页同一个
   * 处理」）。~~胶囊那一列一颗都没有~~（「一次滑过去点过滤就可能删掉一条线」）：那是 fe 当时的判断，作者这次要侧栏里有；× 平时看不见、点不到，指到那一行
   * 才出来，点了照旧先问。左栏那一颗叫「删除「X」」（段头那一颗叫「删除故事线「X」」，两颗名字分得开）。
   *
   * 另一半是 DOM 的老规矩——× 不许是另一颗按钮的孩子，浏览器里没有「按钮套按钮」这回事，同创作页那颗 ↗ 与 ×。
   */
  it("× 在段头上；左栏每条线那一行也有一颗，两处都不套在别的按钮里", () => {
    stubServer();
    openPlan();

    expect(lineSections()).toEqual([
      "删除故事线「主线」",
      "删除故事线「北衙旧案」",
    ]);
    expect(
      within(capsuleRow())
        .getAllByRole("button", { name: /^删除「/ })
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["删除「主线」", "删除「北衙旧案」"]);
    const inRail = within(capsuleRow()).getByRole("button", { name: "删除「主线」" });
    expect(inRail.parentElement?.closest("button")).toBeNull();

    const button = lineDelete("主线");
    // `closest("button")` 从自己开始往上找：找回它自己就是「上头没有别的按钮」。
    expect(button.closest("button")).toBe(button);
    // 长在这条线的段头上（大纲那一段的 header；× 和「＋ 在末尾添节点」在段头右边那一小块里）。
    expect(button.closest("header")?.textContent).toContain("主线");
  });

  it("点头之后这条线和它底下的节点一起从左栏消失", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();
    expect(displayed("北衙抄档旧事")).not.toBeNull();

    await clickDelete("北衙旧案");
    await settled();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(lineSections()).toEqual(["删除故事线「主线」"]);
    expect(displayed("北衙抄档旧事")).toBeNull();
    expect(displayed("核心诡计 · 青绫辨伪")).toBeNull();
    expect(deletionsSent(calls)).toEqual(["/api/story-lines/l2?tombstone=1"]);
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

  /** 删线回包只含两级真实级联，确认框逐字念出这两个真数。 */
  it("只念计划节点与对应正文这两个真数", async () => {
    stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(false);
    openPlan();

    await clickDelete("北衙旧案");

    expect(promptSaid()).toContain("删除「北衙旧案」？");
    expect(promptSaid()).toContain("2 个计划节点会跟着删掉");
    expect(promptSaid()).toContain("6 处对应正文会消失");
    expect(promptSaid()).not.toContain("节拍");
    expect(promptSaid()).not.toContain("脉络");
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
    expect(deletionsSent(calls)).toEqual(["/api/story-lines/l2?tombstone=1"]);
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

    expect(capsules().map(capsuleName)).toEqual([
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
    expect(displayed("北衙抄档旧事")).not.toBeNull();
    // 另一条线的节点连着段头一起收起来——胶囊本身留着，不然就切不回去了。
    expect(displayed("沈砚入巡夜司")).toBeNull();
    expect(capsule("主线")).toBeInTheDocument();
  });

  it("再点「全部」，两条线连节点一起回来", () => {
    stubServer();
    openPlan();
    fireEvent.click(capsule("北衙旧案"));

    fireEvent.click(capsule("全部"));

    expect(lineSections()).toHaveLength(2);
    expect(displayed("沈砚入巡夜司")).not.toBeNull();
    expect(displayed("北衙抄档旧事")).not.toBeNull();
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
    expect(pressed().map(capsuleName)).toEqual(["全部"]);

    fireEvent.click(capsule("北衙旧案"));

    expect(pressed().map(capsuleName)).toEqual(["北衙旧案"]);
    const others = capsules().filter(
      (button) => button.getAttribute("aria-pressed") !== "true",
    );
    expect(others).not.toHaveLength(0);
    others.forEach((button) =>
      expect(button.className).not.toBe(capsule("北衙旧案").className),
    );
  });

  /**
   * **过滤不是切线。** 会话那一份 `lineId` 回答的是「作者正在排哪条线」；左栏这一份只回答「大纲现在收到多窄」。点「全部」只松开
   * 过滤，不把会话那一份改掉（~~原来问的是「中间那一栏还停在『北衙旧案 · 根层』」~~——那一栏 2026-10-06 随横向卡片一起取消了，
   * 问会话本身）。
   */
  it("点「全部」只松开过滤，会话里正在排的还是刚才那条线", () => {
    stubServer();
    const session = openPlanCapturing();
    fireEvent.click(capsule("北衙旧案"));
    expect(session().lineId).toBe("l2");

    fireEvent.click(capsule("全部"));

    expect(session().lineId).toBe("l2");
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

    // 「新建故事线」进了列表栏的主按钮（作者 11-14 批的左侧导航）：点了才出那一格。
    fireEvent.click(within(rail()).getByRole("button", { name: "新建故事线" }));
    const field = within(rail()).getByRole("textbox", { name: "新建故事线" });
    fireEvent.change(field, { target: { value: "京兆府那条" } });
    fireEvent.keyDown(field, { key: "Enter" });

    // 建完切到新那一条（左栏过滤指过去），它立刻在屏幕上；回「全部」三条都在。
    await waitFor(() => expect(lineSections()).toEqual(["删除故事线「京兆府那条」"]));
    fireEvent.click(capsule("全部"));
    expect(lineSections()).toHaveLength(3);
    expect(displayed("沈砚入巡夜司")).not.toBeNull();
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
    expect(displayed("沈砚入巡夜司")).not.toBeNull();
  });
});

/**
 * 空线上的那一颗添加。~~「添加按钮显示在容器的线最左侧而非容器线中央」那两条（量插入位那一行的宽度分配）~~——那颗圆钮连同横向那排
 * 插入位 2026-10-06 随故事线换成竖向大纲一起没了。空线上现在是一整行「这条线还没有节点，从这里写第一个」，按下去在这条线上建第一个
 * 节点、光标直接进它的标题。
 */
describe("故事计划 · 空线上的添加", () => {
  const freshLine: Work = { ...work, lines: [work.lines[0]], nodes: [] };

  it("空线上一整行「从这里写第一个」，按下去在这条线上建第一个节点（POST 带这条线），光标进它的标题", async () => {
    const calls = stubServer();
    openPlan(freshLine);

    fireEvent.click(within(outline()).getByRole("button", { name: /这条线还没有节点，从这里写第一个/ }));
    await settled();

    const created = calls.filter((call) => call.method === "POST" && call.url === "/api/plan-nodes");
    expect(created).toHaveLength(1);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("1 标题");
  });
});

/*
  BATCHDELETE 第 1 步：左栏每条线悬停出「× 🔒」，调段头那两颗同一个处理（不是新功能）：× → `deleteLine`（先问后端预检、同一个框、点头才删、带墓碑），
  锁 → 同一个 `story_line` 目标。
*/
describe("BATCHDELETE 第 1 步：左栏那一行的 × 和锁", () => {
  const railRemove = (title: string) => within(capsuleRow()).getByRole("button", { name: `删除「${title}」` });

  it("左栏的 ×：同段头那颗一样先预检、弹同一个框（同一句话）；取消一个 DELETE 都不发", async () => {
    const calls = stubServer();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    openPlan();
    fireEvent.click(lineDelete("北衙旧案"));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    const fromHeader = String(confirm.mock.calls[0][0]);

    fireEvent.click(railRemove("北衙旧案"));
    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(String(confirm.mock.calls[1][0])).toBe(fromHeader);
    expect(deletionsSent(calls)).toEqual([]);
    expect(lineSections()).toHaveLength(2);
  });

  it("左栏的 × 点头：带墓碑删这一条线，左栏和大纲里一起没了", async () => {
    const calls = stubServer();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    openPlan();
    fireEvent.click(railRemove("北衙旧案"));
    await waitFor(() => expect(deletionsSent(calls)).toEqual(["/api/story-lines/l2?tombstone=1"]));
    await settled();
    expect(lineSections()).toEqual(["删除故事线「主线」"]);
    expect(within(capsuleRow()).queryByRole("button", { name: "删除「北衙旧案」" })).toBeNull();
  });

  it("左栏的锁和段头那颗锁的是同一条线（同一个目标、同一句说明），排在 × 右边", () => {
    stubServer();
    openPlan();
    const remove = railRemove("主线");
    const railLock = remove.parentElement?.querySelector<HTMLElement>('[data-lock-target="story_line:l1"]');
    const headerLock = lineDelete("主线").closest("header")?.querySelector<HTMLElement>('[data-lock-target="story_line:l1"]');
    expect(railLock).not.toBeNull();
    expect(headerLock).not.toBeNull();
    expect(railLock?.getAttribute("aria-label")).toBe(headerLock?.getAttribute("aria-label"));
    expect(remove.compareDocumentPosition(railLock!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
