import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { fetchBackupRoot, fetchWorksRoot, saveWorksRoot, type BackupRootLoad, type WorksRootLoad } from "../api/settings";
import { createPackage, openSampleBook, selectPackage } from "../api/writes";
import { SettingsModal } from "../settings/SettingsModal";
import { Glyph } from "../ui";
import { CHARACTER_COUNT_RULE } from "../manuscript";
import {
  BACKUP_UNSET_ACTION,
  BACKUP_UNSET_ACTION_LABEL,
  BACKUP_UNSET_NOTICE,
  BACKUP_UNSET_REASON,
  backupUnset,
  BOOK_UNREADABLE,
  bookAccessibleName,
  coverTone,
  shelfBooks,
  type ShelfBook,
} from "./bookshelf";
import {
  backToDataFailureMessage,
  createFailureMessage,
  HOME_SETTINGS_LABEL,
  HOME_TITLE,
  NEW_WORK_LABEL,
  OPENING,
  openFailureMessage,
  packageNameProblem,
  ROSTER_LABEL,
  rosterEmptySentence,
  SAMPLE_BOOK_LABEL,
  sampleFailureMessage,
  samePackage,
  WORKS_ROOT_BACK_TO_DATA,
  worksRootGone,
} from "./library";
import { DataMigrationPanel } from "./DataMigrationPanel";
import { MIGRATION_TITLE } from "./migration";
import { NewPackageDialog, useRoster } from "./PackageRoster";
import { RestoreDialog } from "./RestoreDialog";
import { bookMenuLabel, RESTORE_ACTION, restoredNotice } from "./restore";

/**
 * 作品选择主页——一个轻度拟物的书架。
 *
 * 作者 2026-09-12（133）：「启动时默认加载上次选择，但也可以选择退出回到主页的作品选择界面。」
 * 作者 2026-09-12（136）：「换成一个轻度拟物的书架，上面的作品就是书，然后书架最后一个空元素是添加
 * 按钮，点击可以新建作品。如图所示可以供你参考，但是只是基本样子差不多，尺寸布局和细节等需要你自己
 * 修改打磨。」
 *
 * 落到这一页的只有两条路（都在 `session.tsx` 的 `LoadedSessionProvider` 里接）：启动时后端一部都没
 * 开着（`GET /work` 回 409 `no_package_selected`），或者作者从作品菜单里「退出作品」。
 *
 * **轻度拟物，不是写实**（调度端的读法）：书立在一层层浅木色的板子上，板子底下一道很淡的投影；书有
 * 一道书脊的暗边和很淡的纸纹——点到为止，没有仿真木纹、没有皮革。整页和别处一样是纸色（`#f7f3ec`）。
 *
 * - 每一本书的封面由程序画：书名竖排印在封面上，底色由 `bookshelf.ts` 的 `coverTone` 从包名稳定地
 *   算出来（同一本书永远同一个颜色）。
 * - 书下面三行：书名（一行，过长省略）、「N 章 · M 字」、「x 天前改过」——后两行来自 136-BE 的
 *   `details`，后端不给就不画。
 * - 书架最后一格是一本空书：虚线描边、中间一个「＋」、下面「新建作品」。点了开起名小窗
 *   （`NewPackageDialog`：外壳和「+ 新增卷」同一份，校验是 `packageNameProblem`），建好直接打开。
 *
 * **打开一本就是 `POST /packages/select`，后端点了头才进**：进去之后读的 `GET /work` 问的是「后端
 * 现在开着哪一部」，不先 `select` 就进，读回来的是后端手上那一部（或者又是一个 409），不是作者点的
 * 那一本。`select` 顺带让后端记下 `lastPackage`（133-BE），下次启动直接打开它。
 *
 * **这一页不碰 `lastPackage`**：退出回到这里是前端的事，后端那个记号不清——所以作者退出之后刷新页面，
 * 打开的还是刚才那一本（作者：「启动时默认加载上次选择」）。
 *
 * **作品文件夹找不到了**（作者朋友 10-11 换版本时撞上的）：这一页另读一次 `GET /settings/works-root`，文件夹不在就
 * 在书架上方明说路径找不到；data 里有书时问要不要改回用 data，给一颗按钮（判断和字都在 `library.ts` 的
 * `worksRootGone`）。按了才改设置——这一页自己从不改。这句话顶替泛泛的那句「一部都没有列出来」：原因已经知道了。
 * 这时「新建作品」那一格点不动、底下说为什么（CONTROL 10-11：新建不许在那条旧路径上把文件夹建出来，后端也拒）；改回之后照常。
 * 默认的 data 不在不算：那是还没建过，不说找不到，新建照常（会把 data 建出来）。
 *
 * **「打开示例书」**（EXP-BATCH46 第 2 条，作者 12-08 批）：「新建作品」左边一格。~~示例书只能用命令行造~~：新试用的人第一眼是空书架。点了后端在作品文件夹里
 * 造一本《巡夜录》（`POST /packages/sample`；已经有了就回那一本，不覆盖、不另造），再照常打开（`selectPackage`）。常驻，不是只在空书架上出的向导
 * （作者定过不做那种，`Onboarding.tsx` 文件头）。作品文件夹找不到时同「新建作品」点不动（后端同样拒）。
 *
 * **「数据迁移」**（作者 10-11）：右上角「设置」旁边一颗，开的是作品菜单里那同一个框（`DataMigrationPanel`）。新版本第一次打开就是
 * 这一页、一本书都没有、没有作品菜单——只放菜单里，换版本时导入全部数据这件事就走不到（CONTROL 补的）。在这一页导入完，书单和作品
 * 文件夹各读一次；在作品里导入完，退回这一页时带着那句结果（`migrationOutcome`），这一页把框接着开着说它。
 *
 * **没设备份文件夹时标题下面一句小字**（SHELFSEARCHBOLD 第 1 条，作者 12-09 批）：「未设置备份文件夹。…」后面一颗「设置」，开的是右上角那同一个设置框，
 * 落在「作品文件夹」那一页、直接滚到「备份文件夹」那一格、光标放进路径框（`landOnBackupRoot`）。这一页另读一次 `GET /settings/backup-root`（同作品文件夹那一读），
 * 关设置框、数据迁移换过数据之后各再读一次——设了，这一句就没了。判断和字在 `bookshelf.ts` 的 `backupUnset`。
 *
 * **「从备份恢复…」**（RESTORE，作者 12-22「全部修改。」清单第 21 条）：两处入口开同一个框（`RestoreDialog`）——书架头上「数据迁移」左边一颗（误删的书
 * 书架上没有卡片了，只有从这里找得回来）；每本书封面右上角「⋯」的菜单里一项（框停在这一本）。没设备份文件夹时两处都灰着，旁边说「未设置备份文件夹」。
 * 恢复成的是一本新书：恢复完关框、书单重读，新书那张卡滚到眼前、描一圈边，上面一句「已恢复为「…」。」；**不自动打开它**。
 */
