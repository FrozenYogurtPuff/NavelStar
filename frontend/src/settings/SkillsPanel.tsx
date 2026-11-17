import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchSkill,
  fetchSkills,
  setSkillEnabled,
  type SkillDetail,
  type SkillList,
  type SkillSummary,
} from "../api/skills";
import {
  SKILL_KINDS,
  SKILLS_ENABLED_LABEL,
  SKILLS_FILE_EMPTY,
  SKILLS_HOW_TO,
  SKILLS_RELOAD_LABEL,
  SKILLS_ROOT_MISSING,
  skillsShown,
  skillSourceLabel,
  skillToggleable,
  type SkillKind,
} from "./panel";

/**
 * 「技能」那一栏（`docs/skills-design.md` §4）。
 *
 * 形状照 `WorksRootPanel`：**后端说了什么，屏幕上就是什么**——技能文件夹的路径、在不在、
 * 每一项认不认得出、认不出为什么，全是后端读过磁盘才知道的事，这里一个字都不拼。
 *
 * 「技能文件夹」那一块（路径、怎么加）在上面；分割线以下并排两颗「内置技能」「外部技能」（作者 10-11：「技能文件夹下面的分割线
 * 以下，改成两个section button group并排式的：内置技能 和 外部技能」），点哪颗列哪一类（`skillsShown`）。样子照世界观左栏「分类 /
 * 卡片」那一组（`VariantA.tsx`，作者 10-07 说的「section button group」就是它）。选的是哪颗不记：那一组、「按标题 / 按分类」那一排
 * 都不记，每次打开缺省「内置技能」。
 *
 * ~~写作守则那一项（没有开关，只有「去管理」，跳到「写作守则」那一栏）~~：作者 10-11「写作守则拆分回普通功能，在项目设置-写作守则中
 * 管理就好，不必硬凑skill」。后端照旧回它，这一栏两类里都不列（`skillsShown`）。
 *
 * 三件在这一栏上必须一直成立的事：
 *
 * - **切到这一栏就读一次**，另有「重新读取」：作者刚往文件夹里放了东西，按一下就列出来。
 *   不轮询——磁盘上的变化只有作者自己知道什么时候发生。
 * - **认不出的那一项照样列着，开关灰着、写原因**：藏起来的话，作者放进去的东西没出现，他
 *   不知道是程序没读到还是他写错了。
 * - **开关先动、失败就退回去并说为什么**：一个停在「已关」却没关上的开关，比一个点了没反应
 *   的开关更糟——作者会以为 AI 不会再用它了。
 */

type Loading =
  | { state: "loading" }
  | { state: "ready"; list: SkillList }
  | { state: "failed"; detail: string };

type Detail =
  | { id: string; state: "loading" }
  | { id: string; state: "ready"; skill: SkillDetail }
  | { id: string; state: "failed"; detail: string };

