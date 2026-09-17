import { SearchLayer } from "./SearchLayer";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";

/**
 * 三个页面 + 盖在上面的全书搜索。
 *
 * 导出是给测试用的：`App` 自己带一个从后端读包的 `SessionProvider`，而验收要拿
 * fixture 那份作品去跑，又必须是**这一份组合**——搜索那一层要跳到的落点全都在
 * `VariantA` 里，两者拆开测，「点一条真的把作者带过去了」就没地方问。
 *
 * **最外面这一层用 `overflow-clip`，不用 `overflow-hidden`**（B6，道理同 D37）。`hidden` 的盒子
 * 是一个滚动容器：没有滚动条、作者推不回去，却会被 `scrollIntoView` 和键盘聚焦滚走。实测对页边
 * 按钮 `scrollIntoView` 一次，这一层被滚了 57px，顶栏整条出了视口；从前时间轴、时间点选择器、
 * 卷与章快速道各撞过一次（那几处的注释里有数）。`clip` 一样裁掉溢出，但不是滚动容器，谁都滚不动它。
 */
export function Shell() {
  return (
    <div className="relative h-full overflow-clip">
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
