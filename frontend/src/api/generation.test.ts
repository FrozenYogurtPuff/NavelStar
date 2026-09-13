import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchWork, PACKAGE_GENERATION_HEADER, rememberPackageGeneration } from "./client";
import { listPackages, patchConcept, selectPackage } from "./writes";
import { work } from "../fixture";

/**
 * 代次那道封印（`09-02-package-management/design.md` 8.6）。
 *
 * 守的是这件事：「现在开着哪一部」是**后端进程**上的状态。作者在另一个窗口切过包之
 * 后，这个标签页手里的正文、卡片、计划全属于上一部作品，而它自己不知道——下一笔写
 * 入会照着旧世界的 id 落进**新包**里。代次是那件事的编号：每一笔请求把手上这个数带
 * 上去，对不上就 409 拦掉。
 *
 * 这个文件只问代次这一件事，所以它落在 `api/` 这一层而不是某个面板的测试里：写它的
 * 有两处（`fetchWork` 成功、`selectPackage` 成功），挂它的有一处（`attempt`），三处
 * 全在这一层，谁都不经过 React。
 */

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

type Sent = { url: string; headers: Record<string, string> };

/** 每一笔发出去的请求：打到哪儿、头上挂了什么。 */
function stubFetch(answer: (url: string) => Response) {
  const sent: Sent[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      sent.push({ url, headers: { ...((init?.headers as Record<string, string>) ?? {}) } });
      return answer(url);
    }),
  );
  return sent;
}

/** 这一笔请求带的代次。没挂那个头就是 `undefined`。 */
const carried = (one: Sent) => one.headers[PACKAGE_GENERATION_HEADER];

const patch = () => patchConcept("c1", { title: "沈砚之" });

beforeEach(() => {
  // 代次是**模块级**的，活得比一条测试长。不清掉的话，上一条里存下的那个数会跟着
  // 下一条的每一笔请求发出去，而「手里没有代次」那几条恰好问的就是相反的事。
  rememberPackageGeneration(null);
});

describe("手里有没有代次", () => {
  /**
   * **判据 8。** 缺席**不是** 0。
   *
   * 后端那边「头缺席 ⇒ 放行」，所以一个存成 0 的代次会被当成一个**真的**代次送上
   * 去——而 0 恰好合法（第一代）。把「缺席就不挂」改成「缺席挂 0」，作者的每一笔写
   * 入都会撞一次 409，屏幕上说的是「别的地方切过包了」，可是谁都没切过。
   */
  it("手里没有代次时，那个头压根不出现——不是挂一个 0", async () => {
    const sent = stubFetch(() => json(200, { revision: 3 }));

    await patch();

    expect(sent).toHaveLength(1);
    expect(carried(sent[0])).toBeUndefined();
    // 「不挂」要挂到键都没有那一步。挂成 `"null"`、`"undefined"`、`"0"` 在后端那边
    // 都是「带了一个对不上的数」。
    expect(Object.keys(sent[0].headers)).not.toContain(PACKAGE_GENERATION_HEADER);
  });

  it("手里有代次时，读和写都带着它——挂在一处，四条路都过", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "7" }));
    await fetchWork();

    const sent = stubFetch((url) =>
      url.endsWith("/packages")
        ? json(200, { packages: ["巡夜录.navelstar"] })
        : json(200, { revision: 4 }),
    );
    await patch();
    await listPackages();

    // 挂的是 `attempt()` 那一处，它是这个文件里唯一碰 `fetch` 的地方，所以 GET 也
    // 带着。这是明写在那儿的代价：后端 `/packages*` 三条路由豁免代次守卫，别的路带
    // 上去只是多一次相等比较；反过来「只给写入挂」要在传输层认 method，那种判断迟
    // 早和后端分家。
    expect(sent.map(carried)).toEqual(["7", "7"]);
  });
});