export function SkillsPanel() {
  const [load, setLoad] = useState<Loading>({ state: "loading" });
  /** 分割线以下列哪一类。不记：每次打开缺省「内置技能」。 */
  const [kind, setKind] = useState<SkillKind>("builtin");
  const [reloading, setReloading] = useState(false);
  /** 正在等开关回话的那几项。等着的时候那一格不许再点：两次请求谁先回来不归这一侧管。 */
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  /** 开关失败的那一句，挂在那一项底下；再点一次或重新读取时清掉。 */
  const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});
  const [expanded, setExpanded] = useState<string | null>(null);
  /** 同一个值，给 `read` 用：它是 `useCallback` 出来的，读 state 会读到旧的那一拍。 */
  const expandedRef = useRef<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  /** 读回来的顺序和发出去的顺序可能不一样：只认最后一次发出去的那个。 */
  const listTicket = useRef(0);
  const detailTicket = useRef(0);

  const showExpanded = (id: string | null) => {
    expandedRef.current = id;
    setExpanded(id);
    if (id === null) {
      detailTicket.current += 1;
      setDetail(null);
    }
  };

  const readDetail = useCallback(async (id: string) => {
    const ticket = ++detailTicket.current;
    setDetail({ id, state: "loading" });
    const result = await fetchSkill(id);
    if (ticket !== detailTicket.current) return;
    setDetail(
      result.ok ? { id, state: "ready", skill: result.skill } : { id, state: "failed", detail: result.failure.detail },
    );
  }, []);

  const read = useCallback(async () => {
    const ticket = ++listTicket.current;
    setReloading(true);
    const result = await fetchSkills();
    if (ticket !== listTicket.current) return;
    setReloading(false);
    setFailures({});
    if (!result.ok) {
      setLoad({ state: "failed", detail: result.failure.detail });
      return;
    }
    setLoad({ state: "ready", list: result.list });
    /*
      展开着的那一项：还在就把正文也重读一次（作者多半正是改了它才按的「重新读取」），不在了
      就收起来——摊着一份已经不存在的正文，是在说一件没有的事。
    */
    const open = expandedRef.current;
    if (open === null) return;
    if (result.list.skills.some((skill) => skill.id === open)) void readDetail(open);
    else showExpanded(null);
  }, [readDetail]);

  useEffect(() => {
    void read();
  }, [read]);

  /** 把清单里那一项换成别的样子（开关先动、回话之后换成后端那一份、失败退回）。 */
  const patch = (id: string, change: (skill: SkillSummary) => SkillSummary) =>
    setLoad((current) =>
      current.state !== "ready"
        ? current
        : {
            ...current,
            list: {
              ...current.list,
              skills: current.list.skills.map((skill) => (skill.id === id ? change(skill) : skill)),
            },
          },
    );

  const toggle = async (skill: SkillSummary, enabled: boolean) => {
    if (!skillToggleable(skill) || pending.has(skill.id)) return;
    const before = skill.enabled;
    patch(skill.id, (held) => ({ ...held, enabled }));
    setPending((held) => new Set(held).add(skill.id));
    setFailures((held) => {
      const next = { ...held };
      delete next[skill.id];
      return next;
    });
    const result = await setSkillEnabled(skill.id, enabled);
    setPending((held) => {
      const next = new Set(held);
      next.delete(skill.id);
      return next;
    });
    if (result.ok) {
      patch(skill.id, () => result.skill);
      return;
    }
    // **退回点之前的样子**，不是「取反」：中间若重读过清单，取反会把后端那一份再翻一次。
    patch(skill.id, (held) => ({ ...held, enabled: before }));
    setFailures((held) => ({ ...held, [skill.id]: result.reason }));
  };

  const expand = (id: string) => {
    if (expanded === id) {
      showExpanded(null);
      return;
    }
    showExpanded(id);
    void readDetail(id);
  };

  const list = load.state === "ready" ? load.list : null;
  const shown = list === null ? [] : skillsShown(kind, list.skills);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1 text-[12px] text-(color:--c-a09585)">技能文件夹</div>
          {list === null ? null : (
            /*
              完整路径，单独一个元素装着、**点一下整条选中**（`select-all`）：作者要拿它去
              Finder 里找、或者复制下来，不该从一句话里挑字。
            */
            <div data-skills-root className="select-all break-all font-mono text-[12.5px] leading-5 text-(color:--c-3f3934)">
              {list.root}
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={() => void read()}
          disabled={reloading}
          className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-1.5 text-[12px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
        >
          {SKILLS_RELOAD_LABEL}
        </button>
      </div>

      {load.state === "failed" ? (
        <p role="status" className="text-[13px] leading-5 text-(color:--c-5c554e)">
          没能读到技能文件夹：{load.detail}
        </p>
      ) : null}

      {list === null ? null : (
        <div className="-mt-2 flex flex-col gap-0.5 text-[12px] leading-5 text-(color:--c-a09585)">
          {list.rootExists ? null : <p className="text-(color:--c-5c554e)">{SKILLS_ROOT_MISSING}</p>}
          <p>{SKILLS_HOW_TO}</p>
        </div>
      )}

      {list === null ? null : (
        <div className="flex flex-col gap-3 border-t border-(color:--c-e1d8ce) pt-4">
          <div role="tablist" aria-label="技能分类" data-skill-kinds="" className="flex gap-1 rounded-lg bg-(color:--c-f2eee8) p-1">
            {SKILL_KINDS.map((option) => (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={kind === option.id}
                data-skill-kind={option.id}
                onClick={() => setKind(option.id)}
                className={`flex-1 rounded-md px-2 py-1 text-[12px] transition ${kind === option.id ? "bg-white font-medium text-(color:--c-36423e) shadow-sm" : "text-(color:--c-8d8278) hover:text-(color:--c-5a5149)"}`}
              >
                {option.label}
              </button>
            ))}
          </div>
          {shown.length === 0 && kind === "file" ? (
            /* 外部那一类空着：说一句怎么加（路径就在上面）。不只在文件夹在的时候说——不在的话上面那句「建一个就行」接得上这一句。 */
            <p data-skills-empty="" className="text-[13px] leading-5 text-(color:--c-5c554e)">
              {SKILLS_FILE_EMPTY}
            </p>
          ) : (
            <ul aria-label="技能清单" className="flex flex-col gap-2">
              {shown.map((skill) => (
                <SkillRow
                  key={skill.id}
                  skill={skill}
                  open={expanded === skill.id}
                  detail={detail !== null && detail.id === skill.id ? detail : null}
                  pending={pending.has(skill.id)}
                  failure={failures[skill.id] ?? null}
                  onExpand={() => expand(skill.id)}
                  onToggle={(enabled) => void toggle(skill, enabled)}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function SkillRow({
  skill,
  open,
  detail,
  pending,
  failure,
  onExpand,
  onToggle,
}: {
  skill: SkillSummary;
  open: boolean;
  detail: Detail | null;
  pending: boolean;
  failure: string | null;
  onExpand: () => void;
  onToggle: (enabled: boolean) => void;
}) {
  const toggleable = skillToggleable(skill);
  const bodyId = `skill-body-${skill.id}`;
  return (
    <li data-skill={skill.id} className="rounded-lg border border-(color:--c-e1d8ce) bg-white">
      <div className="flex items-start gap-3 p-3">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={onExpand}
          className="min-w-0 flex-1 text-left"
        >
          <span className={`block text-[13px] font-medium ${skill.error === null ? "text-(color:--c-3f3934)" : "text-(color:--c-8b8377)"}`}>
            {skill.name}
          </span>
          {skill.description === "" ? null : (
            /* 一行，超出省略，悬停看全（`title`）；展开着的那一项整句换行摆出来。 */
            <span
              title={skill.description}
              className={`mt-0.5 block text-[12px] leading-5 text-(color:--c-6d635a) ${open ? "break-words" : "truncate"}`}
            >
              {skill.description}
            </span>
          )}
          <span className="mt-0.5 block text-[11.5px] leading-5 text-(color:--c-a09585)">{skillSourceLabel(skill)}</span>
          {skill.error === null ? null : (
            <span data-skill-error className="mt-0.5 block text-[12px] leading-5 text-(color:--c-a4685c)">
              认不出这个技能：{skill.error}
            </span>
          )}
        </button>
        <label
          className={`flex shrink-0 items-center gap-1.5 pt-0.5 text-[12px] ${toggleable ? "text-(color:--c-5c554e)" : "text-(color:--c-b5aca2)"}`}
        >
          <input
            type="checkbox"
            aria-label={`启用技能「${skill.name}」`}
            /*
              认不出的那一项画成没勾、灰着：它这一轮**用不上**，不管设置里记的是开还是关。
              画成勾着的灰开关，作者会以为它在用、只是改不了。
            */
            checked={toggleable && skill.enabled}
            disabled={!toggleable || pending}
            onChange={(event) => onToggle(event.target.checked)}
            className="shrink-0"
          />
          <span>{SKILLS_ENABLED_LABEL}</span>
        </label>
      </div>

      {failure === null ? null : (
        <p role="status" className="border-t border-(color:--c-f0eae2) px-3 py-2 text-[12px] leading-5 text-(color:--c-a4685c)">
          {failure}
        </p>
      )}

      {open ? <SkillBody id={bodyId} detail={detail} /> : null}
    </li>
  );
}

/** 展开那一块：`SKILL.md` 的正文（只读）和文件夹里还有哪些文件。 */
function SkillBody({ id, detail }: { id: string; detail: Detail | null }) {
  return (
    <div id={id} data-skill-body className="border-t border-(color:--c-f0eae2) px-3 py-3">
      {detail === null || detail.state === "loading" ? (
        <p className="text-[12px] text-(color:--c-a09585)">正在读…</p>
      ) : detail.state === "failed" ? (
        <p role="status" className="text-[12px] leading-5 text-(color:--c-5c554e)">
          没能读到正文：{detail.detail}
        </p>
      ) : (
        <>
          {/*
            正文原样、保留换行，不过 markdown：这一块回答的是「AI 读到的是什么」，渲染过的样子
            会把作者写的 `#`、`-` 藏起来，而 AI 拿到的正是这些字。
          */}
          <div
            data-skill-text
            className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-(color:--c-fbf8f3) px-3 py-2 text-[12.5px] leading-6 text-(color:--c-3f3934)"
          >
            {detail.skill.body === "" ? (
              <span className="text-(color:--c-a09585)">（没有正文）</span>
            ) : (
              detail.skill.body
            )}
          </div>
          {detail.skill.files.length === 0 ? (
            <p className="mt-2 text-[12px] leading-5 text-(color:--c-a09585)">文件夹里没有别的文件。</p>
          ) : (
            <div className="mt-2 text-[12px] leading-5 text-(color:--c-a09585)">
              <div>文件夹里还有：</div>
              <ul data-skill-files className="mt-0.5 flex flex-col font-mono text-[12px] text-(color:--c-5c554e)">
                {detail.skill.files.map((file) => (
                  <li key={file} className="break-all">
                    {file}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
