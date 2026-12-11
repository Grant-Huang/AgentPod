/**
 * 会话图标组：四个图标共用同一个气泡轮廓（取自 lucide 的 MessageSquare / MessageSquarePlus），
 * 用“竖线分栏”表示 A/B 对比、用“加号”表示新增，彼此呼应：
 *
 *   SessionIcon               普通会话           空气泡
 *   SessionPlusIcon           新增普通会话       气泡 + 居中加号
 *   CompareSessionIcon        A/B 对比会话       气泡被一条竖线分成左右两栏
 *   CompareSessionPlusIcon    新增 A/B 对比会话  分栏气泡 + 右栏里的加号
 *
 * 备选方案对比过：双气泡（加号没有合适位置）、断开的两半气泡（像两张卡片）；
 * 分栏气泡在小尺寸下最简单易懂，最终采用。
 * 均用 currentColor 着色，通过 className 控制大小（建议 w-4~w-5）；线宽默认 1.5。
 */

/** 气泡轮廓：与 lucide MessageSquare 相同（左下角带小尾巴） */
const BUBBLE =
  'M22 17a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 21.286V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2z';
/** 居中加号（与 lucide MessageSquarePlus 相同） */
const PLUS_CENTER = ['M12 8v6', 'M9 11h6'];
/** 分栏竖线：从气泡上沿到下沿，把内部分成 A / B 两栏 */
const DIVIDER = 'M12 3v16';
/** 右栏里的加号：位于 B 栏中央，避免贴到竖线 */
const PLUS_RIGHT = ['M14.5 11h4', 'M16.5 9v4'];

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
  return <IconBase {...props} paths={[BUBBLE, DIVIDER]} />;
}

/** 新增 A/B 对比实验会话 */
export function CompareSessionPlusIcon(props: SessionIconProps) {
  return <IconBase {...props} paths={[BUBBLE, DIVIDER, ...PLUS_RIGHT]} />;
}
