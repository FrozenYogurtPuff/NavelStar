import type { Rgb } from "./oklch";

/**
 * 背景图（单子第 3 节 5）：存在哪、怎么画。
 *
 * ## 存在 IndexedDB（单子：「图可能大，localStorage 放不下就放 IndexedDB 或应用数据目录，fe 定、写理由」）
 * - localStorage 只收字符串、一个源一共约 5 MB：一张手机拍的照片 3–6 MB，转成 base64 还要再大三分之一，放不下；而且外观设置那一串每拖一次栏宽就整串重写一遍。
 * - IndexedDB 直接存 `Blob`、上限按磁盘算，跟外观设置一样「跟着这台电脑这个浏览器、不跟着书走」（单子第 4 节）。
 * - 不放应用数据目录：那要后端开一条新接口、过一遍合同，图只有浏览器自己要看；换浏览器档案就没有了，这一条和字号、栏宽一样（`appearance.ts` 头上写的代价）。
 *
 * ## 怎么画
 * 图事先按透明度淡好（画布上 `globalAlpha` 画一遍、带透明通道存成一张新图），铺在每一层浅色底上（`engine.ts` 的 `imageRules`）。顺手量出图最亮、最暗那一块
 * （缩到 32 宽、每格是一小片的平均）：对比度兜底按「底色叠上最亮 / 最暗那一块」算（单子第 5 节「按图最不利的那一块算」）。
 */
const DB = "navelstar-theme";
const STORE = "images";
const KEY = "background";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("no indexedDB"));
      return;
    }
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("open failed"));
  });
}

async function run<T>(mode: IDBTransactionMode, body: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = body(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error ?? new Error("transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("transaction aborted"));
    });
  } finally {
    db.close();
  }
}

export async function saveBackgroundImage(blob: Blob): Promise<void> {
  await run("readwrite", (store) => store.put(blob, KEY));
}

export async function loadBackgroundImage(): Promise<Blob | null> {
  try {
    const got = await run<unknown>("readonly", (store) => store.get(KEY));
    return got instanceof Blob ? got : null;
  } catch {
    return null;
  }
}

export async function removeBackgroundImage(): Promise<void> {
  try {
    await run("readwrite", (store) => store.delete(KEY));
  } catch {
    /* 删不掉就算了：外观设置里已经记成没有图，下次不会去读它。 */
  }
}

/** 淡好的那一张图最长边多少：铺满窗口用，再大只是多花时间编码。 */
const MAX_SIDE = 2400;

export type PreparedImage = { url: string; darkest: Rgb; lightest: Rgb };

/** 读图、按透明度淡好、量最亮最暗那一块。读不了（坏图）给 `null`。 */
export async function prepareBackgroundImage(blob: Blob, opacity: number): Promise<PreparedImage | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return null;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (ctx === null) return null;
  ctx.globalAlpha = opacity;
  ctx.drawImage(bitmap, 0, 0, width, height);
  // 最亮最暗那一块：缩到 32 宽量（每格是原图一小片的平均，单个噪点不算）。
  const sw = 32;
  const sh = Math.max(1, Math.round((32 * height) / width));
  const small = document.createElement("canvas");
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext("2d");
  let darkest: Rgb = [0, 0, 0];
  let lightest: Rgb = [255, 255, 255];
  if (sctx !== null) {
    sctx.drawImage(bitmap, 0, 0, sw, sh);
    const data = sctx.getImageData(0, 0, sw, sh).data;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < data.length; i += 4) {
      const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (y < lo) {
        lo = y;
        darkest = [data[i], data[i + 1], data[i + 2]];
      }
      if (y > hi) {
        hi = y;
        lightest = [data[i], data[i + 1], data[i + 2]];
      }
    }
  }
  bitmap.close();
  const faded = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
  if (faded === null) return null;
  return { url: URL.createObjectURL(faded), darkest, lightest };
}
