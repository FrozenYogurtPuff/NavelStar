import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EmbeddingSection } from "./EmbeddingSection";
import { indexStatus } from "./indexStatus.fixture";
import type { SearchIndexStatus } from "../api/searchIndex";
import {
  EMBEDDING_SCOPE_NOTE,
  indexSentence,
  NO_MODELS_FOR_EMBEDDING,
  type IndexSituation,
} from "./panel";

/*
  「模型」面板最下面那一段：**嵌入模型 + 这本书的向量索引**。

  这一整份测试问的是同一件事的两半：作者今晚能不能在界面上**把 ollama 那一档配成
  嵌入模型、把索引建起来**；以及界面上那些数和那些话**到底是谁说的**。第二半是这
  一段最容易悄悄坏掉的地方——`stale`、`mismatch`、六种 `reason` 全是后端按它自己的
  口径下的结论，而 payload 里恰好又躺着 `indexedRevision` 和 `currentRevision` 两个
  数，写一句 `!==` 就能「自己算出来」。算出来的那一份**不是同一个问题的答案**，而
  且它和后端的说法会同时出现在屏幕上。所以下面有两条互为反面的守卫，专门盯这一件事。
*/

type Call = { url: string; init: RequestInit | undefined };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/*
  作者的真实配置，照抄进桩里：**对话和嵌入落在两个档案上**。他的 key 在 DeepSeek，
  而 DeepSeek 那把 key 打 `/v1/embeddings` 实测 404，嵌入只能走本机 ollama。这份桩
  要是只有一档，「哪一档的哪个模型建的索引」「请求发往哪儿」这两条断言就问不出东西
  来——一档的时候怎么写都对。
*/
const CHAT_PROFILE = {
  id: "profile-deepseek",
  name: "DeepSeek",
  baseUrl: "https://api.deepseek.com/v1",
  apiKey: { configured: true, hint: "…cdef" as string | null },
  enabledModels: ["deepseek-chat"],
  availableModels: ["deepseek-chat", "deepseek-reasoner"],
  keyless: false,
  enabled: true,
  protocol: "openai",
};

const EMBED_PROFILE = {
  id: "profile-ollama",
  name: "自建 Ollama",
  baseUrl: "http://localhost:11434/v1",
  apiKey: { configured: false, hint: null as string | null },
  enabledModels: ["qwen3-embedding:0.6b"],
  availableModels: ["qwen3-embedding:0.6b", "nomic-embed-text"],
  keyless: true,
  enabled: true,
  protocol: "openai",
};

const CHAT_MODEL = "deepseek-chat";
/** 模型名自己就带一个冒号。限定名于是有**两个**——这一侧永不去切它。 */
const EMBED_MODEL = "qwen3-embedding:0.6b";
const Q_CHAT = `${CHAT_PROFILE.id}:${CHAT_MODEL}`;
const Q_EMBED = `${EMBED_PROFILE.id}:${EMBED_MODEL}`;

const STORED = {
  // 后端摊平的那张表：**和「这本书用哪个模型」是同一张**，不是另外一份。
  models: [
    { qualified: Q_CHAT, profileId: CHAT_PROFILE.id, providerName: CHAT_PROFILE.name, model: CHAT_MODEL },
    { qualified: Q_EMBED, profileId: EMBED_PROFILE.id, providerName: EMBED_PROFILE.name, model: EMBED_MODEL },
  ],
  model: Q_CHAT,
  modelStatus: { usable: true, reason: null as string | null },
  embeddingModel: null as string | null,
  embeddingModelStatus: { usable: false, reason: "这本书还没有选择嵌入模型" as string | null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  reasoningEffort: "medium",
  configPath: "/Users/an/.config/navelstar/settings.json",
  profiles: [CHAT_PROFILE, EMBED_PROFILE],
};

type Settings = typeof STORED;

/** 一串答复按次序发出去，发完了就一直重复最后那一份。 */
function sequence<T>(list: readonly T[]): () => T {
  let at = 0;
  return () => {
    const one = list[Math.min(at, list.length - 1)];
    at += 1;
    return one;
  };
}

type StubOptions = {
  /** 第 1、2、… 次 `GET /settings/model` 各自答什么。 */
  settings?: readonly Partial<Settings>[];
  /** 第 1、2、… 次 `GET /search/index` 各自答什么。 */
  status?: readonly SearchIndexStatus[];
  /** 状态那条路直接给一份响应（用来试「读不到」）。给了就盖过 `status`。 */
  statusResponse?: () => Response;
  embedding?: () => Response;
  rebuild?: () => Response | Promise<Response>;
};

function stubBackend(options: StubOptions = {}): Call[] {
  const calls: Call[] = [];
  const nextSettings = sequence(options.settings ?? [{}]);
  const nextStatus = sequence(options.status ?? [indexStatus()]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push({ url, init });
      // 重建那条比状态那条长，先认它——否则 `endsWith("/search/index")` 认不到它，
      // 但 `startsWith` 那种写法会把它吞掉。
      if (url.endsWith("/search/index/rebuild")) {
        return (
          options.rebuild ??
          (() =>
            json(200, {
              chunks: 612,
              reused: 0,
              embedded: 612,
              model: EMBED_MODEL,
              profileId: EMBED_PROFILE.id,
              indexedRevision: 9,
            }))
        )();
      }
      if (url.endsWith("/search/index")) {
        return options.statusResponse === undefined
          ? json(200, nextStatus())
          : options.statusResponse();
      }
      if (url.endsWith("/settings/embedding")) {
        return (options.embedding ?? (() => json(200, { saved: true })))();
      }
      if (url.endsWith("/settings/model")) return json(200, { ...STORED, ...nextSettings() });
      throw new Error(`没有预料到的请求：${url}`);
    }),
  );
  return calls;
}

