/**
 * 设计会话 · 本轮「设计思路」块。
 * 先于页面生成到达：用户几十秒内就能看到系统打算怎么做，方向不对可以马上点「停止生成」改需求，
 * 不必等几分钟后才发现。生成中默认展开，完成后收起成一行，需要时再点开回看。
 *
 * 注意它只是"说明"，不是权限：真正能调用哪些操作由后面的 Manifest 白名单在服务端强制。
 */
import { AlertTriangle, Lightbulb } from 'lucide-react';
import type { DesktopDesignPlan } from '../shared/desktopTypes';

interface DesktopDesignPlanBlockProps {
  plan: DesktopDesignPlan;
  /** 本轮还在生成：默认展开 */
  streaming: boolean;
}

function Section({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <div className="text-[11px] text-slate-400 mb-0.5">{title}</div>
      <ul className="list-disc pl-4 space-y-0.5 text-xs text-slate-700">
        {items.map((it, i) => (
          <li key={i}>{it}</li>
        ))}
      </ul>
    </div>
  );
}

export function DesktopDesignPlanBlock({ plan, streaming }: DesktopDesignPlanBlockProps) {
  return (
    <details
      // 生成中展开；完成后由用户自己决定要不要看（key 变化让默认状态跟着本轮状态走）
      key={streaming ? 'open' : 'closed'}
      open={streaming}
      className="px-4 py-3 border-b border-slate-100 bg-white"
    >
      <summary className="cursor-pointer select-none inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
        <Lightbulb className="w-3.5 h-3.5 text-amber-500" />
        <span>设计思路</span>
        <span className="font-normal text-slate-500 truncate max-w-[60ch]">· {plan.understanding}</span>
      </summary>

      <div className="mt-2.5 space-y-2.5 pl-5">
        <p className="text-xs text-slate-800 leading-relaxed">{plan.understanding}</p>
        <Section title="页面区块" items={plan.layout} />
        <Section title="指标与口径" items={plan.metrics} />
        {plan.bindings.length > 0 && (
          <div>
            <div className="text-[11px] text-slate-400 mb-0.5">计划使用的世界操作</div>
            <ul className="list-disc pl-4 space-y-0.5 text-xs text-slate-700">
              {plan.bindings.map((b) => (
                <li key={`${b.worldId}.${b.operationId}`}>
                  <span className="font-medium">{b.label}</span>
                  <span className="font-mono text-[10px] text-slate-400 ml-1">{b.worldId}.{b.operationId}</span>
                  {b.reason ? <span className="text-slate-500"> — {b.reason}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        )}
        {plan.gaps.length > 0 && (
          <div className="rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-2">
            <div className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-900 mb-0.5">
              <AlertTriangle className="w-3 h-3 text-amber-600" />
              <span>需求里这些部分在已连接的世界里没有对应数据或操作</span>
            </div>
            <ul className="list-disc pl-4 space-y-0.5 text-xs text-amber-900">
              {plan.gaps.map((g, i) => (
                <li key={i}>{g}</li>
              ))}
            </ul>
          </div>
        )}
        <Section title="为补全需求做的假设" items={plan.assumptions} />
      </div>
    </details>
  );
}
