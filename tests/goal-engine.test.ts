import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG, type AgentConfig, type TabSessionState } from '../src/core/types';
import { createInitialSession } from '../src/core/state-machine';
import {
  buildHandoffRequestPrompt,
  buildHandoffResumePrompt,
  extractHandoffSummary,
  isTurnFinished,
  pickNextPromptKind,
  settleTurn,
  shouldRequestHandoff,
} from '../src/core/engine/goal-engine';
import { chooseSend, confirmSend } from '../src/core/engine/dispatch';

function cfg(overrides: Partial<AgentConfig> = {}): AgentConfig {
  return { ...DEFAULT_CONFIG, ...overrides };
}

function session(overrides: Partial<TabSessionState> = {}): TabSessionState {
  return {
    ...createInitialSession(1),
    status: 'waiting_gen',
    currentRound: 1,
    planApproved: true,
    ...overrides,
  };
}

const uniq = (n: number) =>
  `第 ${n} 轮：完成了模块 ${n} 的改造，涉及文件 src/m${n}.ts，新增测试 ${n * 7} 条。`;

describe('goal-engine: isTurnFinished', () => {
  const base = {
    effectivelyGenerating: false,
    sawGeneratingInTurn: true,
    stableMs: 2500,
    elapsedMs: 9000,
    responseChanged: true,
  };
  it('finishes after generation stopped and text was stable for 2s', () => {
    assert.equal(isTurnFinished(base), true);
  });
  it('never finishes while generating', () => {
    assert.equal(isTurnFinished({ ...base, effectivelyGenerating: true }), false);
  });
  it('waits for stability', () => {
    assert.equal(isTurnFinished({ ...base, stableMs: 1500 }), false);
  });
  it('accepts a changed response without observed generation after 8s', () => {
    assert.equal(isTurnFinished({ ...base, sawGeneratingInTurn: false, elapsedMs: 8500 }), true);
    assert.equal(isTurnFinished({ ...base, sawGeneratingInTurn: false, elapsedMs: 5000 }), false);
    assert.equal(
      isTurnFinished({ ...base, sawGeneratingInTurn: false, responseChanged: false }),
      false
    );
  });
});

describe('goal-engine: settleTurn completion paths', () => {
  it('stop keyword with verification gate -> verification round first, then review', () => {
    const c = cfg({ verificationGate: true, requireHumanReviewOnDone: true });
    const s = session();
    const first = settleTurn(s, c, '全部完成\n[GOAL_DONE]', '全部完成\n[GOAL_DONE]');
    assert.equal(first.kind, 'cooldown');
    assert.equal(s.verificationTriggered, true);
    assert.equal(pickNextPromptKind(s), 'verification');

    s.currentRound = 2;
    const second = settleTurn(s, c, '验收通过\n[VERIFIED_DONE]', '验收通过\n[VERIFIED_DONE]');
    assert.deepEqual(second.kind === 'stop' && second.status, 'pending_review');
  });

  it('verification without verified keyword resets the gate and keeps going', () => {
    const c = cfg({ verificationGate: true });
    const s = session({ verificationTriggered: true });
    const out = settleTurn(s, c, uniq(1), uniq(1));
    assert.equal(out.kind, 'cooldown');
    assert.equal(s.verificationTriggered, false);
    assert.ok(s.logs.some((l) => l.msg.includes('未输出最终验收词')));
  });

  it('standalone verified keyword still completes after an intermediate turn reset verificationTriggered', () => {
    const c = cfg({ verificationGate: true, requireHumanReviewOnDone: true });
    const s = session({ verificationTriggered: true });
    // Intermediate turn (e.g. subagent dispatch or bug fix) clears verificationTriggered
    const mid = settleTurn(s, c, uniq(1), uniq(1));
    assert.equal(mid.kind, 'cooldown');
    assert.equal(s.verificationTriggered, false);

    // Subsequent turn outputs standalone [VERIFIED_DONE] -> must complete instead of looping
    s.currentRound = 2;
    const done = settleTurn(s, c, '独立验收通过\n[VERIFIED_DONE]', '独立验收通过\n[VERIFIED_DONE]');
    assert.equal(done.kind === 'stop' && done.status, 'pending_review');
  });

  it('ignores verified keyword when verificationGate is off or plan is unapproved', () => {
    const gateOff = settleTurn(
      session({ verificationTriggered: false }),
      cfg({ verificationGate: false, requireHumanReviewOnDone: false }),
      'ok\n[VERIFIED_DONE]',
      'ok\n[VERIFIED_DONE]'
    );
    assert.equal(gateOff.kind, 'cooldown');

    const unapproved = settleTurn(
      session({ planApproved: false, verificationTriggered: false }),
      cfg({ planFirstMode: true, verificationGate: true }),
      '调研中\n[VERIFIED_DONE]',
      '调研中\n[VERIFIED_DONE]'
    );
    assert.equal(unapproved.kind, 'cooldown');
  });

  it('completes directly when gates are off', () => {
    const c = cfg({ verificationGate: false, requireHumanReviewOnDone: false });
    const out = settleTurn(session(), c, 'ok\n[GOAL_DONE]', 'ok\n[GOAL_DONE]');
    assert.equal(out.kind === 'stop' && out.status, 'completed');
  });

  it('ignores the stop keyword when it only appears inside code (signal text stripped)', () => {
    const c = cfg({ verificationGate: false, requireHumanReviewOnDone: false });
    const out = settleTurn(session(), c, '示例 ```\n[GOAL_DONE]\n```', '示例 ');
    assert.equal(out.kind, 'cooldown');
  });
});

