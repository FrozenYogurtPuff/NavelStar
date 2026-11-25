import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeItemView } from "../api/writes";
import { work } from "../fixture";
import { SessionProvider } from "../session";
import { enterLiveThread, storedThreadWithProposals } from "../test-setup";
import { VariantA } from "./VariantA";
import { railButton } from "./railTestKit";
import { withoutBaseText } from "../test-fixtures/withoutBase";

/**
 * 收窄登场区间之前，先把「会有几份版本读不到」说给作者听。
 *
 * 这一份问三件事，三件都有一种**在界面上看不出来**的错法：
 *
 * 1. **那一发 GET 的查询串。** 预检那条路由的两个参数是无条件覆盖（`backend/cards.py`
 *    的 `existence_impact`），漏传一个等于把那一头设成「不设限」，而 `PATCH
 *    .../existence` 是 `exclude_unset=True` 的真 patch——两条路语义相反。漏传之后
 *    后端照样回一个数，界面上那个数和对的长得一模一样。**所以这条只能钉在 URL 上。**
 * 2. **那句话的口径。** `snapshotsOutsideRange` 是改完之后落在区间外的**总数**，
 *    不是这一改新增的数。写成「这一改会让 N 份失效」同样一个字都不会报错。
 * 3. **两个落点走的是不是同一道门。** 作者自己在卡上点那颗按钮，和从变更清单里按
 *    「采纳」，后果一模一样，不该只有一条路上有话说。
 *
 * `rel1`（沈砚 怀疑 程录事）是这里的主角：它 `existsFrom` 是 `t3`，两头不同——
 * 两头都 `null` 的卡（`k1` 那种）漏传也看不出来，钉不住第 1 条。
 */

type Wire = { url: string; method: string; body: string | null };

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** 预检这一发回什么。`"fails"` = 后端答不上来（500）。 */
type Impact = number | "fails";

function impactResponse(impact: Impact): Response {
  return impact === "fails"
    ? json({ error: "internal_error", detail: "后端这会儿答不上来。" }, 500)
    : json({ snapshotsOutsideRange: impact });
}

/**
 * 世界观页那一头的桩：预检按参数回，写入一律成功，别的读一概抛。
 *
 * 抛而不是给个空作品，理由同 `test-setup.ts`：没桩就发出去的读多半是无意的。
 */
function stubWorld(impact: Impact): Wire[] {
  const wire: Wire[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      wire.push({
        url,
        method,
        body: init?.body === undefined || init.body === null ? null : withoutBaseText(String(init.body)),
      });
      if (url.includes("/existence-impact")) return impactResponse(impact);
      if (method === "GET") throw new Error(`没有预料到的读请求 ${method} ${url}`);
      return json({ revision: 1 });
    }),
  );
  return wire;
}

/** 挂到世界观页，把 `rel1` 那张关系卡打开。 */
function openRelation() {
  render(
    <SessionProvider work={work}>
      <VariantA />
    </SessionProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^·\s*3\s*青绫纸/ }));
  fireEvent.click(railButton("设定卡"));
  fireEvent.click(screen.getByRole("button", { name: /打开关系 怀疑 程录事/ }));
  // ⑤-3c 起开页停在目录；换页那一下协作这一格重挂，也停在目录。要看变更清单，先进正在说的
  // 那一条（理由见 `test-setup`），所以这一句排在换到世界观页之后。
  enterLiveThread();
}

/** 点「退场时间」，在时间点选择器里选「南市火后」（`t4`）。 */
function pickExit() {
  fireEvent.click(screen.getByLabelText("退场时间"));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "选择 南市火后" }),
  );
}

const gateDialog = () => screen.getByRole("dialog", { name: "登场区间确认" });
const noGateDialog = () => screen.queryByRole("dialog", { name: "登场区间确认" });

/** 那一发预检。发都没发就抛——「没发」和「发了但参数不对」要分得开。 */
async function askedImpact(wire: Wire[]): Promise<Wire> {
  await waitFor(() =>
    expect(
      wire.some((one) => one.url.includes("/existence-impact")),
      "登场区间预检没有发出去",
    ).toBe(true),
  );
  return wire.find((one) => one.url.includes("/existence-impact"))!;
}

const wroteExistence = (wire: Wire[], path: string) =>
  wire.some((one) => one.method === "PATCH" && one.url.includes(path));

