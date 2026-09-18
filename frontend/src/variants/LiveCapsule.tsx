import {
  currentLiveModeEnabled,
  setLiveModeEnabled,
  useCollabSettings,
} from "../settings/collabStore";
import { LIVE_MODE_LABEL } from "../settings/panel";
import { useSession } from "../session";

/**
 * live mode 那枚 navigation 胶囊：**第几处 · 上一处 / 下一处 · 退出**。
 *
 * 作者原话（prd「作者补答」）：「上面有个navigation的胶囊toast，在livemode的时候会
 * 显示，可以在这里点击前进后退，或者退出livemode。」
 *
 * ## 三个数一个都不在这里算
 *
 * 「n/N」走 `livePosition`，「还有 N 处没看」走 `liveUnseenCount`，两句都是
 * `liveMode.ts` 现成的读数（会话那一层把它们并成 `session.liveNav` 递过来）。这里**不
 * 拿数组下标当处数**：队列中途会插人、作者处理掉的那几条照旧占着位置，下标和作者看到的
 * 「第几处」一旦分家，胶囊就会在他眼皮底下跳一格。
 *
 * ## 它摆在哪
 *
 * **三页外面只挂一份**，在 `VariantA.tsx` 的 `Workbench` 里、`TopBar` 底下、各页自己
 * 那一屏上头（和底栏同一个道理，见 `CollabDock.tsx`）。
 *
 * 2026-09-18 之前它挂在创作页里（章抬头和正文之间）。29 类提议里有 **12 类**落在故事
 * 计划 / 世界观（计划节点四类、时刻四类、卡面两类、关系卡两类），跳过去之后屏幕上就
 * 没有「n/N」、点不到前进后退了——而 live mode 的全部意思就是跨页跳。真浏览器
 * 截图逐类看过，记在 `.trellis/tasks/09-14-live-mode/research/l11-acceptance.md`。
 *
 * 挂在这一层之后，「三页一致」是**结构上的**，不是三处各摆一枚再靠判据去比：只有一个
 * 挂点、一份 `session.liveNav`。要在某一页上单独改它的样子，就得先把它拆成三份——那件
 * 事本身会在 review 里被看见。
 *
 * ## 它为什么不是一条浮层
 *
 * 作者说的是「navigation的胶囊toast」，头一版照着做了：和底部协作栏同一层
 * （`CollabDock` 那个根）、同一列、绝对定位浮在上面。**在真 chromium 里看了一眼就
 * 推翻了**，两次都压着东西：
 *
 * - `top-0` 压在顶栏上，正好盖住「创作 / 故事计划 / 世界观」那三颗；
 * - 落到顶栏底下（`top-[69px]`）之后，1440 档下它停在章抬头那一行的空白处，看着挺好；
 *   **1024 档下那一行没有空位**——面包屑在左、「自动保存 · 本章历史」在右，中间那点
 *   距离不够 264px，胶囊把「自动保存」整个盖住了（截图与逐元素量的结果见交付记录）。
 *
 * 所以改成**在正文上方自己占一行**，摆在章抬头和正文之间。这样「挡不挡正文」不再是
 * 一个要靠量才知道的问题：它根本不叠在任何东西上面，窄到多少都一样。代价是 live 亮着
 * 的时候正文往下让 40 来个像素——只在亮着的时候让，退出就还回去。
 *
 * 底栏那一条能浮得住是因为它下面**本来就是空的**（各滚动区自己留了 `--collab-dock-space`
 * 那么高的余量）；顶上没有这样一段余量，硬浮就是盖字。~~要真做成浮的，得先给三页顶部
 * 各留一段余量——那是 L4 起胶囊上另外两页时一起算的账，不在这一单里。~~
 *
 * **2026-09-18 起了另外两页，这笔账的结论是「不浮」**：三页的抬头各不一样（创作页是
 * 面包屑 + 「自动保存 · 本章历史」，故事计划是「故事线 / 大纲 / 时间轴 / 时序图」四个
 * 分页，世界观是「设定卡 / 参考资料」两个），要浮就得给三处各留一段余量、各量一遍，
 * 而三处的余量一旦不一样，胶囊在换页时就会跳。占一行是把整屏往下推同样的高度，谁的
 * 抬头都不会被盖住，换页也不跳——代价只有 live 亮着时那 40 来个像素，退出就还回去。
 *
 * ## 退出是两件不同的事
 *
 * 这里的「退出 live mode」关的是**整个 live**（`liveExit`）：收掉 diff、解锁、回普通
 * 模式，之后点侧栏的卡照旧是今天那样的单条预览。右栏抬头那条横幅上的「退出预览」关的
 * 是**手上这一条**（`clearChangePreview`），live 还开着，队列里没看过的照旧排着。两颗
 * 按钮不同名，也不是同一件事，所以都留着。
 */
