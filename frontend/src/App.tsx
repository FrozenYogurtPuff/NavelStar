import { SearchLayer } from "./SearchLayer";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";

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
  return (
    <SessionProvider>
      <Shell />
    </SessionProvider>
  );
}
