import type { AgentConfig, TabSessionState } from '../types';
import { checkKeywordMatch, getPrimaryKeyword, pushLog } from '../state-machine';
import { detectResponseLoop } from '../watchdog';

/**
 * Pure(ish) Goal engine steps extracted from the background service worker so the core
 * turn-completion rules can be unit tested without chrome.* APIs.
 * Functions may mutate the session's bookkeeping fields and append logs, but never perform
 * side effects (no messaging, alarms, notifications); the caller applies the returned outcome.
 */

export type SettleStopStatus = 'pending_review' | 'completed' | 'pending_plan' | 'paused';

export type SettleOutcome =
  | { kind: 'stop'; status: SettleStopStatus; reason: string }
  | { kind: 'cooldown'; seconds: number; log?: string }
  | { kind: 'handoff'; summary: string };

export interface TurnTiming {
  effectivelyGenerating: boolean;
  sawGeneratingInTurn: boolean;
  /** ms since the latest response text / network stream last changed */
  stableMs: number;
  /** ms since the prompt for this turn was sent */
  elapsedMs: number;
  /** whether the latest response differs from the pre-send snapshot */
  responseChanged: boolean;
}

/** A turn is over when nothing is generating and the response has been stable long enough. */
export function isTurnFinished(t: TurnTiming): boolean {
  return (
    !t.effectivelyGenerating &&
    ((t.sawGeneratingInTurn && t.stableMs >= 2000) ||
      (t.elapsedMs >= 8000 && t.responseChanged && t.stableMs >= 2500))
  );
}

export function roundLimitReached(session: TabSessionState, config: AgentConfig): boolean {
  return config.maxRounds > 0 && session.currentRound >= config.maxRounds;
}

export function budgetStop(
  session: TabSessionState,
  config: AgentConfig
): SettleOutcome & { kind: 'stop' } {
  return {
    kind: 'stop',
    status:
      config.requireHumanReviewOnDone && session.planApproved && !session.steeringQueue.trim()
        ? 'pending_review'
        : 'paused',
    reason: `已用完 ${session.currentRound}/${config.maxRounds} 轮，尚未确认完成。请验收或增加轮次后继续`,
  };
}

function doneOrReview(
  config: AgentConfig,
  reviewReason: string,
  doneReason: string
): SettleOutcome {
  return config.requireHumanReviewOnDone
    ? { kind: 'stop', status: 'pending_review', reason: reviewReason }
    : { kind: 'stop', status: 'completed', reason: doneReason };
}

// ==================== Context Handoff ====================

const HANDOFF_SUMMARY_MAX_CHARS = 12_000;

export function shouldRequestHandoff(
  session: Pick<TabSessionState, 'contextTokens' | 'handoffStage'>,
  config: Pick<AgentConfig, 'contextHandoffEnabled' | 'contextHandoffTokens'>
): boolean {
  if (!config.contextHandoffEnabled) return false;
  if (session.handoffStage) return false;
  const threshold = Number(config.contextHandoffTokens) || 0;
  return threshold > 0 && (session.contextTokens || 0) >= threshold;
}

export function buildHandoffRequestPrompt(config: Pick<AgentConfig, 'handoffKeyword'>): string {
  const kw = (config.handoffKeyword || '[HANDOFF_READY]').trim() || '[HANDOFF_READY]';
  return [
    '【上下文自动交接】当前对话上下文已接近上限，即将开启新对话继续执行。请暂停新的修改操作，整理一份结构清晰、可供新对话无缝接力的交接摘要，包含：',
    '1. 原始目标与核心约束；',
    '2. 已完成的工作（精确到文件路径与关键改动）；',
    '3. 剩余待办事项（请用 `- [ ]` 列表列出）；',
    '4. 关键技术决策、已知坑点与下一步最小行动。',
    `在交接摘要全部输出完毕前，严禁在正文中提及或拼写 ${kw}；仅在摘要最末单独另起一行输出纯文本 ${kw}。`,
  ].join('\n');
}

