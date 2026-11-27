import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FailureDetail } from "../agent/FailureDetail";
import {
  fetchOrganizerStatus,
  pauseOrganizer,
  rebuildOrganizer,
  resumeOrganizer,
  type OrganizerStatus,
  type OrganizerStatusLoad,
} from "../api/organizer";
import { REASONING_EFFORTS, saveOrganizerModel, type ReasoningEffort } from "../api/settings";
import { chapterHeading } from "../model";
import { useOptionalSession } from "../session";
import { EffortSlider } from "./EffortSlider";
import { IndexViewer, type BookChapter } from "./IndexViewer";
import {
  INDEX_BOOK_BOUND_ON_HOME,
  INDEX_EFFORT_UNSET,
  INDEX_LAYER_TITLE,
  INDEX_MODEL_NONE,
  INDEX_PURPOSE,
  ledgerErrorLine,
  modelEndpoint,
  NO_INDEX_MODEL,
  NO_MODELS_TO_CHOOSE,
  ORGANIZER_POLL_MS,
  organizerActivityLine,
  organizerCountsLine,
  organizerTimeLabel,
  pendingCharsLine,
  rebuildConfirmLine,
  type SettingsScope,
} from "./panel";
import { reloadModelSettings, useModelSettings } from "./store";
import { useBookElsewhere } from "../session";
import { elsewhereStep } from "../bookReadOnly";

/**
 * 「模型」面板里「索引层」那一节（作者 10-26：「添加一个整理模型，在设置里需要指定。整理出来的内容用户能翻看，但是目前仅只读即可，也要显示进度」；
 * 改名「索引模型」「索引层」）。摆在「对话模型」那一句下面（~~「向量检索」下面、三样模型~~：第 2f 步删了嵌入模型），各一句话说清管什么。
 *
 * 几件这一节必须一直成立的事：
 *
 * - **没指定索引模型就明说「还没指定索引模型，索引不会开始」**（`NO_INDEX_MODEL`）。下拉的缺省是「不指定」，不替作者预选，也不拿对话模型顶
 *   （后端同样不顶，be 1a 刀 K3）。
 * - **选模型照对话模型那一套**：列的是后端摊平的那张表（`models`），发出去的是限定名，屏幕上是「档案名 · 模型名」；落库的那个不在表里也照实
 *   列出来、标签用后端那一句（同 `AgentPicker`；~~`EmbeddingSection`~~ 第 2f 步删了）。思考深度用同一颗滑动条（`EffortSlider`），多一档「不指定」（`INDEX_EFFORT_UNSET`）。
 * - **进度那几个数照回包画**：「已索引 N / M 章」是后端那一句（`progress`），过期 / 待索引 / 失败的章数、正在索引第几章、待索引的字数、最近一次
 *   错误都是后端的数，这一侧不从章列表里再数一遍。
 * - **进度会动**：挂着的时候每 `ORGANIZER_POLL_MS` 问一次；关了设置、换到别的分类，这一节卸掉，定时器跟着收，**一次都不再问**。
 * - **「全部重建」先确认**，确认那一句说清会重新花一遍额度（`rebuildConfirmLine`）。暂停 / 继续不用确认：都能一键退回去。
 * - **主页上**（没有打开的书）只摆索引模型的选择：它跟人走（全局设置），进度和翻看跟书走，说一句什么时候能看。主页上不问进度。
 */

type Progress =
  | { state: "loading" }
  | { state: "ready"; status: OrganizerStatus }
  | { state: "failed"; detail: string };

type Action = "pause" | "resume" | "rebuild";

const ACTION_LABELS: Record<Action, string> = { pause: "暂停索引", resume: "继续索引", rebuild: "全部重建" };

/** 那三颗按钮的一次。失败那句留着（~~同 `EmbeddingSection`~~，那一节第 2f 步删了：一句会自己消失的报错，作者回头看到的是一块空白）。 */
type Acting = { state: "idle" } | { state: "busy"; action: Action } | { state: "failed"; action: Action; detail: string };

/** 换索引模型 / 思考深度那一下。 */
type Choosing = { state: "idle" } | { state: "saving" } | { state: "failed"; detail: string };

/** 要写回去的那一格。 */
type Choice = { model: string | null; reasoningEffort: ReasoningEffort | null };

