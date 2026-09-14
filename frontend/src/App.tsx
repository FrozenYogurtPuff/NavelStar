import { lazy, Suspense } from "react";
import { SearchLayer } from "./SearchLayer";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";

/**
 * 协作侧栏历史的三个原型（CONTROL 2026-09-14，`prototypes/collab-history/BRIEF.md`）。
 *
 * **只在 dev 下有**：生产构建里 `import.meta.env.DEV` 是字面量 `false`，这一支连同那个动态
 * `import()` 一起被摇掉，产物里没有原型的一个字节。分发放在 `SessionProvider` **外面**——原型的
 * 数据全来自它自己的 `fixture.ts`，不读包、不发任何请求。
 */
const CollabHistoryPrototypes = import.meta.env.DEV
  ? lazy(() => import("./prototypes/collab-history"))
  : null;
const PROTOTYPE_PATH = "/proto/collab-history";

/**
 * 三个页面 + 盖在上面的全书搜索。
 *
 * 导出是给测试用的：`App` 自己带一个从后端读包的 `SessionProvider`，而验收要拿
 * fixture 那份作品去跑，又必须是**这一份组合**——搜索那一层要跳到的落点全都在
 * `VariantA` 里，两者拆开测，「点一条真的把作者带过去了」就没地方问。
 */
export function Shell() {
  return (
    <div className="relative h-full overflow-hidden">
      <VariantA />
      <SearchLayer />
    </div>
  );
}

export function App() {
  if (
    CollabHistoryPrototypes !== null &&
    window.location.pathname.startsWith(PROTOTYPE_PATH)
  ) {
    return (
      <Suspense fallback={null}>
        <CollabHistoryPrototypes />
      </Suspense>
    );
  }
  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}
