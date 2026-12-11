/**
 * 会话图标组：四个图标同源（轮廓取自 lucide 的 MessageSquare / MessageSquarePlus / MessagesSquare），
 * “一个气泡 → 两个气泡”表示普通会话 → A/B 对比，“加号”表示新增，彼此呼应：
 *
 *   SessionIcon               普通会话           单气泡
 *   SessionPlusIcon           新增普通会话       单气泡 + 居中加号
 *   CompareSessionIcon        A/B 对比会话       错开的双气泡（一问两答）
 *   CompareSessionPlusIcon    新增 A/B 对比会话  双气泡 + 右上角加号
 *
 * 曾试过“气泡中间加竖线分栏”，小尺寸下像一本打开的书，所以改用双气泡。
 * 双气泡里没有可放加号的空位（会压到气泡边线），因此加号放在右上角的空白处。
 *
 * 均用 currentColor 着色，通过 className 控制大小（建议 w-4~w-5）；
 * 线宽默认 1.5，与项目里其它 lucide 图标一致。
 */

/** 气泡轮廓：与 lucide MessageSquare 相同（左下角带小尾巴） */
const BUBBLE =
  'M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z';
/** 居中加号（与 lucide MessageSquarePlus 相同） */
const PLUS_CENTER = ['M12 8v6', 'M9 11h6'];
/** 双气泡：后面的气泡在左上，前面的在右下（取自 lucide MessagesSquare） */
const BUBBLE_BACK =
  'M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z';
const BUBBLE_FRONT =
  'M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1';
/** 右上角加号：落在双气泡留出的空白处，不与任何边线相交 */
const PLUS_CORNER = ['M17.3 5h4.4', 'M19.5 2.8v4.4'];

interface SessionIconProps {
  className?: string;
  strokeWidth?: number;
}

/** 内部：统一的 svg 外壳，参数只有要画的路径 */
function IconBase({
  paths,
  className = 'w-4 h-4',
  strokeWidth = 1.5,
}: SessionIconProps & { paths: string[] }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** 普通会话 */
export function SessionIcon(props: SessionIconProps) {
  return <IconBase {...props} paths={[BUBBLE]} />;
}

/** 新增普通会话 */
export function SessionPlusIcon(props: SessionIconProps) {
  return <IconBase {...props} paths={[BUBBLE, ...PLUS_CENTER]} />;
}

/** A/B 对比实验会话 */
export function CompareSessionIcon(props: SessionIconProps) {
  return <IconBase {...props} paths={[BUBBLE_BACK, BUBBLE_FRONT]} />;
}

/** 新增 A/B 对比实验会话 */
export function CompareSessionPlusIcon(props: SessionIconProps) {
  return <IconBase {...props} paths={[BUBBLE_BACK, BUBBLE_FRONT, ...PLUS_CORNER]} />;
}
