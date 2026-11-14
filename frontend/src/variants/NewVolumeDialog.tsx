import { NameDialog } from "../NameDialog";

/**
 * 「+ 新增卷」点开的那个小窗：输入卷名，确认 / 取消（作者 2026-09-12：「点击后弹出窗口新建卷名」）。
 *
 * ~~**不是第三种长相。** 仓库里的弹窗是两族，这里两族各照一半……~~ 那一整段（外壳和键盘照
 * `SettingsModal`、卡片和按钮照那几个确认框、为什么不整个照确认框）2026-09-12 随外壳一起搬进了
 * `NameDialog.tsx`：书架最后一格「新建作品」（136）要同一个窗的样子和键盘，调度端：「照 129 那个
 * 『+ 新增卷』弹窗的样子和键盘行为」。两处各写一份，改一处另一处就走样，所以外壳只有那一份，这里只给
 * 卷名自己的那几样。
 *
 * 卷名**只去首尾空白**，不剥「第X卷」：卷名今天没有规范化规则，作者没裁。去完为空确认按不下去，
 * 回车也不算数；会话那一头（`session.createVolume`）还有一道。
 *
 * 从 `VariantAWrite.tsx` 搬到这里（作者 11-14 批的左侧导航）：大纲页的列表栏上也有一颗「＋ 新增卷」（原型上有），两页开的是同一个窗——上面
 * 那段「外壳只有那一份」照旧，所以挪成一个文件两边 import，不各写一份。
 */
export function NewVolumeDialog({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: (title: string) => void;
}) {
  return (
    <NameDialog
      title="新增卷"
      fieldLabel="卷名"
      placeholder="卷名"
      problem={(value) => (value.trim() === "" ? "卷名不能是空的。" : null)}
      onCancel={onCancel}
      onConfirm={(value) => onConfirm(value.trim())}
    />
  );
}
