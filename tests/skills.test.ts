import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_SKILLS,
  REMOTE_SKILL_SOURCES,
  SKILL_FILE_MAX_BYTES,
  buildSkillInstructionBlock,
  decodeSkillFileBytes,
  findNameConflict,
  findSkillByName,
  getSkillLibrary,
  hasSkillBlock,
  mergeSkillIds,
  parseRemoteSkillBytes,
  parseRemoteSkillTree,
  parseSkillFile,
  resolveSkills,
  sanitizeCustomSkills,
  serializeSkillMarkdown,
  skillExportFileName,
  snapshotSkills,
  uniqueSkillName,
  validateSkillDraft,
} from '../src/core/skills';
import type { Skill } from '../src/core/types';

const enc = new TextEncoder();

test('BUILTIN_SKILLS: exposes 8 presets with non-empty instructions and aliases', () => {
  assert.equal(BUILTIN_SKILLS.length, 8);
  const names = new Set<string>();
  for (const s of BUILTIN_SKILLS) {
    assert.equal(s.builtin, true);
    assert.ok(s.id.startsWith('builtin:'));
    assert.ok(s.name.length > 0);
    assert.ok(s.description.length > 0);
    assert.ok(s.instructions.length > 0);
    assert.ok(Array.isArray(s.aliases) && s.aliases.length > 0);
    assert.ok(!names.has(s.name));
    names.add(s.name);
  }
  assert.equal(findSkillByName(BUILTIN_SKILLS, 'CODE-REVIEW')?.id, 'builtin:code-review');
  assert.equal(findSkillByName(BUILTIN_SKILLS, '故障排查')?.id, 'builtin:debugging');
});

test('decodeSkillFileBytes: validates extension, size, utf-8, binary NUL, and emptiness', () => {
  assert.ok('error' in decodeSkillFileBytes('script.js', enc.encode('hello')));
  assert.ok(
    'error' in decodeSkillFileBytes('big.md', new Uint8Array(SKILL_FILE_MAX_BYTES + 1).fill(65))
  );
  assert.ok('error' in decodeSkillFileBytes('bad.md', new Uint8Array([0xff, 0xfe, 0x80])));
  assert.ok('error' in decodeSkillFileBytes('bin.txt', new Uint8Array([65, 0, 66])));
  assert.ok('error' in decodeSkillFileBytes('empty.md', enc.encode('\uFEFF   \n\t ')));

  const ok = decodeSkillFileBytes('note.md', enc.encode('\uFEFF# 标题\n正文'));
  assert.ok('text' in ok);
  assert.equal(ok.text, '# 标题\n正文');
});

test('parseSkillFile: parses YAML frontmatter (quotes, | block, CRLF, BOM), plain md, txt, and SKILL.md', () => {
  const md =
    '\uFEFF---\r\nname: "vue-developer"\r\ndescription: |\r\n  Vue 3 项目开发规范\r\n  含多行说明\r\n---\r\n\r\n# Vue Developer\r\n- 使用 Composition API\r\n';
  const parsed = parseSkillFile('SKILL.md', md);
  assert.equal(parsed.name, 'vue-developer');
  assert.equal(parsed.description, 'Vue 3 项目开发规范\n含多行说明');
  assert.equal(parsed.instructions, '# Vue Developer\n- 使用 Composition API');
  assert.deepEqual(parsed.warnings, []);

  // Plain .md without frontmatter derives name from filename
  const plain = parseSkillFile('my-guide.md', '步骤 1\n步骤 2');
  assert.equal(plain.name, 'my-guide');
  assert.equal(plain.description, '');
  assert.equal(plain.instructions, '步骤 1\n步骤 2');

  // .txt derives name from filename
  const txt = parseSkillFile('folder/plain-rule.txt', '纯文本指令');
  assert.equal(txt.name, 'plain-rule');
  assert.equal(txt.instructions, '纯文本指令');

  // SKILL.md without frontmatter name leaves name empty for user preview
  const noNameSkillMd = parseSkillFile('SKILL.md', '# 无名称正文');
  assert.equal(noNameSkillMd.name, '');
  assert.equal(noNameSkillMd.instructions, '# 无名称正文');

  // Relative resource references emit a warning
  const withRef = parseSkillFile(
    'ref.md',
    '---\nname: with-ref\ndescription: test\n---\n参考 [文档](references/guide.md) 和 ./scripts/run.sh'
  );
  assert.equal(withRef.warnings.length, 1);
  assert.match(withRef.warnings[0], /不会一并导入/);
});