/**
 * Extract the handoff summary before a standalone-line handoff keyword.
 * Reuses the same fenced-code / inline-code stripping and standalone-line rule as checkKeywordMatch
 * so mentioning the keyword mid-sentence or in code blocks never triggers a handoff.
 */
export function extractHandoffSummary(text: string, keyword: string): string | null {
  if (!text) return null;
  const kw = (keyword || '[HANDOFF_READY]').trim();
  if (!kw) return null;

  const cleaned = text
    .replace(/```[\s\S]*?```/g, (m) => ' '.repeat(m.length))
    .replace(/`[^`\n]+`/g, (m) => ' '.repeat(m.length));
  const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const standaloneRe = new RegExp(`^\\s*(?:\\*\\*|__)?${escaped}(?:\\*\\*|__)?\\s*$`, 'im');
  const m = standaloneRe.exec(cleaned);
  if (!m) return null;

  const summary = text.slice(0, m.index).trim();
  if (!summary) return null;
  return summary.length > HANDOFF_SUMMARY_MAX_CHARS
    ? summary.slice(-HANDOFF_SUMMARY_MAX_CHARS)
    : summary;
}

export function buildHandoffResumePrompt(summary: string, config: AgentConfig): string {
  const doneKw = getPrimaryKeyword(config);
  return [
    '【上一段对话的交接摘要】以下为此前进展与剩余任务，请在此基础上无缝继续推进（不要重复已完成的工作）：',
    '',
    summary.trim(),
    '',
    `请直接继续推进剩余待办，并用 \`- [ ]\` 清单持续汇报进度；只有在所有目标彻底完成并验证无误后，才在回复最末单独另起一行输出纯文本 ${doneKw}。`,
  ].join('\n');
}

/**
 * Decide what happens after a finished turn, in priority order:
 *  handoff summary → verified keyword → plan gate → stop keyword (→ verification gate) → plan pause →
 *  loop breaker → max rounds → step mode → cooldown to next round.
 */
