import { useEffect, useRef, useState } from "react";
import { fetchWorksRoot, saveWorksRoot, type WorksRoot } from "../api/settings";
import {
  WORKS_ROOT_BLANK_NOTE,
  WORKS_ROOT_EFFECTIVE_LABEL,
  WORKS_ROOT_ENV_NOTE,
  WORKS_ROOT_EXPLANATION,
  WORKS_ROOT_LABEL,
  WORKS_ROOT_MISSING,
  WORKS_ROOT_PLACEHOLDER,
  worksRootLocked,
} from "./panel";

/**
 * 「作品文件夹」这一格 —— 程序去哪儿找书。
 *
 * ## 它堵的是哪个洞
 *
 * 作者的书在一个文件夹里，而「切换作品」只认另一个。他在自己机器上看到的是：名单
 * 是空的，切回他**正开着的那一部**是 404，**而屏幕上没有一个字告诉他程序去哪儿找
 * 过**。2026-09-08 他自己裁的是「设置里我自己填个文件夹」，同一句话的后半句是硬
 * 约束：**这一轮不搬任何文件，不建任何文件夹。**
 *
 * ## 四件在这一格上必须一直成立的事
 *
 * - **`effective` 要在屏幕上。** 输入框回答「我填了什么」，只有这一行回答「程序到
 *   底去哪儿找」。上面那个洞的根因不是他填错了，是他没处看。
 * - **`effective` / `source` / `exists` 一律用后端回来的那一份，一个字不在这儿拼。**
 *   `~` 怎么展开、环境变量赢不赢、文件夹在不在，三件事只有后端进程知道。照着输入框
 *   里的原文回写，作者填 `~/书` 就会看见 `~/书`——那**不是**程序去找的那个地方。
 * - **文件夹不存在只说一声，不拦保存，也不问「要不要建」。** 他可能是先填好路径再
 *   去 Finder 里建，也可能是外接盘还没插。这两种情况下弹一个「要不要建」都是替他
 *   动磁盘，而他刚裁过「一个文件都不动」。
 * - **保存失败时输入框里的字一个都不许清。** 相对路径会被后端 400 挡回来，那一刻
 *   作者手里那条路径只差一个前缀——清掉它，他得从头再打一遍。
 */

type Loading =
  | { state: "loading" }
  | { state: "ready"; root: WorksRoot }
  | { state: "failed"; detail: string };

/**
 * 保存之后那个槽。和 `ModelPanel` 同一条：**成功那句和失败那句去留不一样**，所以
 * 是两种，不是一个字符串。一句会自己消失的报错，作者回头看到的是一块空白，他会把
 * 它读成「存上了」。
 */
type Notice = { kind: "saved" } | { kind: "failed"; detail: string };

