import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Fetched, SearchHit, SearchResults } from "./api/writes";
import { searchWork } from "./api/writes";
import {
  SEARCH_BOX_LABEL,
  SEARCH_IDLE_HINT,
  SEARCH_PLACEHOLDER,
  SEARCH_STRANDED_NOTICE,
  hitActionLabel,
  hitFieldLabel,
  hitKey,
  hitKindLabel,
  hitMomentTitle,
  jumpToHit,
  searchFailureMessage,
  searchGroups,
  searchMoreNotice,
  searchNothingFoundMessage,
  type ShownHit,
} from "./search";
import { LAYER } from "./layers";
import { landOnHit } from "./searchLanding";
import { useSearchHotkey } from "./searchHotkey";
import { useSession } from "./session";
import { Glyph } from "./ui";
// ~~「./BookReplace」~~：面板和规则文件（`bookReplace.ts`）只差大小写，mac / Windows 上解析成规则文件、整个应用白屏（run-c1 tsc TS1149）；面板改名 BookReplacePanel。
import { BookReplace } from "./BookReplacePanel";
import { REPLACE_TOGGLE } from "./bookReplace";

/**
 * 全书搜索那一层。创作页左栏「搜索全书」按下去、或者在哪一页按 ⌘K / Ctrl+K（`searchHotkey.ts`，单子 SEARCHALL）之后盖在整屏上的那一格。
 *
 * 在此之前这里画的是三条写死的结果，不管作者搜什么都一样——那读起来不像「还没做」，
 * 像「做坏了」。现在它接的是 `GET /search`。
 *
 * ~~**两段，不是一段。** 上面是按词找（`GET /search`），下面是按意思找（`GET /search/semantic`）~~——作者 10-26 定删掉嵌入模型
 * （第 2f 步），按意思找那一段删了，只剩按词找。
 *
 * **收起就是卸掉。** `SearchLayer` 只判断开没开，状态和那次请求都在
 * `SearchPanel` 里；关掉这一层，它整个卸载，词、结果、那句「点不过去」一起没了，
 * 下次打开是一次干净的重读。写成「一直挂着、只是 `return null`」的话，作者上一次
 * 搜的词和上一次的结果会在下一次打开时先闪一下，而那份结果那时早就可能过期了。
 */
/**
 * 最后一下敲完停多久才发（EXP-BATCH45 第 3 条，外审建议 150 ms 左右）。比侧栏「连正文一起搜」那一条（`FULLTEXT_DEBOUNCE_MS` 250）短：
 * 这一格整格就是搜索，停下来就该看到结果。
 */
export const SEARCH_DEBOUNCE_MS = 150;

export function SearchLayer() {
  const session = useSession();
  const open = session.searchOpen;
  const close = session.setSearchOpen;
  // ⌘K / Ctrl+K：哪一页、哪个标签都开得出来（单子 SEARCHALL）。挂在这里是因为这一层开着书时一直挂着；书架上不挂（`SessionProvider` 画书架）。
  useSearchHotkey();
  /**
   * Esc 关掉这一层，**只关这一层**（~~角上印着 Esc 却没接键~~，fe 浮窗卡片化设计里顺带查出来的，作者 09-29 同意修）。
   *
   * 这一层一开就盖满整屏（遮罩点一下就关），开着的时候它一定是最上面那一层。别的几层的 Esc 都装在 `document` / `window`
   * 上、各看各的条件（文档模式整个退出、浮窗收菜单、节拍调整回滚那一下……），光标在搜索框里按 Esc，它们照样听得见。
   * 所以这里装在 `window` 的**捕获阶段**——所有监听里最先那一拍——接住、关掉、不再往下传。输入法正在拼字时的 Esc 是
   * 输入法的（撤掉拼到一半的字），不接。⌘K 那一半在下面 `useSearchHotkey`（`searchHotkey.ts`；~~创作页左栏那颗按钮旁边，`VariantAWrite` 的
   * `StructureTree`~~，单子 SEARCHALL 提到全局）。
   */
  /*
    打开之前光标在哪（单子 FINDWRITE 第 4 节：「⌘K 打开再按 Esc，光标现在丢了。改成回到打开之前的地方，正文里就回到原来那个字后面」）。打开那一拍、
    搜索框拿焦点之前记下：焦点在哪个元素上、那时的选区（正文是可编辑区，光标就是一段折叠的选区）。Esc / 点遮罩关掉时摆回去；点了一条命中走过去的不摆
    （焦点该落在命中那一处，`openHit`）。~~搜索框 `autoFocus`~~：那样焦点在这一层的 layout effect 之前就被拿走了，记不到原来那一处；现在记完再把焦点给搜索框。
  */
  const before = useRef<{ element: HTMLElement | null; range: Range | null } | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const element = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const selection = window.getSelection();
    const range = element !== null && selection !== null && selection.rangeCount > 0 && element.contains(selection.getRangeAt(0).startContainer) ? selection.getRangeAt(0).cloneRange() : null;
    before.current = { element, range };
    document.querySelector<HTMLInputElement>("[data-search-input]")?.focus();
  }, [open]);
  const closeBack = () => {
    close(false);
    const held = before.current;
    before.current = null;
    if (held === null || held.element === null || !held.element.isConnected) return;
    held.element.focus({ preventScroll: true });
    const selection = window.getSelection();
    if (held.range !== null && selection !== null && held.range.startContainer.isConnected) {
      selection.removeAllRanges();
      selection.addRange(held.range);
    }
  };
  const closeBackRef = useRef(closeBack);
  closeBackRef.current = closeBack;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      closeBackRef.current();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, close]);
  if (!open) return null;
  return <SearchPanel onDismiss={closeBack} />;
}

