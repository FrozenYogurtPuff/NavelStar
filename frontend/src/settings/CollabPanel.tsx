import { useEffect, useState } from "react";
import { saveCollaborationSettings } from "../api/settings";
import { refreshCollabSettings, reloadCollabSettings, useCollabSettings } from "./collabStore";
import { COLLAB_CROSS_CHAPTER_LABEL, COLLAB_EXPLANATION, COLLAB_TIMEOUT_LABEL, collabTimeoutProblem } from "./panel";

/**
 * 「协作」这一格 —— 接着哪条对话（⑤，作者 2026-09-16）。
 *
 * 形状照 `WorksRootPanel` 抄的，那边四条规矩一条不改：
 *
 * - **说明在最上面**，在作者动手之前；
 * - **读不回来只说一声，不画控件**——没有可编辑的东西，画一个空框等于请他改一份不存在的设置；
 * - **保存失败时输入框里的字一个都不清**：他手里那串只差一个字符，清掉就得从头再打；
 * - **成功那句和失败那句去留不一样**（`Notice` 是两种，不是一个字符串）：一句会自己消失的报错，
 *   作者回头看到的是一块空白，他会把它读成「存上了」。
 *
 * 读的是模块级 store（`collabStore`），不是自己 `fetch`：**判定路（发问那一刻）读的是同一份**，
 * 面板存完必须让它也换成新的。两份副本不通消息，就是「面板里改完、下一句还照旧规矩走」那个洞。
 */

/** 保存之后那个槽。同 `WorksRootPanel`：成功那句会自己消失，失败那句留着。 */
type Notice = { kind: "saved" } | { kind: "failed"; detail: string };

export function CollabPanel() {
  const snapshot = useCollabSettings();
  /** 输入框里的字。`null` = 还没读回来，控件不画。 */
  const [typed, setTyped] = useState<string | null>(null);
  const [crossChapter, setCrossChapter] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  // 打开面板时重问一次：作者是来看**当前**设置的，手里那一份可能是应用启动时读回来的。
  useEffect(() => {
    refreshCollabSettings();
  }, []);

  // 读回来（以及保存之后重读回来）就整份换掉屏幕上那一份——同 `WorksRootPanel` 的 `applyLoaded`：
  // 读一条路、写回来一条路会让「保存成功之后屏幕上有一半是旧的」有入口。
  useEffect(() => {
    if (snapshot.state !== "ready") return;
    setTyped(String(snapshot.settings.collabNewThreadTimeoutMinutes));
    setCrossChapter(snapshot.settings.collabNewThreadOnCrossChapterTimeout);
  }, [snapshot]);

  const problem = typed === null ? null : collabTimeoutProblem(typed);

  const save = async () => {
    if (saving || typed === null || problem !== null) return;
    setSaving(true);
    const result = await saveCollaborationSettings({
      collabNewThreadTimeoutMinutes: Number(typed.trim()),
      collabNewThreadOnCrossChapterTimeout: crossChapter,
      // ~~**三格一起发**……live 那一格原样把手上那一份带上~~：live 那一格 10-15 拿掉了，两格一起发（后端是 `StrictRequest`）。
    });
    if (!result.ok) {
      // **输入框不动**：他手里那串只差一点，清掉等于让他重打一遍。
      setSaving(false);
      setNotice({ kind: "failed", detail: result.failure.detail });
      return;
    }
    // 让 store 也换成新的——判定路（`currentContinuationSettings`）读的就是它。
    await reloadCollabSettings();
    setSaving(false);
    setNotice({ kind: "saved" });
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[12px] leading-5 text-[#a09585]">{COLLAB_EXPLANATION}</p>

      {snapshot.state === "failed" ? (
        <p role="status" className="text-[13px] leading-5 text-[#5c554e]">
          没能读到协作设置：{snapshot.detail}
        </p>
      ) : null}

      {typed === null ? null : (
        <>
          <div>
            <div className="mb-1.5 text-[13px] font-medium text-[#3f3934]">{COLLAB_TIMEOUT_LABEL}</div>
            <input
              type="number"
              min={0}
              step={1}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              aria-label={COLLAB_TIMEOUT_LABEL}
              className="w-full min-w-0 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
            />
            {problem !== null && (
              <p className="mt-1.5 text-[12px] leading-5 text-[#a1968b]">{problem}</p>
            )}
          </div>

          {/*
            ~~live mode 那个开关（`LIVE_MODE_LABEL`「AI 提议时，主界面跟着自己跳到那一处（live mode）」），改一下就存一次~~——作者 2026-10-15：
            「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的默认启用项，不再支持禁用。」
          */}

          <label className="flex items-start gap-2 text-[13px] leading-5 text-[#3f3934]">
            <input
              type="checkbox"
              checked={crossChapter}
              onChange={(event) => setCrossChapter(event.target.checked)}
              aria-label={COLLAB_CROSS_CHAPTER_LABEL}
              className="mt-0.5 shrink-0"
            />
            <span>{COLLAB_CROSS_CHAPTER_LABEL}</span>
          </label>
        </>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-[#e1d8ce] pt-4">
        {notice === null ? (
          <span />
        ) : (
          <p role="status" className="text-[13px] leading-5 text-[#5c554e]">
            {notice.kind === "saved" ? "已保存。" : `没能保存：${notice.detail}`}
          </p>
        )}
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving || typed === null || problem !== null}
          className="shrink-0 rounded-lg bg-[#172c2a] px-4 py-2 text-[13px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
        >
          保存
        </button>
      </div>
    </div>
  );
}
