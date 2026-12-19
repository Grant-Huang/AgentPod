import {
  arrange,
  type Columns,
  type LayoutSpec,
  type Tile,
} from "./componentLayout.ts";

export type LayoutCommand = {
  action: "放大" | "缩小" | "固定" | "解除固定";
  title: string;
};

export function desktopIntent(
  text: string,
): "chat" | "design" | "clarify" | LayoutCommand {
  if (/^(为什么|为何|怎么会|请解释|分析一下)/.test(text)) return "chat";
  if (
    /(修改|更改|切换|更换|调整|改为|改成|新增|删除)/.test(text) &&
    /(来源|数据源|指标|口径|字段|权限|单位|查询|筛选)/.test(text)
  )
    return "design";
  const match = /^(放大|缩小|固定|解除固定)\s*([^，。；！？,;?!]{1,80})$/.exec(
    text,
  );
  if (match && match[2].trim())
    return {
      action: match[1] as LayoutCommand["action"],
      title: match[2].trim(),
    };
  return /^(请)?(放大|缩小|固定|解除固定|调整|移动|改一下|重排)/.test(text)
    ? "clarify"
    : "chat";
}

export function layoutCommand(
  command: LayoutCommand,
  id: string,
  input: LayoutSpec[],
  cols: Columns,
  tiles: Tile[],
) {
  const tile = tiles.find((t) => t.id === id);
  if (!tile || !["放大", "缩小", "固定", "解除固定"].includes(command.action))
    throw Error("请明确布局操作与目标");
  if (command.action === "固定" || command.action === "解除固定")
    return tiles.map((t) =>
      t === tile ? { ...t, fixed: command.action === "固定" } : t,
    );
  if (tile.fixed) throw Error("请先解除固定");
  const specs = tiles.map((t) => {
    const s = input.find((i) => i.id === t.id)!;
    return {
      ...s,
      width:
        t !== tile
          ? t.w
          : command.action === "放大"
            ? cols
            : Math.min(cols, s.min),
      height: t.h,
    };
  });
  return arrange(
    specs,
    cols,
    tiles.filter((t) => t.fixed),
    false,
    true,
  );
}
