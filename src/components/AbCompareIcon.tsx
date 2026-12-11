/**
 * A/B 评测对比图标：两块面板分别标 A、B，右下角带一个“已核对”小徽标。
 * 原来用的是通用的双栏图标（lucide Columns2），容易被理解成“把页面分成两栏显示”；
 * 这里加上 A/B 字母和评测徽标，表达“两套模型/配置并排评测”的含义。
 * 用 currentColor 着色，沿用调用处的文字颜色；通过 className 控制大小（建议 w-4~w-5）。
 */
export function AbCompareIcon({
  className = 'w-4 h-4',
  badge = true,
}: {
  className?: string;
  /**
   * 右下角徽标：
   *  - true / 'check'：评测（已核对）对勾，用于已有的对比会话
   *  - 'plus'：加号，用于“新建对比会话”按钮
   *  - false：不显示（空间很小时）
   */
  badge?: boolean | 'check' | 'plus';
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {/* 左右两块面板：组合 A / 组合 B */}
      <rect x="1.5" y="2.5" width="9.5" height="15" rx="2" />
      <rect x="13" y="2.5" width="9.5" height="15" rx="2" />
      {/* 面板标识字母（用填充而不是描边，避免在小尺寸下糊成一团） */}
      <g fill="currentColor" stroke="none" fontFamily="system-ui, sans-serif" fontWeight={700} fontSize="8.5" textAnchor="middle">
        <text x="6.25" y="10.4" dominantBaseline="central">A</text>
        <text x="17.75" y="10.4" dominantBaseline="central">B</text>
      </g>
      {/* 右下角徽标：白底圆 + 对勾（已核对打分）或加号（新建） */}
      {badge && (
        <>
          <circle cx="18.5" cy="18.5" r="4.6" fill="white" />
          {badge === 'plus' ? (
            <path d="M18.5 16.2v4.6M16.2 18.5h4.6" />
          ) : (
            <path d="M16.2 18.6l1.7 1.7 3-3.3" />
          )}
        </>
      )}
    </svg>
  );
}