export function settleTurn(
  session: TabSessionState,
  config: AgentConfig,
  latestText: string,
  signalText: string
): SettleOutcome {
  const round = session.currentRound;

  // 0. Context handoff summary ready -> open a fresh chat and resume there
  if (session.handoffStage === 'requested') {
    const summary = extractHandoffSummary(signalText, config.handoffKeyword);
    if (summary) {
      return { kind: 'handoff', summary };
    }
    session.handoffStage = null;
    pushLog(session, '模型未按要求输出交接摘要标记，取消本次上下文交接并继续当前对话', 'warn');
  }

  const inUnapprovedPlanPhase = config.planFirstMode && !session.planApproved;

  // a. Verified completion keyword (matches both when verificationTriggered is active and when
  //    a prior intermediate subagent-wait / fix turn cleared verificationTriggered)
  if (
    !inUnapprovedPlanPhase &&
    config.verificationGate &&
    (session.verificationTriggered || session.verificationRequested) &&
    config.verifiedKeyword.trim()
  ) {
    const verifiedMatch = checkKeywordMatch(signalText, config.verifiedKeyword, config);
    if (verifiedMatch) {
      session.verificationTriggered = false;
      return doneOrReview(
        config,
        `第 ${round} 轮通过强验证（命中 ${verifiedMatch}），等待你在侧边栏最终验收`,
        `第 ${round} 轮通过强验证（命中 ${verifiedMatch}），任务完成！`
      );
    }
  }
  if (session.verificationTriggered) {
    session.verificationRequested = true;
    // No verified keyword -> keep fixing; a later stop keyword re-triggers verification
    session.verificationTriggered = false;
    pushLog(session, '模型未输出最终验收词，继续推进修复与验证', 'warn');
  }

  // b. Plan-first gate BEFORE stop keywords, so [GOAL_DONE] mentioned inside a plan never completes
  if (config.planPauseKeyword.trim() && !session.planApproved) {
    const planMatch = checkKeywordMatch(signalText, config.planPauseKeyword, config);
    if (planMatch) {
      return {
        kind: 'stop',
        status: 'pending_plan',
        reason: `第 ${round} 轮方案已就绪（命中 ${planMatch}），请在浮窗/侧边栏点击「确认方案，开始执行」或提出修改意见`,
      };
    }
  }

  // c. Stop keyword (ignored while a plan is still awaiting approval in plan-first mode)
  const matchedKw = inUnapprovedPlanPhase
    ? null
    : checkKeywordMatch(signalText, config.stopKeywords, config);
  if (matchedKw) {
    if (config.verificationGate && !session.verificationTriggered) {
      if (roundLimitReached(session, config)) return budgetStop(session, config);
      session.verificationTriggered = true;
      pushLog(session, `第 ${round} 轮命中「${matchedKw}」，触发独立子 Agent 交叉验收…`, 'info');
      return { kind: 'cooldown', seconds: Math.max(2, Number(config.cooldownSec) || 0) };
    }
    return doneOrReview(
      config,
      `第 ${round} 轮命中停止关键词「${matchedKw}」，已进入人工验收闸门`,
      `第 ${round} 轮命中停止关键词「${matchedKw}」，任务完成！`
    );
  }

  // d. Plan pause point after approval (e.g. user wrote [PLAN_READY] in a later prompt)
  if (config.planPauseKeyword.trim() && session.planApproved) {
    const planMatch = checkKeywordMatch(signalText, config.planPauseKeyword, config);
    if (planMatch) {
      session.planApproved = false;
      return {
        kind: 'stop',
        status: 'pending_plan',
        reason: `第 ${round} 轮命中计划停顿词「${planMatch}」，请确认方案后开始执行或提出修改意见`,
      };
    }
  }

  // e. Loop breaker
  const loopCheck = detectResponseLoop(
    latestText,
    session.recentResponses,
    config.loopSimilarityThreshold
  );
  session.recentResponses.push(latestText.slice(-2000));
  if (session.recentResponses.length > 5) session.recentResponses.shift();

  if (loopCheck.isLoop) {
    session.consecutiveLoopHits += 1;
    pushLog(
      session,
      `看门狗检测到回复与前轮高度相似 (相似度 ${Math.round(loopCheck.maxSimilarity * 100)}%, 第 ${session.consecutiveLoopHits}/${config.maxConsecutiveLoops} 次)`,
      'warn'
    );
    if (session.consecutiveLoopHits >= config.maxConsecutiveLoops) {
      return {
        kind: 'stop',
        status: 'paused',
        reason: `死循环熔断：连续 ${session.consecutiveLoopHits} 轮原地打转，已自动暂停等待人工介入`,
      };
    }
    if (!session.steeringQueue.trim()) {
      session.steeringQueue = config.reflectionPrompt;
      pushLog(session, '已自动排入看门狗反思纠偏指令，下一轮发送', 'warn');
    }
  } else {
    session.consecutiveLoopHits = 0;
  }

  if (roundLimitReached(session, config)) return budgetStop(session, config);

  // g. Step mode
  const stepN = Number(config.stepEveryNRounds) || 0;
  if (stepN > 0 && round % stepN === 0) {
    return {
      kind: 'stop',
      status: 'paused',
      reason: `步进模式：已完成第 ${round} 轮（每 ${stepN} 轮暂停），请 Review 后继续`,
    };
  }

  // h. Next round after cooldown
  const seconds = Math.max(1, Number(config.cooldownSec) || 4);
  return { kind: 'cooldown', seconds, log: `第 ${round} 轮完成，${seconds} 秒后进入下一轮…` };
}

export type NextPromptKind =
  'handoff_resume' | 'verification' | 'handoff_request' | 'steering' | 'continue';

/**
 * Which prompt the next round sends:
 *  handoff_resume > verification > handoff_request > queued steering > normal continue.
 */
export function pickNextPromptKind(
  session: TabSessionState,
  config?: Pick<AgentConfig, 'contextHandoffEnabled' | 'contextHandoffTokens'>
): NextPromptKind {
  if (session.handoffStage === 'navigating') return 'handoff_resume';
  if (session.verificationTriggered) return 'verification';
  if (session.planApproved && config && shouldRequestHandoff(session, config))
    return 'handoff_request';
  if (session.steeringQueue.trim()) return 'steering';
  return 'continue';
}
