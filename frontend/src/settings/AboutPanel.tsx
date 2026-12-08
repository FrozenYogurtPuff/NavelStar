import { useEffect, useState } from "react";
import { fetchAppChangelog, type AppChangelog } from "../api/appVersion";
import { Markdown } from "../agent/markdown";
import {
  ABOUT_LOAD_FAILED,
  ABOUT_LOADING,
  ABOUT_NO_NOTES,
  ABOUT_NOTES_TITLE,
  ABOUT_VERSION_LABEL,
  aboutVersionText,
} from "./panel";

/**
 * 设置 →「通用 · 所有书都用这一份」→「关于」（EXP-BATCH46 第 2 条，作者 12-08 批：「设置里加一页『关于』：版本号 + 更新说明」）。
 * 书里的设置页、书架上的设置框都是这一块。
 *
 * - **版本**：后端说的那一个（`GET /app/changelog` 的 `version`，同 `GET /app/version`：`20261209-1a2b3c4` 那样）；开发时是 `dev`，印「开发版」。
 * - **更新说明**：出包时在签名之前带进包里的那一份 `CHANGELOG.md`（后端原样给 Markdown），用协作栏同一套渲染画（`agent/markdown.tsx` 的
 *   `Markdown`：手写的子集、直接建 React 节点，不另装库）。没有（开发版、12-09 以前出的包）就说一句没有。
 * - 读不到就说读不到（`ABOUT_LOAD_FAILED`），不编版本号。
 */
export function AboutPanel() {
  const [about, setAbout] = useState<AppChangelog | null | "loading">("loading");
  useEffect(() => {
    let alive = true;
    void fetchAppChangelog().then((found) => {
      if (alive) setAbout(found);
    });
    return () => {
      alive = false;
    };
  }, []);

  if (about === "loading") {
    return <p className="text-[13px] leading-6 text-(color:--c-978c82)">{ABOUT_LOADING}</p>;
  }
  if (about === null) {
    return (
      <p role="status" className="text-[13px] leading-6 text-(color:--c-5c554e)">
        {ABOUT_LOAD_FAILED}
      </p>
    );
  }
  return (
    <div data-about-panel="" className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline gap-2 text-[13px]">
        <span className="font-medium text-(color:--c-3f3934)">{ABOUT_VERSION_LABEL}</span>
        <span data-about-version="" className="min-w-0 break-all text-(color:--c-5c554e)">
          {aboutVersionText(about.version)}
        </span>
      </div>
      <section aria-label={ABOUT_NOTES_TITLE} className="border-t border-(color:--c-e1d8ce) pt-4">
        <h2 className="text-[13px] font-medium text-(color:--c-3f3934)">{ABOUT_NOTES_TITLE}</h2>
        {about.changelog.trim() === "" ? (
          <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-978c82)">{ABOUT_NO_NOTES}</p>
        ) : (
          <ReleaseNotes text={about.changelog} className="mt-2" />
        )}
      </section>
    </div>
  );
}

/**
 * 一份更新说明画出来的样子：「关于」那一页、升级提示点「看看改了什么」开的那个框共用（两处同一个长相）。字号、颜色同协作栏里 AI 的回答
 * （`Markdown` 只管粗细、边框、间距，字号颜色由外面这一层给）。
 */
export function ReleaseNotes({ text, className = "" }: { text: string; className?: string }) {
  return (
    <div data-release-notes="" className={`break-words text-[13px] leading-6 text-(color:--c-3f3934) ${className}`}>
      <Markdown text={text} />
    </div>
  );
}
