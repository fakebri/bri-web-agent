import { before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { installDomEnv, type DomEnv } from './helpers/dom-env';

const ISLANDS_FIXTURE = `
<div data-test-id="chat-container" data-chat-container="" data-header-mode="default">
  <div role="tablist" aria-label="对话模式">
    <button role="tab" aria-selected="false">对话</button>
    <button role="tab" aria-selected="true" data-composite-item-active="">任务</button>
  </div>

  <div data-testid="chat-split-transcript-column">
    <div data-test-id="user-query" data-turn-id="turn-1">
      <div data-test-id="user-prompt-bubble">帮我检查最新代码</div>
    </div>
    <div data-test-id="model-response" data-testid="vega-assistant-turn-stack" data-turn-id="turn-1">
      <div data-testid="vega-response-bubble">已完成第一轮检查。</div>
    </div>

    <div data-test-id="user-query" data-turn-id="turn-2">
      <div data-test-id="user-prompt-bubble">继续修复</div>
    </div>
    <div data-test-id="model-response" data-testid="vega-assistant-turn-stack" data-turn-id="turn-2">
      <div data-testid="vega-response-bubble">正在等待确认执行。</div>
      <div data-testid="remy-elicitation-card">
        <h3>run_shell</h3>
        <button type="button">允许一次</button>
        <button type="button">拒绝</button>
      </div>
    </div>
  </div>

  <div class="composer">
    <div data-test-id="prompt-input" role="textbox" contenteditable="true" aria-multiline="true" aria-placeholder="描述任务"></div>
    <button data-test-id="bard-mode-menu-button" aria-label="已选模型：Neon" aria-expanded="false">Neon</button>
    <button data-test-id="send-button" type="submit" aria-label="发送消息">Send</button>
  </div>
</div>
`;

let env: DomEnv;
let dom: typeof import('../src/adapters/gemini-dom');
let health: typeof import('../src/adapters/health');

before(async () => {
  env = installDomEnv();
  dom = await import('../src/adapters/gemini-dom');
  health = await import('../src/adapters/health');
});

beforeEach(async () => {
  env.setHtml(ISLANDS_FIXTURE);
  dom.invalidateDomObservation();
  await env.flushMutations();
});

describe('Gemini Web Luminous/Islands UI compatibility', () => {
  it('detects chat root, prompt-input editor, send button, task tab, model responses, and approval card', () => {
    const obs = dom.collectDomObservation();
    assert.equal(obs.isTaskMode, true);
    assert.equal(obs.latestResponseCount, 2);
    assert.match(obs.latestResponseText, /正在等待确认执行/);
    assert.equal(obs.isGenerating, false);
    assert.ok(obs.approvalPrompt, 'inline elicitation approval card should be detected');
    assert.equal(obs.approvalPrompt!.toolName, 'run_shell');

    const editor = dom.getEditorElement();
    assert.ok(editor);
    assert.equal(editor!.getAttribute('data-test-id'), 'prompt-input');

    const sendBtn = dom.getSendButton();
    assert.ok(sendBtn);
    assert.equal(sendBtn!.getAttribute('data-test-id'), 'send-button');
  });

  it('switches from Chat tab to Task tab using role=tab aria-selected', () => {
    const tabs = document.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
    tabs[0].setAttribute('aria-selected', 'true');
    tabs[1].setAttribute('aria-selected', 'false');
    tabs[1].removeAttribute('data-composite-item-active');

    assert.equal(dom.isInTaskMode(), false);

    let clicked = false;
    tabs[1].addEventListener('click', () => {
      clicked = true;
      tabs[0].setAttribute('aria-selected', 'false');
      tabs[1].setAttribute('aria-selected', 'true');
    });

    assert.equal(dom.switchToTaskMode(), true);
    assert.equal(clicked, true);
    assert.equal(dom.isInTaskMode(), true);
  });

  it('detects streaming via stop-button and vega-typing-bubble, and errors via vega-error-bubble', () => {
    const chat = document.querySelector('[data-test-id="chat-container"]')!;
    const typing = document.createElement('div');
    typing.setAttribute('data-testid', 'vega-typing-bubble');
    typing.textContent = '...';
    chat.appendChild(typing);
    dom.invalidateDomObservation();
    assert.equal(dom.isGenerating(), true);

    typing.remove();
    const err = document.createElement('div');
    err.setAttribute('data-testid', 'vega-error-bubble');
    err.textContent = '出了点问题，请重试。';
    chat.appendChild(err);
    dom.invalidateDomObservation();
    assert.equal(dom.isGenerating(), false);
    const detectedErr = dom.detectErrorBanner();
    assert.match(detectedErr.text || '', /出了点问题/);
  });

  it('reports healthy DOM checks on the new Islands UI structure', () => {
    const report = health.runDomHealthCheck();
    const byId = new Map(report.items.map((i) => [i.id, i]));
    assert.equal(byId.get('chat_root')?.level, 'ok');
    assert.equal(byId.get('editor')?.level, 'ok');
    assert.equal(byId.get('send_button')?.level, 'ok');
    assert.equal(byId.get('task_toggle')?.level, 'ok');
    assert.equal(byId.get('responses')?.level, 'ok');
    assert.equal(byId.get('mode_menu')?.level, 'ok');
  });
});
