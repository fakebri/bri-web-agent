import test from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateGeminiTokens,
  extractProcessSessionStrings,
  parseHistoryTelemetry,
} from '../src/core/context-telemetry';

test('estimateGeminiTokens: calibrated ratios for CJK, English prose, code, and digits', () => {
  assert.equal(estimateGeminiTokens(''), 0);
  // 20 Chinese chars -> ~15 tokens (0.72/char)
  const zh = estimateGeminiTokens('这是一个用于校准中文分词估算的测试句子。');
  assert.ok(zh >= 12 && zh <= 18, `expected 12..18, got ${zh}`);

  // English sentence (~4.2 chars/token)
  const en = estimateGeminiTokens('The quick brown fox jumps over the lazy dog');
  assert.ok(en >= 8 && en <= 14, `expected 8..14, got ${en}`);

  // Dense JSON/code with digits scores higher than plain prose of same alpha length
  const code = estimateGeminiTokens('{"id": 12345678, "ok": true, "items": [1, 2, 3]}');
  assert.ok(code >= 18 && code <= 35, `expected 18..35, got ${code}`);
});

test('parseHistoryTelemetry: extracts structured hNvQHb turns without duplicating metadata', () => {
  const inner = [
    [
      [
        ['c_7679c0c524a1f66a', 'r_4c9373bc947a1065'],
        null,
        [['帮我重构鉴权模块并补充单元测试'], 2, null, 1, 'e6fa609c3fa255c0', null, 40],
        [
          [['rc_a497a02c69709b1c', ['已完成鉴权模块重构，所有 24 项单元测试全部通过。']]],
          null,
          null,
          'rc_a497a02c69709b1c',
          [
            [
              null,
              [],
              null,
              null,
              null,
              null,
              null,
              null,
              null,
              null,
              null,
              null,
              [null, null, null, '检查 src/auth.ts 边界条件与错误码'],
            ],
          ],
        ],
      ],
      [
        ['c_7679c0c524a1f66a', 'r_8a11223344556677'],
        null,
        [['再帮我检查一下性能开销'], 2],
        [[['rc_9988776655443322', ['性能分析完成，热路径延迟降低 35%。']]]],
      ],
    ],
  ];
  const raw = `)]}'\n\n999\n${JSON.stringify([['wrb.fr', 'hNvQHb', JSON.stringify(inner), null, null, null, 'generic']])}\n`;
  const res = parseHistoryTelemetry(raw);
  assert.ok(res);
  assert.equal(res.structured, true);
  assert.equal(res.turns, 2);
  assert.ok(res.tokens >= 40 && res.tokens <= 90, `expected 40..90, got ${res.tokens}`);
});

test('extractProcessSessionStrings: decodes Task Mode WebChannel base64 protobuf and filters noise', () => {
  // Real captured processSession chunk containing Chinese response + SWML/classifier noise
  const realChunk =
    '811\n[[1,["CgA="]],[4,["EnEIAzptCmsIABIUChJyXzRjOTM3M2JjOTQ3YTEwNjUiUSJPEigKEmNfNzY3OWMwYzUyNGExZjY2YRIScl80YzkzNzNiYzk0N2ExMDY1WiMKIemhueebruinhOiMg+S4jumqjOaUtua1geeoi+WHhuWkhw=="]],[6,["noop"]]]\n';
  const strs = extractProcessSessionStrings(realChunk);
  assert.ok(strs.length >= 1);
  assert.ok(
    strs.some((s) => s.includes('项目规范与验收流程准备')),
    `expected decoded Chinese step text, got: ${JSON.stringify(strs)}`
  );
  // Must not leak opaque IDs like c_7679... or r_4c93...
  assert.ok(strs.every((s) => !/^c_|^r_/.test(s)));
});
