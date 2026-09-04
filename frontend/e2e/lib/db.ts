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

export type DiskChapter = { readonly title: string; readonly text: string };

export type DiskWork = {
  readonly title: string;
  readonly storyLines: readonly string[];
  readonly chapters: readonly DiskChapter[];
};

/**
 * 把一份包读成一个普通对象，读完就关。
 *
 * 每次断言都重开一次，不留长连接：留着的那个会缓存 WAL 的读快照，于是「等它存下去」
 * 之后再读，读到的还是等之前的那一版——一条永远绿的断言。
 */
export function readWorkFromDisk(packagePath: string): DiskWork {
  const db = new DatabaseSync(path.join(packagePath, DB_FILENAME), { readOnly: true });
  try {
    const work = db.prepare("SELECT title FROM work WHERE id = 1").get() as
      | { title: string }
      | undefined;
    if (work === undefined) {
      throw new Error(`${packagePath} 里没有 work 那一行——这个包不是 backend.seed 造出来的？`);
    }
    const storyLines = db
      .prepare("SELECT title FROM story_line ORDER BY position")
      .all() as { title: string }[];
    const chapters = db
      .prepare("SELECT title, text FROM chapter ORDER BY position")
      .all() as { title: string; text: string }[];
    return {
      title: work.title,
      storyLines: storyLines.map((row) => row.title),
      chapters: chapters.map((row) => ({ title: row.title, text: row.text })),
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