export function WorkHome({
  onOpened,
  migrationOutcome = null,
}: {
  onOpened: () => void;
  migrationOutcome?: string | null;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  const { roster, details, reload } = useRoster(setNotice);
  const { root, reloadRoot, setRoot } = useWorksRoot();
  const { backupRoot, reloadBackupRoot } = useBackupRoot();
  const [opening, setOpening] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [sampling, setSampling] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [naming, setNaming] = useState(false);
  /** 设置框开着没有；`"backup"` 是从「未设置备份文件夹」那一句后面的「设置」开的（落到「备份文件夹」那一格）。 */
  const [settingsOpen, setSettingsOpen] = useState<false | "plain" | "backup">(false);
  const [migrationOpen, setMigrationOpen] = useState(migrationOutcome !== null);
  /** 「从备份恢复」那个框开着没有；开着时 `shelfName` 是从哪一本的菜单开的（书架头上那一颗开的是 `null`）。 */
  const [restoreFrom, setRestoreFrom] = useState<{ shelfName: string | null; title: string | null } | null>(null);
  /** 刚恢复出来的那一本（盘上名字）：那张卡滚到眼前、描一圈边。 */
  const [restored, setRestored] = useState<string | null>(null);
  /** 从作品里导入完带回来的那句结果：只在第一次开框时说，关了再开就是一个干净的框。 */
  const [arrival, setArrival] = useState(migrationOutcome);
  const busy = opening !== null || creating || clearing || sampling;
  // 读不回来（或者还没读回来）就当不知道原因：不说找不到，照旧那句泛泛的。
  const gone = root !== null && root.ok ? worksRootGone(root.worksRoot) : null;

  const backToData = async () => {
    if (busy) return;
    setClearing(true);
    setNotice(null);
    // 空串 = 把设置里那条作品文件夹删掉、退回默认（同设置里那一格清空再保存）。
    const result = await saveWorksRoot("");
    setClearing(false);
    if (!result.ok) {
      setNotice(backToDataFailureMessage(result.failure));
      return;
    }
    setRoot(result);
    reload();
  };

  const openPackage = async (name: string) => {
    setOpening(name);
    setNotice(null);
    const result = await selectPackage(name);
    if (!result.ok) {
      setOpening(null);
      setNotice(openFailureMessage(result));
      return;
    }
    onOpened();
  };

  const runCreate = async (name: string) => {
    // 同 `PackagePanel`：**原样送出去，不 trim**；毛病由 `packageNameProblem` 当场说。按钮灰着挡的是
    // 鼠标，这一句挡的是任何绕过按钮调到这里的路。
    if (packageNameProblem(name) !== null || busy) return;
    setCreating(true);
    const result = await createPackage(name);
    setCreating(false);
    if (!result.ok) {
      setNaming(false);
      setNotice(createFailureMessage(result));
      return;
    }
    setNaming(false);
    // 建完直接打开，打开的是**后端回来的那个名字**（带后缀），不是作者打的那个。
    await openPackage(result.value.name);
  };

  const runSample = async () => {
    if (busy) return;
    setSampling(true);
    setNotice(null);
    const result = await openSampleBook();
    setSampling(false);
    if (!result.ok) {
      setNotice(sampleFailureMessage(result));
      return;
    }
    // 打开的是后端回来的那个名字（新造的、或者原来就有的那一本）。
    await openPackage(result.value.name);
  };

  const books = roster === null ? null : shelfBooks(roster, details, new Date());
  // 没设备份文件夹：两处「从备份恢复」灰着（还没读回来、读不回来不灰，框里会照实说）。
  const restoreBlocked = backupUnset(backupRoot !== null && backupRoot.ok ? backupRoot.backupRoot : null) ? BACKUP_UNSET_REASON : null;

  return (
    <div className="h-full overflow-y-auto bg-(color:--c-f7f3ec)">
      <div className="mx-auto max-w-[1180px] px-10 pb-20 pt-12">
        <div className="flex items-end justify-between gap-6">
          {/*
            ~~标题下面原来还有一行说明「点一本就打开它。」（`HOME_EXPLANATION`）。~~ 作者 2026-09-12 对着那一行
            说：「删除」——书架本身已经说明了点书就打开。只删那一行，标题照留。
          */}
          <h1 className="font-serif text-[26px] font-semibold tracking-tight text-(color:--c-273331)">
            {HOME_TITLE}
          </h1>
          {/*
            空名单那句让作者去设置里的「作品文件夹」看看——在这一页上得真有一条路过去，否则那是一句指向
            到不了的地方的话。所以这颗常驻（书架右上方），直接落在那一格；关框之后名单再读一次（作者可能
            刚改了文件夹）。

            ~~字是「项目设置」（`SETTINGS_TITLE`）。~~ 作者 2026-09-12：「这个不应该是项目设置，应该是通用的
            吧？修改为设置即可」——主页上这一颗改叫「设置」（`HOME_SETTINGS_LABEL`），空名单那句也跟着指
            去「设置」（`rosterEmptySentence` 传的是主页上这颗的名字）。~~作品菜单里那一项仍叫「项目设置」~~——作者 11-15 起书里的设置是图标栏「设置」那一页，
            书架上这一颗照旧开框（只有通用那几类）。
          */}
          <div className="flex shrink-0 items-center gap-1">
            {restoreBlocked !== null && (
              <span id="restore-blocked-reason" className="mr-1 text-[12px] text-(color:--c-8d8277)">{restoreBlocked}</span>
            )}
            <button
              type="button"
              data-restore-entry=""
              disabled={busy || restoreBlocked !== null}
              aria-describedby={restoreBlocked === null ? undefined : "restore-blocked-reason"}
              onClick={() => setRestoreFrom({ shelfName: null, title: null })}
              className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] text-(color:--c-8d8277) transition hover:bg-(color:--c-efe8de) hover:text-(color:--c-5c554e) disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-(color:--c-8d8277)"
            >
              <Glyph name="history" />
              {RESTORE_ACTION}
            </button>
            <button
              type="button"
              onClick={() => setMigrationOpen(true)}
              className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] text-(color:--c-8d8277) transition hover:bg-(color:--c-efe8de) hover:text-(color:--c-5c554e)"
            >
              <Glyph name="arrow" />
              {MIGRATION_TITLE}
            </button>
            <button
              type="button"
              onClick={() => setSettingsOpen("plain")}
              className="flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] text-(color:--c-8d8277) transition hover:bg-(color:--c-efe8de) hover:text-(color:--c-5c554e)"
            >
              <Glyph name="settings" />
              {HOME_SETTINGS_LABEL}
            </button>
          </div>
        </div>

        {backupUnset(backupRoot !== null && backupRoot.ok ? backupRoot.backupRoot : null) && (
          /*
            和每本书下面那行「上次备份：…」一样的小字、灰色（字色深一档：那几行是按钮里 `aria-hidden` 的说明，这一句读屏读得到、按提示字要到 3:1，
            `default-contrast.spec.ts` 量书架那一遍）。不是 `status`：一打开书架就在，不是刚发生的事。
          */
          <p data-backup-unset="" className="mt-3 text-[12px] leading-5 text-(color:--c-8d8277)">
            {BACKUP_UNSET_NOTICE}
            <button
              type="button"
              aria-label={BACKUP_UNSET_ACTION_LABEL}
              onClick={() => setSettingsOpen("backup")}
              className="ml-1.5 rounded px-0.5 text-(color:--c-5c554e) underline decoration-(color:--c-cdbfae) underline-offset-[3px] transition hover:text-(color:--c-3f3934) hover:decoration-(color:--c-8d8277)"
            >
              {BACKUP_UNSET_ACTION}
            </button>
          </p>
        )}
        {gone !== null && (
          <div
            data-works-root-gone=""
            className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-(color:--c-f0ece6) px-3 py-2"
          >
            <p className="min-w-0 flex-1 break-words text-[13px] leading-6 text-(color:--c-5c554e)">{gone.sentence}</p>
            {gone.offer && (
              <button
                type="button"
                onClick={() => void backToData()}
                disabled={busy}
                className="shrink-0 rounded-lg bg-(color:--c-172c2a) px-3 py-1.5 text-[13px] text-(color:--c-f6e7b0) transition disabled:cursor-not-allowed disabled:bg-(color:--c-c9c2b8) disabled:text-(color:--c-f7f3ec)"
              >
                {WORKS_ROOT_BACK_TO_DATA}
              </button>
            )}
          </div>
        )}
        {/* 等作品文件夹那一读回来（或者读不回来）再说：先闪一下泛泛那句、再换成「找不到了」，作者读到的头一句是错的。 */}
        {root !== null && gone === null && roster !== null && roster.length === 0 && (
          <p className="mt-5 text-[13px] leading-6 text-(color:--c-8d8277)">{rosterEmptySentence(HOME_SETTINGS_LABEL)}</p>
        )}
        {notice !== null && (
          <p
            role="status"
            className="mt-5 rounded-lg bg-(color:--c-f0ece6) px-3 py-2 text-[13px] leading-6 text-(color:--c-5c554e)"
          >
            {notice}
          </p>
        )}

        {books !== null && (
          <Bookshelf
            books={books}
            opening={opening}
            disabled={busy}
            createBlocked={gone === null ? null : gone.createBlocked}
            onOpen={(name) => void openPackage(name)}
            onNew={() => setNaming(true)}
            onSample={() => void runSample()}
            restoreBlocked={restoreBlocked}
            onRestore={(book) => setRestoreFrom({ shelfName: book.name, title: book.title })}
            highlighted={restored}
          />
        )}
      </div>

      {naming && (
        <NewPackageDialog
          creating={creating}
          onCancel={() => setNaming(false)}
          onCreate={(name) => void runCreate(name)}
        />
      )}
      {restoreFrom !== null && (
        <RestoreDialog
          shelfName={restoreFrom.shelfName}
          shelfTitle={restoreFrom.title}
          onClose={() => setRestoreFrom(null)}
          onRestored={(name) => {
            // 恢复成的是一本新书：关框、书单重读，那张卡亮出来；不打开它（作者：「恢复完回到书架，新书那张卡在眼前」）。
            setRestoreFrom(null);
            setRestored(name);
            setNotice(restoredNotice(name));
            reload();
          }}
        />
      )}
      {migrationOpen && (
        <DataMigrationPanel
          initialOutcome={arrival}
          onClose={() => {
            setMigrationOpen(false);
            setArrival(null);
          }}
          onDataReplaced={() => {
            // 书单、作品文件夹（data 里有几本）、备份文件夹（本机那几格导入时留这边的，照样再问一次）都换过了：各读一次。框留着，说那一句结果。
            reload();
            reloadRoot();
            reloadBackupRoot();
          }}
        />
      )}
      {settingsOpen !== false && (
        <SettingsModal
          initialCategory="works"
          landOnBackupRoot={settingsOpen === "backup"}
          onClose={() => {
            setSettingsOpen(false);
            reload();
            reloadRoot();
            // 刚在那儿设了备份文件夹：那一句跟着没。
            reloadBackupRoot();
          }}
        />
      )}
    </div>
  );
}

