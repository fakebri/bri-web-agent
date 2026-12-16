import { before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { installDomEnv, type DomEnv } from './helpers/dom-env';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = readFileSync(join(here, 'fixtures', 'gemini-task-turn.html'), 'utf8');

let env: DomEnv;
let dom: typeof import('../src/adapters/gemini-dom');

before(async () => {
  env = installDomEnv();
  dom = await import('../src/adapters/gemini-dom');
});

beforeEach(async () => {
  env.setHtml(FIXTURE);
  dom.invalidateDomObservation();
  await env.flushMutations();
});

describe('gemini-dom: observation from fixture', () => {
  it('reads task mode, latest turn, todo text and the approval card', () => {
    const obs = dom.collectDomObservation();
    assert.equal(obs.isTaskMode, true);
    assert.equal(obs.latestResponseCount, 2);
    assert.match(obs.latestResponseText, /重写序列化/);
    assert.equal(obs.isGenerating, false);
    assert.ok(obs.approvalPrompt, 'approval card detected');
    assert.equal(obs.approvalPrompt!.toolName, 'run_command');
    assert.match(obs.approvalPrompt!.rawText || '', /npm test/);
  });

  it('strips <pre> code from the signal text so quoted control tokens never trigger', () => {
    const obs = dom.collectDomObservation();
    assert.match(obs.latestResponseText, /\[GOAL_DONE\]/);
    assert.doesNotMatch(obs.latestSignalText || '', /\[GOAL_DONE\]/);
  });
});

describe('gemini-dom: mutation-driven observation cache', () => {
  it('skips DOM rescans while the page is unchanged', async () => {
    dom.collectDomObservation(); // fills the cache
    await env.flushMutations();

    const doc = env.document as Document & { querySelectorAll: Document['querySelectorAll'] };
    const orig = doc.querySelectorAll.bind(doc);
    let scans = 0;
    doc.querySelectorAll = ((sel: string) => {
      scans++;
      return orig(sel);
    }) as Document['querySelectorAll'];
    try {
      for (let i = 0; i < 5; i++) dom.collectDomObservation();
      assert.equal(scans, 0, 'no document-wide scans on a clean page');
      // Sanity: an invalidated page does scan (proves the counter works)
      dom.invalidateDomObservation();
      dom.collectDomObservation();
      assert.ok(scans > 0, 'dirty page rescans');
    } finally {
      doc.querySelectorAll = orig;
    }
  });

  it('rescans after a DOM mutation and reflects the new content', async () => {
    const first = dom.collectDomObservation();
    assert.doesNotMatch(first.latestResponseText, /新增内容/);
    const latest = env.document.getElementById('latest')!;
    const p = env.document.createElement('p');
    p.textContent = '新增内容';
    latest.appendChild(p);
    await env.flushMutations();
    const second = dom.collectDomObservation();
    assert.match(second.latestResponseText, /新增内容/);
  });

  it('notices the approval card disappearing', async () => {
    assert.ok(dom.collectDomObservation().approvalPrompt);
    env.document.getElementById('approval')!.remove();
    await env.flushMutations();
    assert.equal(dom.collectDomObservation().approvalPrompt, null);
  });
});

describe('health self-check', () => {
  it('reports selectors found on a healthy fixture and flags a broken page', async () => {
    const health = await import('../src/adapters/health');
    const ok = health.runDomHealthCheck();
    const byId = Object.fromEntries(ok.items.map((i) => [i.id, i]));
    assert.equal(byId.chat_root.level, 'ok');
    assert.equal(byId.editor.level, 'ok');
    assert.equal(byId.send_button.level, 'ok');
    assert.equal(byId.task_toggle.level, 'ok');
    assert.equal(byId.responses.level, 'ok');
    assert.equal(byId.main_bridge.level, 'fail', 'no bridge message yet');

    health.markMainBridgeSeen();
    health.markNetworkTelemetrySeen();
    const bridged = Object.fromEntries(health.runDomHealthCheck().items.map((i) => [i.id, i]));
    assert.equal(bridged.main_bridge.level, 'ok');
    assert.equal(bridged.net_telemetry.level, 'ok');

    // Simulate a Gemini redesign that renamed the chat container and editor
    env.setHtml('<div class="new-chat-shell"><div class="new-editor"></div></div>');
    await env.flushMutations();
    const broken = Object.fromEntries(health.runDomHealthCheck().items.map((i) => [i.id, i]));
    assert.equal(broken.chat_root.level, 'fail');
    assert.equal(broken.editor.level, 'fail');
    assert.equal(broken.send_button.level, 'fail');
  });
});

describe('gemini-dom: heartbeat text dedupe', () => {
  it('sends the full text once, then omits it while unchanged', async () => {
    dom.forceFullTextOnNextHeartbeat();
    const a = dom.collectHeartbeatObservation();
    assert.ok(a.latestResponseText.length > 0);
    assert.notEqual(a.textUnchanged, true);

    const b = dom.collectHeartbeatObservation();
    assert.equal(b.textUnchanged, true);
    assert.equal(b.latestResponseText, '');

    // Text changes -> full text again
    env.document.getElementById('latest')!.appendChild(env.document.createTextNode('更多输出'));
    await env.flushMutations();
    const c = dom.collectHeartbeatObservation();
    assert.notEqual(c.textUnchanged, true);
    assert.match(c.latestResponseText, /更多输出/);
  });

  it('resends the full text after a forced reset (e.g. service worker reconnect)', () => {
    dom.collectHeartbeatObservation();
    dom.forceFullTextOnNextHeartbeat();
    const d = dom.collectHeartbeatObservation();
    assert.notEqual(d.textUnchanged, true);
    assert.ok(d.latestResponseText.length > 0);
  });
});