export function WorksRootPanel() {
  const [load, setLoad] = useState<Loading>({ state: "loading" });
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  /**
   * 后端说了什么，屏幕上就是什么——**读回来和写回来走的是同一条路。**
   *
   * 分成两条（读的时候填输入框、存的时候只更新下面那行）就给了「保存成功之后屏幕
   * 上有一半是旧的」一个入口：作者填 `~/书`，后端存下原文、回一条展开过的
   * `effective`，这一格得整份换成回来的那一份。
   */
  /*
    作者动过这一格没有（BACKUP2 收尾，CONTROL 12-22）：~~读回来一律 `setTyped`~~——开发版是 StrictMode，挂上时读两次，第一次回来画出输入框、
    作者开始打字，第二次晚到把打好的字冲成存着的那一份（同「备份文件夹」那一格，BACKUP2 收尾时一起修）。改成：动过以后，晚到的
    首读只更新 `load`（「现在去这儿找」照旧按存下来的那一份），不动输入框；保存成功后照旧整份换成后端回的那一份。
  */
  const touched = useRef(false);

  const applyLoaded = (root: WorksRoot, { keepTyped = false }: { keepTyped?: boolean } = {}) => {
    setLoad({ state: "ready", root });
    if (!keepTyped) setTyped(root.worksRoot);
  };

  useEffect(() => {
    void (async () => {
      const result = await fetchWorksRoot();
      if (result.ok) applyLoaded(result.worksRoot, { keepTyped: touched.current });
      else setLoad({ state: "failed", detail: result.failure.detail });
    })();
  }, []);

  /*
    保存。**发出去的永远带着 `worksRoot` 这个键**，空串也带——空串是「把这一项删
    掉、退回默认」，不是「别动」。写成「空的就不发这个键」，作者清空输入框再按保存
    会看到「已保存」，而磁盘上那条路径一个字节都没变。
  */
  const save = async () => {
    if (saving) return;
    setSaving(true);
    const result = await saveWorksRoot(typed);
    setSaving(false);
    if (!result.ok) {
      // **输入框不动。** 400 那一条（相对路径）回来的时候，他手里那条路径只差一个
      // 前缀，清掉等于让他重打一遍。
      setNotice({ kind: "failed", detail: result.failure.detail });
      return;
    }
    applyLoaded(result.worksRoot);
    setNotice({ kind: "saved" });
  };

  const root = load.state === "ready" ? load.root : null;
  const locked = root !== null && worksRootLocked(root.source);

  return (
    <div className="flex flex-col gap-4">
      {/* 说明在最上面，在作者动手之前。 */}
      <p className="text-[12px] leading-5 text-(color:--c-978c82)">{WORKS_ROOT_EXPLANATION}</p>

      {load.state === "failed" ? (
        <p role="status" className="text-[13px] leading-5 text-(color:--c-5c554e)">
          没能读到当前的作品文件夹：{load.detail}
        </p>
      ) : null}

      {root === null ? null : (
        <>
          <div>
            <div className="mb-1.5 text-[13px] font-medium text-(color:--c-3f3934)">{WORKS_ROOT_LABEL}</div>
            <input
              value={typed}
              onChange={(event) => {
                touched.current = true;
                setTyped(event.target.value);
              }}
              /*
                环境变量顶着的时候**只读**。这里能打字而改完不生效，比不让打更坏：
                作者会以为自己已经改好了，而名单还是空的。
              */
              readOnly={locked}
              placeholder={WORKS_ROOT_PLACEHOLDER}
              aria-label={WORKS_ROOT_LABEL}
              className="w-full min-w-0 rounded-lg border border-(color:--c-d8cfc4) bg-white px-3 py-2 text-[13px] text-(color:--c-3f3934) outline-none read-only:bg-(color:--c-f2ede5) read-only:text-(color:--c-8b8377) placeholder:text-(color:--c-b5aca2)"
            />
            <p className="mt-1.5 text-[12px] leading-5 text-(color:--c-978c82)">{WORKS_ROOT_BLANK_NOTE}</p>
          </div>

          {locked ? (
            <p className="text-[12px] leading-5 text-(color:--c-978c82)">{WORKS_ROOT_ENV_NOTE}</p>
          ) : null}

          {/*
            **这一行就是这一格存在的理由。** 后端算出来的那条绝对路径，单独一个元素
            装着——作者要能一眼认出它，而不是从一句话里挑。
          */}
          <div className="flex flex-wrap items-baseline gap-2 border-t border-(color:--c-e1d8ce) pt-4 text-[13px]">
            <span className="font-medium text-(color:--c-3f3934)">{WORKS_ROOT_EFFECTIVE_LABEL}</span>
            <span className="min-w-0 break-all text-(color:--c-5c554e)">{root.effective}</span>
          </div>

          {root.exists ? null : (
            <p className="text-[12px] leading-5 text-(color:--c-978c82)">{WORKS_ROOT_MISSING}</p>
          )}
        </>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-(color:--c-e1d8ce) pt-4">
        {notice === null ? (
          <span />
        ) : (
          <p role="status" className="text-[13px] leading-5 text-(color:--c-5c554e)">
            {notice.kind === "saved" ? "已保存。" : `没能保存：${notice.detail}`}
          </p>
        )}
        <button
          type="button"
          onClick={() => void save()}
          /*
            读不回来的时候没有可保存的东西；被环境变量顶着的时候输入框是只读的，这颗
            按钮唯一能干的事是把同一个值再写一遍。两种都禁掉。
          */
          disabled={saving || root === null || locked}
          className="shrink-0 rounded-lg bg-(color:--c-172c2a) px-4 py-2 text-[13px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
        >
          保存
        </button>
      </div>
    </div>
  );
}