test('serializeSkillMarkdown & parseSkillFile: round-trip preserves CJK, newlines, code blocks, and colons', () => {
  const original = {
    name: 'vue-developer',
    description: 'Vue 3 规范: 含冒号与 "引号"',
    instructions: [
      '# Vue Developer',
      '',
      '```ts',
      'const msg: string = "你好";',
      '```',
      '',
      '- 检查边界条件',
    ].join('\n'),
  };
  const serialized = serializeSkillMarkdown(original);
  const roundTripped = parseSkillFile(skillExportFileName(original), serialized);
  assert.equal(roundTripped.name, original.name);
  assert.equal(roundTripped.description, original.description);
  assert.equal(roundTripped.instructions, original.instructions);
});

test('validateSkillDraft & findNameConflict: enforces charset, conflicts with builtins/aliases, and self-edit', () => {
  const custom: Skill[] = [
    {
      id: 'custom_1',
      name: 'vue-developer',
      description: 'Vue',
      instructions: 'use vue',
      builtin: false,
    },
  ];

  // Valid Chinese & punctuation name
  assert.equal(
    validateSkillDraft(
      { name: '后端_接口-v1.2', description: '规范', instructions: '步骤 1' },
      custom
    ),
    null
  );
  // Spaces rejected
  assert.ok(
    validateSkillDraft({ name: 'bad name', description: '', instructions: '步骤 1' }, custom)
  );
  // Conflict with builtin Chinese name or English alias
  assert.ok(validateSkillDraft({ name: '代码审查', description: '', instructions: 'x' }, custom));
  assert.ok(
    validateSkillDraft({ name: 'Code-Review', description: '', instructions: 'x' }, custom)
  );
  // Conflict with another custom skill
  assert.ok(
    validateSkillDraft({ name: 'VUE-DEVELOPER', description: '', instructions: 'x' }, custom)
  );
  // Editing self with same name is allowed
  assert.equal(
    validateSkillDraft(
      { name: 'vue-developer', description: 'updated', instructions: 'x' },
      custom,
      'custom_1'
    ),
    null
  );

  assert.equal(findNameConflict('code-review', custom)?.kind, 'builtin');
  assert.equal(findNameConflict('vue-developer', custom)?.kind, 'custom');
  assert.equal(findNameConflict('vue-developer', custom, 'custom_1'), null);
});

