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
describe('v1.0.1: browser interaction regressions', () => {
  it('ignores persistent authorization and rejects replaced or modified cards', async () => {
    const card = dom.findActiveApprovalCard()!;
    assert.equal(card.allowBtn?.textContent, 'Allow once');
    const box = document.getElementById('approval')!;
    let count = 0;
    card.allowBtn!.addEventListener('click', () => {
      count++;
      box.remove();
    });
    box.querySelector('div')!.textContent = 'a'.repeat(4500) + ' END';
    const updated = dom.findActiveApprovalCard()!;
    assert.ok(updated.rawText.includes('END'));
    assert.notEqual(updated.id, card.id);
    assert.equal(await dom.clickApprovalDecision('allow', card.id, location.pathname), false);
    assert.equal(await dom.clickApprovalDecision('allow', updated.id, '/app/other'), false);
    assert.equal(await dom.clickApprovalDecision('allow', updated.id, location.pathname), true);
    assert.equal(count, 1);
    env.setHtml(FIXTURE);
    assert.notEqual(dom.findActiveApprovalCard()?.id, card.id);
    const reloaded = dom.findActiveApprovalCard()!;
    reloaded.allowBtn!.remove();
    const alwaysOnly = dom.findActiveApprovalCard()!;
    assert.equal(alwaysOnly.allowBtn, null);
    assert.equal(
      await dom.clickApprovalDecision('allow', alwaysOnly.id, location.pathname, 'allow_once'),
      false
    );
    assert.equal(
      await dom.clickApprovalDecision('allow', alwaysOnly.id, location.pathname, 'allow_session'),
      false
    );
    alwaysOnly.allowButtons.always!.remove();
    assert.equal(dom.findActiveApprovalCard(), null);
  });
  it('selects configured approval button action with safe downward fallbacks', async () => {
    const mount = (labels: string[]) => {
      env.setHtml(
        `<div role="dialog" id="approval"><h3>run_command</h3><div>{"command":"npm test"}</div>${labels
          .map((l) => `<button>${l}</button>`)
          .join('')}</div>`
      );
      const clicked: string[] = [];
      const box = document.getElementById('approval')!;
      box.querySelectorAll('button').forEach((btn) => {
        btn.addEventListener('click', () => {
          clicked.push(btn.textContent || '');
          box.remove();
        });
      });
      return clicked;
    };

    for (const [action, expected] of [
      ['allow_once', '允许一次'],
      ['allow_session', '本会话始终允许'],
      ['always_allow', '始终允许'],
    ] as const) {
      const clicked = mount(['始终允许', '本会话始终允许', '允许一次', '拒绝']);
      const card = dom.findActiveApprovalCard()!;
      assert.equal(
        await dom.clickApprovalDecision('allow', card.id, location.pathname, action),
        true
      );
      assert.deepEqual(clicked, [expected]);
    }

    // English labels with whitespace wrapping
    const enClicked = mount([
      'Always allow',
      'Always allow\nin this session',
      'Allow once',
      'Deny',
    ]);
    const enCard = dom.findActiveApprovalCard()!;
    assert.equal(
      await dom.clickApprovalDecision('allow', enCard.id, location.pathname, 'allow_session'),
      true
    );
    assert.deepEqual(enClicked, ['Always allow\nin this session']);

    // Downward fallback: session -> once, always -> session; never escalate upward
    const fallbackOnce = mount(['始终允许', '允许一次', '拒绝']);
    const fallbackOnceCard = dom.findActiveApprovalCard()!;
    assert.equal(
      await dom.clickApprovalDecision(
        'allow',
        fallbackOnceCard.id,
        location.pathname,
        'allow_session'
      ),
      true
    );
    assert.deepEqual(fallbackOnce, ['允许一次']);

    const fallbackSession = mount(['本会话始终允许', '允许一次', '拒绝']);
    const fallbackSessionCard = dom.findActiveApprovalCard()!;
    assert.equal(
      await dom.clickApprovalDecision(
        'allow',
        fallbackSessionCard.id,
        location.pathname,
        'always_allow'
      ),
      true
    );
    assert.deepEqual(fallbackSession, ['本会话始终允许']);

    const sessionOnly = mount(['本会话始终允许', '拒绝']);
    const sessionOnlyCard = dom.findActiveApprovalCard()!;
    assert.equal(sessionOnlyCard.allowBtn, null);
    assert.equal(
      await dom.clickApprovalDecision('allow', sessionOnlyCard.id, location.pathname, 'allow_once'),
      false
    );
    assert.deepEqual(sessionOnly, []);
  });
  it('Escape keyup never reopens slash commands', async () => {
    const { installSlashCommandMenu } = await import('../src/adapters/slash-menu');
    const menu = installSlashCommandMenu();
    try {
      const editor = dom.getEditorElement()!;
      for (const text of ['/', '/te', '/goal /']) {
        editor.innerText = text;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(menu.isOpen(), true);
        for (const type of ['keydown', 'keyup']) {
          editor.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', bubbles: true }));
          assert.equal(menu.isOpen(), false);
        }
        assert.equal(editor.innerText, text);
      }
    } finally {
      menu.destroy();
    }
  });
  it('retains real samples across empty network finish frames', () => {
    dom.updateNetworkTps({
      current: 12,
      min: 10,
      max: 12,
      avg: 11,
      samples: [10, 12],
      active: true,
    });
    dom.updateNetworkTps({ current: 0, min: 0, max: 0, avg: 0, samples: [], active: false });
    const tps = dom.collectDomObservation().tps;
    assert.deepEqual(tps.samples, [10, 12]);
    assert.equal(tps.avg, 11);
    assert.equal(tps.active, false);
  });
  it('checks cancellation after filling and before the click', async () => {
    env.setHtml(
      '<textarea aria-label="editor"></textarea><button class="send-button">send</button>'
    );
    let valid = true;
    let clicks = 0;
    document.querySelector('button')!.addEventListener('click', () => {
      clicks++;
    });
    const pending = dom.fillAndSendPrompt('example', '', false, () => valid);
    valid = false;
    assert.equal((await pending).ok, false);
    assert.equal(clicks, 0);
  });
  it('only confirms an actual new user message or a cleared editor with generation', async () => {
    env.setHtml(
      '<textarea aria-label="editor"></textarea><button class="send-button">send</button>'
    );
    document.querySelector('button')!.addEventListener('click', () => {
      const el = document.createElement('user-query');
      el.textContent = 'example';
      document.body.appendChild(el);
    });
    assert.equal((await dom.fillAndSendPrompt('example', '', false)).ok, true);
  });
  it('does not confirm an ignored click', async (t) => {
    env.setHtml(
      '<textarea aria-label="editor"></textarea><button class="send-button">send</button>'
    );
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const result = dom.fillAndSendPrompt('example', '', false);
    for (let n = 0; n < 46; n++) {
      t.mock.timers.tick(150);
      await Promise.resolve();
    }
    assert.equal((await result).error, 'UNCONFIRMED');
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
