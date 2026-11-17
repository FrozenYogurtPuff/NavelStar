import type { WorkLoadFailure } from "./api/client";
import { serverFailureReason } from "./failureReason";

/**
 * What the app shows before it has a work, and what it shows when it cannot
 * get one. The second half is the point: a local service that is not running
 * is the ordinary case, not an exception, and it has to read as an
 * instruction rather than a blank page.
 */

export function GatePanel({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="grid h-full place-items-center bg-(color:--c-f7f3ec) px-6">
      <div className="w-[520px] max-w-full rounded-2xl border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) px-8 py-7 shadow-sm">
        <div className="font-serif text-[18px] font-semibold text-(color:--c-273331)">
          {title}
        </div>
        {children}
      </div>
    </div>
  );
}

export function WorkLoading() {
  return (
    <GatePanel title="正在打开作品…">
      <p className="mt-2 text-[13px] leading-6 text-(color:--c-8d8277)">
        正在从本机服务读取项目包。
      </p>
    </GatePanel>
  );
}

type Explanation = { title: string; body: string; hint?: string };

function explain(failure: WorkLoadFailure): Explanation {
  switch (failure.kind) {
    case "unreachable":
      return {
        // 同各处连不上那一句（`failureReason.ts` 的 `UNREACHABLE_REASON`，单 copy-pass B 段）：~~连不上本机服务~~
        title: "无法连接本机服务",
        body: "作品在磁盘上的项目包里，要由本机服务读出来。现在没有服务在应答。",
        // ~~在仓库根运行：python3 -m backend <你的包>.navelstar --port 8000~~ ——133-BE 之后包路径
        // 可以不给：不给就打开作品文件夹里上次选的那一部，一部都没选过就进作品选择主页。
        hint: "在仓库根运行：python3 -m backend --port 8000",
      };
    case "package_not_found":
      return {
        title: "找不到那个项目包",
        body: failure.detail,
        hint: "服务启动时指定的路径不存在。打开包不会顺手创建包——请核对路径。",
      };
    case "unsupported_schema":
      return {
        title: "这个包比本程序新",
        body: failure.detail,
        hint: "它是更高版本的 NavelStar 写的。半懂不懂地读会损坏它，所以这里停下。请升级程序。",
      };
    case "invalid_package":
      return { title: "这个包读不出来", body: failure.detail };
    case "no_package_selected":
      // 正常走不到这里：`LoadedSessionProvider` 把这一支交给作品选择主页（`WorkHome`），不交给
      // 这一页。留一句真话，免得哪天有人把它接回这一页时屏幕上说的是别的事。
      return {
        title: "还没有打开作品",
        body: "本机服务现在没有开着任何一部作品。",
      };
    case "unexpected":
      // 单 copy-pass A 段补 2：~~标题「服务返回了 {码}」、正文 detail 原样（英文也上屏）~~——标题说打开失败，正文中文原样、英文说带码的通用一句。
      return {
        title: "打开作品失败",
        body: serverFailureReason({ kind: `http_${failure.status}`, detail: failure.detail }),
      };
  }
}

export function WorkUnavailable({
  failure,
  onRetry,
}: {
  failure: WorkLoadFailure;
  onRetry: () => void;
}) {
  const { title, body, hint } = explain(failure);
  return (
    <GatePanel title={title}>
      <p className="mt-2 text-[13px] leading-6 text-(color:--c-6b6058)">{body}</p>
      {hint !== undefined && (
        <p className="mt-3 rounded-lg bg-(color:--c-f0ece6) px-3 py-2 font-mono text-[12px] leading-5 text-(color:--c-8d8277)">
          {hint}
        </p>
      )}
      <button
        type="button"
        onClick={onRetry}
        className="mt-5 rounded-lg border border-(color:--c-d8cfc4) bg-white px-4 py-2 text-[13px] text-(color:--c-3f3934) transition hover:bg-(color:--c-f7f3ec)"
      >
        重试
      </button>
    </GatePanel>
  );
}