/** 存着的思考深度在滑动条上停在哪：五档之一照停；`null` 和认不出的旧值都停在「不指定」（认不出的后端也不收，动一下就写回 `null` 或五档之一）。 */
function effortOf(stored: string | null): ReasoningEffort | null {
  return stored !== null && (REASONING_EFFORTS as readonly string[]).includes(stored) ? (stored as ReasoningEffort) : null;
}

export function IndexSection({ scope = "work", onLeave }: { scope?: SettingsScope; onLeave?: () => void }) {
  const snapshot = useModelSettings();
  const load = snapshot.state === "ready" ? snapshot.settings : null;

  /*
    作者刚选下去、后端还没确认的那一个，同 `AgentPicker` 的 `pending`（~~`EmbeddingSection` 那一份~~ 第 2f 步删了）：只活在这里，不写回共用的那一份；读到一份新的就作废。
  */
  const [pending, setPending] = useState<Choice | null>(null);
  useEffect(() => {
    setPending(null);
  }, [load]);
  const [choosing, setChoosing] = useState<Choosing>({ state: "idle" });

  const [progress, setProgress] = useState<Progress>({ state: "loading" });
  const [acting, setActing] = useState<Acting>({ state: "idle" });
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState(false);
  const closeViewer = useCallback(() => setViewing(false), []);

  /*
    读进度：每一次拿一个号，回来时不是最新的就扔掉——三颗按钮回来的那一份比它之前发出去、晚回来的那次轮询新，不许被盖回去。
    「还在不在」那一格在挂上时置真（StrictMode 下先卸再挂，只在卸载时置 false 的话它会一直是 false）。
  */
  const ticket = useRef(0);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const readStatus = useCallback(async () => {
    const mine = ++ticket.current;
    const result = await fetchOrganizerStatus();
    if (!alive.current || mine !== ticket.current) return;
    setProgress(result.ok ? { state: "ready", status: result.status } : { state: "failed", detail: result.failure.detail });
  }, []);

  /*
    挂着就轮询：读完一次，等 `ORGANIZER_POLL_MS` 再读下一次（不是 `setInterval`：后端慢的时候不叠着发）。卸掉（关了设置、换了分类）就收，
    路上那一次回来也不再排下一次。主页上不问：那里没有打开的书。
  */
  useEffect(() => {
    if (scope !== "work") return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      await readStatus();
      if (stopped) return;
      timer = setTimeout(() => void tick(), ORGANIZER_POLL_MS);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [scope, readStatus]);

  const act = async (action: Action, run: () => Promise<OrganizerStatusLoad>) => {
    if (acting.state === "busy") return;
    setConfirming(false);
    setActing({ state: "busy", action });
    const mine = ++ticket.current;
    const result = await run();
    if (!alive.current) return;
    if (!result.ok) {
      setActing({ state: "failed", action, detail: result.failure.detail });
      return;
    }
    if (mine === ticket.current) setProgress({ state: "ready", status: result.status });
    setActing({ state: "idle" });
  };

  /*
    换索引模型（或者它的思考深度）。写成之后两件事都重读：共用的那一份设置（`organizerModelStatus` 会变），和进度（指定了 / 清掉了，
    「还没指定」那一句、`modelConfigured` 跟着变）。

    **一笔一笔排着发、后选的为准**，同 `AgentPicker` 的 `commit`：滑动条保存中不锁（`EffortSlider` 那一条），键盘连拨两格就是接连两笔——
    在路上的那一笔回来之前又来一笔，前一笔要是还没发就不发了，发了的也不再替它重读（重读交给最后那一笔）。
  */
  const latest = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const choose = (next: Choice) => {
    const mine = ++latest.current;
    setPending(next);
    setChoosing({ state: "saving" });
    queue.current = queue.current.then(async () => {
      if (mine !== latest.current) return;
      const result = await saveOrganizerModel(next);
      if (!alive.current || mine !== latest.current) return;
      if (!result.ok) {
        // 没存进去就退回去，别让作者以为已经换了。
        setPending(null);
        setChoosing({ state: "failed", detail: result.failure.detail });
        return;
      }
      setChoosing({ state: "idle" });
      await reloadModelSettings();
      if (scope === "work") await readStatus();
    });
  };

  const model = pending === null ? (load?.organizerModel ?? null) : pending.model;
  const effort = pending === null ? effortOf(load?.organizerReasoningEffort ?? null) : pending.reasoningEffort;
  const orphan = load !== null && model !== null && !load.models.some((one) => one.qualified === model) ? model : null;
  const orphanLabel = load?.organizerModelStatus.reason ?? orphan;
  const endpoint = modelEndpoint(model, load?.models ?? [], load?.profiles ?? []);
  /*
    「还没指定」/「用不了」那一句看的是**后端确认过的**那一个（`load`），不是下拉里刚点下去、还没落库的那个。设置还没读到时不说：没读到不等于没指定。
  */
  const modelLine =
    load === null ? null : load.organizerModel === null ? NO_INDEX_MODEL : load.organizerModelStatus.usable ? null : load.organizerModelStatus.reason;

  /*
    搜章名用的那张表：打开着的书的章，按全书第几章（同章树，`chapterHeading`）。没有会话（单测、主页）就是 `null`，翻看那一窗不给搜。
  */
  const session = useOptionalSession();
  const work = session?.planWork ?? null;
  const book = useMemo<BookChapter[] | null>(() => {
    if (work === null) return null;
    return work.chapters
      .map((chapter) => ({ id: chapter.id, number: Number(chapterHeading(work, chapter.id).number), title: chapter.title }))
      .filter((one) => Number.isInteger(one.number) && one.number > 0)
      .sort((a, b) => a.number - b.number);
  }, [work]);

  const status = progress.state === "ready" ? progress.status : null;
  const activity = status === null || !status.modelConfigured || !status.modelStatus.usable ? null : organizerActivityLine(status);
  const charsLine = status === null ? null : pendingCharsLine(status.pendingChars);
  const halted = status !== null && (status.paused || status.blocked !== null);
  const busy = acting.state === "busy";
  // 这一页只能看（单子 order-fix-readonly-import）：暂停、继续、重建动的是开着的这本书的索引，按不下去；「查看」照常。
  const elsewhere = useBookElsewhere();
  const writeOff = busy || elsewhere;
  const writeTitle = elsewhere ? elsewhereStep("暂停、继续或重建索引") : undefined;
  const button =
    "shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)";

  return (
    <div data-index-layer-section="" className="border-t border-(color:--c-e1d8ce) pt-4">
      <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">{INDEX_LAYER_TITLE}</div>
      <p className="mb-3 text-[12px] leading-5 text-(color:--c-978c82)">{INDEX_PURPOSE}</p>

      {load !== null &&
        (load.models.length === 0 ? (
          <p className="text-[13px] leading-5 text-(color:--c-978c82)">{NO_MODELS_TO_CHOOSE}</p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span className="text-[12px] text-(color:--c-8d8277)">索引模型</span>
                <select
                  aria-label="索引模型"
                  value={model ?? ""}
                  disabled={choosing.state === "saving"}
                  onChange={(event) => choose({ model: event.target.value === "" ? null : event.target.value, reasoningEffort: effort })}
                  className="max-w-[220px] rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[13px] text-(color:--c-3f3934)"
                >
                  <option value="">{INDEX_MODEL_NONE}</option>
                  {load.models.map((one) => (
                    // 同对话那个下拉（~~和嵌入那个~~，第 2f 步删了）：`value` 是限定名，屏幕上是后端分好的两个字段，这一侧不切那个字符串。
                    <option key={one.qualified} value={one.qualified}>
                      {one.providerName} · {one.model}
                    </option>
                  ))}
                  {orphan !== null && <option value={orphan}>{orphanLabel}</option>}
                </select>
              </label>
              {endpoint !== null && <span className="text-[12px] text-(color:--c-8d8277)">索引请求发往：{endpoint}</span>}
            </div>
            {/* 思考深度只在指定了模型时有：清掉模型时后端整格拿掉，思考深度跟着没了。这一行另起，浮层贴左往右长，不出设置框。 */}
            {model !== null && (
              <div className="flex items-center gap-1.5">
                <span className="text-[12px] text-(color:--c-8d8277)">思考深度</span>
                <EffortSlider
                  value={effort}
                  saving={choosing.state === "saving"}
                  inline={false}
                  unset={INDEX_EFFORT_UNSET}
                  name="索引模型的思考深度"
                  align="left"
                  onCommit={(next) => choose({ model, reasoningEffort: next })}
                />
              </div>
            )}
          </div>
        ))}

      {choosing.state === "failed" && (
        <p role="status" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          没能换索引模型：{choosing.detail}
        </p>
      )}

      {modelLine !== null && (
        <p data-index-model-line="" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          {modelLine}
        </p>
      )}

      {scope === "home" ? (
        <p className="mt-3 text-[12px] leading-5 text-(color:--c-978c82)">{INDEX_BOOK_BOUND_ON_HOME}</p>
      ) : (
        <>
          <div data-organizer-progress="" className="mt-3 space-y-1 text-[12px] leading-5 text-(color:--c-8d8277)">
            {progress.state === "loading" && <p>正在读索引进度…</p>}
            {progress.state === "failed" && (
              <p role="status" className="text-(color:--c-9a5a00)">
                读不到索引进度：{progress.detail}
              </p>
            )}
            {status !== null && (
              <>
                <p data-organizer-progress-line="" className="text-[13px] text-(color:--c-3f3934)">
                  {status.progress}
                </p>
                {/* 账、地图那两行（第 2d 步）：「账记到第 N 章」/「账还没开始记」、「地图做了 d / t 段」，后端拼好的原样。 */}
                <p data-organizer-threads-progress="">{status.threads.progress}</p>
                <p data-organizer-map-progress="">{status.map.progress}</p>
                {status.threads.lastError !== null && (
                  <div data-organizer-threads-error="" className="text-(color:--c-9a5a00)">
                    <p>{ledgerErrorLine(status.threads.lastError.message)}</p>
                    <FailureDetail detail={status.threads.lastError.detail} />
                  </div>
                )}
                <p data-organizer-counts="">{organizerCountsLine(status)}</p>
                {activity !== null && (
                  <p data-organizer-activity="" className={halted ? "text-(color:--c-9a5a00)" : undefined}>
                    {activity}
                  </p>
                )}
                {/* 暂停着又出错停下了：后端的 `reason` 说的是暂停，停下那一句另起一行，点「继续」两样一起解。 */}
                {status.paused && status.blocked !== null && <p className="text-(color:--c-9a5a00)">{status.blocked.message}</p>}
                {charsLine !== null && <p data-organizer-pending-chars="">{charsLine}</p>}
                {status.lastError !== null && (
                  <div data-organizer-last-error="">
                    <p>
                      {`最近一次出错（「${status.lastError.title}」${status.lastError.at === null ? "" : `，${organizerTimeLabel(status.lastError.at)}`}）：${status.lastError.message}`}
                    </p>
                    <FailureDetail detail={status.lastError.detail} />
                  </div>
                )}
              </>
            )}
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-2">
            {/*
              暂停 / 继续、全部重建只在指定了索引模型时有：没有模型时什么都不会跑，「暂停」按了也看不出区别；「全部重建」会清掉已有的结果却
              没有模型重做。翻看一直在：清掉模型之前索引好的那些照样翻得到。
            */}
            {status !== null && status.modelConfigured && (
              <>
                {halted ? (
                  <button type="button" className={button} disabled={writeOff} title={writeTitle} onClick={() => void act("resume", resumeOrganizer)}>
                    {ACTION_LABELS.resume}
                  </button>
                ) : (
                  <button type="button" className={button} disabled={writeOff} title={writeTitle} onClick={() => void act("pause", pauseOrganizer)}>
                    {ACTION_LABELS.pause}
                  </button>
                )}
                <button type="button" className={button} disabled={writeOff || confirming} title={writeTitle} onClick={() => setConfirming(true)}>
                  {ACTION_LABELS.rebuild}
                </button>
              </>
            )}
            <button type="button" className={button} onClick={() => setViewing(true)}>
              翻看{INDEX_LAYER_TITLE}
            </button>
          </div>

          {confirming && status !== null && (
            <div data-organizer-rebuild-confirm="" className="mt-2 rounded-lg bg-(color:--c-fdf1e6) px-3 py-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
              <p>{rebuildConfirmLine(status)}</p>
              <div className="mt-2 flex items-center gap-2">
                <button type="button" className={button} disabled={writeOff} title={writeTitle} onClick={() => void act("rebuild", rebuildOrganizer)}>
                  确定全部重建
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="rounded-lg px-3 py-1.5 text-[12px] text-(color:--c-8a8078) transition hover:text-(color:--c-5c554e)"
                >
                  不重建了
                </button>
              </div>
            </div>
          )}

          {acting.state === "failed" && (
            <p role="status" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
              {`没能${ACTION_LABELS[acting.action]}：${acting.detail}`}
            </p>
          )}

          {viewing && <IndexViewer status={status} book={book} onClose={closeViewer} onLeave={onLeave} />}
        </>
      )}
    </div>
  );
}
