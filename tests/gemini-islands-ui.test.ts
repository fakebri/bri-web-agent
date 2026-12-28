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

describe('Luminous/Islands Task Mode thinking level unlock & Skill injection', () => {
  it('patches MODE_PICKER_HOST_REMY configs from CHAT configs and extracts model catalog', async () => {
    const modelLock = await import('../src/core/model-lock');

    const payload = [
      {
        data: {
          viewer: {
            bardModeConfigs: [
              {
                id: '56fdd199312815e2',
                modeCategory: 'MODE_CATEGORY_FAST',
                title: 'Helium',
                description: '日常帮助',
              },
              {
                id: 'e6fa609c3fa255c0',
                modeCategory: 'MODE_CATEGORY_PRO',
                title: 'Neon',
                description: '更深入的分析',
              },
            ],
            geminiModePolicy: {
              configs: [
                {
                  hosts: ['MODE_PICKER_HOST_CHAT'],
                  implicitThinkingLevel: null,
                  modeConfig: {
                    modeCategory: 'MODE_CATEGORY_PRO',
                    modeVariantId: null,
                    title: 'Neon',
                    thinkingLevelMenuDisplayStyle: 'THINKING_LEVEL_MENU_DISPLAY_STYLE_EXPANDABLE',
                    thinkingLevelMenuHeaderTitle: '思考等级',
                  },
                  thinkingLevelConfigs: [
                    {
                      thinkingLevel: 'THINKING_LEVEL_STANDARD',
                      title: '低',
                      disabledFeatureGates: [],
                    },
                    {
                      thinkingLevel: 'THINKING_LEVEL_MEDIUM',
                      title: '中',
                      disabledFeatureGates: [],
                    },
                    {
                      thinkingLevel: 'THINKING_LEVEL_EXTENDED',
                      title: '高',
                      disabledFeatureGates: [],
                    },
                  ],
                },
                {
                  hosts: ['MODE_PICKER_HOST_REMY'],
                  implicitThinkingLevel: 'THINKING_LEVEL_STANDARD',
                  modeConfig: {
                    modeCategory: 'MODE_CATEGORY_PRO',
                    modeVariantId: null,
                    title: 'Neon',
                    thinkingLevelMenuDisplayStyle: 'THINKING_LEVEL_MENU_DISPLAY_STYLE_FLAT',
                    thinkingLevelMenuHeaderTitle: null,
                  },
                  thinkingLevelConfigs: [
                    {
                      thinkingLevel: 'THINKING_LEVEL_STANDARD',
                      title: '低',
                      disabledFeatureGates: [],
                    },
                  ],
                },
              ],
            },
          },
        },
      },
    ];

    // Simulate a partial SSR Relay preload chunk missing its trailing `]` (like models:0 Script #3)
    const partialChunk = JSON.stringify(payload).slice(0, -1);
    const patched = modelLock.patchGeminiModePolicyInText(partialChunk);
    assert.equal(patched.modified, true);
    assert.equal(patched.catalog.length, 2);
    assert.equal(patched.catalog[1].id, 'e6fa609c3fa255c0');
    assert.equal(patched.catalog[1].label, 'Neon');

    const reparsed = JSON.parse(patched.text + ']');
    const remyCfg = reparsed[0].data.viewer.geminiModePolicy.configs[1];
    assert.equal(remyCfg.implicitThinkingLevel, null);
    assert.equal(
      remyCfg.modeConfig.thinkingLevelMenuDisplayStyle,
      'THINKING_LEVEL_MENU_DISPLAY_STYLE_EXPANDABLE'
    );
    assert.equal(remyCfg.modeConfig.thinkingLevelMenuHeaderTitle, '思考等级');
    assert.equal(remyCfg.thinkingLevelConfigs.length, 3);
    assert.deepEqual(
      remyCfg.thinkingLevelConfigs.map((c: any) => c.thinkingLevel),
      ['THINKING_LEVEL_STANDARD', 'THINKING_LEVEL_MEDIUM', 'THINKING_LEVEL_EXTENDED']
    );
  });

  it('injects enabled Skill instructions into Lexical prompt-input on Enter even when an unrelated [role=menu] is visible', async () => {
    const { DEFAULT_CONFIG } = await import('../src/core/types');
    const editor = dom.getEditorElement()!;
    const sendBtn = dom.getSendButton()!;

    // Place an unrelated visible [role="menu"] in the DOM to verify it does not block Enter interception
    const strayMenu = document.createElement('div');
    strayMenu.setAttribute('role', 'menu');
    const strayItem = document.createElement('div');
    strayItem.setAttribute('role', 'menuitem');
    strayItem.textContent = 'Export to Docs';
    strayMenu.appendChild(strayItem);
    document.body.appendChild(strayMenu);

    // Simulate Lexical's <p><span data-lexical-text="true">...</span></p> + synchronous PASTE_COMMAND handler
    editor.innerHTML = '<p><span data-lexical-text="true">帮我审查这段代码</span></p>';
    let pastedViaEvent = false;
    editor.addEventListener('paste', (ev: Event) => {
      const ce = ev as ClipboardEvent;
      const text = ce.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      ev.preventDefault();
      pastedViaEvent = true;
      const p = document.createElement('p');
      p.textContent = text;
      editor.appendChild(p);
    });

    let submittedText = '';
    sendBtn.addEventListener('click', () => {
      submittedText = dom.getEditorText(editor);
    });

    const cfg = {
      ...DEFAULT_CONFIG,
      enabledSkillIds: ['code-review'],
      customSkills: [
        {
          id: 'code-review',
          name: 'Code Review',
          slug: 'review',
          description: 'Review code carefully',
          instructions: '请逐行检查安全性与边界条件。',
          enabled: true,
        },
      ],
    };

    const cleanup = dom.installGlobalSendInterceptor(() => cfg);
    try {
      const enterEvt = new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(enterEvt);
      assert.equal(enterEvt.defaultPrevented, true, 'Enter should be intercepted to inject skills');

      // Wait for augmentAndReplaySend -> triggerNativeSend
      await new Promise((r) => setTimeout(r, 260));
      assert.match(submittedText, /帮我审查这段代码/);
      assert.match(submittedText, /请逐行检查安全性与边界条件/);
      // If JSDOM supports DataTransfer + ClipboardEvent, paste path should have been used
      if (typeof DataTransfer !== 'undefined' && typeof ClipboardEvent !== 'undefined') {
        assert.equal(pastedViaEvent, true);
      }
    } finally {
      cleanup();
      strayMenu.remove();
    }
  });
});

