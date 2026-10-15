import { useState } from "react";
import { ghostsAfter, liveShadowOf } from "../liveShadow";
import { LiveWholeDiff } from "../variants/CardFieldValues";
import { LiveCharDiff, LiveGhostRow, LiveHit, liveMarkClass, liveMarkLabel } from "../variants/liveShadowUi";
import { useSession } from "../session";
import {
  RULES_ADD_LABEL,
  RULES_DELETE_LABEL,
  RULES_DRAFT_LABEL,
  RULES_EMPTY,
  RULES_ENABLED_LABEL,
  RULES_EXPLANATION,
  RULES_SUBMIT_LABEL,
  writingRuleTextProblem,
} from "./panel";

/**
 * 「写作守则」那一栏（C1，`design.md §5`）。
 *
 * 形状照 `CollabPanel` / `WorksRootPanel`：**说明摆在作者动手之前**，然后才是能动的东西。
 * 和那两栏不同的是，这一栏写的不是设置而是**作品内容**——守则存在作品包里，所以三样改动
 * 全走会话上的写入队列（`session.insertWritingRule` / `updateWritingRule` /
 * `deleteWritingRule`），不走 `api/settings.ts`。也因此这一栏**跟着书走**：主页上整栏不画
 * （`panel.ts` 的 `bookBound`），它不必自己判断这件事。
 *
 * 三处摆法上的决定，都有出处：
 *
 * - **先打字、再添加**，不是先摆一个空行出来。服务端 `strip()` 之后为空是 422
 *   （`backend/tests/test_writing_rules.py`），一个发不出去的空行留在屏幕上，作者会以为它
 *   已经在包里。
 * - **停用的那一条灰着留在原处**，不挪到最下面（§8.1 第 2 条）：停用多半是暂时的，位置不动
 *   才找得回来。灰的是正文那一格，不是整行——「启用」和「删除」还得点得动。
 * - **原样全列，不裁剪、不分页**（§3.2）：它是规矩，不是材料。相关性裁剪是开场清单那一头的
 *   事，这里裁掉一条就等于作者写过的规矩不见了。
 */
