import { useRef, useState } from "react";
import { REASONING_EFFORTS, saveAgent, type ReasoningEffort } from "../api/settings";
import { EffortSlider } from "./EffortSlider";
import { effortChoice } from "./panel";
import { agentWriteFinished, agentWriteStarted, noteAgentWritten, pickAgent, useAgentPick, useModelSettings } from "./store";

/**
 * 对话框旁边那两个下拉：这本书用哪个模型、想多久。
 *
 * 五件这里必须做对的事：
 *
 * - **列的是 `models`，也就是后端摊平的那张表；不是任何一档的 `availableModels`。**
 *   `availableModels` 是上一次从服务商拉回来的全部（可能上百个，也可能包含这本书根本
 *   用不了的），而 `models` 是**所有已启用档案**的 `enabledModels` 的并集——作者在设置
 *   里勾选过、并且那一档现在还算数的那些，才是他愿意在这本书上用的。列错一个，选中
 *   之后下一轮直接 503。
 *
 *   顺序也是后端定的（档案顺序 × 那一档的启用池顺序），**这一侧不排序、不分组、不去重**：
 *   排一次就有了第二个顺序，而作者记的是他在设置面板里看见的那个。
 * - **发出去的是 `qualified`，屏幕上写的是 `providerName · model`。** 两个字段后端都分
 *   好了送到这里，**不许在这儿切那个字符串**：模型名自己就带冒号（作者本机的
 *   `qwen3-embedding:0.6b`），`split(":")` 取出来的「模型名」是 `qwen3-embedding`，
 *   屏幕上从此少半截。拿 `providerName` 拼一个 id 出来也不行——档案随时会改名，而改名
 *   会让**每一本书里选的模型**一起失效。
 * - **那份启用池来自 `store.ts` 那一份共用的设置，不是自己 fetch 一遍。** 这里原
 *   本是 `useEffect(…, [])`：只在挂载时读一次，之后再不读第二次。作者在设置面板
 *   里勾上一个新模型并保存，这个下拉里没有它，得整页刷新才认——那是作者报的 bug。
 *   **修在共同来源上；不许在这儿补轮询、补定时器、补 `focus` 重读。**
 * - **两个字段一起发。** 后端 `write_agent()` 是整段重写 `{"agent": {...}}`，
 *   只发 effort 会把模型一起清成 `null`。
 * - ~~**「不指定」发 `null`，不发 `"none"`。**~~ —— 2026-10-05 思考深度改成五档滑动条（`EffortSlider`），界面上没有「不指定」
 *   也没有 `none`：发出去的总是 `low / medium / high / xhigh / max` 之一（屏幕上 `medium` 写作 `mid`）。存着的旧 `null` /
 *   `"none"` 照合同读成 `medium` / `low`（`effortChoice`），作者动一下才写回。
 * - **落库的模型现在用不了时，不替作者换一个。** 那种「顺手挑一个能用的」会让
 *   这本书在作者毫不知情的情况下换掉模型，而他下一次打开只会发现风格变了却找不到
 *   原因。照实列出来、把**后端那句话**贴在那一项上，换不换由他决定。
 *
 *   那句话**原样来自 `modelStatus.reason`，一个字不许在这儿写**。用不了有四种原因，
 *   而只有后端分得清是哪一种：那一档停用了 / 那一档删掉了 / 模型在那一档里没勾 /
 *   裸名在几个启用档案里都有、得重新选一次。四句话不一样，而且都点名是哪一档——
 *   前端写死一句「模型不可用」，作者就得自己去猜是哪一条，而屏幕上还同时并存着两套
 *   说法，哪一套对没有任何测试问得出来。
 *
 * ## 两个形状，一个组件（2026-09-09 加的）
 *
 * 作者实测第四波：「模型和思维强度可以整合到文本框底栏上方…但是不需要这么复杂」。
 * 于是它现在有两个摆法——`bar` 是从前那一条（自成一行、右对齐、两个下拉各带边框），
 * `inline` 是坐进输入框底栏、和发送按钮同一行的那一条（去掉边框和白底，只剩字）。
 *
 * **变的只有 `className`。** 上面那六条规矩一条都不许因为换了个摆法而绕开，所以
 * 这里给的是一个形状参数，不是复制一份组件出去改：复制出来的那一份第一天和这一份
 * 一模一样，第二天后端加一个字段，只有其中一份跟得上，而屏幕上两份都还在。
 */

