import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchSlashAutocomplete,
  parseLeadingSlashCommands,
  slashCommandsToOverrides,
} from '../src/core/slash-commands';

test('parseLeadingSlashCommands: parses single, chained, and aliased slash commands', () => {
  assert.deepEqual(parseLeadingSlashCommands('/plan 重构鉴权模块'), {
    commands: ['plan'],
    body: '重构鉴权模块',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/plan /multi /verify 优化整个构建流程'), {
    commands: ['plan', 'multi', 'verify'],
    body: '优化整个构建流程',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/TEAM /EVAL 检查边界条件'), {
    commands: ['multi', 'verify'],
    body: '检查边界条件',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/goal /plan 实现登录功能'), {
    commands: ['goal', 'plan'],
    body: '实现登录功能',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/goal'), {
    commands: ['goal'],
    body: '',
    hasCommands: true,
  });
});

test('parseLeadingSlashCommands: ignores normal text and unknown slash paths', () => {
  assert.deepEqual(parseLeadingSlashCommands('普通问题，不包含命令'), {
    commands: [],
    body: '普通问题，不包含命令',
    hasCommands: false,
  });

  assert.deepEqual(parseLeadingSlashCommands('/usr/local/bin 怎么配置'), {
    commands: [],
    body: '/usr/local/bin 怎么配置',
    hasCommands: false,
  });
});

test('slashCommandsToOverrides: maps mode commands cleanly without touching goal', () => {
  assert.deepEqual(slashCommandsToOverrides(['goal', 'plan', 'multi']), {
    planFirstMode: true,
    orchestratorParallelMode: true,
  });
  assert.deepEqual(slashCommandsToOverrides(['verify']), {
    verificationGate: true,
  });
});

test('matchSlashAutocomplete: filters commands and supports chained commands', () => {
  const all = matchSlashAutocomplete('/');
  assert.ok(all);
  assert.equal(all.items.length, 4);

  const p = matchSlashAutocomplete('/p');
  assert.ok(p);
  assert.deepEqual(
    p.items.map((i) => i.id),
    ['plan']
  );

  const alias = matchSlashAutocomplete('/te');
  assert.ok(alias);
  assert.deepEqual(
    alias.items.map((i) => i.id),
    ['multi']
  );

  // Chained command excludes already-used `/plan`
  const chained = matchSlashAutocomplete('/plan /');
  assert.ok(chained);
  assert.equal(chained.prefix, '/plan ');
  assert.deepEqual(
    chained.items.map((i) => i.id),
    ['multi', 'verify', 'goal']
  );

  // Once user starts typing body text, autocomplete closes
  assert.equal(matchSlashAutocomplete('/plan 帮我分析'), null);
  assert.equal(matchSlashAutocomplete('hello /plan'), null);
});
