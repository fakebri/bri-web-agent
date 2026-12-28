import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAutoReplyKey,
  createIdleAutoReplyTracker,
  matchAutoReplyRule,
  sanitizeAutoReplyRules,
} from '../src/core/auto-reply';
import type { AutoReplyRule } from '../src/core/types';

describe('keyword auto-reply rules', () => {
  it('matches plain substring including REQUESTING_SUBAGENT_QUOTA', () => {
    const rules: AutoReplyRule[] = [
      {
        id: 'quota',
        enabled: true,
        pattern: 'REQUESTING_SUBAGENT_QUOTA',
        replyText: '批准配额，继续执行',
        useRegex: false,
        ignoreCase: true,
      },
    ];
    const hit = matchAutoReplyRule('状态：REQUESTING_SUBAGENT_QUOTA，请确认。', rules);
    assert.equal(hit?.id, 'quota');
    assert.equal(hit?.replyText, '批准配额，继续执行');

    const hitLower = matchAutoReplyRule('requesting_subagent_quota', rules);
    assert.equal(hitLower?.id, 'quota');
  });

  it('respects enabled flag, case sensitivity, and regex mode safely', () => {
    const rules: AutoReplyRule[] = [
      {
        id: 'disabled',
        enabled: false,
        pattern: 'REQUESTING_SUBAGENT_QUOTA',
        replyText: 'nope',
      },
      {
        id: 'bad-regex',
        enabled: true,
        pattern: '[unclosed',
        replyText: 'nope',
        useRegex: true,
      },
      {
        id: 'strict-case',
        enabled: true,
        pattern: 'EXACT_TOKEN',
        replyText: 'matched exact',
        useRegex: false,
        ignoreCase: false,
      },
      {
        id: 'regex-rule',
        enabled: true,
        pattern: 'NEED_QUOTA:\\s*\\d+',
        replyText: 'approved',
        useRegex: true,
        ignoreCase: true,
      },
    ];
    assert.equal(matchAutoReplyRule('REQUESTING_SUBAGENT_QUOTA', rules), null);
    assert.equal(matchAutoReplyRule('exact_token', rules), null);
    assert.equal(matchAutoReplyRule('EXACT_TOKEN', rules)?.id, 'strict-case');
    assert.equal(matchAutoReplyRule('need_quota: 4', rules)?.id, 'regex-rule');
  });

  it('sanitizes invalid storage payloads with defaults and unique ids', () => {
    const defaults = sanitizeAutoReplyRules(undefined);
    assert.equal(defaults.length, 1);
    assert.equal(defaults[0].pattern, 'REQUESTING_SUBAGENT_QUOTA');

    const custom = sanitizeAutoReplyRules([
      { id: 'dup', pattern: 'A', replyText: '1' },
      { id: 'dup', pattern: 'B', replyText: '2', enabled: false },
    ]);
    assert.equal(custom.length, 2);
    assert.notEqual(custom[0].id, custom[1].id);
    assert.equal(custom[1].enabled, false);
  });
});

describe('idle auto-reply tracker', () => {
  const rules: AutoReplyRule[] = [
    {
      id: 'quota',
      enabled: true,
      pattern: 'REQUESTING_SUBAGENT_QUOTA',
      replyText: '批准配额，继续执行',
    },
  ];

  it('does not trigger on historical messages when opening an existing chat', () => {
    const tracker = createIdleAutoReplyTracker();
    const obs = {
      pathname: '/app/abc',
      responseCount: 3,
      responseText: '历史消息包含 REQUESTING_SUBAGENT_QUOTA',
      isGenerating: false,
      hasApproval: false,
    };
    assert.equal(tracker.observe(1, obs, rules, 2000, 1000), null);
    assert.equal(tracker.observe(1, obs, rules, 2000, 5000), null);
  });

  it('triggers once after a new response finishes and stabilizes, then deduplicates', () => {
    const tracker = createIdleAutoReplyTracker();
    // Baseline
    tracker.observe(
      1,
      {
        pathname: '/app/abc',
        responseCount: 1,
        responseText: 'hi',
        isGenerating: false,
        hasApproval: false,
      },
      rules,
      2000,
      1000
    );

    // Generating new response
    assert.equal(
      tracker.observe(
        1,
        {
          pathname: '/app/abc',
          responseCount: 2,
          responseText: 'REQUESTING_SUBAGENT_QUOTA',
          isGenerating: true,
          hasApproval: false,
        },
        rules,
        2000,
        2000
      ),
      null
    );

    // Stopped generating, not yet stabilized (only 500ms passed)
    assert.equal(
      tracker.observe(
        1,
        {
          pathname: '/app/abc',
          responseCount: 2,
          responseText: 'REQUESTING_SUBAGENT_QUOTA',
          isGenerating: false,
          hasApproval: false,
        },
        rules,
        2000,
        2500
      ),
      null
    );

    // Stabilized (>= 2000ms after last change)
    const hit = tracker.observe(
      1,
      {
        pathname: '/app/abc',
        responseCount: 2,
        responseText: 'REQUESTING_SUBAGENT_QUOTA',
        isGenerating: false,
        hasApproval: false,
      },
      rules,
      2000,
      4500
    );
    assert.ok(hit);
    assert.equal(hit.rule.id, 'quota');
    assert.equal(
      hit.key,
      buildAutoReplyKey('/app/abc', 2, 'REQUESTING_SUBAGENT_QUOTA', 'quota')
    );

    // Mark replied -> must not fire again for same response
    tracker.markReplied(1, hit.key);
    assert.equal(
      tracker.observe(
        1,
        {
          pathname: '/app/abc',
          responseCount: 2,
          responseText: 'REQUESTING_SUBAGENT_QUOTA',
          isGenerating: false,
          hasApproval: false,
        },
        rules,
        2000,
        9000
      ),
      null
    );
  });
});