function SearchPanel({ onDismiss }: { onDismiss: () => void }) {
  const session = useSession();
  const [query, setQuery] = useState("");
  /** 输入法正在拼字（`compositionstart` 到 `compositionend`）：框里是拼音字母，不是作者要搜的词。 */
  const [composing, setComposing] = useState(false);
  /** 发出去（或停够了、马上要发）的那个词。打开面板时是空词，一打开就发。 */
  const [asked, setAsked] = useState("");
  /** `null` = 第一次请求还没回来。回来之后成败两态都在这一格里，`for` 是这一份回包是替哪个词问的。 */
  const [found, setFound] = useState<{ for: string; result: Fetched<SearchResults> } | null>(null);
  const [stranded, setStranded] = useState(false);
  /** 全书替换（EXP-BATCH11 单 30）：开着时下面那一片换成替换那一格（替换为、范围、预览），查找的词还是上面这一格。 */
  const [replacing, setReplacing] = useState(false);

  /**
   * 停一下再发（EXP-BATCH45 第 3 条）。
   *
   * ~~**没有防抖。** 后端那一头是本机的一次全量扫描（`search_work` 走的是已经载进内存的那份聚合）~~——不对：后端每搜一次
   * （空词除外）都先把整本书从库里读一遍（`load_work`；外审报的数：310 章、约 174 万字的书中位数约 43 ms），再在读出来的那一份上找，
   * 没有常驻内存的那一份。
   * 一个字发一次，连敲五个字就是读五遍整本书。所以：
   * - 最后一下敲完停 `SEARCH_DEBOUNCE_MS` 才发，连着敲只发最后那一个词；
   * - 输入法拼着的时候不发（框里是拼音字母），上屏（`compositionend`）以后照上面那条停一下再发；
   * - 停下来时框里的词就是上一次问过的（删了又敲回去、输入法拼了又撤掉），不再发。
   *
   * 空词也照发（见 `searchWork` 的注释），打开面板那一次不等：该显示初始态还是「没找到」，判据是回包里那个 `query`。
   * 后端碰到空词不读书、直接回空（EXP-BATCH45 第 3 条后端那一半）。
   */
  useEffect(() => {
    if (composing || query === asked) return;
    const timer = window.setTimeout(() => setAsked(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, composing, asked]);

  /**
   * **`live` 这一闸不是可选的。** 没有它，两次请求回来的先后一乱，作者会看着一份属于上一个词的结果。回来的那一份记着它是替哪个词
   * 问的（`for`），框里的词跟它对不上时那一份就是旧的，见下面的 `stale`。
   */
  useEffect(() => {
    let live = true;
    void searchWork(asked).then((result) => {
      if (!live) return;
      setFound({ for: asked, result });
      // 换了一个词，上一条「点不过去」就不再说谁了。
      setStranded(false);
    });
    return () => {
      live = false;
    };
  }, [asked]);

  // ~~按意思找的那一次（防抖、空词不发、自己那一把 `live`）~~：第 2f 步删了。

  /**
   * 列表里那一份是上一个词的：框里的词变了（停着等发、请求在路上），或者输入法正拼着。那一份变淡、点不动（`inert` + 按下去也不走，
   * 见 `openHit`），新的回来就换上。不收起：结果就是这一格的全部，收起来整个框一敲一停就矮下去又撑回来。
   */
  const stale = composing || (found !== null && found.for !== query);

  /**
   * 上下键选哪一条（单子 FINDWRITE 第 4 节「上下键选结果，回车打开，选中的那条要看得见」）：下标照 `hits` 的次序（就是画出来的次序，类挨着类）。
   * 新的一份回来回到第一条；没有结果、替换开着时不选。输入法正拼着字时上下键、回车是输入法的（选候选字、上屏），不接。
   */
  const shown = !replacing && found !== null && found.result.ok && found.result.value.query.trim() !== "" ? found.result.value.hits : [];
  const [active, setActive] = useState(0);
  const [activeFor, setActiveFor] = useState(found);
  if (activeFor !== found) {
    setActiveFor(found);
    setActive(0);
  }
  const onKeys = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || composing || event.keyCode === 229) return;
    if (shown.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((held) => Math.min(shown.length - 1, Math.max(0, Math.min(held, shown.length - 1) + step)));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const hit = shown[Math.min(active, shown.length - 1)];
      if (hit !== undefined) openHit(hit);
    }
  };

  const openHit = (hit: ShownHit) => {
    // 旧的那一份点下去会把作者送到一个和框里这个词无关的地方去（EXP-BATCH45 第 3 条）。`inert` 已经挡住真鼠标和键盘，这一闸挡的是
    // 不认 `inert` 的浏览器（还有不实现它的 jsdom）。
    if (stale) return;
    if (jumpToHit(session, hit)) {
      session.setSearchOpen(false);
      // 落到那一格（FINDWRITE 第 2 节，`searchLanding.ts`）：那一页画出来再找。正文命中由正文那一格自己落（`WritingTarget.find`）。
      landOnHit(hit);
      return;
    }
    setStranded(true);
  };

  return (
    <div
      className={`absolute inset-0 ${LAYER.modal} grid place-items-start bg-(color:--c-172c2a)/35 pt-24 backdrop-blur-[2px]`}
      onClick={onDismiss}
    >
      <div
        className="mx-auto flex max-h-[70vh] w-[560px] flex-col overflow-hidden rounded-2xl border border-white/40 bg-(color:--c-fffdf9) shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-(color:--c-e1d8ce) px-5 py-4">
          <Glyph name="search" className="text-xl text-(color:--c-a1968b)" />
          <input
            data-search-input=""
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeys}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              // 上屏的字以框里的为准：各家浏览器上屏那一下的 input 和 compositionend 谁先谁后不一样。后到的那一下 input 是同一个字，
              // `query` 不变，不会多发。
              setQuery(event.currentTarget.value);
              setComposing(false);
            }}
            placeholder={SEARCH_PLACEHOLDER}
            aria-label={SEARCH_BOX_LABEL}
            className="min-w-0 flex-1 bg-transparent text-[16px] text-(color:--c-3f3934) outline-none"
          />
          <button
            type="button"
            data-search-replace-toggle=""
            aria-pressed={replacing}
            onClick={() => setReplacing((was) => !was)}
            className={`rounded-md px-2 py-1 text-[12px] transition ${replacing ? "bg-(color:--c-2f4f4a) text-(color:--c-f2f7f5)" : "bg-(color:--c-f0ece6) text-(color:--c-5c554e) hover:bg-(color:--c-e8e1d6)"}`}
          >
            {REPLACE_TOGGLE}
          </button>
          <span className="rounded-md bg-(color:--c-f0ece6) px-2 py-1 text-[12px] text-(color:--c-9e9388)">
            Esc
          </span>
        </div>
        {replacing ? (
          <BookReplace query={query} />
        ) : (
          <SearchBody found={found?.result ?? null} stale={stale} onOpen={openHit} active={shown[Math.min(active, shown.length - 1)] ?? null} />
        )}
        {/* 「点不过去」摆在滚动区外面：一句在列表里面的话，作者滚到别处就看不见了，而这一句说的是整次搜索的事。~~「没全列」也在这里~~：
            FINDWRITE 第 1 节起是每一类各说各的（「还有 N 条未列出」），说的是那一类，摆在那一类末尾。 */}
        {stranded && (
          <p
            role="status"
            className="shrink-0 border-t border-(color:--c-eadfc9) bg-(color:--c-faf4e6) px-5 py-2.5 text-[12px] text-(color:--c-8a6f33)"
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
  stale,
  onOpen,
  active,
}: {
  found: Fetched<SearchResults> | null;
  /** 画着的是上一个词的结果（见 `SearchPanel` 的 `stale`）：列表变淡、点不动。 */
  stale: boolean;
  onOpen: (hit: SearchHit) => void;
  /** 上下键选着的那一条（回车打开它），`null` = 没有。 */
  active: SearchHit | null;
}) {
  if (found === null) return <Quiet>{SEARCH_IDLE_HINT}</Quiet>;
  if (!found.ok)
    return (
      <p
        role="status"
        className="px-6 py-8 text-center text-[13px] leading-5 text-(color:--c-96504f)"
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
    <ul
      aria-label="搜索结果"
      aria-busy={stale || undefined}
      data-search-stale={stale ? "" : undefined}
      inert={stale}
      className={`min-h-0 flex-1 overflow-y-auto px-2 py-2 transition-opacity ${stale ? "opacity-50" : ""}`}
    >
      {/* 按类分组画（单子 FINDWRITE 第 1 节）：一类一个标题、底下那几条、没列全就在末尾说还差几条。类的先后、一类里的先后都照后端给的
          （`searchGroups` 照 `groups` 切）。**这里没有 `sort`，也不许有**——见 `search.ts` 顶上那一段。 */}
      {searchGroups(results).map((group) => (
        <li key={group.kind} data-search-group={group.kind}>
          <h3 className="px-4 pt-2 pb-1 text-[11px] font-medium text-(color:--c-8d8278)">{group.label}</h3>
          <ul aria-label={group.label}>
            {group.hits.map((hit) => (
              <li key={hitKey(hit)}>
                {/* 只有一处的时候不说「1 处」——那是噪音，作者要的是「哪一条里多」。 */}
                <HitRow hit={hit} badge={hit.count > 1 ? `${hit.count} 处` : null} onOpen={onOpen} active={hit === active} />
              </li>
            ))}
          </ul>
          {group.more > 0 && (
            <p data-search-more="" className="px-4 pt-0.5 pb-2 text-[12px] text-(color:--c-8d8277)">
              {searchMoreNotice(group.more)}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

// ~~`SemanticBody` / `SemanticFrame` / `SemanticNotice`（按意思找那一段的外框、标题、后端那一句）~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。

function Quiet({ children }: { children: string }) {
  return (
    <p className="mx-auto max-w-[400px] px-6 py-8 text-center text-[13px] leading-5 text-(color:--c-a1968b)">
      {children}
    </p>
  );
}

/**
 * 一行命中。右边那一枚角标是「N 处」。~~两段共用这一行（语义那一段角标是分数）~~：按意思找那一段第 2f 步删了。
 */
function HitRow<T extends ShownHit>({
  hit,
  badge,
  onOpen,
  active,
}: {
  hit: T;
  /** 右边那一枚角标。`null` = 这一条不摆角标。 */
  badge: string | null;
  onOpen: (hit: T) => void;
  /** 上下键选着它（FINDWRITE 第 4 节）：底色同悬停、左边一道竖线，滚进看得见的地方。 */
  active: boolean;
}) {
  const session = useSession();
  const moment = hitMomentTitle(session.planWork, hit);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  return (
    <button
      ref={ref}
      type="button"
      aria-label={hitActionLabel(session.planWork, hit)}
      data-search-active={active ? "" : undefined}
      onClick={() => onOpen(hit)}
      className={`group flex w-full flex-col gap-1 rounded-xl px-4 py-2.5 text-left hover:bg-(color:--c-f5f1eb) ${active ? "bg-(color:--c-f5f1eb) shadow-[inset_3px_0_0_var(--c-2f4f4a)]" : ""}`}
    >
      <span className="flex items-center gap-2 text-[13px]">
        <span className="shrink-0 rounded-md bg-(color:--c-ece7e0) px-1.5 py-0.5 text-[11px] text-(color:--c-8d8278)">
          {hitKindLabel(hit.kind)}
        </span>
        <span className="min-w-0 truncate font-medium text-(color:--c-4d4540)">
          {hit.title}
        </span>
        <span className="shrink-0 text-[11px] text-(color:--c-a2978d)">
          {hitFieldLabel(hit)}
        </span>
        {moment !== null && (
          <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-(color:--c-a2978d)">
            {/* ~~`◷` 字符~~：画的（`clock`，UIPOLISH 2）。 */}
            <Glyph name="clock" />
            {moment}
          </span>
        )}
        {badge !== null && (
          <span className="ml-auto shrink-0 text-[11px] text-(color:--c-b2a79c)">
            {badge}
          </span>
        )}
        <Glyph
          name="arrow"
          className="shrink-0 text-(color:--c-bdb1a5) opacity-0 group-hover:opacity-100"
        />
      </span>
      {hit.path !== "" && (
        <span className="truncate text-[11px] text-(color:--c-b2a79c)">{hit.path}</span>
      )}
      {/* `excerpt` 原样画：那两个 `…` 是后端截出来的标记，前端不再截一次，也不
          `line-clamp`——夹一层看不见的截断，作者就分不清省略号是谁加的。 */}
      <span className="whitespace-pre-wrap break-words text-[12px] leading-5 text-(color:--c-8b8177)">
        {hit.excerpt}
      </span>
    </button>
  );
}
