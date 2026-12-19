import type { AgentConfig, PendingSend, TabSessionState, UsageData } from '../types';
import { buildContinuePrompt, buildVerificationPrompt } from '../state-machine';
import { buildSkillInstructionBlock } from '../skills';
import {
  buildHandoffRequestPrompt,
  buildHandoffResumePrompt,
  pickNextPromptKind,
} from './goal-engine';

export function attachGoalSkills(
  s: Pick<TabSessionState, 'skillSnapshot' | 'skillsDelivered'>,
  send: PendingSend,
  hideNames = false
): PendingSend {
  if (!s.skillSnapshot?.length || s.skillsDelivered || send.skillSuffixLen) return send;
  const block = buildSkillInstructionBlock(s.skillSnapshot, { hideNames });
  if (!block) return send;
  const suffix = `\n\n${block}`;
  return {
    ...send,
    text: `${send.text}${suffix}`,
    skillSuffixLen: suffix.length,
  };
}

export function chooseSend(s: TabSessionState, c: AgentConfig): PendingSend {
  if (s.pendingSend) return s.pendingSend;
  const kind = pickNextPromptKind(s, c);
  let next: PendingSend;
  switch (kind) {
    case 'handoff_resume':
      next = {
        kind,
        text: buildHandoffResumePrompt(s.handoffSummary || '', c),
        label: '在新对话注入交接摘要',
      };
      break;
    case 'handoff_request':
      next = { kind, text: buildHandoffRequestPrompt(c), label: '请求交接摘要' };
      break;
    case 'verification':
      next = { kind, text: buildVerificationPrompt(c), label: '独立交叉验收' };
      break;
    case 'steering':
      next = { kind, text: s.steeringQueue.trim(), label: '人工确认或纠偏' };
      break;
    default: {
      const plan = c.planFirstMode && !s.planApproved;
      next = {
        kind,
        text: buildContinuePrompt(c, s.currentRound + 1, true, plan),
        label: plan ? '继续只读调研' : '自动续跑',
      };
      break;
    }
  }
  return attachGoalSkills(s, next, Boolean(c.hideSkillNames));
}

// Only commit a send after the editor confirms it. A newer steering edit wins.
export function confirmSend(s: TabSessionState, send: PendingSend) {
  s.currentRound++;
  s.pendingSend = undefined;
  const baseText = send.skillSuffixLen
    ? send.text.slice(0, send.text.length - send.skillSuffixLen)
    : send.text;
  if (send.kind === 'steering' && s.steeringQueue.trim() === baseText) s.steeringQueue = '';
  if (send.skillSuffixLen) s.skillsDelivered = true;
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
