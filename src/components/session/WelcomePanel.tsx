/** 空会话的欢迎页：最近发现与快捷开始。 */
import { ArrowRight } from 'lucide-react';
import { WatchPanel } from '../WatchPanel';

const QUICK_STARTS = [
  {
    title: '实时新闻搜索与溯源简报',
    detail: '小模型自动识别时效性需求并调用联网搜索工具，输出结构化要点与可点击原网页链接。',
    prompt: '搜索今日 AI 与开源大模型领域最新重要新闻并附参考来源',
  },
  {
    title: '一键制作可下载 PPTX / Word / MD',
    detail: '自动编排分页结构与演讲备注，在对话框内生成真实可下载的 Office 文档与网页产物。',
    prompt: '帮我创建一份主题为《企业小模型 + Agent 协同落地实践》的 5 页 PPTX 演示文稿，要求结构清晰并生成可下载文件',
  },
  {
    title: '从 skills.sh 导入并会话测试技能',
    detail: '直接对话即可从 skills.sh 拉取技能、共创测试新技能或调整已有技能规约。',
    prompt: '请从 skills.sh 导入技能 "frontend-design"（或 https://skills.sh/anthropics/skills/frontend-design），完成后总结它的规则并做一个简短演示验证',
  },
  {
    title: '生成交互式 HTML 并实时预览',
    detail: '内置安全沙箱浏览器即时预览效果，并支持一键下载完整单文件 HTML。',
    prompt: '创建一个简洁专业的交互式 HTML SaaS 定价与 ROI 计算器页面，支持实时滑动调节坐席人数并输出可预览下载文件',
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