/** 让挂着的微任务走完，好断言「什么都没发生」。 */
async function settle() {
  await act(async () => {
    await new Promise((done) => setTimeout(done, 0));
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  /*
    打点的记忆（`agent/pointMemory.ts`）住在 `sessionStorage` 里，而 `sessionStorage`
    活得比一条测试长——和 `test-setup.ts` 里那句 `resetModelSettingsStore()` 是同一类
    东西。下面两条采纳测试用的是同一个 `setId: "s1"` 和同一份 `work`，不清的话第二条
    就成了「同一个标签页里第二次采纳、正文一个字没动」，按 2026-09-11 的裁决**本来就
    该沿用那个点、不再打**——于是 `:369` 那条「取消之后历史里留着一个点」的断言读不到
    POST。清掉 = 每条测试都从一个新标签页开始。
  */
  sessionStorage.clear();
});

describe("登场区间预检 · 那一发 GET 的查询串", () => {
  it("改一头，另一头照当前卡上的值一起传——两个参数都在", async () => {
    const wire = stubWorld(0);
    openRelation();
    pickExit();

    const asked = await askedImpact(wire);
    expect(asked.method).toBe("GET");
    expect(asked.url).toContain("/cards/relation/rel1/existence-impact");

    /*
      判据在这三行上，不在界面文案上。

      作者只动了「退场时间」，但 `exists_from` 必须跟着一起传：那条路由是无条件
      覆盖，漏传它等于在问「假如这张卡从头就在场、到 t4 退场，会有几份落在外面」
      ——问的是另一个问题，回来的是另一个数。而**回来的数长得一模一样**，所以
      把 `cardExistence.ts` 的 `resolveExistenceRange` 改成「另一头不传」，红的
      只会是下面这一行，不会是任何一条文案断言。
    */
    const query = new URL(asked.url, "http://x").searchParams;
    expect(query.get("exists_from")).toBe("t3");
    expect(query.get("exists_until")).toBe("t4");
  });

  /*
    这里原本还有一条「预检发在 PATCH 之前」，按发出去的先后数下标。**删掉了，因为
    它咬不住**：把 `ExistenceHost` 改成「先 `setCardExistence` 再去问」，那一条照样
    绿——写入走的是 `writeQueue` 的链（`chain.then(...)`），真正发出去在一个微任务
    之后，而预检是同步就发的，所以线上的先后**永远**是 GET 在前，不管代码里谁先谁
    后。一条不会因为自己要守的那件事变红的测试是最贵的绿。

    「问清楚之前不许落笔」这件事由下面两条真的咬住：`N > 0` 那条断言摆着确认框的
    时候 PATCH 还没发，读不回来那条同理——把写入提到 `await` 前面，两条当场红。
  */
});

describe("登场区间预检 · 有没有代价决定拦不拦", () => {
  it("一份都不会落在区间外时，不弹框，直接写下去", async () => {
    const wire = stubWorld(0);
    openRelation();
    pickExit();

    await waitFor(() =>
      expect(wroteExistence(wire, "/cards/relation/rel1/existence")).toBe(true),
    );
    const sent = wire.find(
      (one) => one.method === "PATCH" && one.url.includes("/cards/relation/rel1/existence"),
    );
    // 真 patch：只带作者动的那一头。另一头一起发出去就是替他改了没说过的事。
    expect(JSON.parse(sent?.body ?? "{}")).toEqual({ existsUntil: "t4" });
    // 没有代价的动作不该拦作者——弹一个「有 0 份读不到」的框只会教他闭眼点确认。
    expect(noGateDialog()).toBeNull();
  });

  it("有版本会落在区间外时，先摆确认，说的是绝对数不是差值", async () => {
    const wire = stubWorld(2);
    openRelation();
    pickExit();

    const dialog = await screen.findByRole("dialog", { name: "登场区间确认" });
    /*
      口径：`snapshotsOutsideRange` 是**改完之后**落在区间外的总数。手上没有差值
      （要差值得再发一发 GET 再相减），所以不许写成「这一改会让 2 份失效」。
    */
    expect(
      within(dialog).getByText("改完之后，这张卡有 2 个版本落在登场区间之外，读不到。"),
    ).toBeInTheDocument();
    // 摆着确认的时候一个字都还没写下去。
    expect(wroteExistence(wire, "/cards/relation/rel1/existence")).toBe(false);
  });

  it("在确认框上按取消，那一笔一个字都没写出去", async () => {
    const wire = stubWorld(2);
    openRelation();
    pickExit();

    const dialog = await screen.findByRole("dialog", { name: "登场区间确认" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await settle();

    expect(noGateDialog()).toBeNull();
    expect(wroteExistence(wire, "/cards/relation/rel1/existence")).toBe(false);
  });

  it("按「仍然改」才写下去", async () => {
    const wire = stubWorld(2);
    openRelation();
    pickExit();

    const dialog = await screen.findByRole("dialog", { name: "登场区间确认" });
    fireEvent.click(within(dialog).getByRole("button", { name: "仍然改" }));

    await waitFor(() =>
      expect(wroteExistence(wire, "/cards/relation/rel1/existence")).toBe(true),
    );
  });

  it("预检读不回来时明说算不出来，既不当成 0 放行，也不拦住不让改", async () => {
    const wire = stubWorld("fails");
    openRelation();
    pickExit();

    const dialog = await screen.findByRole("dialog", { name: "登场区间确认" });
    // 「不知道」不能画成「没事」：当成 0 放行，作者会以为这一改没有代价。
    expect(within(dialog).getByText(/这次没能算出来/)).toBeInTheDocument();
    // 也不许写成「有 0 份」——那是把一次失败伪装成一个观测值。
    expect(within(dialog).queryByText(/有 0 份/)).toBeNull();
    expect(wroteExistence(wire, "/cards/relation/rel1/existence")).toBe(false);

    // 但路是通的：作者自己决定改不改。
    fireEvent.click(within(dialog).getByRole("button", { name: "仍然改" }));
    await waitFor(() =>
      expect(wroteExistence(wire, "/cards/relation/rel1/existence")).toBe(true),
    );
  });
});

// ---------------------------------------------------------------------------
// 落点二：从变更清单采纳 agent 提的那一笔，走的是同一道门
// ---------------------------------------------------------------------------

function existenceItem(): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "card.existence",
    // `k1` 两头都不设限，提议只收「起于」那一头——收窄之后 `k1` 在 `t3` 之前的那
    // 几份就读不到了，正是这道门要说的事。
    target: { kind: "concept", id: "k1" },
    payload: { exists_from: "t3" },
    base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
    rationale: "沈砚这条线到青绫抵司才立得住。",
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
  };
}

/**
 * 清单面板要的几条，外加预检；每一条请求都记进 `wire`。照 `change-apply.test.tsx`。
 *
 * 「要的几条」原来是右栏「变更清单」那一格发的；那一格 2026-09-09 整格撤了，发这
 * 几条的换成了「协作」里 `propose_*` 底下那张卡——请求一条没变，入口换了个地方。
 */
function stubChangeList(items: ChangeItemView[], impact: Impact): Wire[] {
  const wire: Wire[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body === undefined || init.body === null ? null : withoutBaseText(String(init.body));
      wire.push({ url, method, body });
      if (url.includes("/existence-impact")) return impactResponse(impact);
      // 清单面板只从「协作」里 `propose_*` 底下那张卡长出来，所以这条脉络上得真有
      // 那么一轮。见 `storedThreadWithProposals`。
      if (url.includes("/agent/threads/")) {
        return json(storedThreadWithProposals(items.map((item) => item.id)));
      }
      if (url.includes("/history")) {
        return json({
          id: "h1",
          createdAt: "2026-09-06T00:00:00Z",
          label: "应用变更前",
          packageTitle: "某本书",
          source: "before-apply",
        });
      }
      // 改在场区间第 3 批搬到了后端（单子 order-adopt-b3）：卡上「应用」问过那道门以后调 `POST /change-items/adopt`，后端写、记账。桩照后端那样记成已采纳。
      if (method === "POST" && url.endsWith("/change-items/adopt")) {
        const [itemId] = (JSON.parse(body ?? "{}") as { itemIds?: string[] }).itemIds ?? [];
        const target = items.find((entry) => entry.id === itemId);
        if (target !== undefined) target.status = "adopted";
        return json({ results: [{ itemId, outcome: "adopted", code: null, why: null, item: target ?? null }], stoppedAt: null, revision: 2, historyVersionId: "h1" });
      }
      if (method === "GET" && /\/change-items\/[^/]+\/undo-check$/.test(url)) {
        return json({ canUndo: true, code: null, why: null, reasons: [], plain: null, batchId: null, batchSize: 0 });
      }
      if (url.includes("/change-items/")) {
        const target = items.find((entry) => url.includes(entry.id));
        if (target !== undefined) target.status = JSON.parse(body ?? "{}")["status"];
        return json(target);
      }
      if (url.includes("/items")) return json(items);
      if (url.includes("/change-sets")) {
        const asked = new URL(url, "http://x").searchParams.get("threadId") ?? "";
        return json([
          {
            id: "s1",
            threadId: asked,
            roundId: "r1",
            createdAt: "2026-09-06T00:00:00Z",
            status: "pending",
          },
        ]);
      }
      return json({ revision: 1 });
    }),
  );
  return wire;
}

