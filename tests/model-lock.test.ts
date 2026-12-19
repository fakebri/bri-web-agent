import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractModelIdFromOptionTestId,
  formatMenuItemModelLabel,
  hasAnyModelLock,
  mergeModelCatalog,
  parseModelCatalogFromOtAQ7b,
  resolveTargetModelId,
  setBothModelLocks,
  updateModelLockPref,
} from '../src/core/model-lock';

describe('model-lock: catalog parsing & lock resolution', () => {
  it('parses valid model options from otAQ7b inner[15] and deduplicates', () => {
    const inner: unknown[] = [];
    inner[15] = [
      ['8c46e95b1a07cecc', '自动', '根据需求调整回答'],
      ['56fdd199312815e2', '氦', '氦'],
      ['e6fa609c3fa255c0', 'Neon', 'Neon'],
      ['e6fa609c3fa255c0', 'Neon Dup', 'dup'],
      ['not-hex!', 'Bad', 'skip'],
      ['95a4c0abcba24364', 'Carbon', 'Carbon'],
    ];
    assert.deepEqual(parseModelCatalogFromOtAQ7b(inner), [
      { id: '8c46e95b1a07cecc', label: '自动', desc: '根据需求调整回答' },
      { id: '56fdd199312815e2', label: '氦' },
      { id: 'e6fa609c3fa255c0', label: 'Neon' },
      { id: '95a4c0abcba24364', label: 'Carbon' },
    ]);
  });

  it('merges catalogs while preserving descriptions', () => {
    const merged = mergeModelCatalog(
      [{ id: '8c46e95b1a07cecc', label: '自动', desc: '根据需求调整回答' }],
      [
        { id: '8c46e95b1a07cecc', label: '自动' },
        { id: '95a4c0abcba24364', label: 'Carbon' },
      ]
    );
    assert.deepEqual(merged, [
      { id: '8c46e95b1a07cecc', label: '自动', desc: '根据需求调整回答' },
      { id: '95a4c0abcba24364', label: 'Carbon' },
    ]);
  });

  it('tracks separate chat/task model locks and returns null when both are unlocked', () => {
    let lock = updateModelLockPref(null, 'chat', 'e6fa609c3fa255c0', 'Neon');
    assert.equal(hasAnyModelLock(lock), true);
    assert.equal(resolveTargetModelId(lock, false), 'e6fa609c3fa255c0');
    assert.equal(resolveTargetModelId(lock, true), null);

    lock = updateModelLockPref(lock, 'task', '95a4c0abcba24364', 'Carbon');
    assert.equal(resolveTargetModelId(lock, false), 'e6fa609c3fa255c0');
    assert.equal(resolveTargetModelId(lock, true), '95a4c0abcba24364');
    assert.equal(lock?.chatModelLabel, 'Neon');
    assert.equal(lock?.taskModelLabel, 'Carbon');

    lock = updateModelLockPref(lock, 'chat', null);
    assert.equal(resolveTargetModelId(lock, false), null);
    assert.equal(resolveTargetModelId(lock, true), '95a4c0abcba24364');

    lock = updateModelLockPref(lock, 'task', '');
    assert.equal(lock, null);

    const both = setBothModelLocks('95a4c0abcba24364', 'Carbon');
    assert.equal(both?.chatModelId, '95a4c0abcba24364');
    assert.equal(both?.taskModelId, '95a4c0abcba24364');
    assert.equal(both?.chatModelLabel, 'Carbon');
    assert.equal(both?.taskModelLabel, 'Carbon');
    assert.equal(setBothModelLocks(null), null);
  });

  it('extracts model IDs from bard-mode-option test ids and formats labels', () => {
    assert.equal(
      extractModelIdFromOptionTestId('bard-mode-option-95a4c0abcba24364'),
      '95a4c0abcba24364'
    );
    assert.equal(extractModelIdFromOptionTestId('local-images-files-uploader-button'), null);
    assert.equal(formatMenuItemModelLabel('日常帮助 氦新', '56fdd199312815e2'), '氦');
    assert.equal(formatMenuItemModelLabel('更深入的分析 Neon', 'e6fa609c3fa255c0'), 'Neon');
    assert.equal(formatMenuItemModelLabel('代码和复杂工作 Carbon', '95a4c0abcba24364'), 'Carbon');
  });
});
