import { useCallback, useEffect, useRef, useState } from "react";
import type { Fetched, WriteFailure } from "../api/writes";
import { deletionMatches, fetchDeletions, type DeletionPage, type TimelineDeletion } from "./timeline";

/**
 * 历史那一页的删除条目，一页一页接着读（EXP-BATCH45 第 2 条前端那一半）。
 *
 * ~~挂上时读一次 500 条（`fetchDeletions()`），`nextBefore` 没人用~~：删除记录不过期，第 501 条起永远看不到；搜索框只在这 500 条里筛，更早的也搜不到。
 *
 * 现在两串：
 * - **不搜的那一串**（`browse`）：挂上时读第一页，列表最下面「加载更早的记录」接着往下取。收起以后的竖条也读这一串，加载更早以后跟着多出来。
 * - **搜的那一串**（`search`）：搜索框有字（停 `HISTORY_SEARCH_DEBOUNCE_MS`）时带 `q` 从头读，后端在全部删除记录里搜；也能「加载更早的记录」。
 *   框清空就扔掉这一串，回到不搜的那一串（它加载过的几页还在）。
 * 词变了、新的那一串还没回来时，列表照不搜那一串在本地筛（同后端一样的认法，`deletionMatches`）；回来就换成搜回来的。
 *
 * 重读（拿回一条、存了一份以后，`reload`）：每一串从头读，读到不少于原来已经读回来的条数，加载过的那几页不会缩回第一页。
 * 晚到的回包认代号（`generation`）：换了词、又重读了，前一次的回包扔掉。
 */

/** 搜索框敲完停多久才带 `q` 去后端搜（同全书搜索 `SEARCH_DEBOUNCE_MS`）。 */
export const HISTORY_SEARCH_DEBOUNCE_MS = 150;

/** 一串接着读的删除条目。 */
export type DeletionFeed = {
  /** 替哪个词读的；不搜的那一串是空串。 */
  readonly query: string;
  /** 读回来的几页接在一起（新的在前）。第一页还没回来、或者第一页就没读成：`null`。 */
  readonly entries: readonly TimelineDeletion[] | null;
  /** 往下接着取的位置；`null` = 没有更早的了（或者第一页还没回来）。 */
  readonly nextBefore: string | null;
  /** 正在读（第一页、加载更早、重读）。 */
  readonly loading: boolean;
  /** 上一次没读成那一下的原因：第一页没读成（`entries` 是 `null`），或者「加载更早的记录」没读成（`entries` 还在）。 */
  readonly failure: WriteFailure | null;
};

type Which = "browse" | "search";
type Feeds = { browse: DeletionFeed; search: DeletionFeed | null };

const fresh = (query: string): DeletionFeed => ({ query, entries: null, nextBefore: null, loading: true, failure: null });

/** 从头读，读到不少于 `atLeast` 条或者读到底（重读时不缩回第一页）。 */
async function readFromTop(query: string, atLeast: number): Promise<Fetched<DeletionPage>> {
  const entries: TimelineDeletion[] = [];
  let before: string | null = null;
  for (;;) {
    const page: Fetched<DeletionPage> = await fetchDeletions({ q: query, before });
    if (!page.ok) return page;
    entries.push(...page.value.entries);
    before = page.value.nextBefore;
    if (before === null || entries.length >= atLeast || page.value.entries.length === 0) return { ok: true, value: { entries, nextBefore: before } };
  }
}

/** 接在后面，同一条不出两次（按墓碑 id）。 */
function appended(held: readonly TimelineDeletion[], more: readonly TimelineDeletion[]): TimelineDeletion[] {
  const seen = new Set(held.map((one) => one.tombstoneId));
  return [...held, ...more.filter((one) => !seen.has(one.tombstoneId))];
}

