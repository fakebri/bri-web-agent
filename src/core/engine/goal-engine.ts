import type { AgentConfig, TabSessionState } from '../types';
import { checkKeywordMatch, pushLog } from '../state-machine';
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
  | { kind: 'cooldown'; seconds: number; log?: string };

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

function doneOrReview(
  config: AgentConfig,
  reviewReason: string,
  doneReason: string
): SettleOutcome {
  return config.requireHumanReviewOnDone
    ? { kind: 'stop', status: 'pending_review', reason: reviewReason }
    : { kind: 'stop', status: 'completed', reason: doneReason };
}

/**
 * Decide what happens after a finished turn, in priority order:
 *  verified keyword → plan gate → stop keyword (→ verification gate) → plan pause →
 *  loop breaker → max rounds → step mode → cooldown to next round.
 */
export function settleTurn(
  session: TabSessionState,
  config: AgentConfig,
  latestText: string,
  signalText: string
): SettleOutcome {
  const round = session.currentRound;

  // a. Verified completion keyword (verification gate active)
  if (session.verificationTriggered) {
    const verifiedMatch = checkKeywordMatch(signalText, config.verifiedKeyword, config);
    if (verifiedMatch) {
      return doneOrReview(
        config,
        `第 ${round} 轮通过强验证（命中 ${verifiedMatch}），等待你在侧边栏最终验收`,
        `第 ${round} 轮通过强验证（命中 ${verifiedMatch}），任务完成！`
      );
    }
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
  const inUnapprovedPlanPhase = config.planFirstMode && !session.planApproved;
  const matchedKw = inUnapprovedPlanPhase
    ? null
    : checkKeywordMatch(signalText, config.stopKeywords, config);
  if (matchedKw) {
    if (config.verificationGate && !session.verificationTriggered) {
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

  // f. Max rounds
  const maxR = Number(config.maxRounds) || 0;
  if (maxR > 0 && round >= maxR) {
    return doneOrReview(
      config,
      `已跑满设定的 ${round}/${maxR} 轮，等待你在侧边栏验收或打回继续`,
      `已完成设定的 ${round}/${maxR} 轮，自动停止`
    );
  }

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

export type NextPromptKind = 'verification' | 'steering' | 'continue';

/** Which prompt the next round sends: verification gate > queued steering > normal continue. */
export function pickNextPromptKind(session: TabSessionState): NextPromptKind {
  if (session.verificationTriggered) return 'verification';
  if (session.steeringQueue.trim()) return 'steering';
  return 'continue';
}
