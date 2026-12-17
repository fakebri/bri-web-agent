import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG } from '../src/core/types';
import { createInitialSession, pushLog, pushTimeline } from '../src/core/state-machine';
import { buildGoalReportMarkdown, buildReportFilename } from '../src/core/report';

describe('timeline & markdown report export', () => {
  it('caps timeline at 200 entries and clips long text to 200 chars', () => {
    const s = createInitialSession(10);
    s.currentRound = 2;
    for (let i = 0; i < 210; i++) {
      pushTimeline(s, 'send', `entry ${i} ` + 'a'.repeat(250), 1000 + i);
    }
    assert.equal(s.timeline?.length, 200);
    assert.ok(s.timeline![0].text.startsWith('entry 10 '));
    assert.ok(s.timeline![0].text.length <= 201);
    assert.equal(s.timeline![0].round, 2);
  });

  it('builds a structured Markdown report with todo, timeline table and logs', () => {
    const s = createInitialSession(7, 'https://gemini.google.com/app/xyz', 'Test Chat');
    s.status = 'completed';
    s.stopReason = '人工验收通过';
    s.currentRound = 3;
    s.contextTokens = 42000;
    s.contextTurns = 6;
    s.handoffCount = 1;
    s.todoProgress = {
      done: 1,
      total: 2,
      items: [
        { text: '实现导出', done: true },
        { text: '补充测试', done: false, inProgress: true },
      ],
    };
    pushTimeline(s, 'send', '发送初始目标 | 含竖线', Date.UTC(2026, 11, 17, 1, 2, 3));
    pushTimeline(s, 'stop', '[completed] 人工验收通过', Date.UTC(2026, 11, 17, 1, 5, 0));
    pushLog(s, '日志1', 'info');
    pushLog(s, '日志2', 'ok');

    const md = buildGoalReportMarkdown(s, { ...DEFAULT_CONFIG, initialGoal: '完成重构' });
    assert.match(md, /# Gemini Goal 执行报告/);
    assert.match(md, /#7 · Test Chat/);
    assert.match(md, /42,000 tokens/);
    assert.match(md, /上下文自动交接次数\*\*：1/);
    assert.match(md, /- \[x\] 实现导出/);
    assert.match(md, /- \[\/\] 补充测试/);
    assert.match(md, /发送初始目标 \\\| 含竖线/);
    assert.match(md, /日志1/);
    assert.match(md, /日志2/);

    const filename = buildReportFilename(7, new Date(2026, 11, 17, 9, 5));
    assert.equal(filename, 'gemini-goal-7-20261217-0905.md');
  });
});
