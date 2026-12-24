/** 会话界面共用的显示常量与小工具。 */
import type { ChatFontSize, ChatMessage, ExecutionState, WorkbookSummary } from '../shared/types';

export const CHAT_FONT_SCALE: Record<
  ChatFontSize,
  { body: string; h1: string; h2: string; h3: string; code: string; table: string }
> = {
  xs: {
    body: 'text-[12px]',
    h1: 'text-[13.5px]',
    h2: 'text-[12.5px]',
    h3: 'text-[12px]',
    code: 'text-[11px]',
    table: 'text-[11px]',
  },
  sm: {
    body: 'text-[13px]',
    h1: 'text-[14.5px]',
    h2: 'text-[13.5px]',
    h3: 'text-[13px]',
    code: 'text-[12px]',
    table: 'text-[12px]',
  },
  base: {
    body: 'text-[14px]',
    h1: 'text-[15.5px]',
    h2: 'text-[14.5px]',
    h3: 'text-[14px]',
    code: 'text-[12.5px]',
    table: 'text-[12.5px]',
  },
  lg: {
    body: 'text-[15px]',
    h1: 'text-[16.5px]',
    h2: 'text-[15px]',
    h3: 'text-[14.5px]',
    code: 'text-[13px]',
    table: 'text-[13px]',
  },
};

/**
 * 这条消息对应的后台任务是否仍在执行。
 * 必须同时要求 isStreaming：页面刷新后 isStreaming 会被清掉（任务流不会自动恢复），
 * 否则持久化下来的 running 状态会让“终止”按钮永远卡住。
 */
export function isTaskPending(m: ChatMessage): boolean {
  return Boolean(m.isStreaming && m.taskId && (m.taskState === 'queued' || m.taskState === 'running'));
}

/** 排队中的待发消息（回复进行中输入的内容默认先排队） */
export interface QueuedMessage {
  id: string;
  text: string;
  /** 用户点“终止”时已在队列里的消息：不再自动发送，只能点胶囊发送或移出队列 */
  held?: boolean;
}

export const TASK_STATE_LABELS: Record<ExecutionState, string> = {
  not_required: '无需执行',
  queued: '排队中',
  running: '执行中',
  awaiting_approval: '等待审批',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

export function buildWorkbookIntroMessage(wb: WorkbookSummary): ChatMessage {
  const totalRows = wb.tables.reduce((acc, t) => acc + t.rowCount, 0);
  const totalCols = wb.tables.reduce((acc, t) => acc + t.columns.length, 0);
  const numericCols = wb.tables.reduce(
    (acc, t) => acc + t.columns.filter((c) => c.sqlType !== 'TEXT').length,
    0
  );

  const fieldRows = wb.tables.flatMap((t) =>
    t.columns.map((c) => ({
      tableName: t.tableName,
      columnName: c.name,
      sqlType: c.sqlType,
      nonNullCount: c.nonNullCount,
      sample:
        c.sampleValues[0] !== undefined && c.sampleValues[0] !== null
          ? String(c.sampleValues[0])
          : '—',
    }))
  );

  const isMultiTable = wb.tables.length > 1;
  const introSurface = isMultiTable
    ? {
        surfaceId: `wb_intro_${Date.now()}`,
        components: [
          {
            id: 'wb_composite',
            kind: 'composite' as const,
            title: `${wb.fileName} · 多表结构概览`,
            subtitle: '点击任意表行或占比扇区可筛选下方字段明细',
            layout: 'bento' as const,
            linkField: 'tableName',
            linked: true,
            children: [
              {
                id: 'wb_metrics',
                kind: 'metric_grid' as const,
                items: [
                  { label: '已转换 SQL 表', value: `${wb.tables.length} 张` },
                  { label: '总数据记录数', value: totalRows.toLocaleString('zh-CN') },
                  { label: '识别字段总数', value: `${totalCols} 列` },
                  { label: '可聚合数值列', value: `${numericCols} 列`, tone: 'positive' as const },
                ],
              },
              {
                id: 'wb_sheets_bar',
                kind: 'chart' as const,
                title: '各表数据行数分布',
                layout: 'wide' as const,
                chartType: 'horizontal_bar' as const,
                xKey: 'tableName',
                series: [{ dataKey: 'rowCount', name: '记录行数', color: '#2563EB' }],
                data: wb.tables.map((t) => ({
                  tableName: t.tableName,
                  rowCount: t.rowCount,
                })),
              },
              {
                id: 'wb_cols_pie',
                kind: 'chart' as const,
                title: '各表字段数占比',
                layout: 'narrow' as const,
                chartType: 'pie' as const,
                xKey: 'tableName',
                series: [{ dataKey: 'colCount', name: '字段数' }],
                data: wb.tables.map((t) => ({
                  tableName: t.tableName,
                  colCount: t.columns.length,
                })),
              },
              {
                id: 'wb_schema_table',
                kind: 'table' as const,
                title: 'SQLite 字段结构与非空样本明细',
                columns: ['tableName', 'columnName', 'sqlType', 'nonNullCount', 'sample'],
                rows: fieldRows,
              },
            ],
          },
        ],
      }
    : {
        surfaceId: `wb_intro_${Date.now()}`,
        components: [
          {
            id: 'wb_composite',
            kind: 'table' as const,
            title: `${wb.fileName} (${totalRows} 行 · ${totalCols} 列) 字段结构`,
            columns: ['tableName', 'columnName', 'sqlType', 'nonNullCount', 'sample'],
            rows: fieldRows,
          },
        ],
      };

  return {
    id: `sys_${Date.now()}`,
    role: 'assistant',
    createdAt: new Date().toISOString(),
    content: `已完成 **${wb.fileName}** 的解析与 SQLite 建库：\n[[wb_composite]]\n你可以直接提问（支持单维度快捷出图或复杂多表联动分析），或点击下方建议快速开始：`,
    surfaces: [introSurface],
    suggestions: wb.initialSuggestions,
  };
}
