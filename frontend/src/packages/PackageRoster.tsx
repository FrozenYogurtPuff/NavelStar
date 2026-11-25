import { useCallback, useEffect, useState } from "react";
import { listPackages } from "../api/writes";
import { NameDialog } from "../NameDialog";
import { bookDetailsOf, type BookDetail } from "./bookshelf";
import {
  CREATE_ACTION,
  CREATE_EXPLANATION,
  CREATE_LABEL,
  displayPackageName,
  NEW_WORK_LABEL,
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
 * 所以这几样是从 `PackagePanel` 里**原样搬出来**的：DOM、措辞、判断一个字没改，
 * `PackagePanel.test.tsx` / `entry.test.tsx` 照旧守着它们在对话框里的样子；判断仍然全在
 * `library.ts`（`packageNameProblem`、`displayPackageName`、`ROSTER_EMPTY`……），这里一句都不含。
 *
 * ~~两处不同的只有「点了名单上的一部之后」：对话框里是**选中**……；主页上是**打开**（点一下就进）。~~
 * 2026-09-12 主页换成了书架（136，作者：「换成一个轻度拟物的书架」），书一本一本画在
 * `WorkHome.tsx` 里，不再走这里的名单那一格——`RosterList` 只剩对话框那一支（单选），主页那一支
 * （每行一颗按钮）随之删掉。主页和对话框仍然共用的是：读名单（`useRoster`）、名字校验
 * （`packageNameProblem`，对话框里是 `CreatePackageField`，书架上是 `NewPackageDialog`）。
 */

/**
 * 读名单。`roster` 为 `null` 是还没读回来——和「读回来是空的」不是一回事。读不回来就当空，
 * 那句话交给调用方的 `onFailure`（对话框和主页都把它摆在自己那一格 `role="status"` 里）。
 *
 * `details` 是 136-BE 给书架的每一本概况（书名、章数、字数、上次改的时间）；后端不给就是空的，
 * 书架照样用名字画。`reload` 给主页用：作者从主页去「项目设置」改了作品文件夹，关框之后名单得跟着换。
 */
export function useRoster(onFailure: (message: string | null) => void) {
  const [roster, setRoster] = useState<string[] | null>(null);
  const [details, setDetails] = useState<readonly BookDetail[]>([]);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let alive = true;
    void listPackages().then((result) => {
      if (!alive) return;
      if (result.ok) {
        setRoster(result.value.packages);
        setDetails(bookDetailsOf(result.value));
      } else {
        setRoster([]);
        setDetails([]);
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
  return { roster, details, reload };
}

type RosterListProps = {
  /**
   * 对话框：单选。~~主页那一支（`"open"`）~~ 2026-09-12 随主页换成书架删了，只剩这一支；
   * `mode` 留着是免得调用点跟着改一遍。
   */
  mode: "pick";
  roster: string[] | null;
  /** 现在开着的那一部（`work.packageName`，带后缀），那一行后面写「现在开着」。 */
  current: string;
  selected: string | null;
  onSelect: (name: string) => void;
};

/**
 * 名单。空名单那一句（`ROSTER_EMPTY`，「请前往『设置』里的『作品文件夹』，查看程序在哪里查找作品」）
 * 两处一样——主页上也有一颗「项目设置」，那句指路话在那儿同样走得通。
 *
 * **屏幕上只出现名字，不出现路径**：works root 在哪儿由程序决定，这一格不需要作者知道。
 */
export function RosterList({ roster, current, selected, onSelect }: RosterListProps) {
  if (roster === null) return null;
  if (roster.length === 0) {
    return <p className="mt-3 text-[12px] text-(color:--c-a1968b)">{ROSTER_EMPTY}</p>;
  }
  return (
    <div
      role="radiogroup"
      aria-label={ROSTER_LABEL}
      className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-(color:--c-e1d8ce) bg-white"
    >
      {roster.map((name) => (
        <label
          key={name}
          className="flex cursor-pointer items-center gap-2 px-3 py-2 text-[13px] text-(color:--c-3f3934) transition hover:bg-(color:--c-f7f3ec)"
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
            <span className="shrink-0 text-[12px] text-(color:--c-8d8277)">现在开着</span>
          )}
        </label>
      ))}
    </div>
  );
}

/**
 * 新建：说明、名字框、按钮、当场看得出的毛病（「作品包」对话框里那一格）。
 *
 * **名字校验长在这里面**（`packageNameProblem`），不由调用方传：用这一格就一定过这道校验，
 * 没有「用了这个框、却换了一套校验」的写法。调用方自己的 `runCreate` 里仍然再问一次
 * `packageNameProblem`——按钮灰着挡的是鼠标，那一句挡的是任何绕过按钮调到它的路。
 */
export function CreatePackageField({
  value,
  onChange,
  busy,
  blocked = null,
  creating,
  onCreate,
}: {
  value: string;
  onChange: (next: string) => void;
  /** 别的事正在飞（切换、打开），这颗也按不动。 */
  busy: boolean;
  /**
   * 这颗此刻按不下去的那一句（作品包框里 live mode 正画着 diff 时，`liveLockedStep`）；`null` 是没拦。灰着的按钮带着理由，摆在
   * 名字毛病那一句同一个位置。
   */
  blocked?: string | null;
  creating: boolean;
  onCreate: () => void;
}) {
  const problem = packageNameProblem(value);
  return (
    <>
      <p className="mt-4 text-[13px] leading-6 text-(color:--c-6b6058)">{CREATE_EXPLANATION}</p>
      <div className="mt-2 flex items-center gap-3">
        <input
          type="text"
          value={value}
          aria-label={CREATE_LABEL}
          onChange={(event) => onChange(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934)"
        />
        <button
          type="button"
          disabled={problem !== null || busy || blocked !== null}
          onClick={onCreate}
          className="shrink-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-5c554e) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2)"
        >
          {creating ? "正在新建…" : CREATE_ACTION}
        </button>
      </div>
      {problem !== null && (
        <p className="mt-2 text-[12px] leading-5 text-(color:--c-a1968b)">{problem}</p>
      )}
      {blocked !== null && (
        <p data-live-locked-reason="" className="mt-2 text-[12px] leading-5 text-(color:--c-a1968b)">{blocked}</p>
      )}
    </>
  );
}

/**
 * 书架最后一格「新建作品」点开的起名小窗（136）。
 *
 * **外壳是 `NameDialog`**——和「+ 新增卷」同一份（调度端：「照 129 那个弹窗的样子和键盘行为」：回车
 * 确认、Esc 取消、空名按不下去）；**名字校验是 `packageNameProblem`**——和上面那一格同一把尺，毛病那一
 * 句也摆在框底下。说明、那一格的名字、确认那颗上的字都是对话框里新建那一格用的那几句（`CREATE_*`）。
 *
 * 名字**原样**交出去，不 trim——理由在 `packageNameProblem` 头上（「巡夜录 」是个建得出来的目录）。
 */
export function NewPackageDialog({
  creating,
  onCancel,
  onCreate,
}: {
  creating: boolean;
  onCancel: () => void;
  onCreate: (name: string) => void;
}) {
  return (
    <NameDialog
      title={NEW_WORK_LABEL}
      explanation={CREATE_EXPLANATION}
      fieldLabel={CREATE_LABEL}
      placeholder="作品名"
      confirmLabel={creating ? "正在新建…" : CREATE_ACTION}
      problem={packageNameProblem}
      showProblem
      busy={creating}
      onCancel={onCancel}
      onConfirm={onCreate}
    />
  );
}
