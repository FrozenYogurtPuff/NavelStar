import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * 直接读磁盘上那份 `work.sqlite3`。
 *
 * **收尾断言只认这里的东西。** 界面说「已保存」是前端自己说的；API 回 200 是服务
 * 说的；只有库里那一行是作品说的。前两样都可能在后端根本没落库的情况下照样成立
 * （判据 2 量的就是这一刀），所以这一条链的最后一句必须落在这里。
 *
 * 用 `node:sqlite` 而不是再起一个 python：多一个进程就多一层「它读的是不是同一份」
 * 的疑问，而这一层疑问恰好落在最需要确定的那一句上。
 *
 * 只读打开。后端进程这时候还活着、还占着这份库，`journal_mode=WAL`——实测（Node
 * 22.22.3）只读连接能看见写进 `-wal` 还没 checkpoint 的那些提交，所以不需要先停后端
 * 再读。**不许在这里写任何东西**：这一侧要是能改库，「库里是什么」这句话就不算数了。
 */

/** `backend/storage.py` 的 `DB_FILENAME`。 */
const DB_FILENAME = "work.sqlite3";

/** `backend/history.py` 的 `HISTORY_DIRNAME`。 */
const HISTORY_DIRNAME = "history";

/** `backend/history.py` 的 `INDEX_FILENAME`。 */
const HISTORY_INDEX_FILENAME = "index.sqlite3";

export type DiskChapter = { readonly id: string; readonly title: string; readonly text: string };

export type DiskConcept = {
  readonly id: string;
  readonly title: string;
  /** 初始描述（不带时间点那一份）——`card.description` 提议改的就是它。 */
  readonly description: string;
};

export type DiskWork = {
  readonly title: string;
  readonly storyLines: readonly string[];
  readonly chapters: readonly DiskChapter[];
  readonly concepts: readonly DiskConcept[];
};

/**
 * 把**一个作品库文件**读成一个普通对象，读完就关。
 *
 * 参数是库文件本身而不是包目录，因为这一层要读两种东西，而它们是同一种东西：
 * 包里现在那份 `work.sqlite3`，和 `history/<版本 id>.sqlite3` 里那份快照——
 * 快照是 `VACUUM INTO` 出来的**一个完整的 `work.sqlite3`**，不是别的格式。
 * 一份代码读两处，才谈得上「快照里那张卡和包里那张卡是同一个口径读出来的」。
 *
 * 每次断言都重开一次，不留长连接：留着的那个会缓存 WAL 的读快照，于是「等它存下去」
 * 之后再读，读到的还是等之前的那一版——一条永远绿的断言。
 */
function readWorkDb(dbPath: string): DiskWork {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    const work = db.prepare("SELECT title FROM work WHERE id = 1").get() as
      | { title: string }
      | undefined;
    if (work === undefined) {
      throw new Error(`${dbPath} 里没有 work 那一行——这个包不是 backend.seed 造出来的？`);
    }
    const storyLines = db
      .prepare("SELECT title FROM story_line ORDER BY position")
      .all() as { title: string }[];
    const chapters = db
      .prepare("SELECT id, title, text FROM chapter ORDER BY position")
      .all() as { id: string; title: string; text: string }[];
    const concepts = db
      .prepare("SELECT id, title, description FROM concept ORDER BY id")
      .all() as { id: string; title: string; description: string }[];
    return {
      title: work.title,
      storyLines: storyLines.map((row) => row.title),
      chapters: chapters.map((row) => ({ id: row.id, title: row.title, text: row.text })),
      concepts: concepts.map((row) => ({
        id: row.id,
        title: row.title,
        description: row.description,
      })),
    };
  } finally {
    db.close();
  }
}

/** 包里此刻那份作品。 */
export function readWorkFromDisk(packagePath: string): DiskWork {
  return readWorkDb(path.join(packagePath, DB_FILENAME));
}

/**
 * 读的时候后端可能正在写（删卷、挪章那一笔 `BEGIN IMMEDIATE` 到提交之间）：只读连接撞上锁会当场抛 `database is locked`，
 * 而 `expect.poll` 不因为回调抛错重试——试合那一轮 e2e 就这么红过一次（09-30）。所以等锁：写那一笔只有几毫秒，5 秒绰绰有余。
 * 起先只有下面两个等；H2b（09-30）起 `readWorkDb` 和 `readHistoryIndexFromDisk` 也等——`history-changes.spec.ts` 边打字边
 * 轮询正文、改名删完就读索引，撞上的是同一种锁。
 */
const READ_BUSY_TIMEOUT_MS = 5000;

/** 一章在书里的位置：哪一卷（`null` = 未分卷）、卷内第几格（0 起）。 */
export type DiskChapterPlace = {
  readonly id: string;
  readonly title: string;
  readonly volumeId: string | null;
  readonly position: number;
};