export function LiveCapsule() {
  const session = useSession();
  const nav = session.liveNav;
  if (!session.liveEnabled || nav === null) return null;

  return (
    <div className="flex shrink-0 justify-center px-10 pb-2 pt-3">
      <div
        data-live-capsule=""
        role="group"
        aria-label="live mode 导航"
        className="flex max-w-full items-center gap-1 overflow-hidden rounded-full border border-[#e2d9cd] bg-white px-2 py-1 text-[13px] text-[#6b6157] shadow-[0_6px_18px_rgba(73,58,43,0.12)]"
      >
        {/*
          **这一格永不折行、也不许被压窄**（`shrink-0 whitespace-nowrap`）。这条口径是
          从 1024 档那次事故来的：胶囊还挂在正文列里、位置写成「第 12 / 16 处」的时候，
          满编要 452px 而正文列只给 396px，浏览器挑中的就是这一格——它被折成三行
          「第 12 /」「16」「处」，整枚胶囊撑成一坨。

          **今天两件事都变了，这一句照旧留着**：胶囊挪到三页外面那一层（可用宽度变成整屏），
          位置那一格也改成了 `12/16`（窄了 38px）。留着不是因为今天还挤——是因为「窄到多少
          才挤不下」取决于将来还往这一行上加什么，而真挤的那一下，被压的不该是它。

          让位的是下面那句「还有 N 处没看」：它是**唯一一句在别处也看得到**的话（侧栏里
          那些卡就摆在那儿），而这一格和前后两颗、退出那一颗都是「此刻在哪、能做什么」。
        */}
        <span className="shrink-0 whitespace-nowrap px-2 tabular-nums text-[#4d4540]">
          {/*
            **写成 `7/14`，不写「7/14」**（作者 2026-09-18 原话：「胶囊那个改成：
            A/B，比如一共14处这是第7处就是7/14」）。斜杠两边不留空格，「第」「处」两个字
            都不要——它旁边就是两颗箭头，位置这件事本来就不用再说一遍。

            没有正在看的那一处时（作者走开了、或者手上这一条刚处理完）`at` 是 0：这时候
            `0/14` 和「0/14」一样读不通（0 不是一个位置），所以**仍然只报总数**。
            这一支作者没提，照旧留着那句话——`共 14 处` 是一句完整的话，不是半个 A/B。
          */}
          {nav.at === 0 ? `共 ${nav.total} 处` : `${nav.at}/${nav.total}`}
        </span>
        <StepButton label="上一处" glyph="‹" onClick={() => session.liveStep(-1)} />
        <StepButton label="下一处" glyph="›" onClick={() => session.liveStep(1)} />
        <VersionPicker />
        {/*
          挤不下的时候**由它让位**（`min-w-0 truncate`，见上面那一段）。

          **~~1024 档满编时它被截成「还有 …」~~——2026-09-18 实测作废：三档都不截。**
          位置那一格改成 `12/16` 之后重量了一遍（headless chromium，临时端口，样例书 +
          all-kinds 夹具，1024 / 1180 / 1440 各一次，三档逐格完全一样）：

          - 位置那一格 **新 50px / 旧「第 12 / 16 处」88px**，省 38px；
          - 两颗箭头 48、「还有 12 处没看」95、退出 105；
          - 满编这一行（不含「版 1 2」那一格，见下）**新写法 334px / 旧写法 372px**；
            加上那一格早先量到的 76px 也就 410px 上下。
          - 而这一行给的宽度是**整屏**：1024 档下 `clientWidth` 就是 1024，去掉两边 `px-10`
            还有 944px 可用。334（或 410）离 944 差得远，**所以今天没有任何一档会截**。

          「版 1 2」那一格这次没量到实际值（`版 0`）：它要同一处有两版才画，而手动点侧栏
          那两张卡走的是 `picked` 那一支，那一支不认血缘、两版各占一处（`liveMode.ts` 记着
          的已知缺口）。那一格这一单一个字没动，沿用早先量到的 76px。

          措辞不动，那是作者定的（prd 第 38 行原话就是「还有 N 处没看」），我不替他改成
          「12 处没看」那种数字在前的写法。

          让位的规矩照旧留着，理由写在上面那一段：真挤的那一下，被压的不该是位置那一格。
          另外三种都更糟：整格藏掉 → 一整句话忽有忽无，作者会以为那几处自己没了；让
          `n/N` 去挤 → 它被折成三行，整枚胶囊撑成一坨（改之前量到的就是这个）；谁都不让 →
          `overflow-hidden` 切掉最右边的「退出 live mode」，那是这枚胶囊上最不能丢的一颗。
        */}
        {nav.unseen > 0 && (
          <span className="min-w-0 truncate px-2 text-[12px] text-[#a0958a]">
            还有 {nav.unseen} 处没看
          </span>
        )}
        <button
          type="button"
          onClick={session.liveExit}
          className="ml-1 shrink-0 rounded-full bg-[#f2eee8] px-3 py-1 text-[12px] text-[#5a5149] transition-colors hover:bg-[#e8e1d9]"
        >
          退出 live mode
        </button>
      </div>
    </div>
  );
}

