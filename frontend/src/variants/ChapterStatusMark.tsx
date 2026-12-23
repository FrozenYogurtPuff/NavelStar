import { useCallback, useState } from "react";
import { CHAPTER_STATUS_LABEL, statusOf } from "../chapterStatus";
import type { Chapter, ChapterStatus } from "../types";
import { Chevron } from "../ui";
import { RowMenu } from "./RowMenu";
import { chapterStatusMenuItems, useStructureEdits } from "./structureEdits";

/**
 * 章树上那一章的状态记号（CHAPTERSTATE）：**只有不是草稿的才画**，草稿什么都不画（缺省那一档不占地方）。定稿一个空心圈（琥珀色）、已发布一个实心点（绿），
 * 指上去说是哪一档（`title`），读屏报「状态：定稿」。
 *
 * 摆在章名后面、跟着名字那一格走（`shrink-0`，名字长了先截名字）：不挤右边的字数、不盖锁——那两样在行的另一头，这一颗在名字那一格里。
 */
export function ChapterStatusMark({ status, className = "" }: { status: ChapterStatus | undefined; className?: string }) {
  const value = statusOf({ status });
  if (value === "draft") return null;
  const word = CHAPTER_STATUS_LABEL[value];
  return (
    <span
      role="img"
      aria-label={`状态：${word}`}
      title={word}
      data-chapter-status={value}
      className={`inline-block h-[7px] w-[7px] shrink-0 rounded-full ${
        value === "published" ? "bg-(color:--c-2f6b41)" : "border-[1.5px] border-(color:--c-b87819)"
      } ${className}`}
    />
  );
}

/**
 * 正文抬头「卷 · 第X章」那一行末尾那一颗（CHAPTERSTATE）：写着这一章现在是哪一档，点开同章树右键那张菜单（`chapterStatusMenuItems`，一样的三项、一样的拦法、
 * 一样能撤销）。菜单摆在这颗按钮底下。草稿那一档字淡一点：缺省那一档不抢眼。
 */
export function ChapterStatusPicker({ chapter }: { chapter: Chapter }) {
  const edits = useStructureEdits();
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const close = useCallback(() => setAt(null), []);
  const value = statusOf(chapter);
  const word = CHAPTER_STATUS_LABEL[value];
  return (
    <>
      <button
        type="button"
        data-chapter-status-picker={value}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-label={`章节状态：${word}`}
        title="章节状态"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setAt((held) => (held === null ? { x: box.left, y: box.bottom + 4 } : null));
        }}
        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-px transition hover:bg-(color:--c-f2ede5) ${
          value === "draft" ? "" : "text-(color:--c-6f6358)"
        }`}
      >
        <ChapterStatusMark status={value} />
        <span>{word}</span>
        <Chevron className="text-(color:--c-978c82)" />
      </button>
      {at !== null && <RowMenu label="章节状态" at={at} onClose={close} items={chapterStatusMenuItems(edits, [chapter])} />}
    </>
  );
}
