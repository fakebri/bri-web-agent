import type { AgentConfig, TabSessionState, TimelineKind } from './types';
import { resolveSessionConfig } from './state-machine';

const KIND_LABEL: Record<TimelineKind, string> = {
  send: '发送',
  settle: '结算',
  stop: '停止/门禁',
  approval: '审批',
  watchdog: '看门狗',
  handoff: '上下文交接',
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function escapeTableCell(text: string): string {
  return (text || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

export function buildReportFilename(tabId: number, now = new Date()): string {
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
  return `gemini-goal-${tabId}-${stamp}.md`;
}

export function buildGoalReportMarkdown(
  session: TabSessionState,
  globalConfig: AgentConfig,
  now = new Date()
): string {
  if (session.reportContext && !session.goalSpec)
    session = { ...session, ...session.reportContext };
  const cfg = resolveSessionConfig(globalConfig, {
    ...session,
    goalSpec: session.goalSpec ?? session.reportSpec,
  });
  const maxText = cfg.maxRounds > 0 ? String(cfg.maxRounds) : '∞';
  const lines: string[] = [];

  lines.push(`# Gemini Goal 执行报告`);
  lines.push('');
  lines.push(`- **导出时间**：${now.toISOString()}`);
  lines.push(
    `- **标签页**：#${session.tabId} · ${(session.reportTitle ?? session.title) || 'Gemini'}`
  );
  const url = session.reportUrl ?? session.url;
  if (url) lines.push(`- **URL**：${url}`);
  lines.push(
    `- **当前状态**：\`${session.status}\`${session.stopReason ? `（${session.stopReason}）` : ''}`
  );
  lines.push(`- **轮次**：${session.currentRound} / ${maxText}`);
  lines.push(
    `- **上下文估算**：${(session.contextTokens || 0).toLocaleString('en-US')} tokens（${session.contextTurns || 0} 轮，来源：${session.contextSource}）`
  );
  if ((session.handoffCount || 0) > 0) {
    lines.push(`- **上下文自动交接次数**：${session.handoffCount}`);
  }
  if (cfg.initialGoal?.trim()) {
    lines.push('');
    lines.push('## 初始目标');
    lines.push('');
    lines.push(cfg.initialGoal.trim());
  }

  if (session.todoProgress && session.todoProgress.items.length > 0) {
    lines.push('');
    lines.push(`## 待办进度（${session.todoProgress.done}/${session.todoProgress.total}）`);
    lines.push('');
    for (const item of session.todoProgress.items) {
      const mark = item.done ? 'x' : item.inProgress ? '/' : ' ';
      lines.push(`- [${mark}] ${item.text}`);
    }
  }

  const timeline = session.timeline || [];
  lines.push('');
  lines.push(`## 执行时间线（${timeline.length}）`);
  lines.push('');
  if (timeline.length === 0) {
    lines.push('_暂无时间线记录。_');
  } else {
    lines.push('| 时间 | 轮次 | 类型 | 内容 |');
    lines.push('| --- | ---: | --- | --- |');
    for (const ev of timeline) {
      lines.push(
        `| ${formatClock(ev.ts)} | ${ev.round} | ${KIND_LABEL[ev.kind] || ev.kind} | ${escapeTableCell(ev.text)} |`
      );
    }
  }

  const logs = session.logs || [];
  lines.push('');
  lines.push(`## 最近运行日志（${logs.length}）`);
  lines.push('');
  if (logs.length === 0) {
    lines.push('_暂无日志。_');
  } else {
    for (const entry of [...logs].reverse()) {
      lines.push(`- \`[${entry.ts}]\` (${entry.level}) ${entry.msg}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}
