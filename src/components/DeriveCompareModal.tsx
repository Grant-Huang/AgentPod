import { useEffect, useState } from 'react';
import { FileSpreadsheet, FileText, Info, X } from 'lucide-react';
import { CompareSessionIcon } from './SessionIcons';
import type { CompareVariable } from '../shared/types';

/**
 * 「派生 A/B 对照会话」弹窗。
 *
 * 为什么是"派生"而不是在当前会话里原地切换：
 *   对照要求两侧上下文完全对等。原地切换会让 A 带着全部历史、B 从空白开始，等于混入第二个变量。
 *   派生会把当前会话的附件、上下文规则和已有对话原样复制给两侧，原会话保持不动。
 *
 * 一次对照只改一个变量，其余（附件、上下文、历史、模型、开关）两侧强制一致：
 *   - model  ：B 换一组模型（下一步在"组合 B"里选）
 *   - prompt ：B 用另一条提示词（措辞变体对比），两侧各自一个输入框
 *   - lens   ：B 用另一个视角/读者的提示词（不判总分，评契合度、一致性与遗漏）
 *
 * 对于提示词/视角对照，两侧调用同一个工具（检索、会议事实抽取等）得到的结果会共用，
 * 所以差异只来自提示词本身，也不会重复消耗工具额度。
 */

interface DeriveCompareModalProps {
  open: boolean;
  /** 原会话里会被带过去的内容摘要，用来让用户确认"带了什么" */
  carry: {
    turnCount: number;
    workbookName?: string;
    documentNames: string[];
  };
  onClose: () => void;
  onConfirm: (variable: CompareVariable, customTitle?: string) => void;
}

const VARIABLE_OPTIONS: {
  id: CompareVariable;
  title: string;
  desc: string;
  hint: string;
}[] = [
  {
    id: 'prompt',
    title: '提示词',
    desc: '同一模型、同一附件，比较两种提示词写法的效果。',
    hint: '评测给出总分与胜负，并告诉评测模型"唯一差异是提示词"。',
  },
  {
    id: 'lens',
    title: '视角 / 读者',
    desc: '同一份材料，按不同视角或读者出两份结果（如售前视角 vs 架构视角）。',
    hint: '不判总分和胜负，只评各自贴合自己视角的程度、两份之间是否互相矛盾、各自遗漏了什么。',
  },
  {
    id: 'model',
    title: '模型',
    desc: '同一提示词，比较两组模型。创建后会立刻打开「组合 B」让你选模型。',
    hint: '与原来的模型对比一致。',
  },
];

export function DeriveCompareModal({ open, carry, onClose, onConfirm }: DeriveCompareModalProps) {
  const [variable, setVariable] = useState<CompareVariable>('prompt');
  const [title, setTitle] = useState('');

  // 每次打开都回到默认选项，避免沿用上一次的草稿
  useEffect(() => {
    if (open) {
      setVariable('prompt');
      setTitle('');
    }
  }, [open]);

  if (!open) return null;

  const selected = VARIABLE_OPTIONS.find((o) => o.id === variable)!;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="derive-compare-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-slate-50 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="bg-white border-b border-slate-200 px-5 py-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg border border-indigo-200 bg-indigo-50/70 flex items-center justify-center text-indigo-600 shrink-0">
              <CompareSessionIcon className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="derive-compare-title" className="text-base font-semibold text-slate-900">
                派生 A/B 对照会话
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                在新会话里对照，原会话保持不动；一次只改一个变量。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors"
            aria-label="关闭弹窗"
          >
            <X className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {/* 带过去的内容：让用户确认两侧上下文一致 */}
          <section className="rounded-lg border border-slate-200 bg-white px-3.5 py-3 space-y-1.5">
            <div className="text-xs font-semibold text-slate-700">将带入新会话（两侧完全相同）</div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5">
                已有对话 {carry.turnCount} 轮
              </span>
              {carry.workbookName && (
                <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5">
                  <FileSpreadsheet className="w-3 h-3 text-blue-600" strokeWidth={1.5} />
                  {carry.workbookName}
                </span>
              )}
              {carry.documentNames.map((n) => (
                <span
                  key={n}
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-0.5 max-w-[220px]"
                >
                  <FileText className="w-3 h-3 text-slate-500 shrink-0" strokeWidth={1.5} />
                  <span className="truncate">{n}</span>
                </span>
              ))}
              {carry.turnCount === 0 && !carry.workbookName && carry.documentNames.length === 0 && (
                <span className="text-slate-400">当前会话还是空的，只会带入上下文规则。</span>
              )}
            </div>
          </section>

          <section className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">本次对照改变什么</div>
            <div className="space-y-2">
              {VARIABLE_OPTIONS.map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 cursor-pointer transition-colors ${
                    variable === opt.id
                      ? 'border-indigo-300 bg-indigo-50/60'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="derive-variable"
                    value={opt.id}
                    checked={variable === opt.id}
                    onChange={() => setVariable(opt.id)}
                    className="mt-1"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-slate-900">{opt.title}</span>
                    <span className="block text-xs text-slate-600 mt-0.5">{opt.desc}</span>
                  </span>
                </label>
              ))}
            </div>
            <p className="flex items-start gap-1.5 text-[11px] text-slate-500 leading-relaxed">
              <Info className="w-3.5 h-3.5 shrink-0 mt-px text-slate-400" strokeWidth={1.5} />
              <span>
                {selected.hint}
                {variable !== 'model' &&
                  ' 两侧会共用同一次工具结果（如联网检索、长文抽取），不会因为各跑一遍而引入随机差异。'}
              </span>
            </p>
          </section>

          <section className="space-y-1.5">
            <label htmlFor="derive-title" className="text-xs font-semibold text-slate-700">
              会话标题（可选）
            </label>
            <input
              id="derive-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={32}
              placeholder="留空则自动生成"
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-200"
            />
          </section>
        </div>

        <div className="bg-white border-t border-slate-200 px-5 py-3 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onConfirm(variable, title.trim() || undefined)}
            className="px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 transition-colors"
          >
            创建对照会话
          </button>
        </div>
      </div>
    </div>
  );
}