describe('Long-chat offscreen virtualization (applyLongChatPerfOpt)', () => {
  it('virtualizes older settled turns while keeping the last 2 turns, streaming turns, and approval cards rendered', () => {
    env.setHtml(`
      <div data-test-id="chat-container">
        <div data-testid="chat-split-transcript-column">
          <div data-test-id="user-query" id="uq-1">Q1</div>
          <div data-test-id="model-response" data-turn-status="settled" id="mr-1">A1</div>

          <div data-test-id="user-query" id="uq-2">Q2</div>
          <div data-test-id="model-response" data-turn-status="settled" id="mr-2">
            A2
            <div data-testid="remy-elicitation-card"><button>允许一次</button></div>
          </div>

          <div data-test-id="user-query" id="uq-3">Q3</div>
          <div data-test-id="model-response" data-turn-status="settled" id="mr-3">A3</div>

          <div data-test-id="user-query" id="uq-4">Q4</div>
          <div data-test-id="model-response" data-turn-status="streaming" id="mr-4">A4...</div>
        </div>
      </div>
    `);
    dom.invalidateDomObservation();

    dom.applyLongChatPerfOpt(true);
    try {
      const styleEl = document.getElementById('gwa-long-chat-perf-style');
      assert.ok(styleEl, 'long-chat style element should be mounted');
      assert.match(styleEl!.textContent || '', /data-gwa-recent-turn/);

      // Turn 1 (old & settled): virtualized (NOT stamped)
      assert.equal(document.getElementById('uq-1')!.hasAttribute('data-gwa-recent-turn'), false);
      assert.equal(document.getElementById('mr-1')!.hasAttribute('data-gwa-recent-turn'), false);

      // Turn 2 user query is old (virtualized), but mr-2 hosts an elicitation card so it stays protected
      assert.equal(document.getElementById('uq-2')!.hasAttribute('data-gwa-recent-turn'), false);
      assert.equal(document.getElementById('mr-2')!.getAttribute('data-gwa-recent-turn'), '1');

      // Turns 3 & 4 (last 2 turns): protected from content-visibility skipping
      assert.equal(document.getElementById('uq-3')!.getAttribute('data-gwa-recent-turn'), '1');
      assert.equal(document.getElementById('mr-3')!.getAttribute('data-gwa-recent-turn'), '1');
      assert.equal(document.getElementById('uq-4')!.getAttribute('data-gwa-recent-turn'), '1');
      assert.equal(document.getElementById('mr-4')!.getAttribute('data-gwa-recent-turn'), '1');
    } finally {
      dom.applyLongChatPerfOpt(false);
    }

    assert.equal(document.getElementById('gwa-long-chat-perf-style'), null);
    assert.equal(document.querySelectorAll('[data-gwa-recent-turn]').length, 0);
  });
});