/**
 * 「第 1 / 2 版」——同一处有好几种改法时，切主界面上画的是哪一版（prd 第 42 行）。
 *
 * ## 它和「上一处 / 下一处」不是一件事
 *
 * 那两颗换的是**处**（另一段正文、另一张卡）；这几颗换的是**同一处的另一种改法**
 * ——作者在卡上写了「这段再收一点」，AI 又给了一版，两版说的是同一段。所以它摆在
 * 「n/N」旁边，而不是混进那两颗里。
 *
 * ## 为什么摆按钮而不是一句话
 *
 * 侧栏那两张卡上「看上一版 / 看新一版」互相跳，管的是**读**；这里管的是**画**——
 * 主界面同一处一次只画一版（两套红绿叠在同一段正文上看不清，作者 09-17 选的就是
 * 这条），所以得有地方说「现在给我画第 1 版」。
 *
 * 只有一版时整格不画（`liveVersions` 回 `null`）：说「第 1 / 1 版」是句废话，还会让
 * 作者以为别处藏着第 2 版。
 */
function VersionPicker() {
  const session = useSession();
  const versions = session.liveVersions;
  if (versions === null) return null;
  return (
    <span
      data-live-versions=""
      role="group"
      aria-label="这一处的各版"
      className="flex shrink-0 items-center gap-0.5 border-l border-[#eee7de] pl-1.5"
    >
      {/*
        **写「版 1 2」而不是「第 1 版 第 2 版」，是为了窄。** 这枚胶囊在 1024 档下本来
        就紧（上一版量过：浮在章抬头那一行时 264px 就已经把「自动保存」盖住了，才改成
        自己占一行的），而它同一行上还站着「3/7」「‹ ›」「还有 N 处没看」「退出
        live mode」。两颗写全的按钮要多吃 110 来个像素，外面那一层是 `overflow-hidden`
        ——真挤不下时被切掉的是最右边的「退出」，那是这枚胶囊上最不能丢的一颗。

        **2026-09-18 量过了**（headless chromium，临时端口，样例书 + all-kinds 夹具；
        原来标的「未量」作废）。满编那一行是「12/16 ‹ › 版 1 2 还有 12 处没看
        退出 live mode」，逐格宽度：处数 53、两颗箭头各 12、**这一格 76**、还有 N 处 95、
        退出 105，加 gap 与内边距，内容要 **452px**。

        正文那一列给的宽度（`px-10` 之后的净宽）：**1024 档 396、1180 档 552、1440 档 812**。
        所以只有 1024 档不够，差 56px——让位的规矩就是为它定的（见下面那两段）。让位之后
        三档都是**一行、不切、「退出」整颗在里面**（量到的 scrollWidth 394 / 452 / 452）。

        **以上是这一格自己的账，今天仍然成立；它外面那两笔 2026-09-18 都变了**：胶囊挪到
        三页外面那一层（可用宽度从正文列变成整屏，1024 档 944px），位置那一格改成 `12/16`
        （省 38px）。合起来，满编从 452 掉到 410 上下，而地方从 396 涨到 944——**三档都
        不再截**（逐格的数记在下面「还有 N 处没看」那一段，以及
        `.trellis/tasks/09-14-live-mode/research/l11-acceptance.md`）。

        这一格写成缩写的理由**不跟着作废**：它是为了少占一行里的位置，而不是为了躲某一档
        的截断。

        「版 1 2」写成缩写而不是「第 1 版 第 2 版」，也是这笔账：写全要多吃 110 来个像素，
        1024 档当场就切了。

        读屏不受这个缩写影响：每颗按钮自己的 `aria-label` 仍是「看第 N 版」。
      */}
      <span aria-hidden className="px-1 text-[12px] text-[#a0958a]">
        版
      </span>
      {versions.ids.map((itemId, index) => {
        const on = index + 1 === versions.at;
        return (
          <button
            key={itemId}
            type="button"
            aria-pressed={on}
            /*
              名字里带「第几版」而不只是一个数字：它和左边那句「3/7」挨着，
              光一个「2」读屏念出来分不出说的是处还是版。
            */
            aria-label={`看第 ${index + 1} 版`}
            onClick={() => session.liveVersionPick(itemId)}
            className={`rounded-full px-2 py-0.5 text-[12px] tabular-nums transition-colors ${
              on
                ? "bg-[#f2eee8] text-[#4d4540]"
                : "text-[#a0958a] hover:bg-[#f7f4ef] hover:text-[#5a5149]"
            }`}
          >
            {index + 1}
          </button>
        );
      })}
    </span>
  );
}

