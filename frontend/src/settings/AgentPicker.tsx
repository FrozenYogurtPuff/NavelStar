import { useEffect, useState } from "react";
import {
  fetchModelSettings,
  saveAgent,
  REASONING_EFFORTS,
  type ModelSettings,
  type ReasoningEffort,
} from "../api/settings";
import { EFFORT_APPLIES_NOTE, EFFORT_LABELS, EFFORT_UNSPECIFIED, effortChoice } from "./panel";

/**
 * 对话框旁边那两个下拉：这本书用哪个模型、想多久。
 *
 * 四件这里必须做对的事：
 *
 * - **列的是 `enabledModels`，不是 `availableModels`。** 后者是上一次从服务商拉
 *   回来的全部（可能上百个，也可能包含这本书根本用不了的），作者在设置里勾选过
 *   的那些才是他愿意在这本书上用的。列错一个，选中之后下一轮直接 503。
 * - **两个字段一起发。** 后端 `write_agent()` 是整段重写 `{"agent": {...}}`，
 *   只发 effort 会把模型一起清成 `null`。
 * - **「不指定」发 `null`，不发 `"none"`。** 后端两者都收，但含义不同：`null` 是
 *   「别传 reasoning_effort」，`"none"` 是「传一个叫 none 的档位」。
 * - **落库的模型不在启用池里时，不替作者换一个。** 那种「顺手挑一个能用的」会让
 *   这本书在作者毫不知情的情况下换掉模型，而他下一次打开只会发现风格变了却找不到
 *   原因。照实列出来并标明本机没启用，换不换由他决定。
 */

type Saving = { state: "idle" } | { state: "saving" } | { state: "failed"; detail: string };

export function AgentPicker() {
  const [settings, setSettings] = useState<ModelSettings | null>(null);
  const [saving, setSaving] = useState<Saving>({ state: "idle" });

  useEffect(() => {
    let alive = true;
    void fetchModelSettings().then((result) => {
      if (alive && result.ok) setSettings(result.settings);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (settings === null) return null;

  const model = settings.model;
  const effort = effortChoice(settings.reasoningEffort);
  // 落库的那个不在启用池里也要出现在列表里——否则下拉会显示成空白，作者看不出
  // 这本书当前钉在哪个模型上，一碰下拉就等于换掉了它。
  const orphan = model !== null && !settings.enabledModels.includes(model) ? model : null;

  const commit = async (next: { model: string | null; reasoningEffort: ReasoningEffort | null }) => {
    // 先把界面切过去：这两个下拉是作者的直接操作，等一次往返再动会像是没点上。
    setSettings({ ...settings, model: next.model, reasoningEffort: next.reasoningEffort });
    setSaving({ state: "saving" });
    const result = await saveAgent(next);
    if (result.ok) {
      setSaving({ state: "idle" });
      // **不重新拉 `/work`。** 换模型没有改动作品里的任何一个字（design 8.3）；
      // 拉一次会让整个应用以为作品变了，而作者只是换了个模型。
      return;
    }
    // 没存进去就把界面退回去，别让作者以为已经换了。
    setSettings(settings);
    setSaving({ state: "failed", detail: result.failure.detail });
  };

  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-[12px] text-[#8d8277]">
      {saving.state === "failed" && (
        <span role="status" className="text-[#9a5a00]">
          没能换：{saving.detail}
        </span>
      )}
      <label className="flex items-center gap-1.5">
        <span className="sr-only">这本书用哪个模型</span>
        <select
          aria-label="这本书用哪个模型"
          value={model ?? ""}
          disabled={saving.state === "saving"}
          onChange={(event) =>
            void commit({
              model: event.target.value === "" ? null : event.target.value,
              reasoningEffort: effort,
            })
          }
          className="max-w-[180px] rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[12px] text-[#3f3934]"
        >
          <option value="">未指定模型</option>
          {settings.enabledModels.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
          {orphan !== null && (
            <option value={orphan}>{orphan}（本机未启用）</option>
          )}
        </select>
      </label>
      <label className="flex items-center gap-1.5">
        <span className="sr-only">思考深度</span>
        <select
          aria-label="思考深度"
          value={effort ?? EFFORT_UNSPECIFIED}
          disabled={saving.state === "saving"}
          onChange={(event) =>
            void commit({
              model,
              // 「不指定」这一项的值是空串，发出去的是 `null`。
              reasoningEffort:
                event.target.value === EFFORT_UNSPECIFIED
                  ? null
                  : (event.target.value as ReasoningEffort),
            })
          }
          className="rounded-lg border border-[#d8cfc4] bg-white px-2 py-1 text-[12px] text-[#3f3934]"
        >
          <option value={EFFORT_UNSPECIFIED}>不指定</option>
          {REASONING_EFFORTS.map((value) => (
            <option key={value} value={value}>
              {EFFORT_LABELS[value]}
            </option>
          ))}
        </select>
      </label>
      {/* 常驻，不随状态出现或消失：它要在作者选之前就在那儿。 */}
      <p className="w-full text-right text-[11px] leading-4 text-[#a09585]">
        {EFFORT_APPLIES_NOTE}
      </p>
    </div>
  );
}
