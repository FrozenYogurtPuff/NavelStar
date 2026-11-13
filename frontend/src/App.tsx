import { OutlineUndoProvider } from "./outline/undoSlot";
import { SearchLayer } from "./SearchLayer";
import { DeleteUndoBar } from "./history/DeleteUndoBar";
import { SessionProvider } from "./session";
import { VariantA } from "./variants/VariantA";
import { ParagraphLinkHost } from "./agent/paragraphLinkHost";
import { UpdateNotice } from "./UpdateNotice";
import { StaleVersionNotice } from "./StaleVersionNotice";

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
  /*
    故事线大纲的撤回那一叠挂在这一层（`OutlineUndoProvider`）：换到创作页再回来，故事计划页卸了又挂，⌘Z 照样撤得动刚才那几步。
    ~~原型那台 vite（`VITE_OUTLINE_PROTO=1`）在这里多挂一条「原型：改动不会保存」和一份只在内存里的树~~——大纲转正式版（10-06）
    之后改的是书，那两样连同写入闸一起拆了。
  */
  return (
    <OutlineUndoProvider>
      {/* 回复里的段落链接（作者 10-21 转来的使用意见第 7 条）：协作栏、历史里的旧回复都在这一层里面，点了跳到正文那几段。 */}
      <ParagraphLinkHost>
        <div className="relative h-full overflow-clip">
          <VariantA />
          <SearchLayer />
          {/* 删完当场「撤回删除」/ ⌘Z（单 31 第一步）：哪一页删的都在这一行撤。 */}
          <DeleteUndoBar />
        </div>
      </ParagraphLinkHost>
    </OutlineUndoProvider>
  );
}

export function App() {
  return (
    <>
      <SessionProvider>
        <Shell />
      </SessionProvider>
      {/* 升级之后提示一次（本地更新包自动升级，作者 10-27）：放在会话外面，作品选择主页上（还没开书）也出得来。 */}
      <UpdateNotice />
      {/* 页面不是最新版本（升级后浏览器还在用缓存里的旧页面，作者 11-13）：先自己刷新一次，还不行顶上出一条。同样放在会话外面。 */}
      <StaleVersionNotice />
    </>
  );
}
