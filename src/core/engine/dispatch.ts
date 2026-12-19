import type { AgentConfig, PendingSend, TabSessionState, UsageData } from '../types';
import { buildContinuePrompt, buildVerificationPrompt } from '../state-machine';
import {
  buildHandoffRequestPrompt,
  buildHandoffResumePrompt,
  pickNextPromptKind,
} from './goal-engine';

export function chooseSend(s: TabSessionState, c: AgentConfig): PendingSend {
  if (s.pendingSend) return s.pendingSend;
  const kind = pickNextPromptKind(s, c);
  switch (kind) {
    case 'handoff_resume':
      return {
        kind,
        text: buildHandoffResumePrompt(s.handoffSummary || '', c),
        label: '在新对话注入交接摘要',
      };
    case 'handoff_request':
      return { kind, text: buildHandoffRequestPrompt(c), label: '请求交接摘要' };
    case 'verification':
      return { kind, text: buildVerificationPrompt(c), label: '独立交叉验收' };
    case 'steering':
      return { kind, text: s.steeringQueue.trim(), label: '人工确认或纠偏' };
    default: {
      const plan = c.planFirstMode && !s.planApproved;
      return {
        kind,
        text: buildContinuePrompt(c, s.currentRound + 1, true, plan),
        label: plan ? '继续只读调研' : '自动续跑',
      };
    }
  }
}

// Only commit a send after the editor confirms it. A newer steering edit wins.
export function confirmSend(s: TabSessionState, send: PendingSend) {
  s.currentRound++;
  s.pendingSend = undefined;
  if (send.kind === 'steering' && s.steeringQueue.trim() === send.text) s.steeringQueue = '';
  if (send.kind === 'handoff_request') s.handoffStage = 'requested';
  if (send.kind === 'verification') s.verificationRequested = true;
  if (send.kind === 'handoff_resume') {
    s.handoffStage = null;
    s.handoffSummary = '';
    s.handoffCount = (s.handoffCount || 0) + 1;
    s.recentResponses = [];
    s.consecutiveLoopHits = 0;
    s.contextTokens = 0;
  }
}

export function accountPath(path: string) {
  return path.match(/^\/u\/\d+(?=\/|$)/)?.[0] || '';
}

export function hasQuotaEvidence(
  data: UsageData | null,
  pathname: string,
  c: AgentConfig
): data is UsageData {
  return (
    !!data &&
    data.accountPath === accountPath(pathname) &&
    Number.isFinite(data.fetchedAt) &&
    Date.now() - data.fetchedAt <= 15 * 60_000 &&
    (c.quotaGuardPct <= 0 || Number.isFinite(data.fiveHourly?.percentageUsed)) &&
    (c.weeklyQuotaGuardPct <= 0 || Number.isFinite(data.weekly?.percentageUsed))
  );
}