export type DeletionFeedView = {
  /** 不搜的那一串（竖条读它）。 */
  readonly browse: DeletionFeed;
  /** 列表此刻列的是哪一串：不搜时是 `browse`；搜时是替这个词搜回来的那一串，还没回来是 `null`（列表先在本地筛）。 */
  readonly listed: DeletionFeed | null;
  /** 列表上列出来的删除条目（照框里的词筛过）。 */
  readonly shown: readonly TimelineDeletion[];
  /** 两串里读回来的全部（找选中的那一条用：搜出来的更早那一条不在不搜的那一串里）。 */
  readonly known: readonly TimelineDeletion[];
  /** 「加载更早的记录」：列着的那一串接着往下取一页。 */
  readonly loadMore: () => void;
  /** 两串都从头重读，读到不少于原来的条数。 */
  readonly reload: () => Promise<void>;
};

/** `needle`：框里的词（去掉两头空格）；不列删除条目的那几档传空串，不去后端搜。 */
export function useDeletionFeed(needle: string): DeletionFeedView {
  const [feeds, setFeedsState] = useState<Feeds>(() => ({ browse: fresh(""), search: null }));
  const feedsRef = useRef(feeds);
  const setFeeds = useCallback((change: (held: Feeds) => Feeds) => {
    feedsRef.current = change(feedsRef.current);
    setFeedsState(feedsRef.current);
  }, []);
  const generation = useRef<Record<Which, number>>({ browse: 0, search: 0 });

  const read = useCallback(
    async (which: Which, query: string, how: { kind: "top"; atLeast: number } | { kind: "more"; before: string }) => {
      const token = ++generation.current[which];
      setFeeds((held) => {
        const feed = held[which];
        return { ...held, [which]: feed !== null && feed.query === query ? { ...feed, loading: true } : fresh(query) };
      });
      const answered = how.kind === "more" ? await fetchDeletions({ q: query, before: how.before }) : await readFromTop(query, how.atLeast);
      if (generation.current[which] !== token) return;
      setFeeds((held) => {
        const feed = held[which];
        if (feed === null || feed.query !== query) return held;
        if (!answered.ok) return { ...held, [which]: { ...feed, loading: false, failure: answered.failure } };
        const entries = how.kind === "more" ? appended(feed.entries ?? [], answered.value.entries) : answered.value.entries;
        return { ...held, [which]: { query, entries, nextBefore: answered.value.nextBefore, loading: false, failure: null } };
      });
    },
    [setFeeds],
  );

  useEffect(() => {
    void read("browse", "", { kind: "top", atLeast: 0 });
  }, [read]);

  useEffect(() => {
    if (needle === "") {
      generation.current.search += 1;
      setFeeds((held) => (held.search === null ? held : { ...held, search: null }));
      return;
    }
    if (feedsRef.current.search?.query === needle) return;
    const timer = window.setTimeout(() => void read("search", needle, { kind: "top", atLeast: 0 }), HISTORY_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [needle, read, setFeeds]);

  const listed = needle === "" ? feeds.browse : feeds.search !== null && feeds.search.query === needle ? feeds.search : null;

  const loadMore = useCallback(() => {
    const which: Which = needle === "" ? "browse" : "search";
    const feed = feedsRef.current[which];
    if (feed === null || feed.query !== needle || feed.loading || feed.nextBefore === null) return;
    void read(which, feed.query, { kind: "more", before: feed.nextBefore });
  }, [needle, read]);

  const reload = useCallback(async () => {
    const { browse, search } = feedsRef.current;
    await Promise.all([
      read("browse", "", { kind: "top", atLeast: browse.entries?.length ?? 0 }),
      search === null ? null : read("search", search.query, { kind: "top", atLeast: search.entries?.length ?? 0 }),
    ]);
  }, [read]);

  const browseEntries = feeds.browse.entries ?? [];
  const searchEntries = feeds.search?.entries ?? [];
  const source = listed?.entries ?? browseEntries;
  return {
    browse: feeds.browse,
    listed,
    // 搜回来的也照框里的词再筛一遍：和后端同一种认法，搜回来的本来就都对得上；词还在变、新的没回来那一下，这一道就是全部。
    shown: source.filter((entry) => deletionMatches(entry, needle)),
    known: appended(browseEntries, searchEntries),
    loadMore,
    reload,
  };
}
