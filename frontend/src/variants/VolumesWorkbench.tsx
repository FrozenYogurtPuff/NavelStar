import { useEffect, useRef } from "react";
import { volumeBuckets } from "../model";
import { useSession } from "../session";
import { Kicker } from "../ui";

/**
 * 故事计划的第四格：卷与章的纲目，作者在这里写。
 *
 * **这一格叫「大纲」。** 作者 2026-09-07 给顶栏那排版图标签定名时写的是「大纲
 * （原卷与章）」，所以抬头跟着改成同一个字——顶栏点进来写着「大纲」，进来这一格
 * 的抬头还写「卷与章」，作者会当成两个地方。`PlanPane` 的 id 仍是 `volumes`。
 *
 * **编辑只有这一处。** 创作页那棵卷与章树只给一行小字预览和一个跳过来的箭头——
 * 同一段字在两个地方都能改，作者就得先想清楚自己在哪一边，而两边的失败横条、
 * 两边的合并时机迟早会各说各的。
 *
 * 为什么是第四格而不是节点树里的一层：节点树那一格的轴是「线 + 计划节点」，卷与
 * 章是另一根轴（成品的装订顺序）。两根轴挤进一格，箭头就没有一个确定的落点。
 */
export function VolumesSurface() {
  const session = useSession();
  const work = session.planWork;
  const buckets = volumeBuckets(work);
  const outlineTarget = session.outlineTarget;

  /**
   * 那些编辑框，按 `scope:id` 索引 —— 跳过来的那一次要滚到哪一行、把光标放进谁，
   * 只能问 DOM。
   */
  const boxesRef = useRef(new Map<string, HTMLTextAreaElement>());
  const holdBox = (key: string) => (box: HTMLTextAreaElement | null) => {
    if (box === null) boxesRef.current.delete(key);
    else boxesRef.current.set(key, box);
  };

  /**
   * **吃掉一次跳转。**
   *
   * `handledOutlineTargetRef` 记住吃过哪一号，这是这一段一次性的**唯一**闸门：
   * `outlineTarget` 会一直挂在 session 上，而这个 effect 每次重渲染都会跑（
   * `session` 每渲染一次就是一个新对象）。少了这一行，作者点进别的哪一行、在别处
   * 打一个字触发一次重渲染，光标就被拽回原来那一行——那一次跳转是一个动作，不是
   * 一份长期状态。
   *
   * 找不到那一行就**什么都不记**：那一行可能还没挂上来（包还在载），下一次渲染再
   * 吃。记下来就等于把这一号吞了，作者按了箭头，什么也没发生。
   */
  const handledOutlineTargetRef = useRef<number | null>(null);
  /**
   * **没有依赖数组是故意的。** 这一段每次渲染之后都要跑一遍，因为它等的那个框可能
   * 还没挂上来——包还在载、那一卷还在展开——而 `outlineTarget` 那个对象在这期间
   * 一动不动。写成 `[outlineTarget]` 就等于「只在跳转发生的那一帧试一次」，试不中
   * 就再也不试，作者按了箭头什么也没发生。
   *
   * 每次都跑，`handledOutlineTargetRef` 就是这一段唯一的闸门：少了它，作者在别的
   * 框里打一个字触发一次渲染，光标立刻被拽回原来那一行。
   */
  useEffect(() => {
    if (outlineTarget === null) return;
    if (handledOutlineTargetRef.current === outlineTarget.requestId) return;
    const box = boxesRef.current.get(
      `${outlineTarget.scope}:${outlineTarget.id}`,
    );
    if (box === undefined) return;
    handledOutlineTargetRef.current = outlineTarget.requestId;
    // jsdom 没有排版，也就没有 scrollIntoView；同 `TreePicker` 那处的写法。
    box.scrollIntoView?.({ block: "center" });
    box.focus();
  });

  /**
   * 离开这一格，那一次跳转就过期了。
   *
   * **只在真的卸载时清。** `clearOutlineTarget` 每渲染一次就是一个新函数，写成
   * `useEffect(() => clearOutlineTarget, [clearOutlineTarget])` 会让它每渲染一次
   * 就清一次——那样 `outlineTarget` 在跳转之后的第一次重渲染里就变成 null，上面那
   * 个 handled-ref 就成了一道谁也不咬的闸门（两道等价闸门，拆掉一道照样绿）。
   *
   * 清在这里管的是另一件事：这一格会随着换 pane 卸掉，卸掉时
   * `handledOutlineTargetRef` 跟着没了，再挂回来会把同一号再吃一遍，作者又被拽到
   * 那一行去。
   */
  const clearRef = useRef(session.clearOutlineTarget);
  clearRef.current = session.clearOutlineTarget;
  useEffect(() => () => clearRef.current(), []);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[#f8f5f0]">
      <div className="shrink-0 border-b border-[#e2d9cf] px-6 py-3">
        <Kicker className="text-[#a0958a]">大纲</Kicker>
        <div className="mt-1 text-[13px] text-[#8b8177]">
          卷纲与章纲写在这里。创作页左边那棵树只给第一行的预览，改在这一格。
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        {buckets.length === 0 && (
          <p className="rounded-2xl border border-dashed border-[#d8cfc4] bg-white/55 px-4 py-6 text-[13px] leading-6 text-[#a0958a]">
            这个包还没有卷，也还没有章。先去创作页左边那棵树里建第一章。
          </p>
        )}

        {buckets.map((bucket) => {
          // 摘出来一次，下面那一支才不用靠 `!` 说服 TS：`bucket.volume` 在闭包里
          // 是可选属性，收窄不过闭包边界。
          const volume = bucket.volume;
          return (
          <section
            key={bucket.key}
            className="mb-5 rounded-2xl border border-[#e5ddd4] bg-[#fffdf9] p-4 shadow-[0_5px_18px_rgba(73,58,43,0.05)]"
          >
            <div className="flex items-center gap-2">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#d79a35]" />
              <div className="min-w-0 flex-1 truncate text-[14px] font-medium text-[#4f4842]">
                {bucket.title}
              </div>
              <span className="shrink-0 text-[12px] text-[#aaa095]">
                {bucket.chapters.length} 章
              </span>
            </div>

            {/* 「未分卷」是一个虚构的分组、不是一个卷，它没有卷纲可写。 */}
            {volume !== null && (
              <textarea
                ref={holdBox(`volume:${volume.id}`)}
                aria-label={`卷纲 · ${volume.title}`}
                value={volume.outline}
                onChange={(event) =>
                  session.setOutlineText("volume", volume.id, event.target.value)
                }
                onBlur={session.flushOutlineWrites}
                placeholder="这一卷从哪里起、收在哪里……"
                className="mt-3 h-24 w-full resize-none rounded-lg border border-[#e4ddd5] bg-[#faf8f4] p-3 text-[14px] leading-6 text-[#5f554c] outline-none focus:border-[#c69745]"
              />
            )}

            <div className="mt-3 space-y-3">
              {bucket.chapters.map((chapter) => (
                <div
                  key={chapter.id}
                  className="rounded-xl border border-[#eee6dd] bg-[#faf8f4] px-3 py-2.5"
                >
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1 truncate text-[13px] text-[#645b53]">
                      {chapter.title}
                    </div>
                    <span className="shrink-0 text-[12px] text-[#aaa095]">
                      {chapter.wordCount || "—"}
                    </span>
                  </div>
                  <textarea
                    ref={holdBox(`chapter:${chapter.id}`)}
                    aria-label={`章纲 · ${chapter.title}`}
                    value={chapter.outline}
                    onChange={(event) =>
                      session.setOutlineText(
                        "chapter",
                        chapter.id,
                        event.target.value,
                      )
                    }
                    onBlur={session.flushOutlineWrites}
                    placeholder="这一章要发生什么……"
                    className="mt-2 h-20 w-full resize-none rounded-lg border border-[#e4ddd5] bg-white p-2.5 text-[13px] leading-6 text-[#5f554c] outline-none focus:border-[#c69745]"
                  />
                </div>
              ))}
              {bucket.chapters.length === 0 && (
                <p className="text-[12px] text-[#a0958a]">这一卷里还没有章。</p>
              )}
            </div>
          </section>
          );
        })}
      </div>
    </div>
  );
}