async function adoptExistence(impact: Impact): Promise<Wire[]> {
  const wire = stubChangeList([existenceItem()], impact);
  render(
    <SessionProvider work={work} initialSurface="write">
      <VariantA />
    </SessionProvider>,
  );
  const structure = screen.getAllByRole("complementary")[0];
  // 认章名那一个节点：整行的可访问名里还有纲目预览和右边那颗箭头，都认得这三个字。
  const row = within(structure).getByText("青绫纸").closest("button");
  if (row === null) throw new Error("章名「青绫纸」不在一颗按钮里");
  fireEvent.click(row);
  // ⑤-3c 起开页停在目录，提议卡在正在说的那一条里藏着：先进去（理由见 `test-setup`）。
  enterLiveThread();
  fireEvent.click(await screen.findByRole("button", { name: "应用" }));
  return wire;
}

describe("登场区间预检 · 采纳走的是同一道门", () => {
  it("从变更清单采纳，也要先问一句才写", async () => {
    const wire = await adoptExistence(2);

    const dialog = await screen.findByRole("dialog", { name: "登场区间确认" });
    expect(
      within(dialog).getByText("改完之后，这张卡有 2 个版本落在登场区间之外，读不到。"),
    ).toBeInTheDocument();
    // 预检问的是 `k1`：提议只给了「起于」那一头，另一头照 `k1` 当前的值——它是
    // `null`（不设限），而 `null` 的编码方式是**不出现这个参数**。
    const asked = await askedImpact(wire);
    expect(asked.url).toContain("/cards/concept/k1/existence-impact");
    const query = new URL(asked.url, "http://x").searchParams;
    expect(query.get("exists_from")).toBe("t3");
    expect(query.get("exists_until")).toBeNull();

    // 点了「仍然改」才调后端（第 3 批：写在后端，`POST /change-items/adopt`）；~~页面自己 `PATCH …/existence`~~。
    fireEvent.click(within(dialog).getByRole("button", { name: "仍然改" }));
    await waitFor(() => expect(wire.some((one) => one.method === "POST" && one.url.endsWith("/change-items/adopt"))).toBe(true));
    expect(wroteExistence(wire, "/cards/concept/k1/existence")).toBe(false);
  });

  it("在门上取消，作品没被改，条目也不记「已采纳」", async () => {
    const wire = await adoptExistence(2);

    const dialog = await screen.findByRole("dialog", { name: "登场区间确认" });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await settle();

    expect(wroteExistence(wire, "/cards/concept/k1/existence")).toBe(false);
    // 清单不许撒谎：作品一个字没动，这一条就还是 `pending`——门上按取消，后端那一趟根本没调。
    expect(wire.some((one) => one.url.endsWith("/change-items/adopt"))).toBe(false);
    expect(
      wire.some(
        (one) => one.url.includes("/change-items/") && (one.body ?? "").includes("adopted"),
      ),
    ).toBe(false);

    /*
      ~~**这是记在账上的代价，不是漏。** 历史点是在 `applyToWork` 之前打的，门在 `applyToWork` 里面才问，取消之后历史里留着一个没用上的
      `before-apply` 点~~——第 3 批起门挪到了调后端之前（`remote.gate`，只问不写），点是后端判过了才打：按取消一个点都不多打。
    */
    expect(wire.some((one) => one.method === "POST" && one.url.includes("/history"))).toBe(false);
  });
});
