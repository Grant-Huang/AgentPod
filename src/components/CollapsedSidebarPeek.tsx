import { useEffect, useRef, useState } from 'react';
import { PanelLeft } from 'lucide-react';
import { ChatHistorySidebar } from './ChatHistorySidebar';
import { SIDEBAR_DEFAULT_WIDTH } from '../shared/sidebarLayout';

type SidebarProps = React.ComponentProps<typeof ChatHistorySidebar>;

interface CollapsedSidebarPeekProps {
  /** 与真实侧栏相同的属性；宽度、折叠回调、悬浮模式标记由本组件接管 */
  sidebarProps: Omit<SidebarProps, 'width' | 'peek' | 'onMenuOpenChange' | 'onCollapseSidebar'>;
  /** 点击按钮（或浮层里的展开按钮）：以默认宽度恢复侧栏 */
  onExpand: () => void;
}

// 悬停多久后弹出浮层 / 移开多久后收回。弹出要“停留一小会儿”才算意图（鼠标路过不弹），收回稍快，避免穿过空隙时闪烁
const OPEN_DELAY_MS = 400;
const CLOSE_DELAY_MS = 180;
// 刚挂载的这段时间内出现的“鼠标进入”，视为点击折叠后光标正好停在新出现的按钮上，不算悬停意图
const JUST_MOUNTED_MS = 300;

/**
 * 侧栏折叠后顶栏里的“展开”按钮：
 *  - 悬停：在窗口左侧弹出一个默认宽度的侧栏浮层（内容与真实侧栏一致，可直接选会话）
 *  - 点击：以默认宽度恢复并固定侧栏
 * 浮层在鼠标离开按钮和浮层后收回；⋯ 菜单打开期间保持不收。
 *
 * 点击侧栏里的“收起”按钮后，这个按钮会出现在同一个位置，光标恰好停在它上面。
 * 如果这时照常按悬停处理，浮层会在刚折叠的瞬间又弹出来，用户会以为没折叠成功。
 * 所以：刚挂载的一小段时间里进入的鼠标不触发弹出，必须先移开、再回来悬停。
 */
export function CollapsedSidebarPeek({ sidebarProps, onExpand }: CollapsedSidebarPeekProps) {
  const [open, setOpen] = useState(false);
  // 鼠标是否在“按钮 + 浮层”这个整体区域内；菜单是否打开。都放 ref，供定时器回调读取最新值
  const hovering = useRef(false);
  const menuOpen = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 挂载时刻，以及鼠标是否已经离开过按钮（离开过就说明之后的进入是用户有意的悬停）
  const mountedAt = useRef(Date.now());
  const leftOnce = useRef(false);

  const clearTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  // 卸载时清理定时器
  useEffect(() => clearTimer, []);

  const scheduleClose = () => {
    clearTimer();
    timer.current = setTimeout(() => {
      if (!hovering.current && !menuOpen.current) setOpen(false);
    }, CLOSE_DELAY_MS);
  };

  const handleEnter = () => {
    hovering.current = true;
    clearTimer();
    // 点击折叠后光标停在新按钮上产生的“进入”：只记录位置，不启动弹出计时
    if (!leftOnce.current && Date.now() - mountedAt.current < JUST_MOUNTED_MS) return;
    if (!open) timer.current = setTimeout(() => setOpen(true), OPEN_DELAY_MS);
  };

  const handleLeave = () => {
    hovering.current = false;
    leftOnce.current = true;
    scheduleClose();
  };

  const expand = () => {
    clearTimer();
    hovering.current = false;
    setOpen(false);
    onExpand();
  };

  return (
    <>
      <button
        type="button"
        onClick={expand}
        onMouseEnter={handleEnter}
        onMouseLeave={handleLeave}
        aria-label="展开会话历史"
        aria-expanded={open}
        className="w-7 h-7 rounded-md text-slate-600 hover:text-slate-900 hover:bg-slate-100 flex items-center justify-center transition-colors"
      >
        <PanelLeft className="w-4 h-4" strokeWidth={1.5} />
      </button>

      {open && (
        // 浮层盖在主区域之上、贴着窗口左缘；高度撑满，视觉上像侧栏临时滑出
        <div
          // 侧栏自身底色是半透明的，浮在主内容之上时需要垫一层不透明底色，否则文字会透出来
          className="fixed inset-y-0 left-0 z-40 bg-slate-50 shadow-2xl"
          style={{ width: SIDEBAR_DEFAULT_WIDTH }}
          onMouseEnter={handleEnter}
          onMouseLeave={handleLeave}
        >
          <ChatHistorySidebar
            {...sidebarProps}
            width={SIDEBAR_DEFAULT_WIDTH}
            peek
            onCollapseSidebar={expand}
            onSelectSession={(id) => {
              sidebarProps.onSelectSession(id);
              // 选中会话后收回浮层，不再遮挡主区域
              hovering.current = false;
              setOpen(false);
            }}
            onMenuOpenChange={(isOpen) => {
              menuOpen.current = isOpen;
              // 菜单关掉时若鼠标已不在区域内，补一次收回
              if (!isOpen && !hovering.current) scheduleClose();
            }}
          />
        </div>
      )}
    </>
  );
}