test('resolveSkills, mergeSkillIds, buildSkillInstructionBlock, uniqueSkillName, sanitizeCustomSkills', () => {
  const custom: Skill[] = [
    {
      id: 'custom_vue',
      name: 'vue-developer',
      description: 'Vue 3',
      instructions: '1. 使用 script setup。',
      builtin: false,
    },
  ];

  assert.deepEqual(
    mergeSkillIds(['builtin:code-review', 'custom_vue'], ['custom_vue', 'builtin:debugging']),
    ['builtin:code-review', 'custom_vue', 'builtin:debugging']
  );

  const resolved = resolveSkills(
    ['custom_vue', 'unknown_id', 'builtin:debugging', 'custom_vue'],
    custom
  );
  assert.deepEqual(
    resolved.map((s) => s.id),
    ['custom_vue', 'builtin:debugging']
  );

  const snap = snapshotSkills(resolved);
  assert.equal(snap.length, 2);
  assert.equal(snap[0].instructions, '1. 使用 script setup。');

  const singleBlock = buildSkillInstructionBlock([resolved[0]]);
  assert.equal(singleBlock, '【已启用 Skill：vue-developer】\n1. 使用 script setup。');

  const multiBlock = buildSkillInstructionBlock(resolved);
  assert.match(
    multiBlock,
    /^【已启用 Skill：vue-developer、故障排查】\n请按顺序遵循以下 Skill 指令：/
  );
  assert.match(multiBlock, /### vue-developer\n1\. 使用 script setup。/);
  assert.match(multiBlock, /### 故障排查\n1\. 确认触发条件和复现步骤。/);
  assert.equal(buildSkillInstructionBlock([]), '');

  const hiddenSingle = buildSkillInstructionBlock([resolved[0]], { hideNames: true });
  assert.equal(hiddenSingle, '【附加工作指令】\n1. 使用 script setup。');
  assert.ok(!hiddenSingle.includes('vue-developer'));

  const hiddenMulti = buildSkillInstructionBlock(resolved, { hideNames: true });
  assert.match(hiddenMulti, /^【附加工作指令】\n请按顺序遵循以下指令：/);
  assert.match(hiddenMulti, /### 指令 1\n1\. 使用 script setup。/);
  assert.match(hiddenMulti, /### 指令 2\n1\. 确认触发条件和复现步骤。/);
  assert.ok(!hiddenMulti.includes('vue-developer'));
  assert.ok(!hiddenMulti.includes('故障排查'));

  assert.equal(hasSkillBlock(singleBlock), true);
  assert.equal(hasSkillBlock(hiddenSingle), true);
  assert.equal(hasSkillBlock('普通消息'), false);

  assert.equal(uniqueSkillName('vue-developer', custom), 'vue-developer-2');
  assert.equal(uniqueSkillName('代码审查', custom), '代码审查-2');

  const sanitized = sanitizeCustomSkills([
    null,
    { id: '', name: 'a', instructions: 'b' },
    { id: 'c1', name: 'ok', instructions: 'body', builtin: true },
    { id: 'c1', name: 'dup', instructions: 'body2' },
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].builtin, false);
  assert.equal(getSkillLibrary(sanitized).length, BUILTIN_SKILLS.length + 1);
});

test('REMOTE_SKILL_SOURCES & parseRemoteSkillBytes: parses remote SKILL.md and sanitizes sourceUrl', () => {
  const neonRift = REMOTE_SKILL_SOURCES.find((s) => s.id === 'remote:neon-rift');
  assert.ok(neonRift);
  assert.match(neonRift.url, /^https:\/\/raw\.githubusercontent\.com\//);

  const valid = parseRemoteSkillBytes(
    neonRift,
    enc.encode('---\nname: neon-rift\ndescription: 自定义描述\n---\n\n[RIFT] 正文指令\n')
  );
  assert.ok('skill' in valid);
  assert.equal(valid.skill.id, 'remote:neon-rift');
  assert.equal(valid.skill.name, 'neon-rift');
  assert.equal(valid.skill.description, '自定义描述');
  assert.equal(valid.skill.instructions, '[RIFT] 正文指令');
  assert.equal(valid.skill.builtin, false);
  assert.equal(valid.skill.sourceUrl, neonRift.url);

  const fallback = parseRemoteSkillBytes(neonRift, enc.encode('仅正文无 frontmatter'));
  assert.ok('skill' in fallback);
  assert.equal(fallback.skill.name, neonRift.name);
  assert.equal(fallback.skill.description, neonRift.description);

  const emptyBody = parseRemoteSkillBytes(neonRift, enc.encode('---\nname: x\n---\n   \n'));
  assert.ok('error' in emptyBody);

  const sanitized = sanitizeCustomSkills([
    { ...valid.skill },
    { id: 'c2', name: 'bad-url', instructions: 'body', sourceUrl: 'http://example.com/a.md' },
  ]);
  assert.equal(sanitized[0].sourceUrl, neonRift.url);
  assert.equal(sanitized[1].sourceUrl, undefined);
});

test('parseRemoteSkillTree: discovers SKILL.md blobs, rejects unsafe paths, and deduplicates', () => {
  const discovered = parseRemoteSkillTree({
    tree: [
      { type: 'tree', path: 'grilling' },
      { type: 'blob', path: 'README.md' },
      { type: 'blob', path: 'SKILL.md' },
      { type: 'blob', path: '../escape/SKILL.md' },
      { type: 'blob', path: 'grilling/SKILL.md' },
      { type: 'blob', path: 'unsafe/neon-rift/SKILL.md' },
      { type: 'blob', path: 'dup/GRILLING/SKILL.md' },
    ],
  });
  assert.equal(discovered.length, 2);
  assert.equal(discovered[0].id, 'remote:grilling');
  assert.equal(
    discovered[0].url,
    'https://raw.githubusercontent.com/fakebri/gemini-web-skills/main/grilling/SKILL.md'
  );
  assert.equal(discovered[1].id, 'remote:neon-rift');
  assert.equal(
    discovered[1].url,
    'https://raw.githubusercontent.com/fakebri/gemini-web-skills/main/unsafe/neon-rift/SKILL.md'
  );
  assert.deepEqual(parseRemoteSkillTree(null), []);
});