/** 挂上去，等设置那一份读回来（下拉出现即为读到）。 */
async function renderSection(options: StubOptions = {}) {
  const calls = stubBackend(options);
  render(<EmbeddingSection />);
  await screen.findByLabelText("嵌入模型");
  return calls;
}

function embeddingSelect(): HTMLSelectElement {
  return screen.getByLabelText("嵌入模型") as HTMLSelectElement;
}

/** 每一项**发出去的那个值**。 */
function optionValues(): string[] {
  return [...embeddingSelect().options].map((option) => option.value);
}

/** 每一项**屏幕上那几个字**。和上面那份分开看：两者不是同一件事。 */
function optionLabels(): string[] {
  return [...embeddingSelect().options].map((option) => option.textContent ?? "");
}

function methodsAndUrls(calls: Call[]): string[][] {
  return calls.map((call) => [call.init?.method ?? "GET", call.url]);
}

/** 最后一次 `PUT /settings/embedding` 的请求体。`undefined` 表示压根没发过。 */
function lastEmbeddingBody(calls: Call[]): { model: unknown } | undefined {
  const puts = calls.filter((call) => call.url.endsWith("/settings/embedding"));
  const last = puts[puts.length - 1];
  return last === undefined ? undefined : JSON.parse(String(last.init?.body));
}

