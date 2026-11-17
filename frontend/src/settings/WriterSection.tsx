import { useEffect, useRef, useState } from "react";
import { REASONING_EFFORTS, saveWriterModel, type ReasoningEffort } from "../api/settings";
import { EffortSlider } from "./EffortSlider";
import { modelEndpoint, NO_MODELS_TO_CHOOSE, WRITER_EFFORT_UNSET, WRITER_MODEL_NONE, WRITER_PURPOSE, WRITER_TITLE } from "./panel";
import { reloadModelSettings, useModelSettings } from "./store";

/**
 * 「模型」面板里「正文模型」那一节（作者 10-26，调研 `docs/调研-正文模型与交接-20261026.md` 第 2 步），摆在「对话模型」那一句和「索引层」之间：
 * 写正文是对话那一轮里的一步，挨着对话模型说。
 *
 * - **不选是正常的一种**，不是「还没配」：下拉的缺省是「不选（用对话模型写）」（`WRITER_MODEL_NONE`），不替作者预选；后端这时回
 *   `writerModelStatus: {usable: true, reason: null}`，这一节不印一句警告（同日改，作者：不选也走交接，用这一轮的对话模型写）。
 * - **选了却用不了**（档案删了 / 停用了 / 模型没勾）：后端那一句原样（`writerModelStatus.reason`），一个字不改写。后端这时不写、也不悄悄换成对话模型，
 *   作者在这里看得出来（作者 10-15：「看似生效实则还在用之前模型」）。落库的那个不在表里也照实列出来，标签用后端那一句（同 `IndexSection`）。
 * - **选模型、思考深度照索引模型那一套**（`IndexSection` 的 `choose`）：后端摊平的那张表、限定名、一笔一笔排着发、后选的为准；思考深度同一颗滑动条，
 *   多一档「不指定」（`WRITER_EFFORT_UNSET`），只在选了模型时有。
 * - **跟人走**：全局设置的 `writer` 那一格，主页上和书里是同一个样子，没有跟书走的部分。
 */

/** 换正文模型 / 思考深度那一下。 */
type Choosing = { state: "idle" } | { state: "saving" } | { state: "failed"; detail: string };

/** 要写回去的那一格。 */
type Choice = { model: string | null; reasoningEffort: ReasoningEffort | null };

/** 存着的思考深度在滑动条上停在哪：同 `IndexSection` 的 `effortOf`，五档之一照停，`null` 和认不出的旧值停在「不指定」。 */
function effortOf(stored: string | null): ReasoningEffort | null {
  return stored !== null && (REASONING_EFFORTS as readonly string[]).includes(stored) ? (stored as ReasoningEffort) : null;
}

export function WriterSection() {
  const snapshot = useModelSettings();
  const load = snapshot.state === "ready" ? snapshot.settings : null;

  // 作者刚选下去、后端还没确认的那一个（同 `IndexSection` 的 `pending`）：只活在这里，读到一份新的就作废。
  const [pending, setPending] = useState<Choice | null>(null);
  useEffect(() => {
    setPending(null);
  }, [load]);
  const [choosing, setChoosing] = useState<Choosing>({ state: "idle" });

  // 「还在不在」那一格在挂上时置真（StrictMode 下先卸再挂）。
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /*
    一笔一笔排着发、后选的为准，同 `IndexSection` 的 `choose`：滑动条保存中不锁，键盘连拨两格就是接连两笔，前一笔还没发就不发了，发了的也不再替它
    重读。写成之后重读共用的那一份设置（`writerModelStatus` 会变）。
  */
  const latest = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const choose = (next: Choice) => {
    const mine = ++latest.current;
    setPending(next);
    setChoosing({ state: "saving" });
    queue.current = queue.current.then(async () => {
      if (mine !== latest.current) return;
      const result = await saveWriterModel(next);
      if (!alive.current || mine !== latest.current) return;
      if (!result.ok) {
        // 没存进去就退回去，别让作者以为已经换了。
        setPending(null);
        setChoosing({ state: "failed", detail: result.failure.detail });
        return;
      }
      setChoosing({ state: "idle" });
      await reloadModelSettings();
    });
  };

  const model = pending === null ? (load?.writerModel ?? null) : pending.model;
  const effort = pending === null ? effortOf(load?.writerReasoningEffort ?? null) : pending.reasoningEffort;
  const orphan = load !== null && model !== null && !load.models.some((one) => one.qualified === model) ? model : null;
  const orphanLabel = load?.writerModelStatus.reason ?? orphan;
  const endpoint = modelEndpoint(model, load?.models ?? [], load?.profiles ?? []);
  // 「用不了」那一句看的是后端确认过的那一个（`load`），不是下拉里刚点下去、还没落库的那个；没选时后端说能用，这里一句都不印。
  const modelLine = load === null || load.writerModelStatus.usable ? null : load.writerModelStatus.reason;

  return (
    <div data-writer-model-section="" className="border-t border-(color:--c-e1d8ce) pt-4">
      <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">{WRITER_TITLE}</div>
      <p className="mb-3 text-[12px] leading-5 text-(color:--c-a09585)">{WRITER_PURPOSE}</p>

      {load !== null &&
        (load.models.length === 0 ? (
          <p className="text-[13px] leading-5 text-(color:--c-a1968b)">{NO_MODELS_TO_CHOOSE}</p>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                <span className="text-[12px] text-(color:--c-8d8277)">正文模型</span>
                <select
                  aria-label="正文模型"
                  value={model ?? ""}
                  disabled={choosing.state === "saving"}
                  onChange={(event) => choose({ model: event.target.value === "" ? null : event.target.value, reasoningEffort: effort })}
                  className="max-w-[220px] rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[13px] text-(color:--c-3f3934)"
                >
                  <option value="">{WRITER_MODEL_NONE}</option>
                  {load.models.map((one) => (
                    // 同索引模型那个下拉：`value` 是限定名，屏幕上是后端分好的两个字段，这一侧不切那个字符串。
                    <option key={one.qualified} value={one.qualified}>
                      {one.providerName} · {one.model}
                    </option>
                  ))}
                  {orphan !== null && <option value={orphan}>{orphanLabel}</option>}
                </select>
              </label>
              {endpoint !== null && <span className="text-[12px] text-(color:--c-8d8277)">正文请求发往：{endpoint}</span>}
            </div>
            {/* 思考深度只在选了模型时有：清掉时后端整格拿掉，写正文用对话那一格的深度。这一行另起，浮层贴左往右长，不出设置框。 */}
            {model !== null && (
              <div className="flex items-center gap-1.5">
                <span className="text-[12px] text-(color:--c-8d8277)">思考深度</span>
                <EffortSlider
                  value={effort}
                  saving={choosing.state === "saving"}
                  inline={false}
                  unset={WRITER_EFFORT_UNSET}
                  name="正文模型的思考深度"
                  align="left"
                  onCommit={(next) => choose({ model, reasoningEffort: next })}
                />
              </div>
            )}
          </div>
        ))}

      {choosing.state === "failed" && (
        <p role="status" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          没能换正文模型：{choosing.detail}
        </p>
      )}

      {modelLine !== null && (
        <p data-writer-model-line="" className="mt-2 text-[13px] leading-5 text-(color:--c-9a5a00)">
          {modelLine}
        </p>
      )}
    </div>
  );
}
