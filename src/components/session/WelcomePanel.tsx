/** 空会话的欢迎页：最近发现与快捷开始。 */
import { ArrowRight } from 'lucide-react';
import { WatchPanel } from '../WatchPanel';

const QUICK_STARTS = [
  {
    title: '生成生产经营看板',
    detail: '用模拟数据查看生产指标趋势，找出最值得关注的三个问题。',
    prompt: '请用明确标注的模拟数据，生成一家制造企业近 6 个月的生产经营看板。用图表展示产量、良率、设备利用率和订单按时交付率的变化，指出最值得关注的三个问题，并说明判断依据。',
  },
  {
    title: '诊断产线瓶颈',
    detail: '对比六道工序的作业时间，估算改善前后的产能。',
    prompt: '请模拟一条有六道串联工序的装配线，标明模拟数据和计算假设。用图表对比各工序的单件作业时间与目标节拍，找出瓶颈，提出改善方案，并估算改善前后的每小时产能。',
  },
  {
    title: '调研制造业 AI 应用趋势',
    detail: '聚焦工业软件，结合公开案例梳理 AI 在研发设计、生产执行和排程中的应用。',
    prompt: '请联网搜索近一年的公开资料，调研 AI 在制造业的应用趋势，重点分析工业软件行业。结合 CAD/CAE、MES 和 APS 等软件的实际案例，说明 AI 如何改变研发设计、生产执行和计划排程。区分已落地的应用、试点和厂商规划，归纳主要趋势与落地难点，整理成一份简报，附来源链接和发布日期。',
  },
  {
    title: '制作经营分析 PPT',
    detail: '用模拟数据制作 8 页月度经营汇报，包含图表、问题诊断和改善计划。',
    prompt: '请以一家制造企业为例，用明确标注的模拟数据制作一份 8 页的月度生产经营分析 PPTX，面向管理层展示关键指标、目标达成情况、环比变化和主要问题，配上图表，列出下月改善计划，并生成可下载文件。',
  },
];

export function WelcomePanel({ onFollow, onSend }: { onFollow: (text: string) => void; onSend: (prompt: string) => void }) {
  return (
    <div className="py-10 sm:py-16 space-y-8">
      <WatchPanel follow={onFollow} />
      <div className="space-y-3 max-w-2xl">
        <h2
          className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 font-display"
          style={{ textWrap: 'balance' }}
        >
          AgentPod · 多 Agent 个人智能工作桌面
        </h2>
        <p className="text-base text-slate-600 leading-relaxed">
          小模型智能路由与多技能协同：支持多格式文档问答、Excel 多表联动图表、实时新闻检索、skills.sh 技能导入共创，以及可下载 Markdown、HTML、Word 与 PPTX 产物。点击输入框「+」上传文件，或点击右上角上下文图标随时编辑背景规则。
        </p>
      </div>

      <div className="space-y-3">
        <div className="text-xs font-semibold text-slate-500">
          快捷开始（首轮后小模型将自动总结会话标题）
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {QUICK_STARTS.map((item) => (
            <button
              key={item.title}
              type="button"
              onClick={() => onSend(item.prompt)}
              className="text-left p-5 rounded-xl border border-slate-200 bg-white hover:border-blue-300 hover:bg-slate-50/50 transition-colors group"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  {item.title}
                </span>
                <ArrowRight
                  className="w-4 h-4 text-slate-400 group-hover:text-blue-600 transition-colors"
                  strokeWidth={1.5}
                />
              </div>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                {item.detail}
              </p>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
