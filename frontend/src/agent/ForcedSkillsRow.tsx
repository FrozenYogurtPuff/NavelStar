import { useEffect, useRef, useState } from "react";
import { fetchSkills, type SkillSummary } from "../api/skills";
import { FORCED_SKILLS_FULL, FORCED_SKILLS_LIMIT, pickableSkills, type ForcedSkill } from "./forcedSkills";

/**
 * 协作栏「上下文」那一块里的一行：「技能（本轮直接带上）」（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口，选中的话
 * 会默认本轮直接注入这个skill……你设计一下」，CONTROL 定的样子）。
 *
 * - 「＋ 选技能」→ 下拉：开着、认得出的技能（内置的、作者文件夹里的，同设置面板那一份），每项名字 + 说明；写作守则不列（它本来每轮都带）。
 *   每次摊开都现读一遍 `GET /skills`：作者刚在设置里开关过、刚往文件夹里放了一个，这一下就是新的。
 * - 选中的画成小签带 ×；可以多选，**最多 3 项**，满了别的那几项点不动、说一句。
 * - 只管这一轮：按下发送、后端收下那一轮之后选中的清空（`CollabThread` 的 `onForcedSkillsAccepted`）；被拒（422）时留着。
 * - 「收着 / 摊开」那一块怎么摆都在：这一行不跟着「上下文」摊开收起走——点名带了什么，作者发送前得一眼看见。
 */

type Listing =
  | { state: "loading" }
  | { state: "ready"; skills: readonly SkillSummary[] }
  | { state: "failed"; detail: string };

export function ForcedSkillsRow({
  picked,
  onChange,
}: {
  picked: readonly ForcedSkill[];
  onChange: (next: readonly ForcedSkill[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<Listing>({ state: "loading" });
  const rowRef = useRef<HTMLDivElement>(null);
  /** 读回来的顺序和发出去的顺序可能不一样：只认最后一次摊开时发出去的那个。 */
  const ticket = useRef(0);

  useEffect(() => {
    if (!open) return;
    const mine = ++ticket.current;
    setListing({ state: "loading" });
    void fetchSkills().then((result) => {
      if (mine !== ticket.current) return;
      setListing(result.ok ? { state: "ready", skills: pickableSkills(result.list.skills) } : { state: "failed", detail: result.failure.detail });
    });
  }, [open]);

  // 点到这一行外面、按 Esc：收起下拉。
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (rowRef.current !== null && !rowRef.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", away, true);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const chosen = new Set(picked.map((skill) => skill.id));
  const full = picked.length >= FORCED_SKILLS_LIMIT;
  const toggle = (skill: SkillSummary) => {
    if (chosen.has(skill.id)) {
      onChange(picked.filter((one) => one.id !== skill.id));
      return;
    }
    if (full) return;
    onChange([...picked, { id: skill.id, name: skill.name }]);
  };

  return (
    <div ref={rowRef} data-forced-skills="" className="-mt-1 px-3 pb-2 text-[11px] leading-5 text-[#8c7860]">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        <span className="font-medium text-[#5b5047]">技能（本轮直接带上）：</span>
        {picked.map((skill) => (
          <span
            key={skill.id}
            data-forced-skill={skill.id}
            className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-[#f1e6d5] py-px pl-1.5 pr-0.5 text-[#6b4f2a]"
          >
            <span className="min-w-0 truncate">{skill.name}</span>
            <button
              type="button"
              aria-label={`这一轮不带技能「${skill.name}」`}
              onClick={() => onChange(picked.filter((one) => one.id !== skill.id))}
              className="grid h-4 w-4 shrink-0 place-items-center rounded text-[#a0866a] transition hover:bg-[#e8d8c1] hover:text-[#6b4f2a]"
            >
              ×
            </button>
          </span>
        ))}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((was) => !was)}
          className="text-[#7a6a57] underline-offset-2 transition hover:text-[#8b5716] hover:underline"
        >
          ＋ 选技能
        </button>
      </div>
      {open && (
        <div
          role="group"
          aria-label="选这一轮直接带上的技能"
          data-forced-skill-picker=""
          className="mt-1 max-h-56 overflow-y-auto rounded-lg border border-[#e4d9cb] bg-white py-1 shadow-[0_6px_18px_rgba(73,58,43,0.12)]"
        >
          {listing.state === "loading" ? (
            <p className="px-2.5 py-1 text-[#a09585]">正在读技能…</p>
          ) : listing.state === "failed" ? (
            <p role="status" className="px-2.5 py-1 text-[#5c554e]">
              没能读到技能：{listing.detail}
            </p>
          ) : listing.skills.length === 0 ? (
            <p className="px-2.5 py-1 text-[#a09585]">没有能带上的技能：技能都关着，或者还没有。</p>
          ) : (
            <>
              {full && (
                <p role="status" data-forced-skills-full="" className="px-2.5 pb-0.5 text-[#9a5a00]">
                  {FORCED_SKILLS_FULL}
                </p>
              )}
              {listing.skills.map((skill) => {
                const on = chosen.has(skill.id);
                return (
                  <button
                    key={skill.id}
                    type="button"
                    aria-pressed={on}
                    disabled={!on && full}
                    data-forced-skill-option={skill.id}
                    onClick={() => toggle(skill)}
                    className={`flex w-full items-start gap-1.5 px-2.5 py-1 text-left transition enabled:hover:bg-[#f7f1e8] disabled:cursor-not-allowed ${
                      on ? "bg-[#fbf3e6]" : ""
                    }`}
                  >
                    <span aria-hidden="true" className={`mt-[3px] grid h-3 w-3 shrink-0 place-items-center rounded-sm border text-[9px] leading-none ${
                      on ? "border-[#9a5a00] bg-[#9a5a00] text-white" : "border-[#c2b6a9]"
                    }`}>
                      {on ? "✓" : ""}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={`block text-[12px] ${!on && full ? "text-[#b5aca2]" : "text-[#3f3934]"}`}>{skill.name}</span>
                      {skill.description !== "" && (
                        <span className={`block ${!on && full ? "text-[#c9c0b6]" : "text-[#8c7860]"}`}>{skill.description}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      )}
    </div>
  );
}