describe("作用域：这一段管的是这一本书", () => {
  it("作用域那句话在作者做出选择之前就摆在那儿", async () => {
    /*
      上面那些服务商档案是整台机器共用的，下面这个嵌入模型只属于这一个作品包。这两
      件事在同一块面板上前后脚出现，而**它们的作用域不一样**。不说，作者会以为配一
      次就全部的书都配好了；等他换一本书打开语义搜索，看到的是「还没建索引」，而他
      记得自己配过。

      判据：把这句话删掉必须红。位置也是判据的一部分——它得在下拉**之前**，否则他是
      选完才读到「这只对这一本书生效」的。
    */
    await renderSection();

    const note = screen.getByText(EMBEDDING_SCOPE_NOTE);
    const select = embeddingSelect();
    expect(note.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("嵌入模型列的是同一张表", () => {
  it("列的是后端摊平的那张表，两个字段照后端分好的显示，限定名一个字不切", async () => {
    /*
      和「这本书用哪个模型」共用 `load.models`：同一张表、同一套显示规则。自己再拼
      一份显示名（比如把 `qualified` 拿去 `split(":")` 取后半截）在别的模型上看着没
      事，落到作者真正要用的那一个上就少半截——他的嵌入模型正是
      `qwen3-embedding:0.6b`，限定名里有**两个**冒号。
    */
    await renderSection();

    expect(optionValues()).toEqual(["", Q_CHAT, Q_EMBED]);
    expect(optionLabels()).toEqual([
      "不用嵌入",
      `${CHAT_PROFILE.name} · ${CHAT_MODEL}`,
      `${EMBED_PROFILE.name} · ${EMBED_MODEL}`,
    ]);
  });

  it("一个可用模型都没有时，说的是「去哪儿配」，不是给一个空下拉", async () => {
    /*
      判据：`models` 为空时那句话必须在；删掉必须红。

      空下拉在作者眼里不是「还没配」，是「这里坏了」——他会点开、看到里面什么都没有、
      再点开一次，然后去别的地方找开关。这一段的入口在**上面那半块面板**（启用一个
      档案、勾上要用的模型），而那件事从这个下拉上一个字都看不出来。
    */
    stubBackend({ settings: [{ models: [] }] });
    render(<EmbeddingSection />);

    expect(await screen.findByText(NO_MODELS_FOR_EMBEDDING)).toBeInTheDocument();
    expect(screen.queryByLabelText("嵌入模型")).not.toBeInTheDocument();
  });

  /*
    落库的那个嵌入模型现在不在 `models` 里了——**作者手上就有这个形状**：他把建索引
    用的 ollama 那一档停用或删掉，而这本书的 `embedding.model` 还钉在
    `profile-ollama:qwen3-embedding:0.6b` 上。

    下面两条守的是同一条不变量的两半，和 `AgentPicker.test.tsx` 里那两条是同一份
    （`AgentPicker.tsx` 和 `EmbeddingSection.tsx` 的 orphan 那一支逐字一样）：
    那一项**必须画出来**，而它的标签**必须是数据**——后端那句话，没有那句话就退到
    把存着的限定名原样显示。两头都不成立时下拉显示成空白，作者看不出这本书钉在哪个
    嵌入模型上，一碰下拉就把它换掉了，而且他不会知道。

    和 `AgentPicker` 那两条有一处不一样：那边可以直接 `models: []`，这边不行——
    `models` 为空时这一段渲染的是「去哪儿配」那句话，压根没有下拉。所以这里是把
    ollama 那一条从表里拿掉、只留 DeepSeek 那一条，这也正是「那一档停用了」在后端
    摊平之后的样子。
  */
  const ORPHANED = [
    {
      qualified: Q_CHAT,
      profileId: CHAT_PROFILE.id,
      providerName: CHAT_PROFILE.name,
      model: CHAT_MODEL,
    },
  ];

  it("落库的嵌入模型现在用不了时，下拉里标的是后端那句话——不替作者换一个", async () => {
    /*
      「顺手挑一个能用的」会让这本书在作者毫不知情的情况下换掉嵌入模型；已经建好的
      索引是用旧模型的向量建的，换一个之后检索结果会变，而他找不到原因。

      那句话原样来自 `embeddingModelStatus.reason`：用不了有好几种原因（那一档停用了
      / 那一档删掉了 / 模型在那一档里没勾），只有后端分得清是哪一种，而且每一句都点名
      是哪一档。判据：把标签换成裸限定名（`orphanLabel = orphan`）必须红，而且要红在
      **那句话的内容**上，不是红在「有没有这一项」上。
    */
    const REASON = `模型“${EMBED_MODEL}”所在的档案“${EMBED_PROFILE.name}”已停用`;
    const calls = await renderSection({
      settings: [
        {
          models: ORPHANED,
          embeddingModel: Q_EMBED,
          embeddingModelStatus: { usable: false, reason: REASON },
        },
      ],
    });

    // 那一项真的画出来了：值是落库的那个限定名，选中的就是它。
    expect(optionValues()).toContain(Q_EMBED);
    expect(embeddingSelect()).toHaveValue(Q_EMBED);

    // 屏幕上那几个字是后端那句话，不是退回来的裸限定名。
    expect(optionLabels()).toContain(REASON);
    expect(screen.getByText(REASON)).toBeInTheDocument();
    expect(optionLabels()).not.toContain(Q_EMBED);

    // 光是画出来，一个字都没往回写——没有替作者改这本书的嵌入模型。
    expect(lastEmbeddingBody(calls)).toBeUndefined();
  });

  it("后端说用不了却没给理由时，退到把存着的那个字符串原样显示", async () => {
    /*
      仍然是数据，不是这一侧编的一句话。判据：把 `?? orphan` 这条退路删掉必须红——
      没有它，标签是 `undefined`，那一项在屏幕上是**一片空白**，而空白正是这一整支
      要防的那个结果。
    */
    await renderSection({
      settings: [
        {
          models: ORPHANED,
          embeddingModel: Q_EMBED,
          embeddingModelStatus: { usable: false, reason: null },
        },
      ],
    });

    expect(optionValues()).toContain(Q_EMBED);
    expect(optionLabels()).toContain(Q_EMBED);
    expect(screen.getByText(Q_EMBED)).toBeInTheDocument();
  });

  it("选中的那一档，地址就摆在旁边——作者要确认嵌入没走 DeepSeek", async () => {
    /*
      两个下拉长得一模一样、列的是同一张表，光看「档案名 · 模型名」看不出请求最后打
      到哪儿去。而他今晚要确认的恰恰是这一件事：**嵌入打的是 `localhost:11434`，不是
      DeepSeek**（那把 key 打 `/v1/embeddings` 实测 404）。
    */
    await renderSection({ settings: [{ embeddingModel: Q_EMBED }] });

    expect(screen.getByText(`嵌入请求发往：${EMBED_PROFILE.baseUrl}`)).toBeInTheDocument();
    // 对话那一档的地址不该因为它在同一张表上就跟着冒出来。
    expect(document.body.textContent).not.toContain(CHAT_PROFILE.baseUrl);
  });

  it("选一个模型：发出去的是限定名，落库之后设置和索引状态都重读一次", async () => {
    /*
      写完要重读**两样**。只重读设置，屏幕上的索引状态还是旧模型建的那一份，而后端
      此刻已经~~开始说「索引配置与当前 Embedding 配置不一致」了——那句话正是他接下来
      该看见的~~判成 `mismatch` 了。2026-09-12 起屏幕上不印后端那句，印的是按结构字段拼的
      「……用的嵌入模型和现在设置的不一样，需要重建」——这一句才是他接下来该看见的。
    */
    const calls = await renderSection({
      settings: [{}, { embeddingModel: Q_EMBED, embeddingModelStatus: { usable: true, reason: null } }],
      status: [
        indexStatus({ model: null, profileId: null, built: false, indexedRevision: null, chunks: 0 }),
        indexStatus({ mismatch: true, mismatchKind: "config", reason: "索引配置与当前 Embedding 配置不一致" }),
      ],
    });

    fireEvent.change(embeddingSelect(), { target: { value: Q_EMBED } });

    await waitFor(() => expect(lastEmbeddingBody(calls)).toEqual({ model: Q_EMBED }));
    await waitFor(() =>
      expect(methodsAndUrls(calls)).toEqual([
        ["GET", "/api/settings/model"],
        ["GET", "/api/search/index"],
        ["PUT", "/api/settings/embedding"],
        ["GET", "/api/settings/model"],
        ["GET", "/api/search/index"],
      ]),
    );
    expect(await screen.findByText(indexSentence("mismatch", 12))).toBeInTheDocument();
  });

  it("选「不用嵌入」发的是 null，不是空字符串", async () => {
    /*
      空字符串在后端那边是一个**模型名**，不是「不用」：`_embedding_model()` 拿它去
      找档案，找不到，于是这本书从「关掉了语义搜索」变成「配了一个不存在的模型」。
    */
    const calls = await renderSection({ settings: [{ embeddingModel: Q_EMBED }] });

    fireEvent.change(embeddingSelect(), { target: { value: "" } });

    await waitFor(() => expect(lastEmbeddingBody(calls)).toEqual({ model: null }));
  });

  it("没存进去就把下拉退回去，并且把后端那句话原样贴出来", async () => {
    /*
      乐观切过去而写失败，屏幕上会一直显示他刚选的那一个，而磁盘上还是旧的。他下一
      次建索引会用旧模型，然后想不通为什么。
    */
    const calls = await renderSection({
      embedding: () => json(500, { detail: "配置文件写不进去：Read-only file system" }),
    });

    fireEvent.change(embeddingSelect(), { target: { value: Q_EMBED } });

    expect(await screen.findByText("没能换嵌入模型：配置文件写不进去：Read-only file system")).toBeInTheDocument();
    expect(embeddingSelect().value).toBe("");
    // 失败之后不许接着往下走那两次重读。
    expect(methodsAndUrls(calls)).toEqual([
      ["GET", "/api/settings/model"],
      ["GET", "/api/search/index"],
      ["PUT", "/api/settings/embedding"],
    ]);
  });
});

describe("索引状态是后端说的那一份", () => {
  /*
   * ~~「`reason` 原样显示，一个字不改写」：把 `reason` 换成前端自己拼的一句必须红。~~
   * 作者 2026-09-12：「删掉版本，就变成已经建立，需要增量等等描述即可，根据你的实际情况来写，不要写版本号」。这一节改成按结构字段拼一句人话；后端那句不再印——留着它，屏幕上就有后端那句「需要重建
   * 索引」和这一句「需要增量更新」两种说法。判据反过来：那句**不在**，这一句在。
   */
  it("后端那句 `reason` 不再印——以这一侧按结构字段拼的那一句为准", async () => {
    const REASON = "向量索引用的那个服务商档案已经不在了";
    await renderSection({ status: [indexStatus({ mismatch: true, mismatchKind: "config", reason: REASON })] });

    expect(await screen.findByText(indexSentence("mismatch", 12))).toBeInTheDocument();
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  });

  it("`model` 和 `profileId` 是两个字段，屏幕上看得出「哪一档的哪个模型建的」", async () => {
    /*
      拼成一个之后，作者认得的那个档案名（「自建 Ollama」）就变回了 `profile-ollama`，
      而模型名自己带的冒号谁也拆不回来。他手上同时有两档、两个模型，这两行是他判断
      「这份索引到底是不是 ollama 建的」的唯一线索。
    */
    await renderSection({
      status: [indexStatus({ model: EMBED_MODEL, profileId: EMBED_PROFILE.id })],
    });

    expect(await screen.findByText(`建索引的档案：${EMBED_PROFILE.name}`)).toBeInTheDocument();
    expect(screen.getByText(`建索引的模型：${EMBED_MODEL}`)).toBeInTheDocument();
  });

  /*
   * ~~「段数和两个版本号都摆在明面上」：`chunks` 和 `indexedRevision` 不许藏。~~
   * 作者 2026-09-12：「删掉版本，就变成已经建立，需要增量等等描述即可，根据你的实际情况来写，不要写版本号」。块数照旧摆着（那一句里的「共 N 块」，~~「共 N 段」~~ 10-26 起一块是连续几段），版本号一个都不印。
   */
  it("块数摆在明面上，版本号一个都不印", async () => {
    await renderSection({
      status: [indexStatus({ chunks: 612, indexedRevision: 7, currentRevision: 9, stale: true })],
    });

    expect(await screen.findByText(indexSentence("stale", 612))).toBeInTheDocument();
    expect(screen.queryByText(/第\s*\d+\s*版/)).not.toBeInTheDocument();
  });

  it("后端说不过期，两个版本号差着六版也不许说过期", async () => {
    /*
      **这一条和下一条是同一件事的两面。**

      payload 里 `indexedRevision` 和 `currentRevision` 都在，写一句 `!==` 就能「自己
      算出 `stale`」。那是错的，而且错得看不出来：多数时候两种算法答案一样，只有在
      后端刚按自己的口径判过、而两个数还没对齐的那一瞬间才分岔——比如作者刚敲了一个
      字、写入链还没落盘。

      判据：把后端的 `stale` 写死成 `false` 而界面还说「已过期」，必须红。这一条读的
      就是那个写死之后的形状：`stale: false`，版本号 3 对 9。
    */
    await renderSection({
      status: [indexStatus({ stale: false, indexedRevision: 3, currentRevision: 9 })],
    });

    // 后端说不过期，就是「和作品一致」那一句——不是「需要增量更新」。
    expect(await screen.findByText(indexSentence("fresh", 12))).toBeInTheDocument();
    expect(document.querySelector("[data-index-situation]")?.getAttribute("data-index-situation")).toBe("fresh");
  });

  it("后端说过期，两个版本号一模一样也照说过期", async () => {
    /*
      反面那一半：自己算的那份在这儿会说「没过期」，而后端说过期。少了这一条，把
      `stale` 换成 `indexed !== current` 只会红上面那一条的一半。
    */
    await renderSection({
      status: [indexStatus({ stale: true, indexedRevision: 5, currentRevision: 5 })],
    });

    expect(await screen.findByText(indexSentence("stale", 12))).toBeInTheDocument();
  });

  /* ~~过期和配置对不上是两件事，可以同时成立——另一件全靠那两枚小字。~~ 2026-09-12 小字撤了（见 `panel.ts`）。 */
  it("过期和配置对不上同时成立时，说的是要重建——重建把增量那件事一起做了", async () => {
    /*
      后端只回**一句** `reason`，而 `stale` 和 `mismatch` 是两位互不相干的布尔。两件
      事一起为真的时候（换过模型、又改过稿），那一句话只说得出其中一件——另一件全靠
      这两枚小字。
    */
    await renderSection({
      status: [
        indexStatus({ stale: true, mismatch: true, mismatchKind: "config", reason: "索引配置与当前 Embedding 配置不一致" }),
      ],
    });

    expect(await screen.findByText(indexSentence("mismatch", 12))).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重建索引" })).toBeInTheDocument();
  });

  /*
   * 对不上分两种说（CONTROL 10-26）：后端 `mismatch` 一个布尔盖着两件事——换了嵌入模型 / 档案，和 10-26 之前旧切法建的
   * （那时整章算一块）。从前一律说「用的嵌入模型和现在设置的不一样」，对后一种前半句是错的。现在按 `mismatchKind` 分，
   * **逐字**钉两句：拿 `indexSentence` 去比的那几条，把句子换成什么都照样绿。
   */
  const MISMATCH_SENTENCES = [
    {
      kind: "config" as const,
      reason: "索引配置与当前 Embedding 配置不一致",
      situation: "mismatch",
      said: "已经建立（共 612 块），但用的嵌入模型和现在设置的不一样，需要重建。",
      notSaid: /旧版建的/,
    },
    {
      kind: "chunking" as const,
      reason: "索引是旧的切法建的（按空行分块），段号对不上，需要重建索引",
      situation: "old-chunking",
      said: "已经建立（共 612 块），但这是旧版建的（那时整章算一块），需要重建一次才能按段落找。",
      notSaid: /嵌入模型和现在设置的不一样/,
    },
  ];
  for (const one of MISMATCH_SENTENCES) {
    it(`对不上的是「${one.kind}」：说「${one.said}」，按钮「重建索引」`, async () => {
      await renderSection({ status: [indexStatus({ chunks: 612, mismatch: true, mismatchKind: one.kind, reason: one.reason })] });

      expect(await screen.findByText(one.said)).toBeInTheDocument();
      expect(document.querySelector("[data-index-situation]")?.getAttribute("data-index-situation")).toBe(one.situation);
      expect(screen.getByRole("button", { name: "重建索引" })).toBeInTheDocument();
      expect(screen.queryByText(one.notSaid)).not.toBeInTheDocument();
      expect(screen.queryByText(one.reason)).not.toBeInTheDocument();
    });
  }

  it("回包里没有 `mismatchKind` 就说读不懂，不猜成「两种都不是」", async () => {
    /*
      同 `stale` / `mismatch` 那三个布尔：缺了这一格，凑一份 `null` 出来就是替后端说「不是旧切法」——一份旧切法的索引
      于是又说回「用的嵌入模型和现在设置的不一样」。
    */
    const { mismatchKind: _dropped, ...withoutKind } = indexStatus({ mismatch: true, mismatchKind: "chunking" });
    stubBackend({ statusResponse: () => json(200, withoutKind) });
    render(<EmbeddingSection />);

    expect(await screen.findByText("读不到索引状态：GET /search/index 的响应不是索引状态的形状。")).toBeInTheDocument();
    expect(document.querySelector("[data-index-situation]")).toBeNull();
  });

  it("读不到状态就说读不到，不假装成「还没建索引」", async () => {
    /*
      后端没起来和「这本书还没建索引」在屏幕上必须分得开：前者按一百次「建立索引」
      也没用，后者按一次就好了。
    */
    stubBackend({ statusResponse: () => json(503, { detail: "后端还没起来" }) });
    render(<EmbeddingSection />);

    expect(await screen.findByText("读不到索引状态：后端还没起来")).toBeInTheDocument();
    expect(document.querySelector("[data-index-situation]")).toBeNull();
  });
});

describe("建索引这一下由作者按出来", () => {
  it("光是挂上去只读不写，一次重建都不发", async () => {
    /*
      判据：**不自动重建**。

      那是一次几分钟的作业，烧的是作者自己的算力和额度。打开一次设置面板就悄悄跑一
      遍，他既没同意过也拦不住——而这一段挂在「模型」面板底下，他为了改别的事也会打
      开它。
    */
    const calls = await renderSection();
    await screen.findByText(indexSentence("fresh", 12));

    expect(methodsAndUrls(calls)).toEqual([
      ["GET", "/api/settings/model"],
      ["GET", "/api/search/index"],
    ]);
  });

  /*
    第一次是从无到有，之后每一次都是把整本书重算一遍。两件事花的时间一样，但作者按
    下去之前心里的预期不一样——按钮上那两个字是他唯一的提示。两种读数得各渲染一次，
    所以分成两条：模块级那份设置 store 一个测试里只读一遍，同一条里渲染两次的话，
    第二次拿到的是第一次那份状态。
  */
  it("没建过时按钮说「建立索引」", async () => {
    await renderSection({ status: [indexStatus({ built: false, chunks: 0, indexedRevision: null })] });

    expect(await screen.findByRole("button", { name: "建立索引" })).toBeInTheDocument();
  });

  /*
   * ~~「建过之后按钮说『重建索引』」~~ 2026-09-12 起按钮上的字跟着那一句的状态走：和作品一致是「更新索引」、
   * 作品之后改过是「增量更新」、嵌入模型对不上才是「重建索引」。发的都是同一条 rebuild（后端自己增量）。
   */
  it("建过、和作品一致：按钮说「更新索引」", async () => {
    await renderSection({ status: [indexStatus({ built: true })] });

    expect(await screen.findByRole("button", { name: "更新索引" })).toBeInTheDocument();
  });

  it("建过、作品之后改过：按钮说「增量更新」", async () => {
    await renderSection({ status: [indexStatus({ built: true, stale: true })] });

    expect(await screen.findByRole("button", { name: "增量更新" })).toBeInTheDocument();
  });

  it("建过、嵌入模型对不上：按钮说「重建索引」", async () => {
    await renderSection({ status: [indexStatus({ built: true, mismatch: true, mismatchKind: "config" })] });

    expect(await screen.findByRole("button", { name: "重建索引" })).toBeInTheDocument();
  });

  it("正在建的时候按钮按不动，建完重新问一次后端", async () => {
    /*
      两件事：

      - **按钮在跑着的时候按不动。** 重建是几分钟的活，按钮不变样的话作者会以为没反
        应而再按一次，后端于是同时算两遍同一本书。
      - **建完重新读一次 `GET /search/index`。** 屏幕上那份状态永远是磁盘上那一份，
        不是这一侧从「我刚按过按钮」推出来的：这一次到底建成了几块、落在第几版，只
        有后端知道。
    */
    // 重建那一下停在半路，「正在建」那一态才有得看。
    let release!: (value: Response) => void;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const calls = await renderSection({
      status: [
        indexStatus({ built: false, chunks: 0, indexedRevision: null, currentRevision: 9, reason: "尚未建立索引" }),
        indexStatus({ built: true, chunks: 612, indexedRevision: 9, currentRevision: 9 }),
      ],
      rebuild: () => held,
    });

    fireEvent.click(await screen.findByRole("button", { name: "建立索引" }));

    const running = await screen.findByRole("button", { name: "正在建立索引…" });
    expect(running).toBeDisabled();
    // 按不动就是真的按不动：这一下不该再发一次 POST。
    fireEvent.click(running);
    expect(calls.filter((call) => call.url.endsWith("/rebuild"))).toHaveLength(1);

    release(
      json(200, {
        chunks: 612,
        reused: 0,
        embedded: 612,
        model: EMBED_MODEL,
        profileId: EMBED_PROFILE.id,
        indexedRevision: 9,
      }),
    );

    expect(await screen.findByText(indexSentence("fresh", 612))).toBeInTheDocument();
    expect(methodsAndUrls(calls)).toEqual([
      ["GET", "/api/settings/model"],
      ["GET", "/api/search/index"],
      ["POST", "/api/search/index/rebuild"],
      ["GET", "/api/search/index"],
    ]);
  });

  it("409：还没配嵌入模型，后端那句中文原样贴出来", async () => {
    /*
      判据：把它改成写死的「重建失败」必须红。

      「还没配嵌入模型」这条规则不在这一侧复制一份——按钮不按「配没配」去禁用。所以
      作者按下去之后唯一能告诉他「差在哪儿」的，就是后端这一句。换成通稿，他会去重
      装 ollama，而实际上他只差上面那个下拉没选。
    */
    await renderSection({
      status: [indexStatus({ built: false, chunks: 0, indexedRevision: null, reason: "未配置 Embedding 模型" })],
      rebuild: () => json(409, { detail: "未配置 Embedding 模型" }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "建立索引" }));

    expect(await screen.findByText("没能建立索引：未配置 Embedding 模型")).toBeInTheDocument();
  });

  it("502：服务商那边的原话一个字不改地传上来", async () => {
    /*
      同上，另一半。502 是「打出去了但那边不干」——地址写错、ollama 没起来、模型名拼
      错，三种都长这样，而**只有服务商回的那句原话分得开它们**。
      `writes.ts` 把 502 的 `kind` 改成了 `unreachable`，但 `detail` 是原样留着的；
      这一条守的就是那句 `detail` 有没有一路走到屏幕上。
    */
    await renderSection({
      rebuild: () => json(502, { detail: "嵌入服务返回 404：model 'qwen3-embedding:0.6b' not found" }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "更新索引" }));

    expect(
      await screen.findByText(
        "没能更新索引：嵌入服务返回 404：model 'qwen3-embedding:0.6b' not found",
      ),
    ).toBeInTheDocument();
  });
});

describe("建完那一次的流水：复用了几块、新算了几块", () => {
  /*
    这一格问的是同一件事的三面：**那两个数在不在**、**0 是不是真的 0**、**那一句会
    不会自己走掉**。

    为什么要它。增量重建落地之后，作者按下那颗按钮，快的时候几秒就回来了——快到他
    会怀疑这一次到底动了没有。上面那块状态回答不了：`GET /search/index` 回来的
    `chunks` 是「现在一共几块」，复用的和新算的加在一起，拆不开。分得开这两者的只有
    这一次作业自己回的 `reused` / `embedded`，而作业一结束，后端就不再留着它们了。
  */

  /** 建完那一次的回包。`reused` + `embedded` = `chunks`，照后端的口径。 */
  const rebuilt = (reused: number, embedded: number) =>
    json(200, {
      chunks: reused + embedded,
      reused,
      embedded,
      model: EMBED_MODEL,
      profileId: EMBED_PROFILE.id,
      indexedRevision: 9,
    });

  it("建完之后，复用了几块、新算了几块，两个数都摆出来", async () => {
    /*
      判据：成功那一支不显示这两个数必须红。

      只说「建好了」等于什么都没说——那句话在整本书重算了一遍的时候也是真的。作者要
      判断的恰恰是「刚才那几秒里是不是只算了我改的那一章」，而回答这件事需要两个数
      同时在场：单看「新算 4 块」分不出「全书只有 4 块」和「16 块里只重算了 4 块」。
    */
    await renderSection({
      status: [indexStatus({ chunks: 12 }), indexStatus({ chunks: 16, indexedRevision: 9, currentRevision: 9 })],
      rebuild: () => rebuilt(12, 4),
    });

    fireEvent.click(await screen.findByRole("button", { name: "更新索引" }));

    expect(await screen.findByText("建好了：复用 12 块，新算 4 块。")).toBeInTheDocument();
    // 上面那块状态照旧重读一次，两者说的不是同一件事：那一块是「索引现在什么样」，
    // 这一句是「刚才那一次干了什么」。
    expect(screen.getByText(indexSentence("fresh", 16))).toBeInTheDocument();
  });

  it("后端给的就是 0 的时候，屏幕上就说 0", async () => {
    // 一次全新的索引，`reused` 本来就是 0。这一条和下一条是一对：它证明 0 是个会
    // 真的发生的值，所以缺省成 0 才那么贵。
    await renderSection({
      status: [
        indexStatus({ built: false, chunks: 0, indexedRevision: null, reason: "尚未建立索引" }),
        indexStatus({ chunks: 612, indexedRevision: 9, currentRevision: 9 }),
      ],
      rebuild: () => rebuilt(0, 612),
    });

    fireEvent.click(await screen.findByRole("button", { name: "建立索引" }));

    expect(await screen.findByText("建好了：复用 0 块，新算 612 块。")).toBeInTheDocument();
  });

  it("后端没给这两个数，就说读不懂——不许拿 0 顶上去", async () => {
    /*
      判据：把 `reused` / `embedded` 缺省成 0 必须红，而且要红在**「后端没给」和
      「后端给了 0」分不开**这一句上。

      缺省成 0 之后，这一份缺了字段的回包会在屏幕上长成「建好了：复用 0 块，新算 0
      块。」——一句语法通顺、语义全错的话：它同时宣布了「建好了」和「一块都没算」，
      而真相是这一侧根本不知道后端干了什么。上一条已经证明「复用 0 块」是一句会在
      真实情形下出现的话，所以作者没有任何办法分辨他看到的是哪一种。
    */
    await renderSection({
      rebuild: () =>
        json(200, {
          chunks: 612,
          model: EMBED_MODEL,
          profileId: EMBED_PROFILE.id,
          indexedRevision: 9,
        }),
    });

    fireEvent.click(await screen.findByRole("button", { name: "更新索引" }));

    expect(
      await screen.findByText(
        "没能更新索引：POST /search/index/rebuild 的响应不是重建结果的形状。",
      ),
    ).toBeInTheDocument();
    // 关键的一半：它没有伪装成一次成功的重建。
    expect(screen.queryByText(/复用 0 块/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^建好了/)).not.toBeInTheDocument();
  });

  it("这一句不会自己消失，而且身上一个定时器都没有", async () => {
    /*
      判据：给它加一个 `setTimeout` 必须红。

      和「没能保存：…」那一条同一个道理，理由还更硬一点：那两个数**后端不留第二
      份**。作者按下按钮去倒杯水，回来看到一块空白——他既不知道刚才复用了多少，也
      没有任何地方能再问一遍（`GET /search/index` 只回得出两者之和）。

      断言的不是「它这一帧还在」，是**根本没人给它排过队**：只断言「还在」的话，把
      它改成 30 秒后消失，这条照样绿，而 30 秒后的空白和 3 秒后的空白是同一件事。
    */
    await renderSection({
      status: [indexStatus({ chunks: 12 }), indexStatus({ chunks: 16, indexedRevision: 9, currentRevision: 9 })],
      rebuild: () => rebuilt(12, 4),
    });
    const button = await screen.findByRole("button", { name: "更新索引" });

    /*
      假定时器装在**按下去之前**。那个自我擦除的定时器是在这一次作业里排的：装晚一
      步，它排在真的计时器上，`getTimerCount()` 一个都数不到，这条断言就成了一句永
      远为真的话——先按后装的写法我试过，把 `setTimeout` 加回去它照样绿。

      代价是这一格里不许出现 `findBy` / `waitFor`（RTL 那两个自己要用真计时器）。
      不用它们也到得了：从按下去到那一句出现，中间全是 promise，没有一个定时器，
      `act` 冲一遍就够。
    */
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        fireEvent.click(button);
      });
      expect(screen.getByText("建好了：复用 12 块，新算 4 块。")).toBeInTheDocument();
      expect(vi.getTimerCount()).toBe(0);

      await act(async () => void vi.advanceTimersByTime(600_000));
      expect(screen.getByText("建好了：复用 12 块，新算 4 块。")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * 作者 2026-09-12：「删掉版本，就变成已经建立，需要增量等等描述即可，根据你的实际情况来写，不要写版本号」。
 *
 * 一种状态一句话，**按结构字段拼**（`built` / `stale` / `mismatch`，加上这本书选没选嵌入模型）；按钮上的字跟着
 * 同一个状态走；后端那句 `reason` 不印；版本号一个都不印。「索引损坏」和「没建过」后端给的结构字段一模一样
 * （`built: false`、`chunks: 0`），这一侧不拿后端的原文当判据，两种说同一句（出路也是同一条：建一次）。
 *
 * 每一条最后都过一遍**整族守卫**：这一节渲染出来的字里没有「数字 + 版」这种形状——哪一句把版本号加回来都红。
 */
describe("一种状态一句话，一个版本号都不印", () => {
  const chosen = { embeddingModel: Q_EMBED, embeddingModelStatus: { usable: true, reason: null } };
  const cases: readonly {
    name: string;
    settings: readonly Partial<Settings>[];
    status: SearchIndexStatus;
    situation: IndexSituation;
    button: string;
  }[] = [
    {
      name: "没选嵌入模型",
      settings: [{}],
      status: indexStatus({ built: false, chunks: 0, indexedRevision: null, currentRevision: 35, reason: "未配置 Embedding 模型" }),
      situation: "no-model",
      button: "建立索引",
    },
    {
      name: "选了、没建过",
      settings: [chosen],
      status: indexStatus({ built: false, chunks: 0, indexedRevision: null, currentRevision: 35, reason: "尚未建立索引" }),
      situation: "absent",
      button: "建立索引",
    },
    {
      name: "索引读不出来（损坏）",
      settings: [chosen],
      status: indexStatus({ built: false, chunks: 0, indexedRevision: null, currentRevision: 35, reason: "索引损坏" }),
      situation: "absent",
      button: "建立索引",
    },
    {
      name: "建好了、和作品一致",
      settings: [chosen],
      status: indexStatus({ chunks: 612, indexedRevision: 35, currentRevision: 35 }),
      situation: "fresh",
      button: "更新索引",
    },
    {
      name: "建好了、作品之后改过",
      settings: [chosen],
      status: indexStatus({ chunks: 612, indexedRevision: 30, currentRevision: 35, stale: true, reason: "作品已变更，需要重建索引" }),
      situation: "stale",
      button: "增量更新",
    },
    {
      name: "嵌入模型和现在设置的不一样",
      settings: [chosen],
      status: indexStatus({ chunks: 612, mismatch: true, mismatchKind: "config", reason: "索引配置与当前 Embedding 配置不一致" }),
      situation: "mismatch",
      button: "重建索引",
    },
    {
      name: "建索引用的那一档服务商档案已经不在了",
      settings: [chosen],
      status: indexStatus({ chunks: 612, mismatch: true, mismatchKind: "config", reason: "向量索引用的那个服务商档案已经不在了" }),
      situation: "mismatch",
      button: "重建索引",
    },
    {
      name: "旧版建的（那时整章算一块）",
      settings: [chosen],
      status: indexStatus({ chunks: 1800, mismatch: true, mismatchKind: "chunking", reason: "索引是旧的切法建的（按空行分块），段号对不上，需要重建索引" }),
      situation: "old-chunking",
      button: "重建索引",
    },
    {
      name: "旧版建的、作品之后也改过",
      settings: [chosen],
      status: indexStatus({ chunks: 1800, indexedRevision: 30, currentRevision: 35, stale: true, mismatch: true, mismatchKind: "chunking", reason: "索引是旧的切法建的（按空行分块），段号对不上，需要重建索引" }),
      situation: "old-chunking",
      button: "重建索引",
    },
  ];

  for (const one of cases) {
    it(`${one.name}：屏幕上是那一句，按钮说「${one.button}」，后端那句不印，没有版本号`, async () => {
      await renderSection({ settings: one.settings, status: [one.status] });

      expect(await screen.findByText(indexSentence(one.situation, one.status.chunks))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: one.button })).toBeInTheDocument();
      if (one.status.reason !== null) {
        expect(screen.queryByText(one.status.reason)).not.toBeInTheDocument();
      }
      // 整族守卫：数字 + 版。
      expect(document.body.textContent ?? "").not.toMatch(/\d+\s*版/);
    });
  }

  it("作品之后改过时说的是「需要增量更新」，不是「和作品一致」", async () => {
    await renderSection({ settings: [chosen], status: [indexStatus({ stale: true })] });

    const said = await screen.findByText(indexSentence("stale", 12));
    expect(said.textContent).toContain("需要增量更新");
    expect(said.textContent).not.toContain("和作品一致");
  });
});
