import { useCallback, useEffect, useState } from "react";
import { listPackages } from "../api/writes";
import {
  CREATE_ACTION,
  CREATE_EXPLANATION,
  CREATE_LABEL,
  displayPackageName,
  OPENING,
  packageNameProblem,
  ROSTER_EMPTY,
  ROSTER_LABEL,
  rosterFailureMessage,
  samePackage,
} from "./library";

/**
 * 名单 / 新建 / 名字校验——「作品包」对话框（`PackagePanel`）和作品选择主页（`WorkHome`）共用
 * 的那一份。
 *
 * 调度端 133：「复用 `PackagePanel` 那套名单 / 新建 / 名字校验，别另写一份（另写就是第二把尺）」。
 * 所以这三样是从 `PackagePanel` 里**原样搬出来**的：DOM、措辞、判断一个字没改，
 * `PackagePanel.test.tsx` / `entry.test.tsx` 照旧守着它们在对话框里的样子；判断仍然全在
 * `library.ts`（`packageNameProblem`、`displayPackageName`、`ROSTER_EMPTY`……），这里一句都不含。
 *
 * 两处不同的只有「点了名单上的一部之后」：
 *
 * - 对话框里是**选中**（单选，再按「切换」、再确认）——那一下要把开着的那一部整个换掉；
 * - 主页上是**打开**（点一下就进）——主页上没有开着的东西可换。
 */

/**
 * 读名单。`roster` 为 `null` 是还没读回来——和「读回来是空的」不是一回事。读不回来就当空，
 * 那句话交给调用方的 `onFailure`（对话框和主页都把它摆在自己那一格 `role="status"` 里）。
 *
 * `reload` 给主页用：作者从主页去「项目设置」改了作品文件夹，关框之后名单得跟着换。
 */
export function useRoster(onFailure: (message: string | null) => void) {
  const [roster, setRoster] = useState<string[] | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    void listPackages().then((result) => {
      if (!alive) return;
      if (result.ok) setRoster(result.value.packages);
      else {
        setRoster([]);
        onFailure(rosterFailureMessage(result));
      }
    });
    return () => {
      alive = false;
    };
    // `onFailure` 是调用方的 `setState`，身份稳；只由「再读一次」驱动。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);

  const reload = useCallback(() => setRound((count) => count + 1), []);
  return { roster, reload };
}

type RosterListProps =
  | {
      /** 对话框：单选。 */
      mode: "pick";
      roster: string[] | null;
      /** 现在开着的那一部（`work.packageName`，带后缀），那一行后面写「现在开着」。 */
      current: string;
      selected: string | null;
      onSelect: (name: string) => void;
    }
  | {
      /** 主页：每一行是一颗按钮，点了就打开。 */
      mode: "open";
      roster: string[] | null;
      /** 正在打开的那一部；那一行后面写「正在打开…」。 */
      opening: string | null;
      disabled: boolean;
      onOpen: (name: string) => void;
    };

/**
 * 名单。空名单那一句（`ROSTER_EMPTY`，「去『项目设置』里的『作品文件夹』看看程序在哪儿找」）
 * 两处一样——主页上也有一颗「项目设置」，那句指路话在那儿同样走得通。
 *
 * **屏幕上只出现名字，不出现路径**：works root 在哪儿由程序决定，这一格不需要作者知道。
 */
export function RosterList(props: RosterListProps) {
  const { roster } = props;
  if (roster === null) return null;
  if (roster.length === 0) {
    return <p className="mt-3 text-[12px] text-[#a1968b]">{ROSTER_EMPTY}</p>;
  }
  if (props.mode === "open") {
    return (
      <div
        role="group"
        aria-label={ROSTER_LABEL}
        className="mt-3 max-h-72 overflow-y-auto rounded-lg border border-[#e1d8ce] bg-white"
      >
        {roster.map((name) => (
          <button
            key={name}
            type="button"
            disabled={props.disabled}
            onClick={() => props.onOpen(name)}
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[14px] text-[#3f3934] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
          >
            <span className="min-w-0 flex-1 truncate">{displayPackageName(name)}</span>
            {props.opening !== null && samePackage(props.opening, name) && (
              <span className="shrink-0 text-[12px] text-[#8d8277]">{OPENING}</span>
            )}
          </button>
        ))}
      </div>
    );
  }
  const { current, selected, onSelect } = props;
  return (
    <div
      role="radiogroup"
      aria-label={ROSTER_LABEL}
      className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-[#e1d8ce] bg-white"
    >
      {roster.map((name) => (
        <label
          key={name}
          className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[13px] text-[#3f3934] transition hover:bg-[#f7f3ec]"
        >
          <input
            type="radio"
            name="navelstar-package"
            checked={selected !== null && samePackage(selected, name)}
            onChange={() => onSelect(name)}
          />
          {/* 屏幕上只出现名字。**不出现路径**——这一波不做任何路径输入
              框，works root 在哪儿由程序决定，作者不需要知道。 */}
          <span className="min-w-0 truncate">{displayPackageName(name)}</span>
          {samePackage(name, current) && (
            <span className="shrink-0 text-[12px] text-[#8d8277]">现在开着</span>
          )}
        </label>
      ))}
    </div>
  );
}

/**
 * 新建：说明、名字框、按钮、当场看得出的毛病。
 *
 * **名字校验长在这里面**（`packageNameProblem`），不由调用方传：用这一格就一定过这道校验，
 * 没有「用了这个框、却换了一套校验」的写法。调用方自己的 `runCreate` 里仍然再问一次
 * `packageNameProblem`——按钮灰着挡的是鼠标，那一句挡的是任何绕过按钮调到它的路。
 */
export function CreatePackageField({
  value,
  onChange,
  busy,
  creating,
  onCreate,
}: {
  value: string;
  onChange: (next: string) => void;
  /** 别的事正在飞（切换、打开），这颗也按不动。 */
  busy: boolean;
  creating: boolean;
  onCreate: () => void;
}) {
  const problem = packageNameProblem(value);
  return (
    <>
      <p className="mt-4 text-[13px] leading-6 text-[#6b6058]">{CREATE_EXPLANATION}</p>
      <div className="mt-2 flex items-center gap-3">
        <input
          type="text"
          value={value}
          aria-label={CREATE_LABEL}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-[#d8cfc4] bg-white px-3 py-2 text-[13px] text-[#3f3934]"
        />
        <button
          type="button"
          disabled={problem !== null || busy}
          onClick={onCreate}
          className="shrink-0 rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#5c554e] transition hover:bg-[#f7f3ec] disabled:cursor-not-allowed disabled:text-[#b5aca2]"
        >
          {creating ? "正在新建…" : CREATE_ACTION}
        </button>
      </div>
      {problem !== null && (
        <p className="mt-2 text-[12px] leading-5 text-[#a1968b]">{problem}</p>
      )}
    </>
  );
}
