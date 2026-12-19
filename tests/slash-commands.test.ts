import test from 'node:test';
import assert from 'node:assert/strict';
import {
  matchSlashAutocomplete,
  parseLeadingSlashCommands,
  slashCommandsToOverrides,
} from '../src/core/slash-commands';
import { getSkillLibrary } from '../src/core/skills';

const TEST_SKILLS = getSkillLibrary([
  {
    id: 'custom_vue',
    name: 'vue-developer',
    description: 'Vue 3 项目开发规范',
    instructions: '使用 Vue 3',
    builtin: false,
  },
]);

test('parseLeadingSlashCommands: parses single, chained, and aliased slash commands', () => {
  assert.deepEqual(parseLeadingSlashCommands('/plan 重构鉴权模块'), {
    commands: ['plan'],
    skillIds: [],
    body: '重构鉴权模块',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/plan /multi /verify 优化整个构建流程'), {
    commands: ['plan', 'multi', 'verify'],
    skillIds: [],
    body: '优化整个构建流程',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/TEAM /EVAL 检查边界条件'), {
    commands: ['multi', 'verify'],
    skillIds: [],
    body: '检查边界条件',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/goal /plan 实现登录功能'), {
    commands: ['goal', 'plan'],
    skillIds: [],
    body: '实现登录功能',
    hasCommands: true,
  });

  assert.deepEqual(parseLeadingSlashCommands('/goal'), {
    commands: ['goal'],
    skillIds: [],
    body: '',
    hasCommands: true,
  });
});

test('parseLeadingSlashCommands: ignores normal text and unknown slash paths', () => {
  assert.deepEqual(parseLeadingSlashCommands('普通问题，不包含命令'), {
    commands: [],
    skillIds: [],
    body: '普通问题，不包含命令',
    hasCommands: false,
  });

  assert.deepEqual(parseLeadingSlashCommands('/usr/local/bin 怎么配置'), {
    commands: [],
    skillIds: [],
    body: '/usr/local/bin 怎么配置',
    hasCommands: false,
  });
});

test('parseLeadingSlashCommands: parses /skill: commands (Chinese, alias, custom, chained, dedup, unknown)', () => {
  assert.deepEqual(parseLeadingSlashCommands('/skill:代码审查 检查当前 git diff', TEST_SKILLS), {
    commands: [],
    skillIds: ['builtin:code-review'],
    body: '检查当前 git diff',
    hasCommands: true,
  });

  assert.deepEqual(
    parseLeadingSlashCommands('/skill:故障排查 /skill:性能优化 分析页面卡顿', TEST_SKILLS),
    {
      commands: [],
      skillIds: ['builtin:debugging', 'builtin:performance'],
      body: '分析页面卡顿',
      hasCommands: true,
    }
  );

  assert.deepEqual(parseLeadingSlashCommands('/multi /skill:code-review 审查', TEST_SKILLS), {
    commands: ['multi'],
    skillIds: ['builtin:code-review'],
    body: '审查',
    hasCommands: true,
  });

  assert.deepEqual(
    parseLeadingSlashCommands('/goal /plan /skill:vue-developer 重构设置页', TEST_SKILLS),
    {
      commands: ['goal', 'plan'],
      skillIds: ['custom_vue'],
      body: '重构设置页',
      hasCommands: true,
    }
  );

  // Duplicate skill is deduplicated
  assert.deepEqual(
    parseLeadingSlashCommands('/skill:代码审查 /skill:code-review 检查', TEST_SKILLS),
    {
      commands: [],
      skillIds: ['builtin:code-review'],
      body: '检查',
      hasCommands: true,
    }
  );

  // Unknown /skill:nope stays verbatim in body with hasCommands=false
  assert.deepEqual(parseLeadingSlashCommands('/skill:nope 文本', TEST_SKILLS), {
    commands: [],
    skillIds: [],
    body: '/skill:nope 文本',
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

test('matchSlashAutocomplete: filters skills via /sk, /skill:query, Chinese prefix, and excludes used skills', () => {
  const sk = matchSlashAutocomplete('/sk', TEST_SKILLS);
  assert.ok(sk);
  assert.equal(sk.items.length, 0);
  assert.equal(sk.skills.length, TEST_SKILLS.length);

  const zh = matchSlashAutocomplete('/skill:代码', TEST_SKILLS);
  assert.ok(zh);
  assert.deepEqual(
    zh.skills.map((s) => s.id),
    ['builtin:code-review']
  );

  const prefixZh = matchSlashAutocomplete('/代码', TEST_SKILLS);
  assert.ok(prefixZh);
  assert.deepEqual(
    prefixZh.skills.map((s) => s.id),
    ['builtin:code-review']
  );

  const chained = matchSlashAutocomplete('/skill:代码审查 /', TEST_SKILLS);
  assert.ok(chained);
  assert.equal(chained.prefix, '/skill:代码审查 ');
  assert.equal(chained.items.length, 4);
  assert.ok(!chained.skills.some((s) => s.id === 'builtin:code-review'));
  assert.equal(chained.skills.length, TEST_SKILLS.length - 1);
});

test('skillsOnly mode (chat mode): parses and autocompletes skills only, ignores mode commands', () => {
  assert.deepEqual(
    parseLeadingSlashCommands('/plan /skill:代码审查 x', TEST_SKILLS, { skillsOnly: true }),
    {
      commands: [],
      skillIds: [],
      body: '/plan /skill:代码审查 x',
      hasCommands: false,
    }
  );

  assert.deepEqual(
    parseLeadingSlashCommands('/skill:代码审查 /plan x', TEST_SKILLS, { skillsOnly: true }),
    {
      commands: [],
      skillIds: ['builtin:code-review'],
      body: '/plan x',
      hasCommands: true,
    }
  );

  const root = matchSlashAutocomplete('/', TEST_SKILLS, { skillsOnly: true });
  assert.ok(root);
  assert.equal(root.items.length, 0);
  assert.equal(root.skills.length, TEST_SKILLS.length);

  assert.equal(matchSlashAutocomplete('/plan /', TEST_SKILLS, { skillsOnly: true }), null);
  assert.equal(matchSlashAutocomplete('/p', [], { skillsOnly: true }), null);
});