/**
 * 作品文件夹现在是什么样（`GET /settings/works-root`）。`root` 为 `null` 是还没读回来。`reloadRoot` 给关设置框之后用
 * （作者可能刚在那儿改了文件夹）；「改回用 data」存完直接拿 PUT 回来的那一份（`setRoot`），不再读一次。
 */
function useWorksRoot() {
  const [root, setRoot] = useState<WorksRootLoad | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    void fetchWorksRoot().then((result) => {
      if (alive) setRoot(result);
    });
    return () => {
      alive = false;
    };
  }, [round]);
  return { root, reloadRoot: () => setRound((count) => count + 1), setRoot };
}

/**
 * 备份文件夹现在是什么样（`GET /settings/backup-root`，同 `useWorksRoot`）。`backupRoot` 为 `null` 是还没读回来；读不回来是 `ok: false`，
 * 两种都不说「未设置」（`backupUnset`）。
 */
function useBackupRoot() {
  const [backupRoot, setBackupRoot] = useState<BackupRootLoad | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let alive = true;
    void fetchBackupRoot().then((result) => {
      if (alive) setBackupRoot(result);
    });
    return () => {
      alive = false;
    };
  }, [round]);
  return { backupRoot, reloadBackupRoot: () => setRound((count) => count + 1) };
}

