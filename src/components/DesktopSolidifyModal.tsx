import { useState } from 'react';
import { AlertTriangle, Archive, CheckCircle2, ShieldCheck, Trash2, X } from 'lucide-react';
import { describeBlockChart } from '../shared/desktopBlocks';
import {
  computeManifestDiff,
  type DesktopSolidifyOptions,
  type DesktopSolidifyPreviousBehavior,
  type DesktopVersion,
  type OperationsDesktop,
} from '../shared/desktopTypes';

interface DesktopSolidifyModalProps {
  desktop: OperationsDesktop;
  draft: DesktopVersion;
  runtimeErrors: string[];
  busy: boolean;
  confirmLabel?: string;
  /** 新建桌面时允许确认/修改名称（名称由模型生成，用户不必事先填写）；更新已有桌面时保持原名 */
  allowRename?: boolean;
  onConfirm: (opts: DesktopSolidifyOptions) => Promise<void>;
  onClose: () => void;
}

export function DesktopSolidifyModal({
  desktop,
  draft,
  runtimeErrors,
  busy,
  confirmLabel = '确认固化上线',
  allowRename = false,
  onConfirm,
  onClose,
}: DesktopSolidifyModalProps) {
  const active = desktop.versions.find((v) => v.id === desktop.activeVersionId) ?? null;
  const diff = computeManifestDiff(active?.manifest, draft.manifest);
  const [previousBehavior, setPreviousBehavior] = useState<DesktopSolidifyPreviousBehavior>('archive');
  const [nameDraft, setNameDraft] = useState(desktop.name);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="固化桌面确认"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0" strokeWidth={1.75} />
            <h2 className="text-sm font-semibold text-slate-900 truncate">
              {active ? `确认更新桌面 · ${desktop.name}` : `确认固化上线 · ${desktop.name}`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto text-xs text-slate-700">
          {/* 桌面名称：只在新建时出现，预填模型起的名字 */}
          {allowRename && (
            <label className="block">
              <span className="font-semibold text-slate-900">桌面名称</span>
              <input
                type="text"
                value={nameDraft}
                maxLength={60}
                onChange={(e) => setNameDraft(e.target.value)}
                className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </label>
          )}

          {/* 预览健康检查 */}
          {runtimeErrors.length > 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 flex items-start gap-2.5 text-amber-900">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold">预览期检测到 {runtimeErrors.length} 条脚本异常</div>
                <div className="mt-1 font-mono text-[11px] break-all">{runtimeErrors[runtimeErrors.length - 1]}</div>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 flex items-center gap-2 text-emerald-800">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>预览态运行健康检查通过（无未捕获脚本报错）</span>
            </div>
          )}

          {/* 权限与能力绑定清单 */}
          <div className="space-y-2">
            <div className="font-semibold text-slate-900">Manifest 权限白名单审查</div>
            <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-3 space-y-2">
              <div className="flex flex-wrap gap-1.5 items-center text-[11px] text-slate-600">
                <span className="text-slate-500">关联世界：</span>
                {draft.manifest.worldIds.length > 0 ? (
                  <span className="font-mono text-slate-800">{draft.manifest.worldIds.join(' · ')}</span>
                ) : (
                  <span className="text-slate-400">无（纯前端或示例页面）</span>
                )}
              </div>

              {draft.manifest.operations.length > 0 ? (
                <div className="space-y-1.5 pt-1">
                  {draft.manifest.operations.map((op) => (
                    <div
                      key={`${op.worldId}-${op.id}`}
                      className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-slate-900">{op.label}</span>
                        <span className="ml-2 font-mono text-[11px] text-slate-500">
                          {op.worldId}.{op.operationId}
                        </span>
                      </div>
                      <span
                        className={`text-[11px] font-medium shrink-0 ${
                          op.access === 'write' ? 'text-amber-700' : 'text-slate-600'
                        }`}
                      >
                        {op.access === 'write' ? '写入 ⚠' : '只读'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-slate-400">未声明 World 接口调用</div>
              )}

              {(draft.manifest.intents.length > 0 || draft.manifest.acceptsParams.length > 0) && (
                <div className="pt-1 text-[11px] text-slate-500">
                  联动声明：意图 [{draft.manifest.intents.join(', ') || '无'}] · 接收参数 [
                  {draft.manifest.acceptsParams.join(', ') || '无'}]
                </div>
              )}
            </div>
          </div>

          {active && (
            <details className="rounded-lg border border-slate-200 p-3 text-xs">
              <summary>数据来源与字段对照 · 运行版 v{active.versionNumber} → 草稿</summary>
              {[active, draft].map((version,index) => (
                <div key={index} className="mt-2 break-words">
                  <strong>{index ? '草稿' : '运行版'} · {version.manifest.worldIds.join('、') || '无来源'}</strong>
                  {version.manifest.blocks?.length ? version.manifest.blocks.map(block => (
                    <p key={block.id}>{block.label} · {block.worldId} / {block.operationId} · {block.path} · {[block.chart && describeBlockChart(block.chart), block.columns?.map(c=>c.key).join('、')].filter(Boolean).join(' · ')}</p>
                  )) : <p>无结构化字段映射</p>}
                </div>
              ))}
            </details>
          )}
          {/* 相对原桌面权限变化 */}
          {active && (diff.addedOps.length > 0 || diff.removedOps.length > 0) && (
            <div className="space-y-1.5">
              <div className="font-semibold text-slate-900">相对原桌面权限变化</div>
              <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-1 text-[11px]">
                {diff.addedOps.map((op) => (
                  <div key={`add-${op.id}`} className="text-blue-700">
                    + 新增绑定：{op.label}（{op.access === 'write' ? '写入' : '只读'} · {op.worldId}.{op.operationId}）
                  </div>
                ))}
                {diff.removedOps.map((op) => (
                  <div key={`rm-${op.id}`} className="text-slate-500">
                    - 移除绑定：{op.label}（{op.worldId}.{op.operationId}）
                  </div>
                ))}
              </div>
            </div>
          )}

          {diff.writeOps.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5 text-[11px] text-amber-900">
              本桌面包含写入类操作声明：固化上线进入运行态后将不再弹出 Dry-run 参数 JSON 预览。当前版本不支持从桌面直接写入（写入会修改外部系统数据，必须先有人工批准、幂等执行和读回确认的流程，这条通道还没有开放），运行态点击写操作会被服务端拒绝并向用户说明；开放后才会按此白名单执行。
            </div>
          )}

          {/* 更新已有桌面时，选择原桌面的处理方式：归档进个人历史库 或 直接删除 */}
          {active && (
            <div className="space-y-2 pt-1">
              <div className="font-semibold text-slate-900">旧桌面处理方式</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => setPreviousBehavior('archive')}
                  className={`text-left rounded-lg border p-3 transition-colors ${
                    previousBehavior === 'archive'
                      ? 'border-blue-500 bg-blue-50/50 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Archive
                      className={`w-3.5 h-3.5 ${previousBehavior === 'archive' ? 'text-blue-600' : 'text-slate-400'}`}
                    />
                    <span>归档旧桌面到历史库</span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                    替换前的旧桌面存入个人历史库（日常不可见），日后需要时可随时捞回。
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setPreviousBehavior('delete')}
                  className={`text-left rounded-lg border p-3 transition-colors ${
                    previousBehavior === 'delete'
                      ? 'border-red-400 bg-red-50/40 text-slate-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    <Trash2
                      className={`w-3.5 h-3.5 ${previousBehavior === 'delete' ? 'text-red-600' : 'text-slate-400'}`}
                    />
                    <span>直接删除旧桌面</span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                    直接用新设计替代原桌面，不保留替换前的旧桌面快照。
                  </p>
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
          >
            继续预览核对
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void onConfirm({ previousBehavior, name: allowRename ? nameDraft.trim() || undefined : undefined })}
            className="px-4 py-1.5 rounded-md bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50"
          >
            {busy ? '正在固化…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
