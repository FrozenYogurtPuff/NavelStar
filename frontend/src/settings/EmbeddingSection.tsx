import { useEffect, useState } from "react";
import { saveEmbeddingModel } from "../api/settings";
import { fetchIndexStatus, rebuildSearchIndex, type SearchIndexStatus } from "../api/searchIndex";
import {
  EMBEDDING_PURPOSE,
  EMBEDDING_SCOPE_NOTE,
  embeddingEndpoint,
  indexActionLabel,
  indexProfileName,
  indexSentence,
  indexSituation,
  NO_MODELS_FOR_EMBEDDING,
  REBUILD_TAKES_MINUTES,
  rebuildLedgerLine,
} from "./panel";
import { reloadModelSettings, useModelSettings } from "./store";

/**
 * 「模型」面板最下面那一段：**嵌入模型，和那本书的向量索引。**
 *
 * 为什么它在这儿而不是自成一类：作者要配的两件事（对话用哪个模型、嵌入用哪个模型）
 * 列的是**同一张表**，而且他多半得把它们指到两个不同的档案上——他的对话在 DeepSeek，
 * DeepSeek 那把 key 打 `/v1/embeddings` 实测 404，嵌入只能落在本机 ollama。分成两类
 * 之后这两个选择再也不会同框出现，而「它们不是一回事」正是他必须一眼看见的事。
 * `SETTINGS_CATEGORIES` 因此一个字没动。
 *
 * 六件在这一段上必须一直成立的事：
 *
 * - ~~**`reason` 原样显示，一个字不许改写。** 用不了有六种原因（没配模型 / 还没建 /
 *   索引损坏 / 那一档没了 / 配置对不上 / 作品变了），只有后端分得清是哪一种。前端
 *   再编一套，屏幕上就并存着两个说法。~~
 *   作者 2026-09-12 对着这一节里那句「作品现在是第 35 版」：「删掉版本，就变成已经建立，需要增量等等描述即可，根据你的实际情况来写，不要写版本号」。从此这一节**按结构字段拼一句人话**（`panel.ts` 的 `indexSituation` / `indexSentence`），
 *   后端那句 `reason` 不再印——「并存两个说法」这条理由反过来成立了：留着它，屏幕上就有后端那句「需要重建
 *   索引」和这一句「需要增量更新」两种说法。
 * - **`stale` 和 `mismatch` 是后端的结论，照抄。** payload 里 `indexedRevision` 和
 *   `currentRevision` 都在，写一句 `!==` 的诱惑很大——那是错的~~：两个数是**给作者看
 *   的凭据**，不是给代码比的~~（两个数 2026-09-12 起都不上屏了；不拿它们比的理由照旧，见
 *   `api/searchIndex.ts` 顶上那段）。
 * - **`model` 和 `profileId` 是两个字段，不许拼成一个。** 屏幕上要能看出「这份索引
 *   是哪一档的哪个模型建的」——那是作者分得清 ollama 和 DeepSeek 的唯一线索。
 * - **`chunks` ~~和 `indexedRevision`~~ 不许藏。** 建完之后作者要能确认这一次真的动了：
 *   ~~段数和版本号是他手上仅有的两个凭据。~~ 作者 2026-09-12 推翻了版本号那一半（「不要写版本号」）。
 *   剩下的凭据是块数（那一句里的「共 N 块」，~~「共 N 段」~~ 10-26 起一块是连续几段）和建完那一次的流水
 *   （「复用几块、新算几块」，下一条）：增量更新之后块数对得上、流水里「新算」只是改过的那几块，作者就知道这一次真的动了。
 * - **建完那一次的 `reused` / `embedded` 也不许藏，而且不许让它自己消失。** 上一条
 *   两个数说的是「索引现在什么样」，这两个说的是「刚才那几分钟里干了什么」——增量
 *   重建有没有生效，只有它们回答得了，而作业一结束就再也问不到了。
 * - **不自动重建。** 这一段里没有任何一条路会自己发 `POST …/rebuild`：那是一次几分
 *   钟的作业，还要花作者自己的算力和额度。打开一次设置面板就悄悄跑一遍，他既没同意
 *   过也拦不住。
 * - **建完重新读一次后端。** 界面上那份状态永远是磁盘上那一份，不是这一侧从「我刚
 *   按过按钮」推出来的。
 */