type Saving = { state: "idle" } | { state: "saving" } | { state: "failed"; detail: string };

/*
  `reasoningEffort` 是**要写回去的那一格**：滑动条上选的总是五档之一；`null` 只出现在「换了模型、作者没动过滑动条、后端那份本来
  就是 `null`」时——原样带回去，不偷偷改盘（见 `keptEffort`）。屏幕上显示的是 `effortChoice` 读出来的那一档。
*/
type Choice = { model: string | null; reasoningEffort: ReasoningEffort | null };

export function AgentPicker({
  /**
   * `bar`：自成一行、右对齐（设置面板、对话停用时那一块用的就是它）。
   * `inline`：坐进输入框底栏，和发送按钮同一行。
   */
  variant = "bar",
}: {
  variant?: "bar" | "inline";
}) {
  const snapshot = useModelSettings();
  const settings = snapshot.state === "ready" ? snapshot.settings : null;
  /*
    作者刚点下去、后端还没确认的那一下（以及确认了、共用那份设置还没重读的那一下）。

    ~~**只活在这个组件里**~~：作者 10-15 报「偶现切换模型不生效，或看似生效实则还在用之前模型」——这一轮发出去要用的正是屏幕上这一个，
    发请求那一头（`agent/transport.ts` 的 `chosenAgent`）得读得到它，所以挪进 `store.ts`（`agentPick`），**仍旧不混进共用的那一份
    设置**：那一份是「后端上一次说的」。重新读到一份新的就作废——那一份里已经有后端的说法了（`store.ts` 的 `reloadModelSettings`，
    这期间起过写就不作废，见那一段）。

    后端最后确认过的那一个（~~`confirmed` 这个 ref~~）也在 `store.ts` 里（`agentConfirmed`）：先存成了 A、再存 B 失败，屏幕得退回
    A——后端手里的就是 A——而不是退回打开页面那一刻的快照；滑动条上键盘连按两格就是接连两笔。
  */
  const pending: Choice | null = useAgentPick() as Choice | null;
  const [saving, setSaving] = useState<Saving>({ state: "idle" });
  /** 第几笔。被后一笔盖掉、还没发出去的就不发了；回来晚了的那一笔不改屏幕。 */
  const latest = useRef(0);
  /** 一笔一笔排着发：后发的一定后到，后端最后存下的就是作者最后选的那一个。 */
  const queue = useRef<Promise<void>>(Promise.resolve());

  if (settings === null) return null;

  const model = pending === null ? settings.model : pending.model;
  const storedEffort = pending === null ? settings.reasoningEffort : pending.reasoningEffort;
  /** 滑动条停在哪一档：旧值照合同读（`null` → mid、`"none"` → low）。 */
  const effort = effortChoice(storedEffort);
  /*
    换模型那一下这一格带回去什么。后端是整段重写，两格必须一起发；但作者没碰滑动条，就别借这一下改掉它（单子：「作者在滑动条上
    动一下才写回新值，读的时候不偷偷改盘」）：旧的 `null` 照旧发 `null`。**只有**后端已经不收的旧 `"none"`（和认不出的值）换成
    它读出来的那一档——原样发回去，「换模型」会整笔 422。
  */
  const keptEffort: ReasoningEffort | null =
    storedEffort === null || (REASONING_EFFORTS as readonly string[]).includes(storedEffort)
      ? (storedEffort as ReasoningEffort | null)
      : effort;
  /*
    落库的那个不在 `models` 里也要出现在列表里——否则下拉会显示成空白，作者看不出
    这本书当前钉在哪个模型上，一碰下拉就等于换掉了它。

    比的是 `qualified`，**不是拿模型名去各档里翻一遍**：同一个模型名可以在两档里都有，
    翻出来的「在」回答的是别的问题。

    标签是**后端那一句**。`reason` 万一是空的（后端说用不了却没给理由），退到把存着的
    那个字符串原样显示——那仍然是数据，不是这一侧编的一句话。
  */
  const orphan =
    model !== null && !settings.models.some((one) => one.qualified === model) ? model : null;
  const orphanLabel = settings.modelStatus.reason ?? orphan;
  /** 下拉里眼下选中那一项的字（同 `<option>` 里拼的那一句）：底栏那一格截短时叠在下拉上面画、悬停看全名用。 */
  const chosenLabel = (() => {
    if (model === null) return "未指定模型";
    const found = settings.models.find((one) => one.qualified === model);
    if (found !== undefined) return `${found.providerName} · ${found.model}`;
    return orphanLabel ?? model;
  })();

  const commit = (next: Choice) => {
    // 先把界面切过去：这两格是作者的直接操作，等一次往返再动会像是没点上。这一刻起发出去的这一轮也是它（`store.ts` 的 `chosenAgent`）。
    const mine = ++latest.current;
    pickAgent(next);
    agentWriteStarted();
    setSaving({ state: "saving" });
    queue.current = queue.current.then(async () => {
      // 排到它时已经有更新的一笔了：这一笔不必发——发了也会被下一笔盖掉，而且要是它晚到，后端存下的就成了旧的那一个。
      if (mine !== latest.current) {
        agentWriteFinished(null, false);
        return;
      }
      const result = await saveAgent(next);
      if (result.ok) {
        agentWriteFinished(next, false);
        // **不重新拉 `/work`。** 换模型没有改动作品里的任何一个字（design 8.3）；
        // 拉一次会让整个应用以为作品变了，而作者只是换了个模型。
        //
        // 也**不重读共用的那份设置**（会冲掉设置面板里没保存的草稿，见 `store.ts` 的 `noteAgentWritten`）。只说一声「后端那份
        // 模型选择变了」：协作框那次「能不能说话」的探测靠它重来——不说的话，作者把停用档的模型换成能用的，「对话暂时停用」
        // 一直挂着，要等别的事碰巧刷新（作者 10-05）。
        noteAgentWritten();
        if (mine === latest.current) setSaving({ state: "idle" });
        return;
      }
      // 没存进去、又是作者最后选的那一笔：把界面（和下一轮发出去的）退回去——退回后端最后确认过的那一个，别让作者以为已经换了。
      agentWriteFinished(null, mine === latest.current);
      if (mine !== latest.current) return;
      setSaving({ state: "failed", detail: result.failure.detail });
    });
  };

  const inline = variant === "inline";
  /*
    `inline` 里两个下拉**不画边框、不铺白底**：它们坐在输入框那个白盒子里，再套一层
    白底带框的盒子，读起来是「盒子里又有两个盒子」。字号仍旧是 `text-[12px]`——那是
    这两格一直以来的字号，换了摆法不换字号。指上去给一层浅底，让它仍旧看得出可点。

    ~~外层在 `inline` 下**不写 `justify-end`**：它现在是底栏左边那一半，右边是发送按钮。~~
    2026-09-11 作者：「底栏的模型和思考设置显示在右下角而非左下角，发送按钮改为 发送
    (向上箭头）icon。」所以 `inline` 下**写 `justify-end`**：底栏那一条（`Composer`）整
    条靠右，而这个外壳是 `flex-1`、会把那一条剩下的宽度全吃掉——那一条的 `justify-end`
    在它身上没有空余可分，两个下拉得在这个外壳里面自己靠右，才真的挪到发送按钮左边去。
    `min-w-0 flex-1` 是给下面那句「没能换：…」用的，见那一段。

    模型那一格的宽度上限在 `inline` 下收成 142px。~~底栏左半边实测 196px（侧栏 316 →
    输入框 272 → 底栏 254 → 减去发送按钮 50 和 `gap-2` 的 8），思考深度那一格 64，
    中间 `gap-x-2` 8——剩给模型的正好 124。~~ 发送按钮 2026-09-11 换成 32 宽的圆钮，
    2026-09-12 在 127.0.0.1:5174 上重量了一遍。最窄的是故事计划页（输入框画在侧栏原地；
    创作页那条浮在正文底下的底栏宽 614，碰不到这个上限）：侧栏 316 → 底栏 254 → 减去
    发送按钮 32 和 `gap-2` 的 8 = 两个下拉那个外壳 214；思考深度那一格 64，中间
    `gap-x-2` 8——剩给模型的正好 142。同一处把模型那一格硬撑到 142，思考深度还在同一
    行；撑到 143 就折下去。~~**不收的话**它按最长那一条模型名撑开，
    `flex-wrap` 就把思考深度挤到第二行去，底栏白长一截。名字被截掉的那半截在原生
    下拉展开时是全的，而 `bar` 那一边本来也一直有个 180px 的上限。~~

    **2026-09-14 作者把 142 这个上限推翻了**：「协作输入框里的模型选择框宽度随内容自适应，保证
    模型名能显示全。」——截掉半截的模型名比底栏多长一行更贵：作者看不出这本书钉在哪个模型上。
    所以 `inline` 下改成 `field-sizing: content`：下拉按**当前选中那一项**的字宽撑开，不是按
    列表里最长那一项（原生 `<select>` 的默认量法）。不认 `field-sizing` 的浏览器退回默认量法，
    按最长那一项撑——仍然显示得全，只是宽一点。`max-w-full` 只在一个名字比整条底栏还宽时才起
    作用，那时截断是唯一不把发送按钮顶出侧栏的办法。代价照旧：名字长到剩下的宽度放不下思考深
    度时，`flex-wrap` 把它折到第二行。`bar` 那一边作者没提，180px 的上限不动。

    **作者 11-15 又改回截短**（exp EXP-BATCH30 · 协作1「400 宽、配了模型时底下那一排必须一行……先把模型名截短（太长的部分省略，鼠标停上去看全名）」）：
    ~~随内容撑开、名字长了折到第二行~~——输入框进了 400 宽的协作栏（单子 order-collab-layout-abcf · A），那一排折成两行太占地方。`inline` 下模型那一格
    可以缩（`min-w-0`，底栏 `Composer` 那一条也改成按剩下的宽度排），缩到放不下就截成「…」，悬停（`title`）看全名。原生 `<select>` 在 Chrome 里截短不画
    「…」，所以字叠在下拉上面画一层（`data-model-label`，`truncate`），下拉本身透明、盖满那一格，点它照旧是原生下拉、读屏照旧认它（名字没变）。

    **2026-10-05 思考深度换成五档滑动条**（`EffortSlider`）：底栏那一格不再是原生下拉，是一颗**定宽**的按钮——`inline` 56px、
    `bar` 64px（最长的词 `xhigh` 约 30 + 箭头 14 + 内边距），从 `low` 换到 `xhigh` 宽度不变、底栏不抖。上面那笔账里「思考深度那
    一格 64」照旧是上限，`inline` 这一格现在比它窄 8；e2e `effort-slider.spec.ts` 量过按钮宽度 ≤ 64。浮层往上弹、不占底栏的宽。
  */
  const shell = inline
    ? `flex min-w-0 flex-1 ${saving.state === "failed" ? "flex-wrap" : "flex-nowrap"} items-center justify-end gap-x-2 gap-y-1 text-[12px] text-(color:--c-8d8277)`
    : "flex flex-wrap items-center justify-end gap-2 text-[12px] text-(color:--c-8d8277)";
  /** `bar` 那一种下拉的样子。~~`inline` 那一支（不画边框、不铺白底、指上去浅底）~~：搬到那一格外面那一层 `label` 上（字叠在下拉上画，下拉透明）。 */
  const field = "rounded-lg border border-(color:--c-d8cfc4) bg-white px-2 py-1 text-[12px] text-(color:--c-3f3934)";

  return (
    <div className={shell}>
      {saving.state === "failed" && (
        /*
          这一句在 `inline` 下**自己占一整行**（`w-full` 在 `flex-wrap` 里就是换行）。
          不这么写它会和两个下拉挤在同一行上，把发送按钮往右顶出侧栏——那一句是
          「没能换：<后端原话>」，长度由后端决定，前端截断它等于把作者唯一能读到的
          原因截掉半截。它现在换行往下长，发送按钮一步都不动。
        */
        <span role="status" className={inline ? "w-full text-(color:--c-9a5a00)" : "text-(color:--c-9a5a00)"}>
          没能换：{saving.detail}
        </span>
      )}
      <label
        className={inline ? "group/model relative flex min-w-0 items-center rounded-md transition hover:bg-(color:--c-f2ede5) focus-within:ring-1 focus-within:ring-(color:--c-d8cfc4)" : "flex items-center gap-1.5"}
        title={inline ? chosenLabel : undefined}
      >
        <span className="sr-only">这本书用哪个模型</span>
        {inline && (
          <span aria-hidden="true" data-model-label="" className="pointer-events-none min-w-0 truncate px-1 py-0.5 text-[12px] text-(color:--c-5c554e)">
            {chosenLabel}
          </span>
        )}
        <select
          aria-label="这本书用哪个模型"
          value={model ?? ""}
          /*
            ~~`disabled={saving.state === "saving"}`~~：写设置那一会儿整个灰掉（CONTROL 10-15 放开，be-model-switch 报告「留意 1」）。这一轮
            发出去的本来就是屏幕上这一个（`chosenAgent`），写设置一笔一笔排着、后选的盖掉先选的（`commit` 的 `queue` / `latest`）；灰着只会让
            作者觉得「点了没反应」——正是作者 10-15 报的那件事的样子。同滑动条（`EffortSlider` 那一句「保存中不锁滑动条」）。
          */
          onChange={(event) => {
            const next = event.target.value === "" ? null : event.target.value;
            // 选的就是眼前这一个：不写（NOWRITE，作者 12-25「什么都没改却发了写请求」）。原生下拉选回同一项一般不发 change，键盘、辅助工具、脚本发了照样不写。
            if (next === model) return;
            commit({ model: next, reasoningEffort: keptEffort });
          }}
          className={inline ? "absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0" : `max-w-[180px] ${field}`}
        >
          <option value="">未指定模型</option>
          {settings.models.map((one) => (
            /*
              `value` 是 `qualified`（发出去的就是它），屏幕上是两个后端分好的字段
              拼出来的。**这两件事别换位置**：拿看得见的那几个字发出去，作者一给档案
              改名，每一本书里选的模型就都指不着了。
            */
            <option key={one.qualified} value={one.qualified}>
              {one.providerName} · {one.model}
            </option>
          ))}
          {orphan !== null && <option value={orphan}>{orphanLabel}</option>}
        </select>
      </label>
      {/*
        ~~一个原生 `<select aria-label="思考深度">`：「不指定」+ 低 / 中 / 高~~ —— 作者 10-05：「将对话的思维强度列表改为：low, mid,
        high, xhigh, max。不用列表，用一个滑动条的方式显示，点击下拉框后出现」。保存走的还是这一个 `commit`（两个字段一起发）。
      */}
      <EffortSlider
        value={effort}
        saving={saving.state === "saving"}
        inline={inline}
        onCommit={(next) => commit({ model, reasoningEffort: next })}
      />
    </div>
  );
}
