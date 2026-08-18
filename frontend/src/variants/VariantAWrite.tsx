import { useEffect, useRef, useState } from "react";
import { work } from "../fixture";
import { manuscriptCharacterCount } from "../manuscript";
import { nodeLabel, planNodesAt, refOrdinalAt, timePointsOf, timeTitle } from "../model";
import { useChapter, useSession } from "../session";
import type { ContextItem } from "../types";
import type { StoryTime } from "../model";
import {
  manuscriptBeatColor,
  PlainTextManuscript,
  type ManuscriptBeatBand,
  type ManuscriptSelection,
} from "../PlainTextManuscript";
import { Glyph, Kicker, Rule, Tag, TinyButton } from "../ui";

function StructureTree({
  dimmed = false,
  onBeatSelect,
  onBeatModeClear,
  onBeatTitleConfirm,
}: {
  dimmed?: boolean;
  onBeatSelect?: (beatId: string) => void;
  onBeatModeClear?: () => void;
  onBeatTitleConfirm?: (beatId: string) => void;
}) {
  const session = useSession();
  const { chapter } = useChapter();
  const [editingBeatId, setEditingBeatId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState("");
  const [newBeatTitle, setNewBeatTitle] = useState("");
  const [colorBeatId, setColorBeatId] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingBeatId === null) return;
    titleInputRef.current?.focus();
    titleInputRef.current?.select();
  }, [editingBeatId]);

  useEffect(() => {
    if (session.beatId !== null) return;
    setEditingBeatId(null);
    setColorBeatId(null);
  }, [session.beatId]);

  const confirmRename = (beatId: string) => {
    session.renameBeat(chapter.id, beatId, editingTitle);
    setEditingBeatId(null);
    onBeatTitleConfirm?.(beatId);
  };

  const addBeat = () => {
    const id = session.addBeat(chapter.id, newBeatTitle);
    if (id === null) return;
    setNewBeatTitle("");
    session.setBeatId(null);
    setEditingBeatId(null);
  };

  return (
    <aside className="flex min-h-0 w-[232px] shrink-0 flex-col border-r border-[#d8cfc4] bg-[#f4f0ea] transition">
      <div
        className={`px-4 pt-4 transition ${
          dimmed ? "pointer-events-none opacity-35" : ""
        }`}
      >
        <button
          type="button"
          onClick={() => session.setSearchOpen(true)}
          className="flex w-full items-center gap-2 rounded-lg bg-white px-3 py-2 text-left text-[11px] text-[#756b62] shadow-sm ring-1 ring-[#e3dbd2]"
        >
          <Glyph name="search" className="text-[16px]" />搜索全书
          <span className="ml-auto text-[10px] text-[#b4a99e]">⌘ K</span>
        </button>
      </div>
      <div
        className={`flex items-center justify-between px-4 pb-3 pt-4 transition ${
          dimmed ? "pointer-events-none opacity-35" : ""
        }`}
      >
        <div>
          <Kicker className="text-[#988d82]">作品结构</Kicker>
          <div className="mt-1 text-[12px] font-medium text-[#4f4842]">卷与章</div>
        </div>
        <TinyButton className="h-7 w-7 rounded-lg bg-white p-0 text-[#977044] shadow-sm ring-1 ring-[#ded4c9]">
          <Glyph name="plus" />
        </TinyButton>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        {work.volumes.map((volume) => (
          <div key={volume.id} className="mb-5">
            <div
              className={`flex items-center gap-2 px-2 pb-2 text-[11px] font-semibold text-[#766b60] transition ${
                dimmed ? "opacity-35" : ""
              }`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[#d79a35]" />
              {volume.title}
            </div>
            {work.chapters
              .filter((item) => item.volumeId === volume.id)
              .map((item) => (
                <div key={item.id}>
                  <button
                    type="button"
                    onClick={() => {
                      session.setChapterId(item.id);
                      session.setParagraph(null);
                      session.setBeatId(null);
                      onBeatModeClear?.();
                    }}
                    className={`group mb-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition ${
                      dimmed ? "pointer-events-none opacity-35" : ""
                    } ${
                      item.id === chapter.id
                        ? "bg-white shadow-sm ring-1 ring-[#ded4c9]"
                        : "hover:bg-white/60"
                    }`}
                  >
                    <span
                      className={`text-[11px] ${
                        item.id === chapter.id
                          ? "text-[#b87819]"
                          : "text-[#a79b8d]"
                      }`}
                    >
                      {item.id === chapter.id ? "▾" : "·"}
                    </span>
                    <span
                      className={`min-w-0 flex-1 truncate text-[12px] ${
                        item.id === chapter.id
                          ? "font-semibold text-[#2c3734]"
                          : "text-[#645b53]"
                      }`}
                    >
                      {item.title.replace(/^第.+章\s/, "")}
                    </span>
                    <span className="text-[10px] text-[#aaa095]">
                      {item.wordCount || "—"}
                    </span>
                  </button>
                  {item.id === chapter.id && (
                    <div className="mb-2 ml-5 border-l border-[#d8cfc4] pl-2">
                      {chapter.beats.map((beat, beatIndex) => {
                        const active = session.beatId === beat.id;
                        const editing = editingBeatId === beat.id;
                        const color =
                          session.beatColors[beat.id] ??
                          manuscriptBeatColor(beatIndex);
                        const range = session.beatRanges[beat.id];
                        const itemText = session.drafts[item.id] ?? item.text;
                        const characterCount =
                          range === null || range === undefined
                            ? 0
                            : manuscriptCharacterCount(
                                itemText,
                                range.start,
                                range.end,
                              );
                        return (
                          <div
                            key={beat.id}
                            className={`relative flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[11px] transition ${
                              active
                                ? "z-20 font-medium opacity-100 shadow-sm"
                                : "text-[#958a7f] hover:text-[#5a5149]"
                            }`}
                            style={{
                              color: active
                                ? color
                                : `color-mix(in srgb, ${color} 48%, #71675e)`,
                              ...(active
                                ? {
                                    background: `color-mix(in srgb, ${color} 13%, white)`,
                                  }
                                : {}),
                            }}
                            onClick={() => {
                              if (!active) onBeatSelect?.(beat.id);
                              setEditingBeatId(beat.id);
                              setEditingTitle(beat.title);
                            }}
                          >
                            <button
                              type="button"
                              aria-label={`更改节拍「${beat.title}」颜色`}
                              className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-white/75 transition hover:scale-125"
                              style={{
                                background: color,
                                boxShadow: active
                                  ? `0 0 0 2px color-mix(in srgb, ${color} 28%, transparent)`
                                  : "none",
                              }}
                              onClick={(event) => {
                                event.stopPropagation();
                                setColorBeatId((current) =>
                                  current === beat.id ? null : beat.id,
                                );
                              }}
                            />
                            {editing ? (
                              <input
                                ref={titleInputRef}
                                aria-label={`节拍「${beat.title}」名称`}
                                value={editingTitle}
                                onChange={(event) =>
                                  setEditingTitle(event.target.value)
                                }
                                onClick={(event) => event.stopPropagation()}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    confirmRename(beat.id);
                                  }
                                  if (event.key === "Escape") {
                                    setEditingBeatId(null);
                                  }
                                }}
                                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-[11px] font-medium outline-none"
                              />
                            ) : (
                              <span className="min-w-0 flex-1 truncate">
                                {beat.title}
                              </span>
                            )}
                            {editing ? (
                              <button
                                type="button"
                                aria-label={`确认节拍「${beat.title}」名称`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  confirmRename(beat.id);
                                }}
                                className="ml-auto grid h-5 w-5 place-items-center rounded-md bg-white/80 text-[12px] shadow-sm"
                              >
                                ✓
                              </button>
                            ) : (
                              <button
                                type="button"
                                aria-label={`节拍「${beat.title}」字数 ${characterCount}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  if (!active) onBeatSelect?.(beat.id);
                                  setEditingBeatId(beat.id);
                                  setEditingTitle(beat.title);
                                }}
                                className="ml-auto text-[10px] tabular-nums opacity-60"
                              >
                                {characterCount > 0 ? characterCount : "—"}
                              </button>
                            )}
                            {colorBeatId === beat.id && (
                              <div
                                className="absolute left-1 top-8 z-50 w-[164px] rounded-xl border border-[#ddd2c5] bg-[#fffdf9] p-2.5 shadow-xl"
                                onClick={(event) => event.stopPropagation()}
                              >
                                <div className="grid grid-cols-4 gap-2">
                                  {[
                                    "#5b8def",
                                    "#3cb371",
                                    "#d49a18",
                                    "#d4679a",
                                    "#8a7ce6",
                                    "#2aa8a0",
                                    "#e07a4c",
                                    "#6b9e3a",
                                  ].map((preset) => (
                                    <button
                                      type="button"
                                      key={preset}
                                      aria-label={`使用颜色 ${preset}`}
                                      className="h-6 rounded-md border-2 border-white shadow-sm transition hover:scale-110"
                                      style={{ background: preset }}
                                      onClick={() => {
                                        session.setBeatColor(beat.id, preset);
                                        setColorBeatId(null);
                                      }}
                                    />
                                  ))}
                                </div>
                                <label className="mt-2 flex items-center justify-between text-[10px] text-[#8f8378]">
                                  自定义颜色
                                  <input
                                    type="color"
                                    aria-label="自定义节拍颜色"
                                    value={color}
                                    onChange={(event) =>
                                      session.setBeatColor(
                                        beat.id,
                                        event.target.value,
                                      )
                                    }
                                    className="h-6 w-10 cursor-pointer border-0 bg-transparent p-0"
                                  />
                                </label>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <div className="mt-1 flex w-full items-center gap-2 rounded-md border border-dashed border-[#cfc4b8] px-2 py-1.5 transition">
                        <span className="w-2.5 text-center text-[12px] text-[#b29f89]">＋</span>
                        <input
                          aria-label="添加节奏"
                          value={newBeatTitle}
                          onChange={(event) => setNewBeatTitle(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              addBeat();
                            }
                            if (event.key === "Escape") setNewBeatTitle("");
                          }}
                          placeholder="添加节奏"
                          className="min-w-0 flex-1 bg-transparent font-mono text-[10px] text-[#6f655c] outline-none placeholder:text-[#aa9e92]"
                        />
                        <button
                          type="button"
                          aria-label="确认添加节奏"
                          disabled={newBeatTitle.trim() === ""}
                          onClick={addBeat}
                          className="grid h-5 w-5 place-items-center rounded-md text-[12px] text-[#8e651f] disabled:text-[#b9aea3]"
                        >
                          {newBeatTitle.trim() === "" ? "—" : "✓"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
          </div>
        ))}
        <button
          type="button"
          className={`flex w-full items-center gap-2 rounded-lg border border-dashed border-[#cfc4b8] px-3 py-2 text-left text-[11px] text-[#a09284] hover:bg-white/50 ${
            dimmed ? "pointer-events-none opacity-35" : ""
          }`}
        >
          <Glyph name="plus" />新建章
        </button>
      </div>
    </aside>
  );
}

function CurrentStoryTimePicker({
  time,
  derived,
}: {
  time: StoryTime;
  derived: StoryTime;
}) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const overridden = session.timeOverride !== null;
  // Conflicts belong to the derived result: an override is the author already
  // having settled it for this round.
  const conflicts = derived.conflicts ?? [];
  const selectedId = overridden
    ? session.timeOverride || "baseline"
    : derived.id ?? "default-baseline";

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (
        rootRef.current !== null &&
        !rootRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={`当前故事时间：${time.title}`}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] transition ${
            open
              ? "border-[#c69745] bg-[#fff8e8] text-[#7f541b]"
              : "border-[#ded4c9] bg-[#faf7f1] text-[#514840] hover:border-[#c69745]"
          }`}
        >
          <Glyph name="clock" className="text-[14px] text-[#b87819]" />
          <span className="font-medium">{time.title}</span>
          {overridden && <Tag tone="accent" className="px-1.5 py-0.5">本轮</Tag>}
          {conflicts.length > 0 && (
            <Tag tone="pink" className="px-1.5 py-0.5">
              {conflicts.length} 处冲突
            </Tag>
          )}
          <span className="text-[#aa9a89]">⌄</span>
        </button>
        {overridden && (
          <button
            type="button"
            aria-label="重置为默认时点"
            onClick={() => session.setTimeOverride(null)}
            className="grid h-7 w-7 place-items-center rounded-lg border border-[#ded4c9] bg-white text-[14px] text-[#927044] hover:border-[#c69745] hover:bg-[#fff8e8]"
          >
            ↺
          </button>
        )}
      </div>
      {open && (
        <div
          role="dialog"
          aria-label="选择当前故事时间"
          className="absolute right-0 top-11 z-50 w-[326px] rounded-2xl border border-[#dfd2c1] bg-[#fffdf9] p-4 shadow-[0_18px_55px_rgba(70,56,41,0.18)]"
        >
          <div className="flex items-start justify-between gap-3 border-b border-[#eee5da] pb-3">
            <div>
              <Kicker className="text-[#a0958a]">本轮当前故事时间</Kicker>
              <div className="mt-1 text-[12px] font-medium text-[#4c443c]">
                {overridden ? "已手动覆盖" : "按作品规则计算"}
              </div>
            </div>
            <Tag tone={overridden ? "accent" : "green"}>
              {overridden ? "本轮覆盖" : "默认"}
            </Tag>
          </div>
          {conflicts.length > 0 && (
            <div
              role="group"
              aria-label="互相矛盾的时间标注"
              className="mt-3 rounded-xl border border-[#eccfcf] bg-[#fdf4f4] p-3"
            >
              <div className="text-[11px] font-medium text-[#96504f]">
                此处有 {conflicts.length} 处互相矛盾的标注
              </div>
              <p className="mt-1 text-[10px] leading-4 text-[#a7807f]">
                系统不会替你挑一个。下面选定只对本轮生效，不会改动计划。
              </p>
              <div className="mt-2 space-y-1">
                {conflicts.map((conflict) => (
                  <button
                    type="button"
                    key={`${conflict.nodeId}-${conflict.refId}`}
                    onClick={() => {
                      session.setTimeOverride(conflict.timePointId);
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-2 text-left text-[10px] text-[#7c6b5c] ring-1 ring-[#f0dede] hover:ring-[#dcb0b0]"
                  >
                    <span className="font-medium text-[#5f544a]">
                      {timeTitle(session.planWork, conflict.timePointId)}
                    </span>
                    <span className="truncate text-[#a89a8c]">
                      {nodeLabel(session.planWork, conflict.nodeId)}
                    </span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => {
                  session.setNodeId(conflicts[0].nodeId);
                  session.setSurface("plan");
                  setOpen(false);
                }}
                className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-[#e6cccc] px-2 py-1.5 text-[10px] text-[#96504f] hover:bg-white"
              >
                去计划页查看这 {conflicts.length} 处 <Glyph name="arrow" />
              </button>
            </div>
          )}
          <div className="mt-4 space-y-1 border-l border-[#e1d5c6] pl-3">
            <button
              type="button"
              onClick={() => {
                session.setTimeOverride(null);
                setOpen(false);
              }}
              className={`relative block w-full rounded-xl px-3 py-2.5 text-left ${selectedId === (derived.id ?? "default-baseline") && !overridden ? "bg-[#fff4dc]" : "hover:bg-[#faf6ef]"}`}
            >
              <span className="absolute -left-[19px] top-3 h-2.5 w-2.5 rounded-full border-2 border-[#fffdf9] bg-[#b87819]" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#51483e]">
                <span>{derived.title}</span>
                {!overridden && <span className="text-[10px] text-[#b87819]">当前默认</span>}
              </div>
              <div className="mt-1 text-[10px] leading-4 text-[#9b8d7d]">{derived.source}</div>
            </button>
            <button
              type="button"
              onClick={() => {
                session.setTimeOverride("");
                setOpen(false);
              }}
              className={`relative block w-full rounded-xl px-3 py-2.5 text-left ${overridden && selectedId === "baseline" ? "bg-[#fff4dc]" : "hover:bg-[#faf6ef]"}`}
            >
              <span className="absolute -left-[19px] top-3 h-2.5 w-2.5 rounded-full border-2 border-[#fffdf9] bg-[#a79b8d]" />
              <div className="text-[11px] font-medium text-[#51483e]">初始</div>
              <div className="mt-1 text-[10px] leading-4 text-[#9b8d7d]">不绑定具体时间点，逻辑上早于时间轴</div>
            </button>
            {timePointsOf(session.planWork).map((point) => (
              <button
                type="button"
                key={point.id}
                onClick={() => {
                  session.setTimeOverride(point.id);
                  setOpen(false);
                }}
                className={`relative block w-full rounded-xl px-3 py-2.5 text-left ${overridden && selectedId === point.id ? "bg-[#fff4dc]" : "hover:bg-[#faf6ef]"}`}
              >
                <span className="absolute -left-[19px] top-3 h-2.5 w-2.5 rounded-full border-2 border-[#fffdf9] bg-[#c69745]" />
                <div className="flex items-center justify-between text-[11px] font-medium text-[#51483e]">
                  <span>{point.title}</span>
                  {overridden && selectedId === point.id && <span className="text-[10px] text-[#b87819]">已选</span>}
                </div>
                <div className="mt-1 text-[10px] leading-4 text-[#9b8d7d]">{point.description}</div>
              </button>
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-[#eee5da] pt-3">
            <span className="text-[10px] text-[#a0958a]">手动选择只影响本轮协作与查看</span>
            <button
              type="button"
              disabled={!overridden}
              onClick={() => {
                session.setTimeOverride(null);
                setOpen(false);
              }}
              className="text-[10px] text-[#9a5a00] disabled:cursor-not-allowed disabled:opacity-35"
            >
              ↺ 重置为默认
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function SelectionPrompt({
  selection,
  clearSelection,
  onSubmit,
  submitted,
  onAccept,
}: {
  selection: ManuscriptSelection;
  clearSelection: () => void;
  onSubmit: () => void;
  submitted: boolean;
  onAccept: () => void;
}) {
  const session = useSession();
  const candidate = work.candidates.find(
    (item) => item.id === session.candidateId,
  )!;
  const hasRange = selection.from !== selection.to && selection.text.trim() !== "";
  const quote = selection.text.replace(/\s+/g, " ").trim();
  return (
    <section
      className="selection-prompt-card rounded-2xl border border-[#d9cbb9] bg-[#fffdf9] p-4 shadow-[0_18px_55px_rgba(70,56,41,0.18)]"
      aria-label="焦点协作"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="grid h-6 w-6 place-items-center rounded-lg bg-[#f7e6c0] text-[13px] text-[#9a5a00]">
              ✦
            </span>
            <Kicker className="text-[#a0958a]">{hasRange ? "就这段" : "当前位置"}</Kicker>
            <Tag tone="accent">{hasRange ? "修改候选" : "插入候选"}</Tag>
          </div>
          <p className="mt-2 line-clamp-2 text-[11px] leading-5 text-[#786d63]">
            {hasRange ? `“${quote}”` : "将在当前光标位置插入正文"}
          </p>
        </div>
        <button
          type="button"
          aria-label="关闭协作卡"
          onClick={clearSelection}
          className="text-lg leading-none text-[#a79b90] hover:text-[#5f554c]"
        >
          ×
        </button>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {["加强压迫感", "理顺因果", "缩短这段"].map((preset) => (
          <button
            type="button"
            key={preset}
            onClick={() => session.setCompose(preset)}
            className="rounded-full border border-[#e3d8cc] bg-[#faf7f2] px-2.5 py-1 text-[10px] text-[#8b7c6d] hover:border-[#cda96c] hover:bg-[#fff7e7]"
          >
            {preset}
          </button>
        ))}
      </div>
      {!submitted ? (
        <>
          <textarea
            aria-label="协作提示"
            value={session.compose}
            onChange={(event) => session.setCompose(event.target.value)}
            rows={3}
            placeholder={hasRange ? "描述你希望怎样修改这段文字……" : "描述你希望在这里写入什么……"}
            className="mt-3 w-full resize-none rounded-xl border border-[#e3d8cc] bg-[#faf8f4] px-3 py-2.5 text-[12px] leading-5 text-[#403a35] outline-none placeholder:text-[#b1a59a] focus:border-[#c2914d]"
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                if (session.compose.trim() !== "") onSubmit();
              }
            }}
          />
          <div className="mt-3 flex items-center justify-between gap-3">
            <span className="text-[10px] text-[#a0958a]">
              生成候选，不会直接改动正文
            </span>
            <button
              type="button"
              onClick={onSubmit}
              disabled={session.compose.trim() === ""}
              className="rounded-lg bg-[#172c2a] px-3.5 py-2 text-[11px] font-medium text-[#f6e7b0] shadow-sm disabled:cursor-not-allowed disabled:opacity-40"
            >
              生成正文候选 <Glyph name="arrow" />
            </button>
          </div>
        </>
      ) : (
        <div className="mt-3 rounded-xl border border-[#dfd1bf] bg-[#fcf8ef] p-3">
          <div className="flex items-center justify-between">
            <div className="text-[11px] font-medium text-[#51483e]">
              {candidate.label} · 纯正文候选
            </div>
            <span className="text-[10px] text-[#a0958a]">可编辑 / 待采纳</span>
          </div>
          <p className="mt-2 font-serif text-[13px] leading-6 text-[#433b34]">
            {candidate.text}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={onAccept}
              className="rounded-lg bg-[#172c2a] px-3 py-2 text-[11px] text-[#f6e7b0]"
            >
              预览并采纳
            </button>
            <button
              type="button"
              onClick={() => session.setCandidateId("v2")}
              className="rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[11px] text-[#6e6257]"
            >
              再要一版
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function MarginPanel({
  selection,
  time,
  dimmed = false,
}: {
  selection: ManuscriptSelection | null;
  time: { title: string; source: string };
  dimmed?: boolean;
}) {
  const session = useSession();
  const { chapter } = useChapter();
  const [tab, setTab] = useState<"context" | "thread">("context");
  const included = session.context.filter((item) => item.included).length;
  const referencePoint = { chapterId: chapter.id, beatId: session.beatId };
  const planHits = planNodesAt(session.planWork, referencePoint);
  return (
    <aside
      className={`flex min-h-0 w-[316px] shrink-0 flex-col border-l border-[#d8cfc4] bg-[#f7f4ef] transition ${
        dimmed ? "pointer-events-none opacity-30" : ""
      }`}
    >
      <div className="border-b border-[#ded6cd] px-5 pb-4 pt-5">
        <div className="flex items-start justify-between gap-2">
          <div>
            <Kicker className="text-[#a0958a]">页边协作</Kicker>
            <div className="mt-1 text-[12px] font-medium text-[#3f4844]">
              {selection === null
                ? "等待正文焦点"
                : selection.from === selection.to
                  ? "当前插入位置"
                  : "当前选区已锁定"}
            </div>
          </div>
          <Tag tone="green">{time.title}</Tag>
        </div>
        <p className="mt-3 text-[11px] leading-5 text-[#81766d]">
          {selection === null
            ? "这里显示当前故事时间和本轮实际会参考的作品材料。"
            : selection.from === selection.to
              ? "点击光标旁的 ✦ 可以从当前位置生成并插入正文。"
              : "协作输入会浮在选中段落下方；关闭后可用选区右下角的 ✦ 再次打开。"}
        </p>
      </div>
      <div className="flex border-b border-[#ded6cd] px-4 pt-2">
        <button
          type="button"
          onClick={() => setTab("context")}
          className={`flex-1 border-b-2 pb-2.5 text-[11px] ${tab === "context" ? "border-[#b87819] font-medium text-[#8b5716]" : "border-transparent text-[#9d9389]"}`}
        >
          正在参考 · {included}
        </button>
        <button
          type="button"
          onClick={() => setTab("thread")}
          className={`flex-1 border-b-2 pb-2.5 text-[11px] ${tab === "thread" ? "border-[#b87819] font-medium text-[#8b5716]" : "border-transparent text-[#9d9389]"}`}
        >
          协作脉络
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {tab === "context" ? (
          <>
            <div className="mb-3 rounded-xl border border-[#e4d9cb] bg-[#fffaf1] p-3 text-[10px] leading-5 text-[#8c7860]">
              自动匹配是本轮工作集建议，不会永久钉选。发送前仍可逐项剔除。
            </div>
            {planHits.length > 0 && (
              <div className="mb-3 rounded-xl border border-[#ded4c9] bg-white p-3">
                <div className="mb-2 text-[10px] font-semibold tracking-[0.08em] text-[#9a8d81]">本处的计划</div>
                <div className="space-y-1.5">
                  {planHits.map((node) => {
                    const ordinal = refOrdinalAt(session.planWork, node, referencePoint);
                    return (
                      <button
                        key={node.id}
                        type="button"
                        onClick={() => {
                          session.setSurface("plan");
                          session.setLineId(node.lineId);
                          session.setPlanFocus(node.parentId);
                          session.setNodeId(node.id);
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-[#f7f1e8]"
                      >
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: session.planWork.lines.find((line) => line.id === node.lineId)?.color ?? "#999" }} />
                        <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-[#514840]">{node.title}</span>
                        {ordinal && ordinal.total > 1 && <span className="shrink-0 text-[10px] text-[#a0958a]">第 {ordinal.index} / {ordinal.total} 处</span>}
                        <Glyph name="arrow" className="text-[#bdb1a5]" />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            {session.context.map((item) => (
              <ContextItemRow
                key={item.id}
                item={item}
                onToggle={() => session.toggleContext(item.id)}
              />
            ))}
            <button
              type="button"
              className="mt-3 w-full rounded-lg border border-[#d8cfc4] bg-white py-2.5 text-[11px] text-[#75695f] hover:border-[#c69745]"
            >
              预览实际上下文清单
            </button>
          </>
        ) : (
          <div className="space-y-3">
            {work.thread.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl border border-[#e1d8ce] bg-white p-3"
              >
                <div className="mb-1 flex items-center gap-2 text-[10px] text-[#a0958a]">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${entry.role === "author" ? "bg-[#b87819]" : "bg-[#a7beb5]"}`}
                  />
                  {entry.role === "author" ? "作者" : "协作"} · {entry.kind}
                </div>
                <p className="text-[11px] leading-5 text-[#756b63]">{entry.text}</p>
              </div>
            ))}
            <button
              type="button"
              className="w-full rounded-lg border border-[#d8cfc4] bg-white py-2.5 text-[11px] text-[#75695f]"
            >
              打开完整脉络
            </button>
          </div>
        )}
      </div>
      <div className="border-t border-[#ded6cd] px-5 py-3 text-[10px] leading-4 text-[#9b9086]">
        当前故事时间来源：{time.source}
      </div>
    </aside>
  );
}

function ContextItemRow({
  item,
  onToggle,
}: {
  item: ContextItem;
  onToggle: () => void;
}) {
  return (
    <label
      className={`mb-2 flex cursor-pointer gap-2 rounded-xl border p-3 ${item.included ? "border-[#e1d4c3] bg-white" : "border-transparent bg-[#eeeae5] opacity-60"}`}
    >
      <input
        type="checkbox"
        checked={item.included}
        onChange={onToggle}
        className="mt-0.5 accent-[#b87819]"
      />
      <span className="min-w-0">
        <span className="block text-[11px] font-medium text-[#514840]">
          {item.title}
        </span>
        <span className="mt-1 block text-[10px] leading-4 text-[#958a80]">
          {item.excerpt}
        </span>
      </span>
    </label>
  );
}

function HistorySheet() {
  const session = useSession();
  return (
    <div
      className="absolute inset-0 z-50 bg-[#172c2a]/20"
      onClick={() => session.setHistoryOpen(false)}
    >
      <div
        className="absolute right-0 top-0 h-full w-[410px] overflow-y-auto border-l border-[#d8cfc4] bg-[#fffdf9] p-6 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-start justify-between">
          <div>
            <Kicker className="text-[#9c9187]">版本与恢复</Kicker>
            <h2 className="mt-2 font-serif text-2xl text-[#2d3733]">
              第三章的修订
            </h2>
          </div>
          <button
            type="button"
            onClick={() => session.setHistoryOpen(false)}
            className="text-xl text-[#a3988e]"
          >
            ×
          </button>
        </div>
        <p className="mt-3 text-[11px] leading-5 text-[#8b8076]">
          自动保存形成不可变修订。恢复会生成新修订，历史不会被抹掉。
        </p>
        <div className="mt-6 space-y-2">
          {work.revisions.map((item, index) => (
            <div
              key={item.id}
              className={`rounded-xl border p-3 ${index === work.revisions.length - 1 ? "border-[#e8c982] bg-[#fff8e8]" : "border-[#e4ddd5] bg-white"}`}
            >
              <div className="flex items-start gap-3">
                <span className="mt-1 h-2 w-2 rounded-full bg-[#b87819]" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between text-[12px] font-medium text-[#484039]">
                    <span>{item.summary}</span>
                    <span className="text-[10px] font-normal text-[#a59b91]">
                      {item.at}
                    </span>
                  </div>
                  <div className="mt-1 text-[10px] text-[#a1988e]">
                    {item.source}
                    {item.bookmark ? ` · 书签「${item.bookmark}」` : ""}
                  </div>
                </div>
              </div>
              <div className="mt-3 flex gap-2 pl-5">
                <TinyButton className="border border-[#d8cfc4] bg-white text-[#665b52]">
                  查看差异
                </TinyButton>
                {index !== work.revisions.length - 1 && (
                  <TinyButton className="text-[#9a5a00]">恢复这一版</TinyButton>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-5 rounded-xl border border-dashed border-[#d8cfc4] p-4 text-center text-[11px] text-[#998e84]">
          <Glyph name="plus" /> 给某一版加书签
        </div>
      </div>
    </div>
  );
}

export function WriteSurface() {
  const session = useSession();
  const { chapter, text, derived, time } = useChapter();
  const [selection, setSelection] = useState<ManuscriptSelection | null>(null);
  const [resetSelectionToken, setResetSelectionToken] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [initialBeatId, setInitialBeatId] = useState<string | null>(null);
  const selectedBeat =
    chapter.beats.find((beat) => beat.id === session.beatId) ?? null;
  const selectedBeatIndex = chapter.beats.findIndex(
    (beat) => beat.id === session.beatId,
  );
  const selectedBeatColor =
    selectedBeatIndex >= 0
      ? session.beatColors[session.beatId ?? ""] ??
        manuscriptBeatColor(selectedBeatIndex)
      : "#b87819";
  const beatBands: readonly ManuscriptBeatBand[] = chapter.beats.map(
    (beat, index) => ({
      id: beat.id,
      title: beat.title,
      range: session.beatRanges[beat.id] ?? null,
      colorIndex: index,
      color: session.beatColors[beat.id],
      active: beat.id === session.beatId,
    }),
  );
  const beatModeActive = selectedBeat !== null;
  const initialBeatSelection =
    selectedBeat !== null && initialBeatId === selectedBeat.id;

  const replaceSelection = () => {
    if (selection === null) return;
    const candidate = work.candidates.find(
      (item) => item.id === session.candidateId,
    );
    if (candidate === undefined) return;
    const nextText =
      text.slice(0, selection.from) +
      candidate.text +
      text.slice(selection.to);
    session.setDraftText(chapter.id, nextText);
    setSubmitted(false);
    setSelection(null);
    setResetSelectionToken((value) => value + 1);
  };

  return (
    <div className="relative flex min-h-0 flex-1">
      <StructureTree
        dimmed={beatModeActive}
        onBeatModeClear={() => setInitialBeatId(null)}
        onBeatTitleConfirm={() => {
          session.setBeatId(null);
          setInitialBeatId(null);
        }}
        onBeatSelect={(beatId) => {
          const alreadyActive = session.beatId === beatId;
          if (alreadyActive) {
            session.setBeatId(null);
            setInitialBeatId(null);
            return;
          }
          session.setBeatId(beatId);
          setInitialBeatId(
            session.beatRanges[beatId] === null ? beatId : null,
          );
        }}
      />
      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-[#fffdf9]">
        <header
          className={`shrink-0 border-b border-[#e4ddd5] px-10 pb-4 pt-6 transition ${
            beatModeActive ? "pointer-events-none opacity-35" : ""
          }`}
        >
          <div className="flex items-start justify-between gap-5">
            <div>
              <div className="flex items-center gap-2 text-[11px] text-[#a0958a]">
                <span>{work.volumes.find((volume) => volume.id === chapter.volumeId)?.title}</span>
                <span>/</span>
                <span>工作稿</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-5">
                <h1 className="font-serif text-[31px] font-semibold tracking-tight text-[#2b3432]">
                  {chapter.title}
                </h1>
                <span className="shrink-0 text-[11px] tabular-nums text-[#9b9086]">
                  {text.length} 字
                </span>
              </div>
            </div>
            <div className="flex flex-col items-end gap-2">
              <CurrentStoryTimePicker time={time} derived={derived} />
              <div className="flex items-center gap-3 text-[11px] text-[#897d72]">
                <span className="flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" />
                  自动保存
                </span>
                <button
                  type="button"
                  onClick={() => session.setHistoryOpen(true)}
                  className="flex items-center gap-1 hover:text-[#9a5a00]"
                >
                  <Glyph name="history" />修订历史
                </button>
              </div>
            </div>
          </div>
          <div className="mt-4 flex items-center gap-2 rounded-lg bg-[#faf7f1] px-3 py-2 text-[10px] text-[#9a8c7e]">
            {selectedBeat === null ? (
              <>
                <Glyph name="write" className="text-[#b87819]" />
                选中文本会自动打开协作卡；单击正文任意位置，会在光标旁显示可再次唤起的 ✦。
              </>
            ) : (
              <>
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ background: selectedBeatColor }}
                />
                <strong className="font-medium text-[#69543a]">
                  正在调整节拍「{selectedBeat.title}」
                </strong>
                <span>
                  {initialBeatSelection
                    ? "在正文中按下一个段落并上下拖动，松手后完成初始范围。"
                    : "上下拖动正文中的横向起止控制柄；范围始终按整段吸附。"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    session.setBeatId(null);
                    setInitialBeatId(null);
                  }}
                  className="ml-auto text-[#9a5a00]"
                >
                  完成
                </button>
              </>
            )}
          </div>
        </header>
        <PlainTextManuscript
          chapterKey={chapter.id}
          chapterTitle={chapter.title}
          text={text}
          resetSelectionToken={resetSelectionToken}
          beatBands={beatBands}
          initialBeatSelection={initialBeatSelection}
          writingTarget={
            session.writingTarget?.chapterId === chapter.id
              ? session.writingTarget
              : null
          }
          onWritingTargetHandled={session.clearWritingTarget}
          onTextChange={(next) => session.setDraftText(chapter.id, next)}
          onBeatRangesDraft={(updates) => session.setBeatRanges(updates)}
          onBeatRangesCommit={(updates, reason, activeBeatId) => {
            session.setBeatRanges(updates);
            const lastBeat = chapter.beats.at(-1);
            if (
              reason !== "start" &&
              lastBeat !== undefined &&
              activeBeatId === lastBeat.id
            ) {
              session.setBeatTailFollowing(lastBeat.id, false);
            }
          }}
          onBeatRangeRemove={(beatId) => {
            session.setBeatRanges([{ beatId, range: null }]);
            session.setBeatTailFollowing(beatId, false);
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          onBeatAtCaret={(beatId) => {
            session.setBeatId(beatId);
            setInitialBeatId(null);
          }}
          onBeatModeExit={() => {
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          onInitialBeatSelectionComplete={() => setInitialBeatId(null)}
          onInitialBeatSelectionCancel={() => {
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          onSelectionChange={(next) => {
            setSelection(next);
            setSubmitted(false);
            if (next !== null) {
              session.setParagraph(next.paragraphIndex);
            }
          }}
          renderSelectionPanel={(next, clearSelection) => (
            <SelectionPrompt
              selection={next}
              clearSelection={clearSelection}
              submitted={submitted}
              onSubmit={() => setSubmitted(true)}
              onAccept={replaceSelection}
            />
          )}
        />
      </main>
      <MarginPanel
        selection={selection}
        time={time}
        dimmed={beatModeActive}
      />
      {beatModeActive && !initialBeatSelection && selectedBeat !== null && (
        <button
          type="button"
          aria-label="完成节拍范围调整"
          onClick={() => {
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          className="absolute left-1/2 top-3 z-40 flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/45 bg-[#172c2a]/90 px-4 py-2 text-[11px] text-white shadow-lg"
        >
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: selectedBeatColor }}
          />
          正在调整「{selectedBeat.title}」 · 点击完成
        </button>
      )}
      {initialBeatSelection && (
        <button
          type="button"
          aria-label="取消设置节拍初始范围"
          onClick={() => {
            session.setBeatId(null);
            setInitialBeatId(null);
          }}
          className="absolute left-1/2 top-3 z-40 -translate-x-1/2 rounded-full border border-white/45 bg-[#172c2a]/90 px-4 py-2 text-[11px] text-white shadow-lg"
        >
          在文稿中点击一个段落，或按住并上下拖动选择连续段落 · Esc 取消
        </button>
      )}
      {session.historyOpen && <HistorySheet />}
    </div>
  );
}
