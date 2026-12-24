/**
 * 桌面外壳的数据证据标签：运行态副顶栏与设计预览共用，只占一行。
 *
 * 常驻（不用点开就能看到，不能收进弹层）：成熟度、时间基、数据范围；结果被截断时直接写在按钮上。
 * 点「数据范围」再看：业务 / 采集 / 站点 / 本机接收时间分列，各操作的范围说明，成熟度说明。
 * 内容全部来自宿主从服务端回包里取的值，页面脚本不参与。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { describeMaturity, groupEvidenceLines, summarizeEvidence } from '../shared/desktopEvidenceView';
import { formatTimeBases, shortTimeBases, type DesktopLiveStatus } from '../shared/desktopTypes';
import { describeTimeColumns } from '../shared/worldTime.ts';

const AMBER = 'border-amber-200 bg-amber-50 text-amber-800';
const TAG = 'shrink-0 max-w-[260px] truncate rounded border px-1.5 py-0.5 text-[11px]';

/** 弹层里的完整说明。单独导出，便于直接渲染核对内容 */
export function DesktopEvidenceDetails({ status, shiftLine }: { status: DesktopLiveStatus; shiftLine?: string }) {
  const time = describeTimeColumns(status);
  const maturity = describeMaturity(status.readMaturity);
  // 左列已写明是哪种时间，右列去掉相同的开头
  const strip = (name: string, text: string) => (text.startsWith(name + ' ') ? text.slice(name.length + 1) : text);
  const rows: Array<[string, string]> = [
    ['来源', status.source ?? '未提供'],
    // 几种时间含义不同，必须分列，不能合成一个“更新时间”
    ['业务时间', time.business],
    ['采集', strip('采集', time.captured)],
    ...(time.site ? [['站点', strip('站点', time.site)] as [string, string]] : []),
    ['本机接收', strip('本机接收', time.received)],
    ['时间基', strip('时间基', formatTimeBases(status.timeBases)) || '来源未声明'],
    ...(shiftLine ? [['班次', shiftLine] as [string, string]] : []),
  ];
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-slate-500">{name}</dt>
            <dd className="min-w-0 break-words text-slate-800">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="border-t border-slate-100 pt-2" data-testid="desktop-evidence">
        <div className="text-slate-500">各项读取的范围</div>
        {groupEvidenceLines(status.evidence ?? []).map((line) => (
          <div key={line} className="mt-0.5 break-words text-slate-800">{line}</div>
        ))}
      </div>
      {maturity && (
        <div className="whitespace-pre-line break-words border-t border-slate-100 pt-2 text-slate-800">{maturity.detail}</div>
      )}
    </div>
  );
}

/**
 * 外层须有 `relative` 的容器：弹层贴着它的下沿展开，窄屏时不会超出屏幕。
 * children 放在弹层底部（例如“导出证据”）。
 */
export function DesktopEvidenceTags({ status, shiftLine, children }: {
  status: DesktopLiveStatus | undefined;
  shiftLine?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const summary = summarizeEvidence(status?.evidence);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onPointer = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) close();
    };
    // 捕获阶段先收弹层并标记已处理，避免同一次 Esc 又退出全屏
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing) return;
      e.preventDefault();
      close();
    };
    window.addEventListener('pointerdown', onPointer);
    window.addEventListener('keydown', onKey, true);
    // 点进沙箱 iframe 时宿主收不到点击事件，只会失去焦点
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', close);
    };
  }, [open]);

  if (!status) return null;
  const maturity = describeMaturity(status.readMaturity);
  const timeBasis = formatTimeBases(status.timeBases);
  return (
    <div ref={root} className="contents">
      {maturity && (
        <span
          className={`${TAG} ${maturity.level === 'unknown' ? 'border-rose-200 bg-rose-50 text-rose-700' : AMBER}`}
          title={maturity.detail}
          data-testid="desktop-maturity"
        >
          {maturity.label}
        </span>
      )}
      {timeBasis && (
        <span className={`${TAG} ${AMBER}`} title={timeBasis} data-testid="desktop-time-basis">
          {shortTimeBases(status.timeBases)}
        </span>
      )}
      {summary && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          title="查看各项时间、读取范围与截断说明"
          data-testid="desktop-evidence-toggle"
          className={`${TAG} inline-flex items-center gap-0.5 ${
            summary.warn ? AMBER : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900'
          }`}
        >
          {summary.label}
          <ChevronDown className="h-3 w-3" strokeWidth={1.5} />
        </button>
      )}
      {open && summary && (
        <div
          role="dialog"
          aria-label="数据范围与时间"
          className="absolute right-2 top-full z-50 mt-1 max-h-[60vh] w-[min(480px,calc(100%-16px))] overflow-auto rounded-md border border-slate-200 bg-white p-3 text-xs shadow-lg"
        >
          <DesktopEvidenceDetails status={status} shiftLine={shiftLine} />
          {children && <div className="mt-2 border-t border-slate-100 pt-2">{children}</div>}
        </div>
      )}
    </div>
  );
}
