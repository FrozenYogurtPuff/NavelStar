import { useEffect, useRef, useState } from "react";
import { fetchAppChangelog, type AppChangelog } from "./api/appVersion";
import { fetchUpdateStatus, markUpdateSeen, updateNoticeText, type UpdateResult } from "./api/update";
import { railInset, useRailPosition } from "./appearance";
import { LAYER } from "./layers";
import { ReleaseNotesDialog } from "./ReleaseNotesDialog";

/** 升级成功那一句后面那颗（EXP-BATCH46 第 2 条，作者 12-08 批）：点开是这一版的更新说明。 */
export const WHATS_NEW_LABEL = "看看改了什么";

/**
 * 升级之后页面上提示一次（本地更新包自动升级，作者 10-27；单子 order-fe-auto-update 第 3 条）：
 *
 * - 「已经升级到 X（原来是 Y）」；
 * - 「这次升级没成功，已经回到 Y：原因……」；
 * - 「update 文件夹里的包没用上：原因……」。
 *
 * 页面打开时读一次最近的结果（`GET /update/status`），作者还没看过才出来；点「知道了」就记成看过（`POST /update/seen`），下次打开不再出。
 * **不抢眼**：左下角一张小卡，宽 200（左栏最窄 224，卡落在左栏里），不挡正文、不挡底下的协作栏和右边的侧栏；不弹框、不抢焦点。
 * ~~宽到 380~~：截图里右半截压在底下协作栏的输入框、「自动模式」上。层级是 `LAYER.dock`（常驻浮层那一档）：浮窗、弹出、框都压在它上面。
 * 没成功的那两种字色深一点，看得出不是好消息。
 * 离窗口左边、底边各 16；图标栏在左 / 在下时从它那一边再让开它那么宽 / 高（`railInset`，作者 11-19 四个位置）：~~`left-4`~~ 竖在最左时这张卡压着图标栏左下角那一组。
 * 读不到、认不出就什么都不画（这一条提示可有可无，不挡作者打开书）。
 *
 * **「看看改了什么」**（EXP-BATCH46 第 2 条）：升级成功那一种，这一版带着更新说明（`GET /app/changelog`，出包时签名之前放进包里的那份）才出；
 * 点开是 `ReleaseNotesDialog`（同设置里「关于」那一份说明）。开发时没有说明，不出；没成功的那两种是回到了旧版本 / 包没用上，说「改了什么」不对题，也不出。
 * 说明只在升级成功、提示真要出来时才去读（平常打开页面不多一次请求）。
 */
export function UpdateNotice() {
  const [result, setResult] = useState<UpdateResult | null>(null);
  const [notes, setNotes] = useState<AppChangelog | null>(null);
  const [reading, setReading] = useState(false);
  const whatsNewRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let alive = true;
    void fetchUpdateStatus().then((found) => {
      if (alive && found !== null && !found.seen) setResult(found);
    });
    return () => {
      alive = false;
    };
  }, []);
  const upgraded = result?.kind === "upgraded";
  useEffect(() => {
    if (!upgraded) return;
    let alive = true;
    void fetchAppChangelog().then((found) => {
      if (alive && found !== null && found.changelog.trim() !== "") setNotes(found);
    });
    return () => {
      alive = false;
    };
  }, [upgraded]);
  const inset = railInset(useRailPosition());
  if (result === null) return null;
  const good = result.kind === "upgraded";
  return (
    <div
      role="status"
      aria-live="polite"
      data-update-notice={result.kind}
      style={{ left: inset.left + 16, bottom: inset.bottom + 16 }}
      className={`pointer-events-auto fixed ${LAYER.dock} w-[200px] rounded-xl border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) px-3 pb-2 pt-2.5 text-[12.5px] leading-[1.6] shadow-[0_2px_10px_var(--c-r60-40-20-0_08)]`}
    >
      <p className={`break-words ${good ? "text-(color:--c-3f3934)" : "text-(color:--c-8a4b3c)"}`}>{updateNoticeText(result)}</p>
      <div className="mt-1 flex items-center justify-end gap-1">
        {good && notes !== null && (
          <button
            ref={whatsNewRef}
            type="button"
            aria-haspopup="dialog"
            data-whats-new=""
            onClick={() => setReading(true)}
            className="mr-auto rounded-md px-1.5 text-[12px] leading-5 text-(color:--c-8b6a3e) underline decoration-(color:--c-cdbfae) underline-offset-2 transition hover:bg-(color:--c-f2ece3) hover:text-(color:--c-5c554e)"
          >
            {WHATS_NEW_LABEL}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            setResult(null);
            setReading(false);
            void markUpdateSeen();
          }}
          className="rounded-md px-1.5 text-[12px] leading-5 text-(color:--c-8d8277) transition hover:bg-(color:--c-f2ece3) hover:text-(color:--c-5c554e)"
        >
          知道了
        </button>
      </div>
      {reading && notes !== null && <ReleaseNotesDialog notes={notes} onClose={() => setReading(false)} returnFocusTo={whatsNewRef} />}
    </div>
  );
}
