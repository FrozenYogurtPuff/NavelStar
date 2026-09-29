import { useEffect, useState, type ReactNode } from "react";
import type { SemanticSearchResults } from "./api/semanticSearch";
import { searchSemantic } from "./api/semanticSearch";
import type { Fetched, SearchHit, SearchResults } from "./api/writes";
import { searchWork } from "./api/writes";
import {
  SEARCH_IDLE_HINT,
  SEARCH_STRANDED_NOTICE,
  SEARCH_TRUNCATED_NOTICE,
  SEMANTIC_DEBOUNCE_MS,
  SEMANTIC_HEADING,
  SEMANTIC_SILENT_NOTICE,
  SEMANTIC_TRUNCATED_NOTICE,
  hitActionLabel,
  hitFieldLabel,
  hitKey,
  hitKindLabel,
  hitMomentTitle,
  jumpToHit,
  searchFailureMessage,
  searchNothingFoundMessage,
  semanticFailureMessage,
  semanticScoreLabel,
  type ShownHit,
} from "./search";
import { LAYER } from "./layers";
import { useSession } from "./session";
import { Glyph } from "./ui";

/**
 * 全书搜索那一层。创作页左栏「搜索全书」按下去之后盖在整屏上的那一格。
 *
 * 在此之前这里画的是三条写死的结果，不管作者搜什么都一样——那读起来不像「还没做」，
 * 像「做坏了」。现在它接的是 `GET /search`。
 *
 * **两段，不是一段。** 上面是按词找（`GET /search`），下面是按意思找
 * （`GET /search/semantic`），各带各的标题、各排各的、各用各的角标。中间**不做任何
 * 合并排序**：一边的 `count` 是「出现了几次」，一边的 `score` 是余弦距离，把它们排
 * 到同一列里就得先挑一个排序键，而那个键两边都没有——凑一个出来，作者读到的是一份
 * 他会当成相关度的假排名。
 *
 * **收起就是卸掉。** `SearchLayer` 只判断开没开，状态和那次请求都在
 * `SearchPanel` 里；关掉这一层，它整个卸载，词、结果、那句「点不过去」一起没了，
 * 下次打开是一次干净的重读。写成「一直挂着、只是 `return null`」的话，作者上一次
 * 搜的词和上一次的结果会在下一次打开时先闪一下，而那份结果那时早就可能过期了。
 */
export function SearchLayer() {
  const session = useSession();
  const open = session.searchOpen;
  const close = session.setSearchOpen;
  /**
   * Esc 关掉这一层，**只关这一层**（~~角上印着 Esc 却没接键~~，fe 浮窗卡片化设计里顺带查出来的，作者 09-29 同意修）。
   *
   * 这一层一开就盖满整屏（遮罩点一下就关），开着的时候它一定是最上面那一层。别的几层的 Esc 都装在 `document` / `window`
   * 上、各看各的条件（文档模式整个退出、浮窗收菜单、节拍调整回滚那一下……），光标在搜索框里按 Esc，它们照样听得见。
   * 所以这里装在 `window` 的**捕获阶段**——所有监听里最先那一拍——接住、关掉、不再往下传。输入法正在拼字时的 Esc 是
   * 输入法的（撤掉拼到一半的字），不接。⌘K 那一半在创作页左栏那颗按钮旁边（`VariantAWrite` 的 `StructureTree`）。
   */
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, close]);
  if (!open) return null;
  return <SearchPanel />;
}