type IndexState =
  | { state: "loading" }
  | { state: "ready"; status: SearchIndexStatus }
  | { state: "failed"; detail: string };

/**
 * 重建那一下。**「失败」这一支没有定时器**，和保存那句一样：一句会自己消失的报错，
 * 作者回头看到的是一块空白，他会把它读成「建好了」。
 *
 * **「建好了」这一支也没有定时器**，同一条理由再走一遍：那一句里的两个数是这次作业
 * 唯一的凭据，后端不留第二份，`GET /search/index` 回来的 `chunks` 是两者之和、拆不
 * 开。让它几秒后自己消失，等于作者去倒杯水回来就永远拿不到这两个数了。它待到下一次
 * 重建把它换掉为止。
 */
type Rebuilding =
  | { state: "idle" }
  | { state: "running" }
  | { state: "done"; reused: number; embedded: number }
  /** `action` 是按下那一刻按钮上的字（「建立索引」「增量更新」……），失败那句用它开头。 */
  | { state: "failed"; detail: string; action: string };

/** 换嵌入模型那一下。同上，失败那句留着。 */
type Choosing = { state: "idle" } | { state: "saving" } | { state: "failed"; detail: string };

export function EmbeddingSection() {
  const snapshot = useModelSettings();
  const load = snapshot.state === "ready" ? snapshot.settings : null;

  const [index, setIndex] = useState<IndexState>({ state: "loading" });
  const [rebuilding, setRebuilding] = useState<Rebuilding>({ state: "idle" });
  const [choosing, setChoosing] = useState<Choosing>({ state: "idle" });

  /*
    作者刚选下去、后端还没确认的那一个。和 `AgentPicker` 里的 `pending` 同一条路：
    只活在这个组件里，**不写回共用的那一份**——共用的那一份是「后端上一次说的」，
    混进一个还没落库的选择，别的订阅者就分不出哪些是事实。读到一份新的就作废。
  */
  const [pending, setPending] = useState<string | null>(null);
  useEffect(() => {
    setPending(null);
  }, [load]);

  /*
    **只读，不建。** 这个函数是这一段里唯一自动跑的那条路：挂载时读一次状态，
    以及每一次作者自己动过之后再读一次。它一个 `POST` 都不发。
  */
  const readStatus = async () => {
    const result = await fetchIndexStatus();
    setIndex(
      result.ok
        ? { state: "ready", status: result.status }
        : { state: "failed", detail: result.failure.detail },
    );
  };

  useEffect(() => {
    void readStatus();
  }, []);

  /*
    换这本书的嵌入模型。

    写成之后**两件事都要重读**：共用的那一份设置（`embeddingModelStatus` 会变），
    以及索引状态（换了模型，后端的 `mismatch` 立刻变成真——而那句「索引配置与当前
    Embedding 配置不一致」正是作者接下来该看见的话）。少读后面这一次，他会以为刚
    选的模型已经生效，而磁盘上那份索引还是用旧模型建的。
  */
  const choose = async (next: string | null) => {
    if (choosing.state === "saving") return;
    setPending(next);
    setChoosing({ state: "saving" });
    const result = await saveEmbeddingModel(next);
    if (!result.ok) {
      // 没存进去就把下拉退回去，别让作者以为已经换了。
      setPending(null);
      setChoosing({ state: "failed", detail: result.failure.detail });
      return;
    }
    setChoosing({ state: "idle" });
    await reloadModelSettings();
    await readStatus();
  };

  /*
    建一次索引。**只有作者按下那颗按钮才会走到这儿。**

    「还没配嵌入模型」这条规则不在这一侧复制一份：按钮不按「配没配」去禁用，后端的
    409 会带一句中文回来，原样显示。复制一份，规则改了这边不知道，作者看到的是两个
    不一致的说法——和「至少要留一个档案」那条同一个道理。

    不管成败都重新读一次状态：一次失败的重建有没有动过磁盘上那一份，**这一侧不知道，
    也不该猜**。屏幕上那份状态从头到尾都是后端说的那一份。
  */
  const rebuild = async () => {
    if (rebuilding.state === "running") return;
    const action = indexActionLabel(situation, false);
    setRebuilding({ state: "running" });
    const result = await rebuildSearchIndex();
    setRebuilding(
      result.ok
        ? { state: "done", reused: result.reused, embedded: result.embedded }
        : { state: "failed", detail: result.failure.detail, action },
    );
    await readStatus();
  };

  const embedding = pending === null ? (load?.embeddingModel ?? null) : pending;
  /*
    落库的那个不在 `models` 里也要出现在下拉里，否则下拉显示成空白，作者看不出这本书
    钉在哪个嵌入模型上，一碰就等于换掉了它。标签是**后端那一句**（`embeddingModelStatus`），
    空的时候退到把存着的那个字符串原样显示——那仍然是数据。和 `AgentPicker` 同一条。
  */
  const orphan =
    load !== null && embedding !== null && !load.models.some((one) => one.qualified === embedding)
      ? embedding
      : null;
  const orphanLabel = load?.embeddingModelStatus.reason ?? orphan;
  const endpoint = embeddingEndpoint(embedding, load?.models ?? [], load?.profiles ?? []);
  /*
    这一本书的索引现在是哪一种情况：只看结构字段（见 `panel.ts` 的 `indexSituation`）。「没选嵌入模型」看的是
    **后端确认过的**那一个（`load.embeddingModel`），不是下拉里刚点下去、还没落库的那个——状态本来就会在落库
    之后重读一次。设置还没读到时是 `undefined`：没读到不等于没选。
  */
  const situation =
    index.state === "ready"
      ? indexSituation(index.status, load === null ? undefined : load.embeddingModel)
      : null;

  return (
    <div className="border-t border-[#e1d8ce] pt-4">
      <div className="mb-1.5 text-[13px] font-medium text-[#3f3934]">向量检索</div>
      {/* 嵌入模型管什么、花不花额度（单子 1c：同一页上对话 / 嵌入 / 索引三样模型各一句话）。 */}
      <p className="mb-1 text-[12px] leading-5 text-[#a09585]">{EMBEDDING_PURPOSE}</p>

      {/*
        作用域那句话在**这一段的开头**，在作者做出选择之前。放到下面去，他是选完才
        读到「这只对这一本书生效」的。
      */}
      <p className="mb-3 text-[12px] leading-5 text-[#a09585]">{EMBEDDING_SCOPE_NOTE}</p>

      {load !== null &&
        (load.models.length === 0 ? (
          /* 空下拉框在作者眼里是坏了，不是没配。 */
          <p className="text-[13px] leading-5 text-[#a1968b]">{NO_MODELS_FOR_EMBEDDING}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5">
              <span className="sr-only">嵌入模型</span>
              <select
                aria-label="嵌入模型"
                value={embedding ?? ""}
                disabled={choosing.state === "saving"}
                onChange={(event) =>
                  void choose(event.target.value === "" ? null : event.target.value)
                }
                className="max-w-[220px] rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[13px] text-[#3f3934]"
              >
                <option value="">不用嵌入</option>
                {load.models.map((one) => (
                  /*
                    和「这本书用哪个模型」**同一张表、同一套显示规则**：`value` 是
                    `qualified`（发出去的就是它），屏幕上是后端分好的两个字段。这一侧
                    不切那个字符串——作者的嵌入模型正是 `qwen3-embedding:0.6b`，
                    `split(":")` 之后屏幕上少半截。
                  */
                  <option key={one.qualified} value={one.qualified}>
                    {one.providerName} · {one.model}
                  </option>
                ))}
                {orphan !== null && <option value={orphan}>{orphanLabel}</option>}
              </select>
            </label>
            {/*
              **选中那一档的地址摆在旁边。** 两个下拉长得一模一样、列的是同一张表，
              光看「档案名 · 模型名」作者分不出请求最后打到哪儿去；而他今晚要确认的
              恰恰就是这一件事——嵌入没有走 DeepSeek。
            */}
            {endpoint !== null && (
              <span className="text-[12px] text-[#8d8277]">嵌入请求发往：{endpoint}</span>
            )}
          </div>
        ))}

      {choosing.state === "failed" && (
        <p role="status" className="mt-2 text-[13px] leading-5 text-[#9a5a00]">
          没能换嵌入模型：{choosing.detail}
        </p>
      )}

      <div className="mt-3 space-y-1 text-[12px] leading-5 text-[#8d8277]">
        {index.state === "loading" && <p>正在读索引状态…</p>}

        {index.state === "failed" && (
          <p role="status" className="text-[#9a5a00]">
            读不到索引状态：{index.detail}
          </p>
        )}

        {index.state === "ready" && (
          <>
            {/*
              ~~`已建 N 段` / `还没有索引`、「已过期」「配置对不上」两枚小字、后端那句 `reason` 原样。~~
              作者 2026-09-12 对着这一节里那句「作品现在是第 35 版」：「删掉版本，就变成已经建立，需要增量等等描述即可，根据你的实际情况来写，不要写版本号」。三样换成**一句**，按结构字段拼（`indexSentence`）：版本号一个不印，后端那句也不印——
              留着它，屏幕上就有「需要重建索引」和「需要增量更新」两种说法。要作者动手的几种用提示色。
            */}
            {situation !== null && (
              <p
                data-index-situation={situation}
                className={situation === "fresh" ? "text-[#5c554e]" : "text-[#9a5a00]"}
              >
                {indexSentence(situation, index.status.chunks)}
              </p>
            )}

            {/*
              这份索引是谁建的：**两个字段，两行。** 拼成一个之后，作者认得的那个档案名
              （「自建 Ollama」）就变回了 `profile-a`，而模型名自己带的冒号谁也拆不回来。
            */}
            {indexProfileName(index.status.profileId, load?.profiles ?? []) !== null && (
              <p>{`建索引的档案：${indexProfileName(index.status.profileId, load?.profiles ?? [])}`}</p>
            )}
            {index.status.model !== null && <p>{`建索引的模型：${index.status.model}`}</p>}

            {/*
              ~~两个版本号**各自一行摆着**，谁也不减谁。它们是给作者看的凭据：建完之后这两个数对上了，他才知道
              这一次真的动了。~~ 作者 2026-09-12：「不要写版本号」。「这一次真的动了」改由上面那一句里的段数和建完
              那一次的流水来说，见文件头。
            */}
          </>
        )}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void rebuild()}
          /*
            只在跑着的时候按不动。**不按「配没配好嵌入模型」去禁用**：那条规则在后端，
            它会回 409 带一句中文——一个按不动又不说为什么的按钮，作者只会以为界面坏了。
          */
          disabled={rebuilding.state === "running"}
          className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
        >
          {indexActionLabel(situation, rebuilding.state === "running")}
        </button>
        <span className="text-[12px] leading-5 text-[#a09585]">{REBUILD_TAKES_MINUTES}</span>
      </div>

      {rebuilding.state === "done" && (
        /*
          建完那一次的流水。**它不会自己消失**，见 `Rebuilding` 的抬头。上面那块状态
          是重新读回来的实况（几段~~、第几版~~），这一句说的是这一次作业本身，两者不重复。
        */
        <p role="status" className="mt-2 text-[13px] leading-5 text-[#5c554e]">
          {rebuildLedgerLine(rebuilding.reused, rebuilding.embedded)}
        </p>
      )}

      {rebuilding.state === "failed" && (
        /* 409 / 502 后端都带一句中文回来，**原样**贴在这儿。不写死「重建失败」。 */
        <p role="status" className="mt-2 text-[13px] leading-5 text-[#9a5a00]">
          {`没能${rebuilding.action}：${rebuilding.detail}`}
        </p>
      )}
    </div>
  );
}