// ---------------------------------------------------------------------------
// 书架
// ---------------------------------------------------------------------------

/** 一本书的宽、封面的高（约 2:3，照参考图那种竖着的书）。 */
const BOOK_WIDTH = 132;
const COVER_HEIGHT = 190;
/** 同一层上两本书之间的空。 */
const BOOK_GAP = 40;
/** 书架左右各留的边：板子比书宽出去这么多。 */
const SHELF_INSET = 28;
/** 板子的厚度。书就立在它上面。 */
const PLANK_HEIGHT = 12;
/** 量不到宽度时（jsdom、第一帧）一层摆几本。 */
const FALLBACK_COLUMNS = 5;

/**
 * 一层摆几本：随书架的宽度走（调度端：「一行几本随窗口宽度自适应」）。
 *
 * **为什么量宽度、不交给 CSS 网格自己折行**：拟物的那条板子得横贯一整层——网格自己折行的话，没法知道
 * 哪几本在同一层，板子只能一本书底下画一截，最后一层书少的时候就是几截断开的木头。所以这里量出一层
 * 放得下几本，把书一层一层分好，每一层底下画一整条板子。
 */
function useShelfColumns(ref: RefObject<HTMLElement | null>): number {
  const [columns, setColumns] = useState(FALLBACK_COLUMNS);
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const measure = () => {
      const width = element.clientWidth - SHELF_INSET * 2;
      if (width <= 0) return;
      setColumns(Math.max(1, Math.floor((width + BOOK_GAP) / (BOOK_WIDTH + BOOK_GAP))));
    };
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [ref]);
  return columns;
}