function SearchPanel() {
  const session = useSession();
  const [query, setQuery] = useState("");
  /** `null` = 第一次请求还没回来。回来之后成败两态都在这一格里。 */
  const [found, setFound] = useState<Fetched<SearchResults> | null>(null);
  /** 同上，另一段。两段各有各的一格：它们是两次请求，能各自失败、各自先回来。 */
  const [semantic, setSemantic] = useState<Fetched<SemanticSearchResults> | null>(null);
  const [stranded, setStranded] = useState(false);

  /**
   * 敲一个字发一次。
   *
   * **没有防抖。** 后端那一头是本机的一次全量扫描（`search_work` 走的是已经载进
   * 内存的那份聚合），加一层防抖就是加一份要单独推敲的计时状态，而它挡掉的是本机
   * 环回上几毫秒的往返。
   *
   * **`live` 这一闸不是可选的。** 没有它，两次请求回来的先后一乱，作者会看着一份
   * 属于上一个词的结果——而那份结果里的每一条都点得动，点下去把他送到一个和他眼前
   * 这个词无关的地方去。这是这一段里唯一真正承重的一行。
   *
   * 空词也照发（见 `searchWork` 的注释）：该显示初始态还是「没找到」，判据是回包里
   * 那个 `query`，不是输入框里现在有什么。
   */
  useEffect(() => {
    let live = true;
    void searchWork(query).then((result) => {
      if (!live) return;
      setFound(result);
      // 换了一个词，上一条「点不过去」就不再说谁了。
      setStranded(false);
    });
    return () => {
      live = false;
    };
  }, [query]);

  /**
   * 按意思找的那一次。
   *
   * 和上面那一段有三处不一样，三处都是必须的：
   *
   * **防抖。** 上面那一次是后端内存里的一次扫描，这一次要把作者敲的那句话送去他本机
   * 的 ollama 算一遍向量——敲一个字发一次，「青绫抵司」四个字就是四次模型调用，前三
   * 次的结果他一眼都不会看到，而那四次花的是他自己的算力。
   *
   * **空词不发。** 上面那一次空词照发（回包里那个 `query` 是界面分辨「还没搜」和
   * 「搜了没有」的唯一依据）；这一次空词发出去只是白烧一次模型调用，空词算出来的
   * 向量不指向任何东西。所以这一段的初始态就是「什么都不画」。
   *
   * **`live` 这一闸，这一段也要有一把自己的。** 不是上面那一把顺带管着的：两段是两
   * 次请求，快慢差着几百毫秒到几秒。作者改了词、新的一次先回来、旧的一次后回来，
   * 没有这一闸的话屏幕上就是上一个词的语义结果——而那几条每一条都点得动，点下去把
   * 他送到一个和眼前这个词无关的地方去。`clearTimeout` 和 `live` 一起收在同一个
   * 清理函数里：只清定时器，已经打出去的那一次照样会回来盖掉新的。
   */
  useEffect(() => {
    // 换了词，上一个词的那几条就不再说谁了——先撤掉，再等这一次。留着它们等新的
    // 回来，中间那几百毫秒里作者点到的是上一个词的结果。
    setSemantic(null);
    if (query.trim() === "") return;
    let live = true;
    const timer = setTimeout(() => {
      void searchSemantic(query).then((result) => {
        if (!live) return;
        setSemantic(result);
      });
    }, SEMANTIC_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  const openHit = (hit: ShownHit) => {
    if (jumpToHit(session, hit)) {
      session.setSearchOpen(false);
      return;
    }
    setStranded(true);
  };

  return (
    <div
      className={`absolute inset-0 ${LAYER.modal} grid place-items-start bg-[#172c2a]/35 pt-24 backdrop-blur-[2px]`}
      onClick={() => session.setSearchOpen(false)}
    >
      <div
        className="mx-auto flex max-h-[70vh] w-[560px] flex-col overflow-hidden rounded-2xl border border-white/40 bg-[#fffdf9] shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-[#e1d8ce] px-5 py-4">
          <span className="text-xl text-[#a1968b]">⌕</span>
          <input
            autoFocus
            data-search-input=""
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜正文、计划、设定、参考资料"
            className="min-w-0 flex-1 bg-transparent text-[16px] text-[#3f3934] outline-none"
          />
          <span className="rounded-md bg-[#f0ece6] px-2 py-1 text-[12px] text-[#9e9388]">
            Esc
          </span>
        </div>
        <SearchBody found={found} onOpen={openHit} />
        <SemanticBody found={semantic} onOpen={openHit} />
        {/* 「点不过去」和「没全列」都摆在滚动区外面：一句在列表里面的话，作者滚
            到别处就看不见了，而这两句说的都是整次搜索的事。 */}
        {stranded && (
          <p
            role="status"
            className="shrink-0 border-t border-[#eadfc9] bg-[#faf4e6] px-5 py-2.5 text-[12px] text-[#8a6f33]"
          >
            {SEARCH_STRANDED_NOTICE}
          </p>
        )}
      </div>
    </div>
  );
}

function SearchBody({
  found,
  onOpen,
}: {
  found: Fetched<SearchResults> | null;
  onOpen: (hit: SearchHit) => void;
}) {
  if (found === null) return <Quiet>{SEARCH_IDLE_HINT}</Quiet>;
  if (!found.ok)
    return (
      <p
        role="status"
        className="px-6 py-8 text-center text-[13px] leading-5 text-[#96504f]"
      >
        {searchFailureMessage(found.failure)}
      </p>
    );

  const results = found.value;
  // 空词的回包和「搜了、没有」在数据上一模一样，分得开它们的只有这个 `query`。
  // 用它而不是用输入框里当下的字：这一屏描述的是**这一份回包**。
  if (results.query.trim() === "") return <Quiet>{SEARCH_IDLE_HINT}</Quiet>;
  if (results.hits.length === 0)
    return <Quiet>{searchNothingFoundMessage(results.query)}</Quiet>;

  return (
    <>
      <ul
        aria-label="搜索结果"
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
      >
        {/* `hits` 照后端给的次序画。**这里没有 `sort`，也不许有**——见 `search.ts`
            顶上那一段。 */}
        {results.hits.map((hit) => (
          <li key={hitKey(hit)}>
            {/* 只有一处的时候不说「1 处」——那是噪音，作者要的是「哪一条里多」。 */}
            <HitRow
              hit={hit}
              badge={hit.count > 1 ? `${hit.count} 处` : null}
              onOpen={onOpen}
            />
          </li>
        ))}
      </ul>
      {results.truncated && (
        <p
          role="status"
          className="shrink-0 border-t border-[#e1d8ce] bg-[#f6f2ea] px-5 py-2.5 text-[12px] text-[#8d8277]"
        >
          {SEARCH_TRUNCATED_NOTICE}
        </p>
      )}
    </>
  );
}

/**
 * 按意思找的那一段。
 *
 * **它排在关键词那一段下面，而且永远不吃掉那一段。** `available: false` 是作者今天
 * 最可能碰到的一态（他多半从来没配过 ollama），那时这一段只摆出后端那句话，上面那
 * 一列关键词结果照常在——把整格都收掉，等于因为一个他没开的功能没开，把一个他天天
 * 在用的功能也一起关了。
 *
 * **后端那几句话一个字都不改写、也不自己编。** 用不了有六种原因、没校准是第七种、
 * 没有相近的是第八种，只有后端分得清是哪一种；前端再编一套，屏幕上就并存着两个说
 * 法。这一侧只决定那一句**摆在哪儿**、**显不显眼**。
 *
 * 摆在哪儿：`reason` 只有一句（它是一个字段，不是一张表），所以这里挑一个位置，不
 * 摆两遍。有结果时它是**列表外面的横幅**（滚到哪儿都看得见，和「没全列」同一处）；
 * 没结果时列表那一格本来就空着，那一句就是那一格的内容。
 *
 * 显不显眼：由 `calibrated` 决定。假的时候**后端根本没做分数过滤**
 * （`semantic_search.py` 里 `floor is None` 那一支不筛），下面这几条是全库最接近的
 * 前几段，几乎一定夹着不相关的东西——那一句得让作者在读那几条之前就看见。
 *
 * `stale`：**照常画结果**，只在上面多一句。这是作者自己裁过的（增量重建 + 过期也出
 * 结果），把结果藏起来或者置灰等于把那一裁又推翻一遍。
 */
function SemanticBody({
  found,
  onOpen,
}: {
  found: Fetched<SemanticSearchResults> | null;
  onOpen: (hit: ShownHit) => void;
}) {
  // 还没搜（或者刚把词清空）——这一段整个不画。空词不发请求，见上面那个 effect。
  if (found === null) return null;

  if (!found.ok)
    return (
      <SemanticFrame>
        <p
          role="status"
          className="shrink-0 px-6 py-5 text-center text-[13px] leading-5 text-[#96504f]"
        >
          {semanticFailureMessage(found.failure)}
        </p>
      </SemanticFrame>
    );

  const results = found.value;

  /*
    用不了。**只有这一段收起来，关键词那一段一个字都不动**——它们是两条各自独立的
    路，这一条走不通不是那一条的事。
  */
  if (!results.available)
    return (
      <SemanticFrame>
        <SemanticNotice loud={false}>{results.reason ?? SEMANTIC_SILENT_NOTICE}</SemanticNotice>
      </SemanticFrame>
    );

  // 有 `available` 却没有一条：后端那句「没有和这句话意思相近的内容」在这儿说。
  // **不许退回关键词那一句「没有找到「…」」**——按词没找到和按意思没找到是两件事，
  // 而作者要靠这两句的区别才知道刚才哪一半在工作。
  if (results.hits.length === 0)
    return (
      <SemanticFrame>
        <SemanticNotice loud={!results.calibrated}>
          {results.reason ?? SEMANTIC_SILENT_NOTICE}
        </SemanticNotice>
      </SemanticFrame>
    );

  return (
    <SemanticFrame grow>
      {results.reason !== null && (
        <SemanticNotice loud={!results.calibrated}>{results.reason}</SemanticNotice>
      )}
      <ul
        aria-label="意思相近的结果"
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
      >
        {/* `hits` 照后端给的次序画（它按分数降序排过了）。**这里没有 `sort`，也不许
            有**，更不许和上面那一列合起来排——见 `search.ts` 顶上那两段。 */}
        {results.hits.map((hit) => (
          <li key={hitKey(hit)}>
            <HitRow hit={hit} badge={semanticScoreLabel(hit.score)} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {results.truncated && (
        <p
          role="status"
          className="shrink-0 border-t border-[#e1d8ce] bg-[#f6f2ea] px-5 py-2.5 text-[12px] text-[#8d8277]"
        >
          {SEMANTIC_TRUNCATED_NOTICE}
        </p>
      )}
    </SemanticFrame>
  );
}

/** 语义那一段的外框和标题。标题在每一态里都在——包括用不了的那一态：作者要看得出
 *  那句话是在说哪一件事。 */
function SemanticFrame({
  grow = false,
  children,
}: {
  grow?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      className={`flex flex-col border-t border-[#e1d8ce] ${grow ? "min-h-0 flex-1" : "shrink-0"}`}
    >
      <h2 className="shrink-0 px-5 pb-1 pt-3 text-[12px] font-medium text-[#8d8277]">
        {SEMANTIC_HEADING}
      </h2>
      {children}
    </section>
  );
}

/**
 * 后端那一句，**原样**。`loud` 只改颜色和底色，不改一个字。
 *
 * `loud` = 没校准。那一档后端不做分数过滤，下面几条是全库最接近的前几段——这一句和
 * 「索引有点旧」不是一个份量，画成同一个灰，作者会一起略过去。
 */
function SemanticNotice({ loud, children }: { loud: boolean; children: string }) {
  return (
    <p
      role="status"
      className={
        loud
          ? "shrink-0 border-b border-[#eadfc9] bg-[#faf4e6] px-5 py-2.5 text-[12px] leading-5 text-[#8a6f33]"
          : "shrink-0 px-5 py-2.5 text-[12px] leading-5 text-[#8d8277]"
      }
    >
      {children}
    </p>
  );
}

function Quiet({ children }: { children: string }) {
  return (
    <p className="mx-auto max-w-[400px] px-6 py-8 text-center text-[13px] leading-5 text-[#a1968b]">
      {children}
    </p>
  );
}

/**
 * 一行命中。**两段共用这一行**，只有右边那一枚角标不一样（关键词是「N 处」，语义是
 * 分数）。写两份的话，`excerpt` 不再截一次、`path` 空了就不画、标签怎么读这几条规矩
 * 就有了两份，而它们会各自漂——语义那一段的行是后加的，漂掉的一定是它。
 */
function HitRow<T extends ShownHit>({
  hit,
  badge,
  onOpen,
}: {
  hit: T;
  /** 右边那一枚角标。`null` = 这一条不摆角标。 */
  badge: string | null;
  onOpen: (hit: T) => void;
}) {
  const session = useSession();
  const moment = hitMomentTitle(session.planWork, hit);
  return (
    <button
      type="button"
      aria-label={hitActionLabel(session.planWork, hit)}
      onClick={() => onOpen(hit)}
      className="group flex w-full flex-col gap-1 rounded-xl px-4 py-2.5 text-left hover:bg-[#f5f1eb]"
    >
      <span className="flex items-center gap-2 text-[13px]">
        <span className="shrink-0 rounded-md bg-[#ece7e0] px-1.5 py-0.5 text-[11px] text-[#8d8278]">
          {hitKindLabel(hit.kind)}
        </span>
        <span className="min-w-0 truncate font-medium text-[#4d4540]">
          {hit.title}
        </span>
        <span className="shrink-0 text-[11px] text-[#a2978d]">
          {hitFieldLabel(hit.kind, hit.field)}
        </span>
        {moment !== null && (
          <span className="shrink-0 text-[11px] text-[#a2978d]">
            ◷ {moment}
          </span>
        )}
        {badge !== null && (
          <span className="ml-auto shrink-0 text-[11px] text-[#b2a79c]">
            {badge}
          </span>
        )}
        <Glyph
          name="arrow"
          className="shrink-0 text-[#bdb1a5] opacity-0 group-hover:opacity-100"
        />
      </span>
      {hit.path !== "" && (
        <span className="truncate text-[11px] text-[#b2a79c]">{hit.path}</span>
      )}
      {/* `excerpt` 原样画：那两个 `…` 是后端截出来的标记，前端不再截一次，也不
          `line-clamp`——夹一层看不见的截断，作者就分不清省略号是谁加的。 */}
      <span className="whitespace-pre-wrap break-words text-[12px] leading-5 text-[#8b8177]">
        {hit.excerpt}
      </span>
    </button>
  );
}
