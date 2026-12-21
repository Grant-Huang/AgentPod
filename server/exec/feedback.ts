import type { RunnerContext } from './runner.ts';

export function budgetFeedback(ctx: RunnerContext) {
  const { task, input } = ctx;
  const start = Date.parse(task.runs?.find((r) => r.runId === ctx.runId)?.startedAt ?? '') || Date.now();
  return (progress = '') => {
    const { timeoutMs, maxTokens } = task.budget;
    const used = Math.max(0, task.tokens - (input.attemptStartTokens ?? 0));
    const elapsed = Math.max(0, Date.now() - start);
    const ratio = Math.max(used / maxTokens, elapsed / timeoutMs);
    const hint =
      ratio >= 0.95
        ? '保存成果并收尾'
        : ratio >= 0.85
          ? '优先检查和交付'
          : ratio >= 0.7
            ? '优先形成可交付版本'
            : ratio >= 0.5
              ? '核对进度'
              : '';
    return [
      '本次已用 Token ' + used + '/' + maxTokens + '，剩余 ' + Math.max(0, maxTokens - used),
      '已用 ' +
        Math.floor(elapsed / 1000) +
        ' 秒，剩余 ' +
        Math.max(0, Math.floor((timeoutMs - elapsed) / 1000)) +
        ' 秒',
      progress,
      hint,
    ]
      .filter(Boolean)
      .join(' · ');
  };
}