type ShelfCell = { kind: "book"; book: ShelfBook } | { kind: "sample" } | { kind: "new" };

/**
 * 书架本身。**一张名单**（`role="list"`，名字就是对话框里那张名单的名字 `ROSTER_LABEL`），分层只是长相：
 * 读屏听见的是一串书，倒数第二项是「打开示例书」，最后一项是「新建作品」；键盘 Tab 一本一本走过去，回车打开。
 */
function Bookshelf({
  books,
  opening,
  disabled,
  createBlocked,
  onOpen,
  onNew,
  onSample,
  restoreBlocked,
  onRestore,
  highlighted,
}: {
  books: readonly ShelfBook[];
  opening: string | null;
  disabled: boolean;
  /** 「新建作品」（和「打开示例书」）为什么点不动（作品文件夹找不到了）；`null` 是能点。 */
  createBlocked: string | null;
  onOpen: (name: string) => void;
  onNew: () => void;
  onSample: () => void;
  /** 菜单里「从备份恢复…」为什么点不动（没设备份文件夹）；`null` 是能点。 */
  restoreBlocked: string | null;
  onRestore: (book: ShelfBook) => void;
  /** 刚恢复出来的那一本（盘上名字）。 */
  highlighted: string | null;
}) {
  const shelfRef = useRef<HTMLDivElement>(null);
  const columns = useShelfColumns(shelfRef);
  /** 哪一本的「⋯」菜单开着（盘上名字）。 */
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // 两格共用「为什么点不动」那一句：只在「新建作品」底下印一遍，「打开示例书」拿它当描述（并排两句一样的话没必要）。
  const blockedId = useId();
  // 新建那一格**永远在最后**（作者：「书架最后一个空元素是添加按钮」）；「打开示例书」紧挨在它前面（EXP-BATCH46 第 2 条：「新建作品」旁边）。
  const cells: ShelfCell[] = [
    ...books.map((book): ShelfCell => ({ kind: "book", book })),
    { kind: "sample" },
    { kind: "new" },
  ];
  const rows: ShelfCell[][] = [];
  for (let start = 0; start < cells.length; start += columns) {
    rows.push(cells.slice(start, start + columns));
  }

  return (
    <div ref={shelfRef} role="list" aria-label={ROSTER_LABEL} className="mt-10">
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} role="presentation" className="relative mb-4">
          {/*
            板子：一整条横贯这一层，比书两边各宽出 `SHELF_INSET`。顶面浅木色、前沿深一线、底下一道很淡的
            投影——三笔，没有木纹。书的封面正好立在它的上沿。
          */}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 rounded-[3px] bg-[linear-gradient(180deg,#eadcc2_0%,#dcc7a3_100%)] shadow-[inset_0_-3px_0_var(--c-c9ae84),0_10px_16px_-10px_var(--c-r84-62-34-0_45)]"
            style={{ top: COVER_HEIGHT + 24, height: PLANK_HEIGHT }}
          />
          <div
            className="relative flex items-start pt-6"
            style={{ gap: BOOK_GAP, paddingLeft: SHELF_INSET, paddingRight: SHELF_INSET }}
          >
            {row.map((cell) =>
              cell.kind === "book" ? (
                <BookOnShelf
                  key={cell.book.name}
                  book={cell.book}
                  opening={opening === cell.book.name}
                  disabled={disabled}
                  onOpen={() => onOpen(cell.book.name)}
                  menuOpen={menuFor === cell.book.name}
                  onMenu={(open) => setMenuFor(open ? cell.book.name : null)}
                  restoreBlocked={restoreBlocked}
                  onRestore={() => {
                    setMenuFor(null);
                    onRestore(cell.book);
                  }}
                  highlighted={highlighted !== null && samePackage(highlighted, cell.book.name)}
                />
              ) : cell.kind === "sample" ? (
                <SampleBookOnShelf key="示例书" disabled={disabled} blocked={createBlocked} blockedId={blockedId} onSample={onSample} />
              ) : (
                <NewBookOnShelf key="新建" disabled={disabled} blocked={createBlocked} reasonId={blockedId} onNew={onNew} />
              ),
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/** 书下面那三行共用的排法：板子之下，和板子隔开一点。 */
const LABEL_TOP = PLANK_HEIGHT + 12;

function BookOnShelf({
  book,
  opening,
  disabled,
  onOpen,
  menuOpen,
  onMenu,
  restoreBlocked,
  onRestore,
  highlighted,
}: {
  book: ShelfBook;
  opening: boolean;
  disabled: boolean;
  onOpen: () => void;
  menuOpen: boolean;
  onMenu: (open: boolean) => void;
  restoreBlocked: string | null;
  onRestore: () => void;
  highlighted: boolean;
}) {
  const itemRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const reasonId = useId();
  // 刚恢复出来的那一本：滚到眼前（书架长的时候它可能在最底下一层）。
  useEffect(() => {
    if (highlighted) itemRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [highlighted]);
  // 菜单开着：点菜单外面、按 Esc 收起。挂 `click` 不挂 `pointerdown`：按下就收的话，点的那一下落到下面的书上（打开了它）。
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (event: MouseEvent) => {
      if (itemRef.current !== null && event.target instanceof Node && itemRef.current.contains(event.target)) return;
      onMenu(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onMenu(false);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, onMenu]);
  return (
    <div
      ref={itemRef}
      role="listitem"
      data-book-card={book.name}
      data-just-restored={highlighted ? "" : undefined}
      className={`group/book relative shrink-0 rounded-md ${highlighted ? "outline outline-2 outline-offset-4 outline-(color:--c-b99a6f)" : ""}`}
      style={{ width: BOOK_WIDTH }}
    >
      {/*
        书的菜单（RESTORE）：封面右上角一颗「⋯」，指到这本书、或者键盘走到它时出现（菜单开着时一直在）。和打开书那颗按钮是兄弟、不套在里面
        （按钮里不能再放按钮）。现在只有一项「从备份恢复…」：框停在这一本。
      */}
      <button
        type="button"
        aria-label={bookMenuLabel(book.title)}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        data-book-menu=""
        disabled={disabled}
        onClick={() => onMenu(!menuOpen)}
        className={`absolute right-1.5 top-1.5 z-10 grid h-7 w-7 place-items-center rounded-md bg-(color:--c-fffdf9)/90 text-[15px] leading-none text-(color:--c-5c554e) shadow-sm transition hover:bg-(color:--c-fffdf9) focus-visible:opacity-100 ${menuOpen ? "opacity-100" : "opacity-0 group-hover/book:opacity-100 group-focus-within/book:opacity-100"}`}
      >
        ⋯
      </button>
      {menuOpen && (
        <div
          id={menuId}
          role="menu"
          aria-label={bookMenuLabel(book.title)}
          className="absolute right-1.5 top-10 z-20 w-max min-w-[150px] rounded-lg border border-(color:--c-e1d8ce) bg-(color:--c-fffdf9) py-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            disabled={restoreBlocked !== null}
            aria-describedby={restoreBlocked === null ? undefined : reasonId}
            onClick={onRestore}
            className="block w-full px-3 py-1.5 text-left text-[13px] text-(color:--c-3f3934) transition hover:bg-(color:--c-f7f3ec) disabled:cursor-not-allowed disabled:text-(color:--c-b5aca2) disabled:hover:bg-transparent"
          >
            {RESTORE_ACTION}
          </button>
          {restoreBlocked !== null && (
            <p id={reasonId} className="px-3 pb-1 text-[12px] leading-5 text-(color:--c-8d8277)">{restoreBlocked}</p>
          )}
        </div>
      )}
      <button
        type="button"
        aria-label={bookAccessibleName(book)}
        disabled={disabled}
        onClick={onOpen}
        className="group block w-full rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-b99a6f) focus-visible:ring-offset-4 focus-visible:ring-offset-(color:--c-f7f3ec) disabled:cursor-wait"
      >
        <BookCover packageName={book.name} title={book.title} />
        <div aria-hidden="true" style={{ marginTop: LABEL_TOP }}>
          <div className="truncate text-[14px] font-medium text-(color:--c-3f3934)">{book.title}</div>
          {book.facts !== null && (
            // 「N 章 · M 字」悬停说字数怎么数（作者 10-21 转来的使用意见第 10 条，同全书别处的「N 字」）；读不出来的那一句不挂。
            <div title={book.facts === BOOK_UNREADABLE ? undefined : CHARACTER_COUNT_RULE} className="mt-1 truncate text-[12px] text-(color:--c-8d8277)">
              {book.facts}
            </div>
          )}
          {opening ? (
            <div className="mt-0.5 text-[12px] text-(color:--c-9a5a00)">{OPENING}</div>
          ) : (
            book.updated !== null && (
              <div className="mt-0.5 truncate text-[12px] text-(color:--c-a1968b)">{book.updated}</div>
            )
          )}
          {/*
            上次备份（EXP-BATCH46 第 1 条，`bookshelf.ts` 的 `backupLine`）：没设备份文件夹不画；找不到也只是这一行小字，不弹框、不拦打开。
          */}
          {book.backup !== null && (
            <div data-book-backup="" className="mt-0.5 truncate text-[12px] text-(color:--c-a1968b)">
              {book.backup}
            </div>
          )}
          {/*
            最近一次没备成（BACKUP2 第 5 条，`bookshelf.ts` 的 `backupFailureLine`）：另起一行、警示色，超宽截断、悬停看全（`title`）。
            只是这一行字，不弹框、不拦打开；下一次备成就没了。
          */}
          {book.backupFailure !== null && (
            <div data-book-backup-failure="" title={book.backupFailure} className="mt-0.5 truncate text-[12px] text-(color:--c-9a5a00)">
              {book.backupFailure}
            </div>
          )}
        </div>
      </button>
    </div>
  );
}

/**
 * 程序画的封面。**书名竖排**印在右上（照参考图那种味道），底色由包名稳定地算出来。
 *
 * 轻度拟物的三笔：左边一道书脊的暗边（往右淡出，再带一线高光）、极淡的一层横向纸纹、封面里一道细框。
 * 立在板子上时底下有一点投影；指到它时往上提 2px——书被手指勾了一下，不是弹出来。
 */
function BookCover({ packageName, title }: { packageName: string; title: string }) {
  const tone = coverTone(packageName);
  return (
    <div
      data-cover-tone={tone.base}
      className="relative overflow-hidden rounded-[2px_5px_5px_2px] shadow-[0_1px_0_var(--c-r255-255-255-0_35)_inset,0_10px_14px_-8px_var(--c-r47-38-28-0_55)] transition duration-200 group-hover:-translate-y-0.5 group-focus-visible:-translate-y-0.5"
      style={{ height: COVER_HEIGHT, background: tone.base }}
    >
      {/*
        纸纹：两层错开的细纹叠在一起、压得很淡。只一层等距横纹的话（第一版，0.07），放大了看是一道一道的
        罗纹布，不像纸——浏览器里量过才改的。
      */}
      <div
        aria-hidden="true"
        className="absolute inset-0 opacity-[0.035]"
        style={{
          backgroundImage:
            "repeating-linear-gradient(0deg, rgba(255,255,255,0.9) 0px, rgba(255,255,255,0.9) 1px, transparent 1px, transparent 5px), repeating-linear-gradient(90deg, rgba(0,0,0,0.6) 0px, rgba(0,0,0,0.6) 1px, transparent 1px, transparent 7px)",
        }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[11px]"
        style={{
          background:
            "linear-gradient(90deg, rgba(0,0,0,0.30) 0%, rgba(0,0,0,0.10) 70%, rgba(255,255,255,0.14) 100%)",
        }}
      />
      <div
        aria-hidden="true"
        className="absolute bottom-[10px] left-[19px] right-[9px] top-[10px] rounded-[2px] border"
        style={{ borderColor: `${tone.ink}33` }}
      />
      <div
        aria-hidden="true"
        className="absolute bottom-[22px] right-[20px] top-[22px] overflow-hidden font-serif text-[18px] font-semibold leading-[1.15] tracking-[0.16em]"
        style={{ writingMode: "vertical-rl", color: tone.ink }}
      >
        {title}
      </div>
    </div>
  );
}

/**
 * 书架最后一格：一本空书。虚线描边、中间一个「＋」、下面「新建作品」。
 *
 * `blocked` 不是 `null`（作品文件夹找不到了）：点不动、淡下去、不跟着指针变色，名字底下一行说为什么（也是按钮的描述）。
 * 正在打开 / 正在新建时的 `disabled` 只是一瞬，照旧不淡。
 */
function NewBookOnShelf({
  disabled,
  blocked,
  reasonId,
  onNew,
}: {
  disabled: boolean;
  blocked: string | null;
  /** 底下那一句「为什么点不动」的 id（`Bookshelf` 给，「打开示例书」那一格也指着它）。 */
  reasonId: string;
  onNew: () => void;
}) {
  return (
    <div role="listitem" className="shrink-0" style={{ width: BOOK_WIDTH }}>
      <button
        type="button"
        aria-label={NEW_WORK_LABEL}
        aria-describedby={blocked === null ? undefined : reasonId}
        disabled={disabled || blocked !== null}
        onClick={onNew}
        className="group block w-full rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-b99a6f) focus-visible:ring-offset-4 focus-visible:ring-offset-(color:--c-f7f3ec) disabled:cursor-not-allowed"
      >
        {/* ~~`font-light`~~ → `font-normal`（143-FE）：字体还从 Google 拿的时候样式表只声明了 400–700，
            `font-light`（300）找不到就退回 400，作者一直看到的就是 400 的「＋」。字体改成自托管的可变字体之后
            300 真的画得出来，这个「＋」会变细——所以照作者一直看到的那一档写，代码也照实说。 */}
        <div
          aria-hidden="true"
          className={`grid place-items-center rounded-[2px_5px_5px_2px] border-2 border-dashed border-(color:--c-cdbfae) bg-(color:--c-fbf8f3)/70 text-[34px] font-normal text-(color:--c-8d8277) transition ${blocked === null ? "group-hover:border-(color:--c-b99a6f) group-hover:text-(color:--c-8b6a3e)" : "opacity-50"}`}
          style={{ height: COVER_HEIGHT }}
        >
          ＋
        </div>
        <div
          aria-hidden="true"
          className={`truncate text-[14px] text-(color:--c-8d8277) ${blocked === null ? "group-hover:text-(color:--c-5c554e)" : "opacity-50"}`}
          style={{ marginTop: LABEL_TOP }}
        >
          {NEW_WORK_LABEL}
        </div>
      </button>
      {blocked !== null && (
        <p id={reasonId} className="mt-1 text-[12px] leading-5 text-(color:--c-a1968b)">
          {blocked}
        </p>
      )}
    </div>
  );
}

/**
 * 「新建作品」左边那一格：「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）。长相同那本空书（虚线描边、淡底），中间是一本书的记号（`ui.tsx` 的
 * `book`）。点了造一本《巡夜录》并打开，已经有了就打开那一本（`WorkHome` 的 `runSample`）。
 *
 * `blocked` 不是 `null`（作品文件夹找不到了）：同「新建作品」点不动、淡下去；为什么写在「新建作品」底下那一句，这里拿它当描述（`blockedId`）。
 */
function SampleBookOnShelf({
  disabled,
  blocked,
  blockedId,
  onSample,
}: {
  disabled: boolean;
  blocked: string | null;
  blockedId: string;
  onSample: () => void;
}) {
  return (
    <div role="listitem" className="shrink-0" style={{ width: BOOK_WIDTH }}>
      <button
        type="button"
        aria-label={SAMPLE_BOOK_LABEL}
        aria-describedby={blocked === null ? undefined : blockedId}
        data-sample-book=""
        disabled={disabled || blocked !== null}
        onClick={onSample}
        className="group block w-full rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-(color:--c-b99a6f) focus-visible:ring-offset-4 focus-visible:ring-offset-(color:--c-f7f3ec) disabled:cursor-not-allowed"
      >
        <div
          aria-hidden="true"
          className={`grid place-items-center rounded-[2px_5px_5px_2px] border-2 border-dashed border-(color:--c-cdbfae) bg-(color:--c-fbf8f3)/70 text-[30px] text-(color:--c-8d8277) transition ${blocked === null ? "group-hover:border-(color:--c-b99a6f) group-hover:text-(color:--c-8b6a3e)" : "opacity-50"}`}
          style={{ height: COVER_HEIGHT }}
        >
          <Glyph name="book" />
        </div>
        <div
          aria-hidden="true"
          className={`truncate text-[14px] text-(color:--c-8d8277) ${blocked === null ? "group-hover:text-(color:--c-5c554e)" : "opacity-50"}`}
          style={{ marginTop: LABEL_TOP }}
        >
          {SAMPLE_BOOK_LABEL}
        </div>
      </button>
    </div>
  );
}