describe("代次从哪儿来", () => {
  it("`GET /work` 带头就记下来，跟着下一笔写入发出去", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "12" }));
    await fetchWork();

    const sent = stubFetch(() => json(200, { revision: 5 }));
    await patch();

    expect(carried(sent[0])).toBe("12");
  });

  /**
   * 头缺席 ⇒ **清掉**手上那个数，不是留着。
   *
   * 留着一个上一次听来的数、而这一次的后端根本不发这个头（旧版本、被代理剥掉），那
   * 笔写入带上去的就是一个谁都没保证过的数。带不上去只是回到没有守卫的状态；带错了
   * 是拦住一笔本该落库的写入。
   */
  it("`GET /work` 不带头就把手上那个数清掉", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "12" }));
    await fetchWork();
    stubFetch(() => json(200, work));
    await fetchWork();

    const sent = stubFetch(() => json(200, { revision: 6 }));
    await patch();

    expect(carried(sent[0])).toBeUndefined();
  });

  /**
   * **读失败的那一次不算一次回话。**
   *
   * 记代次的位置卡在 `fetchWork` 成功那一路的最后，不在响应刚回来的时候。失败那几
   * 条分支走完，屏幕上留着的还是**上一份 work**（`reloadWork()` 的规矩是「读不回来
   * 就什么都不动」）——此刻跟着一个 503 把手上那个数清掉，等于让旧世界的下一笔写入
   * 变成「没有代次」，也就是放行。守卫在最需要它的那一刻自己让开了。
   */
  it("`GET /work` 没读回来时，手上那个数一动不动", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "7" }));
    await fetchWork();

    // 真的 503 是代理答的，它不会挂这个头——正是「响应回来就记」最容易踩到的那种。
    stubFetch(() => json(503, { detail: "后端没应答" }));
    const failed = await fetchWork();
    expect(failed.ok).toBe(false);

    const sent = stubFetch(() => json(200, { revision: 11 }));
    await patch();

    expect(carried(sent[0])).toBe("7");
  });

  /**
   * **切没切成是后端说了算。** 没切成就还是原来那一部，原来那个数还是对的。
   *
   * 反过来做（失败就把手上那个数抹掉）看着像「保守」，其实是把守卫关掉：切换请求被
   * 404 挡回来之后，作者手上这一部一个字节都没变，而接下来的每一笔写入都不带代次
   * 了——后端那边「缺席 ⇒ 放行」。
   */
  it("切包没切成，手上那个数一动不动", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "7" }));
    await fetchWork();

    stubFetch(() =>
      json(404, { error: "package_not_found", detail: "no such package" }),
    );
    const failed = await selectPackage("盘上没有的那一部.navelstar");
    expect(failed.ok).toBe(false);

    const sent = stubFetch(() => json(200, { revision: 13 }));
    await patch();

    expect(carried(sent[0])).toBe("7");
  });

  it("头上是「3x」这种取不出整数的，当这次回话没带代次", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "3x" }));
    await fetchWork();

    const sent = stubFetch(() => json(200, { revision: 7 }));
    await patch();

    // 不是 3，也不是 NaN——是「这次回话没说」。
    expect(carried(sent[0])).toBeUndefined();
  });

  /**
   * 切包成功之后，代次从**响应体**里拿。
   *
   * 契约上 `POST /packages/select` 的 200 body 就带着 `generation`，而它的响应头和
   * 别的响应一样也带一个。两者理应一致；钉响应体，是因为那是这条路由**答应过**的字
   * 段（`PackageSelectionResponse`），头只是全局中间件顺手挂的。
   */
  it("切包成功后，代次照响应体里那个数，不是照响应头", async () => {
    stubFetch(() =>
      json(
        200,
        { name: "第二部.navelstar", generation: 12 },
        { [PACKAGE_GENERATION_HEADER]: "99" },
      ),
    );
    const selected = await selectPackage("第二部.navelstar");
    expect(selected.ok).toBe(true);

    const sent = stubFetch(() => json(200, { revision: 8 }));
    await patch();

    expect(carried(sent[0])).toBe("12");
  });

  /**
   * **409 自己带的那个代次不许采纳。**
   *
   * 这一条看着像多余的谨慎，其实是整道守卫的活门：别的地方切包之后，这一笔写入撞
   * 409，而那次 409 的响应头上带的是**新的**代次。照它更新一次，下一笔写入就名正言
   * 顺地落进另一部作品里了——正是这一格要拦的那件事。
   */
  it("撞了 409，那次回话头上的新代次不许被采纳", async () => {
    stubFetch(() => json(200, work, { [PACKAGE_GENERATION_HEADER]: "7" }));
    await fetchWork();

    stubFetch(() =>
      json(
        409,
        { error: "package_switched", detail: "别的地方已经切换了作品，这一笔没有写下去，请刷新后再来。" },
        { [PACKAGE_GENERATION_HEADER]: "99" },
      ),
    );
    const blocked = await patch();
    expect(blocked.ok).toBe(false);

    const sent = stubFetch(() => json(200, { revision: 10 }));
    await patch();

    // 还是 7。手上这份 work 属于第 7 代，撞一次 409 不会让它变成第 99 代的。
    expect(carried(sent[0])).toBe("7");
  });
});