/**
 * 前进 / 后退那两颗。
 *
 * **按到头也照样按得下去**，不置灰：按下去算作者接管了本轮（`liveMode.ts` 的 `stepped`
 * 抬头——哪怕这一下没地方可去）。置灰会把那件事悄悄吞掉，作者再也没法用这两颗按钮告诉
 * live「别抢我的屏幕了」。
 */
function StepButton({
  label,
  glyph,
  onClick,
}: {
  label: string;
  glyph: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className="grid h-6 w-6 place-items-center rounded-full text-[15px] text-[#8d8278] transition-colors hover:bg-[#f2eee8] hover:text-[#5a5149]"
    >
      {glyph}
    </button>
  );
}

/**
 * 协作栏那一处 live mode 开关（L9，作者：「同一个全局开关，设置页和协作栏各一个入口」）。
 *
 * **和设置页那一处不是两份状态**：两边显示的都是那一份模块级 store（`collabStore`），
 * 改的都是同一个 `setLiveModeEnabled`。所以「一处改了另一处跟着变」不是靠同步，是因为
 * 本来就只有一份——各存一份的那种写法，改一处另一处不动，而两边都不报错。
 *
 * 和上面那颗「退出 live mode」不是一件事：那一颗关的是**这一轮**手上这一条加这个开关
 * （退出 = 关掉全局开关，prd 第 48 行），这一个是随时开回来的地方。
 */
export function LiveModeSwitch() {
  const snapshot = useCollabSettings();
  const on = currentLiveModeEnabled();
  return (
    <label className="flex shrink-0 items-center gap-2 border-b border-[#eee7de] px-3 py-2 text-[12px] leading-5 text-[#6b6157]">
      <input
        type="checkbox"
        checked={on}
        disabled={snapshot.state === "loading"}
        onChange={(event) => void setLiveModeEnabled(event.target.checked)}
        aria-label={LIVE_MODE_LABEL}
        className="shrink-0"
      />
      <span className="min-w-0 flex-1">{LIVE_MODE_LABEL}</span>
    </label>
  );
}