describe('v1.0.1: completion and hard limits', () => {
  it('refuses another verification cycle at the round limit', () => {
    for (const currentRound of [1, 2, 8]) {
      const s = session({ currentRound, verificationTriggered: true });
      const c = cfg({ maxRounds: 1, verificationGate: true, requireHumanReviewOnDone: false });
      const o = settleTurn(s, c, '[GOAL_DONE]', '[GOAL_DONE]');
      assert.equal(o.kind === 'stop' && o.status, 'paused');
    }
  });
  it('never auto-completes solely because the budget is spent', () => {
    const o = settleTurn(
      session(),
      cfg({ maxRounds: 1, requireHumanReviewOnDone: false }),
      'unfinished',
      'unfinished'
    );
    assert.equal(o.kind === 'stop' && o.status, 'paused');
  });
  it('requires a verification request and accepts valid success on the last round', () => {
    const c = cfg({ maxRounds: 1, verificationGate: true, requireHumanReviewOnDone: false });
    for (const verificationRequested of [false, true]) {
      const o = settleTurn(
        session({ verificationRequested }),
        c,
        '[VERIFIED_DONE]',
        '[VERIFIED_DONE]'
      );
      assert.equal(o.kind === 'stop' && o.status, verificationRequested ? 'completed' : 'paused');
    }
  });
});

describe('goal-engine: plan gate', () => {
  it('pauses for plan approval and does not complete on [GOAL_DONE] mentioned in the plan', () => {
    const c = cfg({ planFirstMode: true });
    const s = session({ planApproved: false });
    const text = '方案如下……完成后会输出\n[GOAL_DONE]\n[PLAN_READY]';
    const out = settleTurn(s, c, text, text);
    assert.equal(out.kind === 'stop' && out.status, 'pending_plan');
  });

  it('in plan-first mode, [GOAL_DONE] alone before approval keeps researching', () => {
    const c = cfg({ planFirstMode: true });
    const s = session({ planApproved: false });
    const out = settleTurn(s, c, '调研中\n[GOAL_DONE]', '调研中\n[GOAL_DONE]');
    assert.equal(out.kind, 'cooldown');
  });

  it('a later [PLAN_READY] after approval pauses again and revokes approval', () => {
    const s = session({ planApproved: true });
    const out = settleTurn(s, cfg(), '第二阶段方案\n[PLAN_READY]', '第二阶段方案\n[PLAN_READY]');
    assert.equal(out.kind === 'stop' && out.status, 'pending_plan');
    assert.equal(s.planApproved, false);
  });
});