export function WritingRulesPanel() {
  const session = useSession();
  /**
   * 画着影子的时候这一栏写不出去（L7）。判据同别处——`session.liveLocked`，全仓一个。
   */
  const locked = session.liveLocked;
  /**
   * 这一栏上的影子。守则只追加，没有落点（`LiveSlot` 的 `writingRules` 那一支），
   * 所以绿影一律落在「这一组最前」那一格上。
   */
  const shadow = liveShadowOf(session.liveLayers, { in: "writingRules" }, () => undefined);
  /** 正在新增的那一行；`null` = 没在新增（「＋ 新增一条」还没按）。 */
  const [draft, setDraft] = useState<string | null>(null);

  /*
    按 `createdAt` 排（§3.2）。同一刻建的两条按 id 兜底，不靠数组顺序：
    `work.writingRules` 是后端按 `created_at, id` 出的（`storage.py`），而本地刚新增的那条
    排在数组末尾——两个来源同一把尺，才不会「刚添完一条，重开之后换了位置」。
  */
  const rules = [...session.planWork.writingRules].sort((a, b) =>
    a.createdAt === b.createdAt
      ? a.id.localeCompare(b.id)
      : a.createdAt.localeCompare(b.createdAt),
  );

  const problem = draft === null ? null : writingRuleTextProblem(draft);
  const commit = () => {
    if (locked) return;
    session.flushWritingRuleWrites();
  };

  const add = () => {
    if (locked) return;
    if (draft === null || problem !== null) return;
    // 存进去的和发出去的是同一串：服务端自己也 `strip()`，这里先修剪，本地那一份才不会
    // 和包里那一份差着首尾空白。
    session.insertWritingRule(draft.trim());
    setDraft(null);
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[12px] leading-5 text-[#a09585]">{RULES_EXPLANATION}</p>

      {rules.length === 0 && draft === null ? (
        <p className="text-[13px] leading-5 text-[#5c554e]">{RULES_EMPTY}</p>
      ) : null}

      {/* 新添那一条的绿影摆在最前：守则只追加，这一族没有「排在谁后面」。 */}
      {ghostsAfter(shadow, null).map((ghost, at) => (
        <LiveGhostRow key={`rule-ghost-${at}`} ghost={ghost} indent="" />
      ))}

      <ul className="flex flex-col gap-3">
        {rules.map((rule, index) => {
          /*
            live（F 单）：AI 提的改一格 / 删落在这一条上，原地画。改的那一格只画 diff、原控件不画（作者 10-15，fe-card-diff-no-dup）：正文
            那一框换成逐字 diff（`textarea` 里的字划不了线，换成普通文字），启用那颗勾换成整格「是 → 否」；删的那一行罩红、行尾「要删掉」。
          */
          const mark = shadow.rows[rule.id];
          const changed = mark?.of === "changed" ? mark.fields : [];
          const textDiff = changed.find((one) => one.key === "text");
          const enabledDiff = changed.find((one) => one.key === "enabled");
          const markLabel = liveMarkLabel(mark);
          return (
          <li
            key={rule.id}
            data-rule-row={rule.id}
            data-live-mark={mark?.of}
            data-live-faint={mark?.faint ? "" : undefined}
            className={`rounded-lg border border-[#e1d8ce] p-3 ${mark !== undefined ? liveMarkClass(mark) : "bg-white"}`}
          >
            {textDiff !== undefined ? (
              <LiveHit className="block w-full" faint={mark?.faint}>
                <div data-live-rule-text="" className="w-full whitespace-pre-wrap break-words text-[13px] leading-6 text-[#3f3934]">
                  <LiveCharDiff before={textDiff.before} after={textDiff.after} editable />
                </div>
              </LiveHit>
            ) : (
            <textarea
              // 序号而不是正文：正文是作者随时在改的那串字，拿它当名字，读屏和判据都会跟着
              // 每一个按键换名字。
              aria-label={`第 ${index + 1} 条写作守则`}
              value={rule.text}
              readOnly={locked}
              onChange={(event) =>
                locked
                  ? undefined
                  : session.updateWritingRule(rule.id, { text: event.target.value })
              }
              onBlur={commit}
              rows={2}
              className={`w-full resize-none rounded-md bg-transparent text-[13px] leading-6 outline-none focus:bg-[#fbf8f3] ${
                rule.enabled ? "text-[#3f3934]" : "text-[#a79b8d]"
              }`}
            />
            )}
            <div className="mt-2 flex items-center justify-between gap-3 border-t border-[#f0eae2] pt-2">
              {enabledDiff !== undefined ? (
                <span data-live-rule-enabled="" className="flex items-center gap-2 text-[12px] text-[#5c554e]">
                  <span>{RULES_ENABLED_LABEL}</span>
                  <LiveWholeDiff diff={{ ...enabledDiff, faint: mark?.faint }} />
                </span>
              ) : (
              <label className="flex items-center gap-2 text-[12px] text-[#5c554e]">
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  aria-label={`启用第 ${index + 1} 条写作守则`}
                  disabled={locked}
                  onChange={(event) => {
                    if (locked) return;
                    session.updateWritingRule(rule.id, {
                      enabled: event.target.checked,
                    });
                    // 打勾不是打字：它是一次到位的决定，没有「还会接着敲」这回事，所以不
                    // 留在合并器里等 300 毫秒。走的仍是同一条 `updateWritingRule`——两条路
                    // 写同一张表，分家迟早各漂各的。
                    commit();
                  }}
                  className="shrink-0"
                />
                <span>{RULES_ENABLED_LABEL}</span>
              </label>
              )}
              {markLabel !== undefined && (
                <span className="rounded bg-white/70 px-1.5 text-[11px] text-[#7c6f63]">{markLabel}</span>
              )}
              <button
                type="button"
                aria-label={`删除第 ${index + 1} 条写作守则`}
                onClick={() => {
                  if (locked) return;
                  session.deleteWritingRule(rule.id);
                }}
                className="shrink-0 rounded-lg px-2 py-1 text-[12px] text-[#a4685c] transition hover:bg-[#f2e0da]"
              >
                {RULES_DELETE_LABEL}
              </button>
            </div>
          </li>
          );
        })}
      </ul>

      {draft === null ? (
        <button
          type="button"
          onClick={() => setDraft("")}
          className="self-start rounded-lg border border-[#d8cfc4] bg-white px-3 py-1.5 text-[12px] text-[#5c554e] transition hover:bg-[#f7f3ec]"
        >
          {RULES_ADD_LABEL}
        </button>
      ) : (
        <div className="rounded-lg border border-[#d8cfc4] bg-white p-3">
          <textarea
            aria-label={RULES_DRAFT_LABEL}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            rows={2}
            placeholder="比如：对话多一点，别大段描写心理。"
            className="w-full resize-none rounded-md bg-transparent text-[13px] leading-6 text-[#3f3934] outline-none placeholder:text-[#b5aca2]"
          />
          <div className="mt-2 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setDraft(null)}
              className="rounded-lg px-3 py-1.5 text-[12px] text-[#8d8277] transition hover:bg-[#f5f1eb]"
            >
              取消
            </button>
            <button
              type="button"
              onClick={add}
              disabled={problem !== null}
              className="rounded-lg bg-[#172c2a] px-3 py-1.5 text-[12px] text-[#f6e7b0] transition disabled:cursor-not-allowed disabled:bg-[#c9c2b8] disabled:text-[#f7f3ec]"
            >
              {RULES_SUBMIT_LABEL}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