/**
 * 全书按顺序数下来的每一章，和它在哪一卷、卷内第几格。顺序就是「第 N 章」那个 N 的来历：卷按卷序、卷内按序号，未分卷总在最后
 * （同 `backend/storage.py` 的 `_load_chapters`、前端 `buildNarrativeOrder`）。删卷、拖章那两条 e2e 拿它问「全书章序变没变、章落进了
 * 哪一卷的第几格」。
 */
export function readChapterPlacesFromDisk(packagePath: string): DiskChapterPlace[] {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    return db
      .prepare(
        "SELECT c.id AS id, c.title AS title, c.volume_id AS volumeId, c.position AS position " +
          "FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id " +
          "ORDER BY (v.position IS NULL), v.position, c.position, c.id",
      )
      .all()
      .map((row) => {
        const one = row as { id: string; title: string; volumeId: string | null; position: number };
        return { id: one.id, title: one.title, volumeId: one.volumeId, position: Number(one.position) };
      });
  } finally {
    db.close();
  }
}

/** 包里此刻的卷，按卷序。 */
export function readVolumesFromDisk(packagePath: string): { readonly id: string; readonly title: string }[] {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    return db
      .prepare("SELECT id, title FROM volume ORDER BY position")
      .all()
      .map((row) => ({ id: String((row as { id: string }).id), title: String((row as { title: string }).title) }));
  } finally {
    db.close();
  }
}

/** 包里此刻的写作守则，按建的先后（同 `backend/storage.py` 的 `created_at, id`）。 */
export function readWritingRulesFromDisk(
  packagePath: string,
): { readonly text: string; readonly enabled: boolean }[] {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    return db
      .prepare("SELECT text, enabled FROM writing_rule ORDER BY created_at, id")
      .all()
      .map((row) => {
        const held = row as { text: string; enabled: number };
        return { text: String(held.text), enabled: held.enabled === 1 };
      });
  } finally {
    db.close();
  }
}

/** 磁盘上那一个计划节点（故事线上的一张卡）的标题和正文。窄栏里改一个字段存没存下去，问的就是这一行。 */
export function readPlanNodeFromDisk(packagePath: string, title: string): { readonly id: string; readonly body: string } {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    const row = db.prepare("SELECT id, body FROM plan_node WHERE title = ?").get(title) as
      | { id: string; body: string }
      | undefined;
    if (row === undefined) throw new Error(`${packagePath} 里没有叫「${title}」的计划节点`);
    return { id: row.id, body: row.body };
  } finally {
    db.close();
  }
}

/** 磁盘上一个计划节点的对应正文（`text_ref` 表），按第几处排。采纳 / 撤回「对应正文」那三类，问的就是这几行。 */
export type DiskTextRef = {
  readonly id: string;
  readonly position: number;
  readonly fromChapterId: string;
  readonly fromBeatId: string | null;
  readonly toChapterId: string;
  readonly toBeatId: string | null;
  readonly timePointId: string | null;
};

export function readTextRefsFromDisk(packagePath: string, nodeId: string): DiskTextRef[] {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    return db
      .prepare(
        "SELECT id, position, from_chapter_id AS fromChapterId, from_beat_id AS fromBeatId, to_chapter_id AS toChapterId, " +
          "to_beat_id AS toBeatId, time_point_id AS timePointId FROM text_ref WHERE node_id = ? ORDER BY position",
      )
      .all(nodeId) as DiskTextRef[];
  } finally {
    db.close();
  }
}

/**
 * 磁盘上一张概念卡连带的那一整套（EXP-BATCH4 单 20 · B7：删卡、⌘Z 之后问「都回来了没有」）：卡那一行、它的描述版本（`card_snapshot`）、字段值
 * （`card_field_value`）、两端有它的关系卡那几行，以及那几张关系卡各自的描述版本、字段值。行原样（`SELECT *`），按主键排好，前后两次读拿 `toEqual` 比。
 * 卡不在时 `concept` 是 `null`、别的几格是空的。
 */
export type DiskConceptSet = {
  readonly concept: Record<string, unknown> | null;
  readonly snapshots: readonly Record<string, unknown>[];
  readonly fieldValues: readonly Record<string, unknown>[];
  readonly relations: readonly Record<string, unknown>[];
  readonly relationSnapshots: readonly Record<string, unknown>[];
  readonly relationFieldValues: readonly Record<string, unknown>[];
};

export function readConceptSetFromDisk(packagePath: string, conceptId: string, relationIds: readonly string[]): DiskConceptSet {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    const rows = (sql: string, ...params: string[]) => db.prepare(sql).all(...params) as Record<string, unknown>[];
    const marks = relationIds.map(() => "?").join(",");
    const inRelations = (sql: string) => (relationIds.length === 0 ? [] : rows(sql.replace("(?)", `(${marks})`), ...relationIds));
    return {
      concept: rows("SELECT * FROM concept WHERE id = ?", conceptId)[0] ?? null,
      snapshots: rows("SELECT * FROM card_snapshot WHERE card_kind = 'concept' AND card_id = ? ORDER BY time_point_id", conceptId),
      fieldValues: rows("SELECT * FROM card_field_value WHERE card_kind = 'concept' AND card_id = ? ORDER BY field_id, time_point_id", conceptId),
      // 按给定的那几张 id 读（删掉之后两端就查不到它了）。
      relations: inRelations("SELECT * FROM relation WHERE id IN (?) ORDER BY id"),
      relationSnapshots: inRelations("SELECT * FROM card_snapshot WHERE card_kind = 'relation' AND card_id IN (?) ORDER BY card_id, time_point_id"),
      relationFieldValues: inRelations(
        "SELECT * FROM card_field_value WHERE card_kind = 'relation' AND card_id IN (?) ORDER BY card_id, field_id, time_point_id",
      ),
    };
  } finally {
    db.close();
  }
}

