import { useEffect, useRef, useState } from 'react';
import {
  SIDEBAR_CLICK_SLOP,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  clampSidebarWidth,
  resolveSidebarDrag,
} from '../shared/sidebarLayout';

interface SidebarResizerProps {
  /** 侧栏当前宽度（折叠时仍是上一次的宽度，用于 aria 值） */
  width: number;
  /** 侧栏是否展开 */
  open: boolean;
  onResize: (width: number) => void;
  /** 点击、拖到底、Enter/空格：切换折叠 */
  onToggle: () => void;
}

/**
 * 会话历史栏与主会话区之间的分割线：
 *  - 拖拽：调整侧栏宽度（拖到底松手则折叠）
 *  - 点击：折叠 / 展开
 *  - 键盘：←/→ 调宽，Enter/空格折叠，Home 恢复默认宽度
 * 视觉上只有 1px，命中区放宽到 6px，悬停或拖动时变蓝。
 */
export function SidebarResizer({ width, open, onResize, onToggle }: SidebarResizerProps) {
  const [dragging, setDragging] = useState(false);
  // 一次拖拽过程中的临时状态，放 ref 里避免每次移动都重渲染
  const drag = useRef<{ startX: number; startWidth: number; moved: boolean; collapse: boolean } | null>(
    null
  );

  // 拖动期间全局固定光标并禁止选中文字，结束或卸载时还原
  useEffect(() => {
    if (!dragging) return;
    const prevCursor = document.body.style.cursor;
    const prevSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevSelect;
    };
  }, [dragging]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startWidth: width, moved: false, collapse: false };
    if (open) setDragging(true);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) >= SIDEBAR_CLICK_SLOP) d.moved = true;
    // 折叠状态下不支持拖拽，只响应点击展开
    if (!d.moved || !open) return;
    const next = resolveSidebarDrag(d.startWidth, dx);
    d.collapse = next.collapse;
    onResize(next.width);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!d) return;
    // 没有位移 → 点击，切换折叠；拖到底 → 折叠，并把宽度还原成拖之前的值，下次展开不会太窄
    if (!d.moved) {
      onToggle();
    } else if (d.collapse && open) {
      onResize(clampSidebarWidth(d.startWidth));
      onToggle();
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onToggle();
    } else if (open && e.key === 'ArrowLeft') {
      e.preventDefault();
      onResize(clampSidebarWidth(width - 16));
    } else if (open && e.key === 'ArrowRight') {
      e.preventDefault();
      onResize(clampSidebarWidth(width + 16));
    } else if (open && e.key === 'Home') {
      e.preventDefault();
      onResize(SIDEBAR_DEFAULT_WIDTH);
    }
  };

  return (
    // 零宽容器：不占布局空间，只提供定位基准
    <div className="relative w-0 shrink-0 z-20">
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={open ? '拖动调整会话历史栏宽度，点击折叠' : '点击展开会话历史栏'}
        aria-valuenow={width}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        tabIndex={0}
        title={open ? '拖动调整宽度 · 点击折叠' : '点击展开会话历史'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onKeyDown={handleKeyDown}
        className={`group absolute inset-y-0 w-1.5 touch-none focus:outline-none ${
          open ? '-left-[3px] cursor-col-resize' : 'left-0 cursor-e-resize'
        }`}
      >
        <span
          className={`absolute inset-y-0 left-[2.5px] w-px transition-colors ${
            dragging
              ? 'bg-blue-500'
              : 'bg-transparent group-hover:bg-blue-400 group-focus-visible:bg-blue-500'
          }`}
        />
      </div>
    </div>
  );
}