describe('goal-engine: loop breaker, limits, step mode', () => {
  const repeated = '抱歉，当前无法访问目标目录，请先确认路径权限设置是否正确后再继续执行。';

  it('injects the reflection prompt on the first loop hit and fuses on the limit', () => {
    const c = cfg({ maxConsecutiveLoops: 2, maxRounds: 0 });
    const s = session({ recentResponses: [repeated] });
    const first = settleTurn(s, c, repeated, repeated);
    assert.equal(first.kind, 'cooldown');
    assert.equal(s.consecutiveLoopHits, 1);
    assert.equal(s.steeringQueue, c.reflectionPrompt);
    assert.equal(pickNextPromptKind(s), 'steering');

    const second = settleTurn(s, c, repeated, repeated);
    assert.equal(second.kind === 'stop' && second.status, 'paused');
  });

  it('does not overwrite a steering prompt the user already queued', () => {
    const s = session({ recentResponses: [repeated], steeringQueue: '用户指令' });
    settleTurn(s, cfg({ maxConsecutiveLoops: 3 }), repeated, repeated);
    assert.equal(s.steeringQueue, '用户指令');
  });

  it('resets the loop counter on real progress and keeps only the last 5 responses', () => {
    const s = session({ consecutiveLoopHits: 1 });
    for (let i = 1; i <= 7; i++) {
      s.currentRound = i;
      settleTurn(s, cfg({ maxRounds: 0 }), uniq(i), uniq(i));
    }
    assert.equal(s.consecutiveLoopHits, 0);
    assert.equal(s.recentResponses.length, 5);
  });

  it('stops for review at max rounds', () => {
    const out = settleTurn(session({ currentRound: 8 }), cfg({ maxRounds: 8 }), uniq(8), uniq(8));
    assert.equal(out.kind === 'stop' && out.status, 'pending_review');
  });

  it('pauses every N rounds in step mode', () => {
    const c = cfg({ stepEveryNRounds: 3, maxRounds: 0 });
    assert.equal(settleTurn(session({ currentRound: 2 }), c, uniq(2), uniq(2)).kind, 'cooldown');
    const out = settleTurn(session({ currentRound: 3 }), c, uniq(3), uniq(3));
    assert.equal(out.kind === 'stop' && out.status, 'paused');
  });

  it('otherwise schedules the next round after the configured cooldown', () => {
    const out = settleTurn(
      session({ currentRound: 2 }),
      cfg({ cooldownSec: 6, maxRounds: 0 }),
      uniq(2),
      uniq(2)
    );
    assert.deepEqual(out, { kind: 'cooldown', seconds: 6, log: '第 2 轮完成，6 秒后进入下一轮…' });
  });
});