/**
 * 磁盘上那一章的正文。用例 B 的收尾问的就是这一句：还原之后，队列该 flush 的那一轮
 * 过去了，库里躺着的到底是哪一段。
 */
export function readChapterTextFromDisk(packagePath: string, chapterTitle: string): string {
  const chapter = readWorkFromDisk(packagePath).chapters.find(
    (candidate) => candidate.title === chapterTitle,
  );
  if (chapter === undefined) {
    throw new Error(`${packagePath} 里没有叫「${chapterTitle}」的章`);
  }
  return chapter.text;
}

/** `history/index.sqlite3` 的 `version` 表里的一行。 */
export type DiskVersion = {
  readonly id: string;
  readonly createdAt: string;
  readonly label: string;
  readonly packageTitle: string;
  readonly source: string;
};

/**
 * 历史版本索引里那些行。
 *
 * 索引和快照是**两次独立的写**（`backend/history.py` 的 `create_version`：先
 * `VACUUM INTO` 落文件，再 `INSERT INTO version` 记账）。所以这一层只回答「账上
 * 记了什么」，「货在不在」要另外问 `historySnapshotPath` ——只查账等于相信一条
 * 记账说自己有货，而作者点「还原」的时候要的是那个**文件**。
 *
 * 索引可能压根还不存在（一次点都没打过的包里没有 `history/`）：那时候回空数组，
 * 不抛。「一行都没有」是断言要分辨的一种结果，不是这一层的错误。
 */
export function readHistoryIndexFromDisk(packagePath: string): DiskVersion[] {
  const indexPath = path.join(packagePath, HISTORY_DIRNAME, HISTORY_INDEX_FILENAME);
  if (!fs.existsSync(indexPath)) return [];
  const db = new DatabaseSync(indexPath, { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    return (
      db
        .prepare(
          "SELECT id, created_at, label, package_title, source FROM version ORDER BY created_at",
        )
        .all() as {
        id: string;
        created_at: string;
        label: string;
        package_title: string;
        source: string;
      }[]
    ).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      label: row.label,
      packageTitle: row.package_title,
      source: row.source,
    }));
  } finally {
    db.close();
  }
}

/**
 * 某一个版本的快照文件该在的位置。
 *
 * 只算路径、不碰磁盘——「它在不在」是断言要问的话，这里替它回答就把那一条判据
 * 吞掉了（判据 4 咬的正是这个文件真的出现在磁盘上）。
 */
export function historySnapshotPath(packagePath: string, versionId: string): string {
  return path.join(packagePath, HISTORY_DIRNAME, `${versionId}.sqlite3`);
}

/**
 * 打开一个历史快照，把它当作品读。
 *
 * 这是「存的是应用之前那个点」的唯一证据：快照里那张卡的描述还是改之前那一句，
 * 说明点确实打在写入之前。只断言「索引里多了一行 `before-apply`」是不够的——
 * 把点打在应用之后照样多出那一行，而那种版本作者是回不去的。
 */
export function readSnapshotFromDisk(snapshotPath: string): DiskWork {
  return readWorkDb(snapshotPath);
}

/** `beat` 表里的一行：哪一章的第几拍、范围的起止（字符下标，没有范围是 `null`）。 */
export type DiskBeat = {
  readonly id: string;
  readonly title: string;
  readonly rangeStart: number | null;
  readonly rangeEnd: number | null;
};

/** 磁盘上某一章的节拍，按 `position` 排。拖节拍（`beat-drag-autoscroll.spec.ts`）收尾问的就是这一行。 */
export function readBeatsFromDisk(packagePath: string, chapterTitle: string): DiskBeat[] {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true, timeout: READ_BUSY_TIMEOUT_MS });
  try {
    const rows = db
      .prepare(
        "SELECT beat.id AS id, beat.title AS title, beat.range_start AS rangeStart, beat.range_end AS rangeEnd " +
          "FROM beat JOIN chapter ON chapter.id = beat.chapter_id WHERE chapter.title = ? ORDER BY beat.position",
      )
      .all(chapterTitle) as DiskBeat[];
    return rows.map((row) => ({ id: row.id, title: row.title, rangeStart: row.rangeStart, rangeEnd: row.rangeEnd }));
  } finally {
    db.close();
  }
}
