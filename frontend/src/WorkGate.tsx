import type { WorkLoadFailure } from "./api/client";

/**
 * What the app shows before it has a work, and what it shows when it cannot
 * get one. The second half is the point: a local service that is not running
 * is the ordinary case, not an exception, and it has to read as an
 * instruction rather than a blank page.
 */

function Panel({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="grid h-full place-items-center bg-[#f7f3ec] px-6">
      <div className="w-[520px] max-w-full rounded-2xl border border-[#e1d8ce] bg-[#fffdf9] px-8 py-7 shadow-sm">
        <div className="font-serif text-[18px] font-semibold text-[#273331]">
          {title}
        </div>
        {children}
      </div>
    </div>
  );
}

export function WorkLoading() {
  return (
    <Panel title="正在打开作品…">
      <p className="mt-2 text-[13px] leading-6 text-[#8d8277]">
        正在从本机服务读取项目包。
      </p>
    </Panel>
  );
}

type Explanation = { title: string; body: string; hint?: string };

function explain(failure: WorkLoadFailure): Explanation {
  switch (failure.kind) {
    case "unreachable":
      return {
        title: "连不上本机服务",
        body: "作品在磁盘上的项目包里，要由本机服务读出来。现在没有服务在应答。",
        hint: "在仓库根运行：python3 -m backend <你的包>.navelstar --port 8000",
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
    case "unexpected":
      return {
        title: `服务返回了 ${failure.status}`,
        body: failure.detail,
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
    <Panel title={title}>
      <p className="mt-2 text-[13px] leading-6 text-[#6b6058]">{body}</p>
      {hint !== undefined && (
        <p className="mt-3 rounded-lg bg-[#f0ece6] px-3 py-2 font-mono text-[12px] leading-5 text-[#8d8277]">
          {hint}
        </p>
      )}
      <button
        type="button"
        onClick={onRetry}
        className="mt-5 rounded-lg border border-[#d8cfc4] bg-white px-4 py-2 text-[13px] text-[#3f3934] transition hover:bg-[#f7f3ec]"
      >
        重试
      </button>
    </Panel>
  );
}
