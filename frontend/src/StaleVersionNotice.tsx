import { useEffect, useState } from "react";
import { railInset, useRailPosition } from "./appearance";
import { LAYER } from "./layers";
import { checkPageVersion, pageActions, STALE_PAGE_ACTION, STALE_PAGE_TEXT } from "./staleVersion";

/**
 * 页面不是最新版本时顶上那一条（单子 order-stale-page-cache fe 段第 2 条；怎么比、什么时候自己刷新见 `staleVersion.ts`）。
 *
 * - 页面打开时比一次；从后台切回前台（`visibilitychange` → `visible`）再比一次——升级重启时旧标签页没关，作者切回来那一下就是要管的时候。
 * - 不一样就先自己刷新一次；为同一版刷过还是不一样，才在顶上出这一条：「页面不是最新版本，请刷新页面。」+「刷新」。
 * - 后来再比一次一样了（比如作者在别处刷过、服务换回来了），这一条收起来。
 * - 放在会话外面（同 `UpdateNotice`）：作品选择主页上（还没开书）也出得来。顶上居中一条，层级 `LAYER.dock`（常驻浮层那一档），
 *   字色比升级提示深一点，看得出要处理；不弹框、不抢焦点。
 * - 落在切页按钮**下面**（`top-14` = 56px：顶栏正中那一排切页按钮底边约 54px，截图量的；e2e 断言它在切页按钮下面）：~~`top-3`~~ 压在顶栏正中那一排切页按钮上，刷新也不管用时会一直挡着。
 *   作者 11-19 起图标栏缺省在上（58 高，`railInset`）：56 正好压着它的下沿（e2e stale-page「那一条压着图标栏」），在上时落在它下面 12（70）；别的位置照旧 56。
 */
export function StaleVersionNotice() {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = () => {
      void checkPageVersion().then((verdict) => {
        if (!alive) return;
        if (verdict === "stale") setStale(true);
        else if (verdict === "same") setStale(false);
      });
    };
    check();
    const onVisibility = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const railTop = railInset(useRailPosition()).top;
  if (!stale) return null;
  return (
    <div
      role="alert"
      data-stale-page=""
      style={{ top: railTop > 0 ? railTop + 12 : 56 }}
      className={`pointer-events-auto fixed left-1/2 ${LAYER.dock} flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-3 rounded-xl border border-(color:--c-e3cfb4) bg-(color:--c-fff8ee) py-1.5 pl-3.5 pr-1.5 text-[13px] leading-6 text-(color:--c-6b4a2b) shadow-[0_2px_10px_var(--c-r60-40-20-0_10)]`}
    >
      <span>{STALE_PAGE_TEXT}</span>
      <button
        type="button"
        onClick={() => pageActions.reload()}
        className="shrink-0 rounded-md border border-(color:--c-d9c2a3) bg-(color:--c-fffdf9) px-2.5 text-[12.5px] leading-6 text-(color:--c-5c4630) transition hover:bg-(color:--c-f6ead8) focus-visible:bg-(color:--c-f6ead8) focus-visible:outline-none"
      >
        {STALE_PAGE_ACTION}
      </button>
    </div>
  );
}