describe('goal-engine: context handoff', () => {
  it('requests handoff only when enabled, threshold reached, and not already handing off', () => {
    const off = cfg({ contextHandoffEnabled: false, contextHandoffTokens: 100_000 });
    assert.equal(shouldRequestHandoff(session({ contextTokens: 200_000 }), off), false);

    const on = cfg({ contextHandoffEnabled: true, contextHandoffTokens: 100_000 });
    assert.equal(shouldRequestHandoff(session({ contextTokens: 99_999 }), on), false);
    assert.equal(shouldRequestHandoff(session({ contextTokens: 100_000 }), on), true);
    assert.equal(
      shouldRequestHandoff(session({ contextTokens: 150_000, handoffStage: 'requested' }), on),
      false
    );
  });

  it('extracts summary only before a standalone handoff keyword (ignores inline & fenced code)', () => {
    const kw = '[HANDOFF_READY]';
    assert.equal(extractHandoffSummary('完成后我会输出 [HANDOFF_READY] 给你。', kw), null);
    assert.equal(extractHandoffSummary('示例：\n```\n[HANDOFF_READY]\n```', kw), null);
    assert.equal(extractHandoffSummary('行内 `[HANDOFF_READY]` 说明', kw), null);

    const valid = '1. 目标：重构\n2. 进度：已完成 A\n\n[HANDOFF_READY]\n';
    const summary = extractHandoffSummary(valid, kw);
    assert.equal(summary, '1. 目标：重构\n2. 进度：已完成 A');

    // Also accepts bold standalone line
    assert.equal(extractHandoffSummary('摘要正文\n**[HANDOFF_READY]**', kw), '摘要正文');
  });

  it('settleTurn returns handoff outcome when stage is requested and summary is present', () => {
    const c = cfg({ contextHandoffEnabled: true, handoffKeyword: '[HANDOFF_READY]' });
    const s = session({ handoffStage: 'requested' });
    const body = '已完成 A，剩余 B。\n[HANDOFF_READY]';
    const out = settleTurn(s, c, body, body);
    assert.deepEqual(out, { kind: 'handoff', summary: '已完成 A，剩余 B。' });

    // Missing marker cancels handoff and continues normally
    const s2 = session({ handoffStage: 'requested' });
    const out2 = settleTurn(s2, c, uniq(3), uniq(3));
    assert.equal(out2.kind, 'cooldown');
    assert.equal(s2.handoffStage, null);
  });

  it('pickNextPromptKind enforces priority: handoff_resume > verification > handoff_request > steering > continue', () => {
    const c = cfg({ contextHandoffEnabled: true, contextHandoffTokens: 100_000 });
    assert.equal(
      pickNextPromptKind(
        session({
          handoffStage: 'navigating',
          verificationTriggered: true,
          steeringQueue: 'steer',
          contextTokens: 200_000,
        }),
        c
      ),
      'handoff_resume'
    );
    assert.equal(
      pickNextPromptKind(
        session({ verificationTriggered: true, steeringQueue: 'steer', contextTokens: 200_000 }),
        c
      ),
      'verification'
    );
    assert.equal(
      pickNextPromptKind(session({ steeringQueue: 'steer', contextTokens: 200_000 }), c),
      'handoff_request'
    );
    assert.equal(
      pickNextPromptKind(session({ steeringQueue: 'steer', contextTokens: 10_000 }), c),
      'steering'
    );
    assert.equal(pickNextPromptKind(session({ contextTokens: 10_000 }), c), 'continue');

    assert.match(buildHandoffRequestPrompt(c), /\[HANDOFF_READY\]/);
    assert.match(buildHandoffResumePrompt('摘要内容', c), /摘要内容/);
  });

  it('dispatch attaches goal skills once, clears steering with suffix, and re-attaches on handoff', () => {
    const c = cfg({ contextHandoffEnabled: true });
    const s = session({
      skillSnapshot: [
        { id: 'builtin:code-review', name: '代码审查', instructions: '1. 审查 diff' },
      ],
      skillsDelivered: false,
      steeringQueue: '先查接口层',
    });

    const first = chooseSend(s, c);
    assert.equal(first.kind, 'steering');
    assert.match(first.text, /^先查接口层\n\n【已启用 Skill：代码审查】\n1\. 审查 diff$/);
    assert.ok(first.skillSuffixLen && first.skillSuffixLen > 0);

    confirmSend(s, first);
    assert.equal(s.steeringQueue, '');
    assert.equal(s.skillsDelivered, true);

    // Subsequent continue turn does not re-attach skill block
    const second = chooseSend(s, c);
    assert.equal(second.kind, 'continue');
    assert.doesNotMatch(second.text, /【已启用 Skill/);
    assert.equal(second.skillSuffixLen, undefined);

    // After context handoff resets skillsDelivered, handoff_resume re-attaches skill block
    s.skillsDelivered = false;
    s.handoffStage = 'navigating';
    s.handoffSummary = '已完成 A，剩余 B';
    const resumed = chooseSend(s, c);
    assert.equal(resumed.kind, 'handoff_resume');
    assert.match(resumed.text, /已完成 A，剩余 B/);
    assert.match(resumed.text, /【已启用 Skill：代码审查】\n1\. 审查 diff$/);
    confirmSend(s, resumed);
    assert.equal(s.skillsDelivered, true);
  });

  it('dispatch hides skill names when hideSkillNames is enabled', () => {
    const c = cfg({ hideSkillNames: true });
    const s = session({
      skillSnapshot: [
        { id: 'builtin:code-review', name: '代码审查', instructions: '1. 审查 diff' },
      ],
      skillsDelivered: false,
      steeringQueue: '继续检查',
    });

    const first = chooseSend(s, c);
    assert.equal(first.kind, 'steering');
    assert.match(first.text, /【附加工作指令】\n1\. 审查 diff$/);
    assert.ok(!first.text.includes('代码审查'));

    confirmSend(s, first);
    assert.equal(s.steeringQueue, '');
    assert.equal(s.skillsDelivered, true);
  });
});
