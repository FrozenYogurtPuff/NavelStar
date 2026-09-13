/**
 * 把一份已经取回来的字节交给浏览器保存。
 *
 * 单独一个文件，因为它是这一格里**唯一**碰得到浏览器下载机制的地方，而那套机制在
 * jsdom 里根本不存在（`URL.createObjectURL` 没有实现）。判断在 `transfer.ts`、
 * 取数在 `writes.ts`、画在 `PackagePanel.tsx`，这里只剩这一个动作。
 *
 * 为什么是 `<a download>` 而不是直接开一个新标签：新标签会把 zip 交给浏览器去
 * *显示*，而 zip 显示不了，结果因浏览器而异；`download` 说的是「存下来」，而且
 * 顺带带上了文件名。锚点不进 DOM——它不需要被看见，也不该在页面上留一个作者能点
 * 第二次的东西。
 */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // 立刻 revoke 有可能赶在下载真正开始之前把这份字节收走（各家浏览器的时机不一样，
  // 这是 `FileSaver` 一类库都在等一拍的原因）。推到下一拍，代价是这份字节多活一拍；
  // 完全不 revoke 的代价是它活到标签页关掉为止，而作者可能连着导出好几次。
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
