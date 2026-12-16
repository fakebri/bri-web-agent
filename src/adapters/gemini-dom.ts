import { SELECTORS } from './selectors';
import { AgentConfig, DomObservation, TpsMetrics } from '../core/types';
import { getNormalizedMcpList } from '../core/state-machine';

export function isVisible(node: Element | null): node is HTMLElement {
  if (!node || !node.isConnected) return false;
  const style = getComputedStyle(node);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    return false;
  }
  const rect = node.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function findTaskModeButtons(): {
  taskBtn: HTMLButtonElement | null;
  chatBtn: HTMLButtonElement | null;
} {
  const toggle = document.querySelector(SELECTORS.taskToggleScope);
  const scope: ParentNode = toggle || document;
  const btns = Array.from(scope.querySelectorAll<HTMLButtonElement>('button[aria-pressed]'));
  let taskBtn: HTMLButtonElement | null = null;
  let chatBtn: HTMLButtonElement | null = null;
  for (const b of btns) {
    const txt = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
    if (/任务|\bTask\b/i.test(txt)) taskBtn = b;
    else if (/对话|\bChat\b/i.test(txt)) chatBtn = b;
  }
  return { taskBtn, chatBtn };
}

export function getEditorElement(): HTMLElement | null {
  for (const sel of SELECTORS.editors) {
    const el = document.querySelector(sel);
    if (isVisible(el)) return el;
  }
  return null;
}

export function getEditorText(editor: HTMLElement | null): string {
  if (!editor) return '';
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    return (editor.value || '').trim();
  }
  return (editor.innerText || editor.textContent || '').replace(/\u200B/g, '').trim();
}

export function isInTaskMode(): boolean {
  const { taskBtn, chatBtn } = findTaskModeButtons();
  if (taskBtn && isVisible(taskBtn)) {
    return taskBtn.getAttribute('aria-pressed') === 'true';
  }
  if (chatBtn && isVisible(chatBtn)) {
    return chatBtn.getAttribute('aria-pressed') !== 'true';
  }

  if (/^\/(tasks|agent|spark)(\/|$)/i.test(location.pathname)) {
    return true;
  }

  for (const sel of SELECTORS.taskDomHints) {
    if (document.querySelector(sel)) return true;
  }

  const editor = getEditorElement();
  if (editor) {
    const placeholder =
      (editor.getAttribute('data-placeholder') ||
        editor.getAttribute('aria-label') ||
        editor.getAttribute('placeholder') ||
        '') +
      ' ' +
      (editor.closest('rich-textarea')?.getAttribute('aria-label') || '');
    if (/@|skill|关联应用|tools|apps/i.test(placeholder)) {
      return true;
    }
  }

  const chatWin = document.querySelector(SELECTORS.chatRoot);
  if (chatWin) {
    const statusBadges = chatWin.querySelectorAll('[class*="status"], [class*="footer"], [class*="task"]');
    for (const el of statusBadges) {
      const txt = (el.textContent || '').trim();
      if (txt === '已完成' || txt === 'Completed' || txt === '已停止' || txt === 'Stopped') {
        return true;
      }
    }
  }

  return false;
}

export function switchToTaskMode(): boolean {
  const { taskBtn } = findTaskModeButtons();
  if (taskBtn && taskBtn.getAttribute('aria-pressed') !== 'true') {
    taskBtn.click();
    return true;
  }
  return false;
}

export function getStopButton(): HTMLButtonElement | null {
  for (const sel of SELECTORS.stopButtons) {
    const btn = document.querySelector<HTMLButtonElement>(sel);
    if (btn && isVisible(btn)) return btn;
  }
  const sendBtn = document.querySelector<HTMLButtonElement>('button.send-button');
  if (sendBtn && isVisible(sendBtn)) {
    const icon = sendBtn.querySelector('mat-icon');
    const iconName =
      icon?.getAttribute('fonticon') ||
      icon?.getAttribute('data-mat-icon-name') ||
      icon?.textContent ||
      '';
    if (/stop/i.test(iconName.trim())) return sendBtn;
  }
  return null;
}

export function getSendButton(): HTMLButtonElement | null {
  for (const sel of SELECTORS.sendButtons) {
    const btns = document.querySelectorAll<HTMLButtonElement>(sel);
    for (const btn of btns) {
      if (!isVisible(btn)) continue;
      if (btn.classList.contains('stop')) continue;
      const label = btn.getAttribute('aria-label') || '';
      if (/停止|Stop/i.test(label)) continue;
      return btn;
    }
  }
  return null;
}

export function isGenerating(): boolean {
  if (getStopButton()) return true;
  const chatWin = document.querySelector(SELECTORS.chatRoot) || document.body;
  if (!chatWin) return false;

  for (const sel of SELECTORS.busyIndicators) {
    const nodes = chatWin.querySelectorAll(sel);
    for (const n of nodes) {
      if (isVisible(n)) return true;
    }
  }
  return false;
}

export function getLatestModelResponseInfo(): { count: number; text: string } {
  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  if (!root) return { count: 0, text: '' };

  const candidates = root.querySelectorAll(SELECTORS.modelResponseNodes);
  const valid: string[] = [];

  for (const node of candidates) {
    if (node.closest(SELECTORS.userQueryAncestor)) continue;
    const txt = ((node as HTMLElement).innerText || node.textContent || '').trim();
    if (!txt) continue;
    valid.push(txt);
  }

  if (valid.length === 0) return { count: 0, text: '' };
  return { count: valid.length, text: valid[valid.length - 1] };
}

// ==================== Error & Retry Detection ====================

const ERROR_TEXT_RE =
  /(出了点问题|出现错误|发生错误|连接已断开|请求超时|something went wrong|an error occurred|network error|failed to generate|try again)/i;

export function findRetryButton(): HTMLButtonElement | null {
  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  if (!root) return null;
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).filter((b) =>
    isVisible(b)
  );
  for (let i = buttons.length - 1; i >= 0; i--) {
    const b = buttons[i];
    if (b.disabled || b.getAttribute('aria-disabled') === 'true') continue;
    const txt = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
    if (/^(重试|重新生成|再试一次|Retry|Try again|Regenerate)$/i.test(txt)) {
      return b;
    }
  }
  return null;
}

export function detectErrorBanner(): { text: string | null; hasRetryButton: boolean } {
  const retryBtn = findRetryButton();
  for (const sel of SELECTORS.errorBanners) {
    const nodes = document.querySelectorAll(sel);
    for (const n of nodes) {
      if (!isVisible(n)) continue;
      const txt = (n.innerText || n.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length < 300 && ERROR_TEXT_RE.test(txt)) {
        return { text: txt, hasRetryButton: Boolean(retryBtn) };
      }
    }
  }
  return { text: null, hasRetryButton: Boolean(retryBtn) };
}

// ==================== MCP / Tool Approval Card Detection ====================

const ALLOW_BTN_RE = /^(允许|确认|批准|同意|继续执行|始终允许|Allow|Approve|Confirm|Accept|Run|Allow once)$/i;
const DENY_BTN_RE = /^(拒绝|取消|不允许|Deny|Decline|Reject|Cancel|Block)$/i;

export interface ActiveApprovalCard {
  id: string;
  toolName: string;
  summary: string;
  allowBtn: HTMLButtonElement;
  denyBtn: HTMLButtonElement | null;
}

export function findActiveApprovalCard(): ActiveApprovalCard | null {
  const checked = new Set<Element>();

  for (const sel of SELECTORS.approvalContainers) {
    const containers = document.querySelectorAll(sel);
    for (const container of containers) {
      if (checked.has(container) || !isVisible(container)) continue;
      checked.add(container);

      const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).filter(
        (b) => isVisible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true'
      );
      if (buttons.length < 1) continue;

      let allowBtn: HTMLButtonElement | null = null;
      let denyBtn: HTMLButtonElement | null = null;

      for (const b of buttons) {
        const label = ((b.innerText || b.textContent || '').trim() || b.getAttribute('aria-label') || '').trim();
        if (!allowBtn && ALLOW_BTN_RE.test(label)) {
          allowBtn = b;
        } else if (!denyBtn && DENY_BTN_RE.test(label)) {
          denyBtn = b;
        }
      }

      // Require at least an Allow + Deny pair (or explicit Allow inside dialog/confirmation container)
      if (!allowBtn) continue;
      if (!denyBtn && !container.matches('[role="dialog"], mat-dialog-container, [class*="confirmation"], [class*="approval"], [class*="permission"]')) {
        continue;
      }

      const fullText = (container.innerText || container.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!fullText || fullText.length > 4000) continue;

      // Skip unrelated dialogs like settings/delete chat/sign out
      if (/删除对话|Delete chat|退出登录|Sign out|快捷键|Keyboard shortcuts/i.test(fullText)) {
        continue;
      }

      // Heuristic tool name extraction (heading / code tag / first meaningful line)
      const heading =
        container.querySelector('h1, h2, h3, h4, [class*="title"], code, pre')?.textContent?.trim() ||
        '';
      const toolName = (heading || fullText.slice(0, 60)).replace(/\s+/g, ' ').trim();
      const summary = fullText.slice(0, 360);
      const id = `${toolName.slice(0, 40)}::${summary.slice(0, 120)}`;

      return { id, toolName, summary, allowBtn, denyBtn };
    }
  }

  return null;
}

export function clickApprovalDecision(decision: 'allow' | 'deny'): boolean {
  const card = findActiveApprovalCard();
  if (!card) return false;
  if (decision === 'allow') {
    card.allowBtn.click();
    return true;
  }
  if (card.denyBtn) {
    card.denyBtn.click();
    return true;
  }
  return false;
}

// ==================== Prompt Injection & @MCP Mention ====================

function moveCaretToEnd(editor: HTMLElement): void {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {}
}

function insertTextIntoContentEditable(editor: HTMLElement, text: string, replaceAll: boolean): void {
  editor.focus();
  if (replaceAll) {
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {}
  } else {
    moveCaretToEnd(editor);
  }

  let ok = false;
  try {
    ok = document.execCommand('insertText', false, text);
  } catch {}

  if (!ok) {
    if (replaceAll) editor.textContent = '';
    const lines = text.split('\n');
    lines.forEach((line, idx) => {
      if (idx > 0 || replaceAll) {
        const p = document.createElement('p');
        p.textContent = line || '\u00A0';
        editor.appendChild(p);
      } else {
        editor.appendChild(document.createTextNode(line));
      }
    });
    moveCaretToEnd(editor);
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function findMatchingMentionOption(cleanName: string): HTMLElement | null {
  const needle = cleanName.toLowerCase().replace(/\s+/g, ' ');
  const containers = Array.from(document.querySelectorAll(SELECTORS.mentionContainers)).filter((c) =>
    isVisible(c)
  );

  let best: HTMLElement | null = null;
  let bestScore = 0;

  for (const container of containers) {
    const items = container.querySelectorAll<HTMLElement>(SELECTORS.mentionItems);
    for (const item of items) {
      if (!isVisible(item)) continue;
      if (item.getAttribute('aria-disabled') === 'true' || (item as HTMLButtonElement).disabled) {
        continue;
      }
      const txt = (item.innerText || item.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 120) continue;
      const lower = txt.toLowerCase();
      let score = 0;
      if (lower === needle || lower === `@${needle}`) score = 3;
      else if (lower.startsWith(needle) || lower.startsWith(`@${needle}`)) score = 2;
      else if (lower.includes(needle)) score = 1;

      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
  }
  return best;
}

let isReplayingSend = false;
let lastProjectDocsInjectedAt = 0;
let liveConfigGetter: (() => AgentConfig | null) | null = null;

export function buildProjectDocsInstruction(filesRaw: string): string {
  const files = (filesRaw || '')
    .split(/[,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (files.length === 0) return '';
  return `[Project Context] 若本次任务涉及本地项目目录，请先读取根目录下的 ${files.join('、')}（若存在）以了解项目规范与结构，再继续执行。`;
}

function getFirstTurnProjectDocsHint(cfg: AgentConfig | null, currentText: string): string {
  if (!cfg || !cfg.autoLoadProjectDocs) return '';
  if (currentText.includes('[Project Context]')) return '';
  if (getLatestModelResponseInfo().count > 0) return '';
  if (Date.now() - lastProjectDocsInjectedAt < 4000) return '';
  if (cfg.projectDocsScope === 'task_mode' && !isInTaskMode()) return '';
  return buildProjectDocsInstruction(cfg.projectDocFiles);
}

async function triggerNativeSend(editor: HTMLElement): Promise<void> {
  let sendBtn: HTMLButtonElement | null = null;
  for (let i = 0; i < 12; i++) {
    await sleep(80);
    const btn = getSendButton();
    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
      sendBtn = btn;
      break;
    }
  }

  if (sendBtn) {
    sendBtn.click();
    return;
  }

  editor.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
    })
  );
}

export async function fillAndSendPrompt(
  text: string,
  mcpMention: string,
  autoPickMention: boolean
): Promise<{ ok: boolean; error?: string; pickedMcps?: string[] }> {
  const editor = getEditorElement();
  if (!editor) {
    return { ok: false, error: '找不到聊天输入框' };
  }

  const existing = getEditorText(editor);
  if (existing.length > 0) {
    return { ok: false, error: 'INPUT_NOT_EMPTY' };
  }

  const mcpList = getNormalizedMcpList(mcpMention);
  let bodyText = (text || '').trim();
  const docsHint = getFirstTurnProjectDocsHint(liveConfigGetter ? liveConfigGetter() : null, bodyText);
  if (docsHint) {
    bodyText = bodyText ? `${bodyText}\n\n${docsHint}` : docsHint;
    lastProjectDocsInjectedAt = Date.now();
  }

  if (mcpList.length > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const mcpName of mcpList) {
        const escaped = mcpName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const dupRe = new RegExp(`^@${escaped}[\\s,，:：]*`, 'i');
        if (dupRe.test(bodyText)) {
          bodyText = bodyText.replace(dupRe, '').trim();
          changed = true;
        }
      }
    }
  }

  const pickedMcps: string[] = [];
  isReplayingSend = true;
  try {
    editor.focus();

    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const prefix = mcpList.length > 0 ? mcpList.map((n) => `@${n}`).join(' ') + ' ' : '';
      const fullText = `${prefix}${bodyText}`;
      const proto = Object.getPrototypeOf(editor);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editor, fullText);
      else editor.value = fullText;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (mcpList.length > 0 && autoPickMention) {
      for (let i = 0; i < mcpList.length; i++) {
        const mcpName = mcpList[i];
        const curTxt = getEditorText(editor);
        const leadingSpace = i > 0 && curTxt && !/\s$/.test(curTxt) ? ' ' : '';
        insertTextIntoContentEditable(editor, `${leadingSpace}@${mcpName}`, i === 0);
        editor.dispatchEvent(
          new KeyboardEvent('keyup', { key: mcpName.slice(-1) || '@', bubbles: true })
        );

        let picked = false;
        const deadline = Date.now() + 750;
        while (Date.now() < deadline) {
          const option = findMatchingMentionOption(mcpName);
          if (option) {
            option.click();
            picked = true;
            pickedMcps.push(mcpName);
            await sleep(180);
            break;
          }
          await sleep(50);
        }

        if (!picked) {
          insertTextIntoContentEditable(editor, ' ', false);
          await sleep(60);
        }
      }

      const curTxt = getEditorText(editor);
      const prefix = curTxt && !/\s$/.test(curTxt) ? ' ' : '';
      insertTextIntoContentEditable(editor, `${prefix}${bodyText}`, false);
    } else {
      const prefix = mcpList.length > 0 ? mcpList.map((n) => `@${n}`).join(' ') + ' ' : '';
      insertTextIntoContentEditable(editor, `${prefix}${bodyText}`, true);
    }

    await triggerNativeSend(editor);
    await sleep(120);
    return { ok: true, pickedMcps };
  } finally {
    isReplayingSend = false;
  }
}

async function augmentAndReplaySend(
  editor: HTMLElement,
  rawText: string,
  missingMcps: string[],
  autoPickMention: boolean,
  docsHint: string
): Promise<void> {
  isReplayingSend = true;
  try {
    if (docsHint) {
      lastProjectDocsInjectedAt = Date.now();
    }

    // Case 1: Only append project docs hint (preserves any existing mention chips)
    if (missingMcps.length === 0 && docsHint) {
      if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
        const nextVal = `${rawText}\n\n${docsHint}`;
        const proto = Object.getPrototypeOf(editor);
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(editor, nextVal);
        else editor.value = nextVal;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        editor.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        insertTextIntoContentEditable(editor, `\n\n${docsHint}`, false);
      }
      await triggerNativeSend(editor);
      await sleep(120);
      return;
    }

    // Case 2: Prepend missing @ MCP mentions (and optional project docs hint)
    const finalBody = docsHint ? `${rawText}\n\n${docsHint}` : rawText;
    editor.focus();

    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const prefix = missingMcps.map((n) => `@${n}`).join(' ') + ' ';
      const fullText = `${prefix}${finalBody}`;
      const proto = Object.getPrototypeOf(editor);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editor, fullText);
      else editor.value = fullText;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (autoPickMention) {
      for (let i = 0; i < missingMcps.length; i++) {
        const mcpName = missingMcps[i];
        const curTxt = getEditorText(editor);
        const leadingSpace = i > 0 && curTxt && !/\s$/.test(curTxt) ? ' ' : '';
        insertTextIntoContentEditable(editor, `${leadingSpace}@${mcpName}`, i === 0);
        editor.dispatchEvent(
          new KeyboardEvent('keyup', { key: mcpName.slice(-1) || '@', bubbles: true })
        );

        let picked = false;
        const deadline = Date.now() + 750;
        while (Date.now() < deadline) {
          const option = findMatchingMentionOption(mcpName);
          if (option) {
            option.click();
            picked = true;
            await sleep(180);
            break;
          }
          await sleep(50);
        }

        if (!picked) {
          insertTextIntoContentEditable(editor, ' ', false);
          await sleep(60);
        }
      }

      const curTxt = getEditorText(editor);
      const prefix = curTxt && !/\s$/.test(curTxt) ? ' ' : '';
      insertTextIntoContentEditable(editor, `${prefix}${finalBody}`, false);
    } else {
      const prefix = missingMcps.map((n) => `@${n}`).join(' ') + ' ';
      insertTextIntoContentEditable(editor, `${prefix}${finalBody}`, true);
    }

    await triggerNativeSend(editor);
    await sleep(120);
  } finally {
    isReplayingSend = false;
  }
}

export function installGlobalSendInterceptor(getConfig: () => AgentConfig | null): () => void {
  liveConfigGetter = getConfig;

  const tryIntercept = (e: Event): void => {
    if (isReplayingSend) return;
    const cfg = getConfig();
    if (!cfg) return;
    if (isGenerating()) return;

    const editor = getEditorElement();
    if (!editor) return;
    const rawText = getEditorText(editor);
    if (!rawText) return;

    const mcpList = getNormalizedMcpList(cfg.mcpMention);
    const editorLower = rawText.toLowerCase();
    const missingMcps = mcpList.filter((name) => {
      const lower = name.toLowerCase();
      return !editorLower.includes(`@${lower}`) && !editorLower.includes(lower);
    });

    const docsHint = getFirstTurnProjectDocsHint(cfg, rawText);
    if (missingMcps.length === 0 && !docsHint) return;

    e.preventDefault();
    e.stopPropagation();
    (e as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();

    void augmentAndReplaySend(editor, rawText, missingMcps, cfg.autoPickMention, docsHint);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isReplayingSend) return;
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) {
      return;
    }
    const editor = getEditorElement();
    if (!editor) return;
    const target = e.target as Node | null;
    if (!target || (target !== editor && !editor.contains(target))) return;
    // If @ mention autocomplete menu is open, let Enter pick the mention instead of sending
    if (extractVisibleMentionNames().length > 0) return;

    tryIntercept(e);
  };

  const onClick = (e: MouseEvent) => {
    if (isReplayingSend) return;
    const target = e.target as Element | null;
    if (!target) return;
    const btn = target.closest('button');
    if (!btn) return;
    const sendBtn = getSendButton();
    if (!sendBtn || btn !== sendBtn) return;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;

    tryIntercept(e);
  };

  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('click', onClick, true);

  return () => {
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('click', onClick, true);
  };
}

function extractVisibleMentionNames(): string[] {
  const containers = Array.from(document.querySelectorAll(SELECTORS.mentionContainers)).filter((c) =>
    isVisible(c)
  );
  const seen = new Set<string>();
  const names: string[] = [];
  const NOISE_EXACT_RE = /^(管理|设置|关闭|取消|更多|manage|settings|close|cancel|more|new|beta)$/i;
  const NOISE_PARTIAL_RE = /(查看所有|view all|browse all|管理扩展|manage extensions|探索|explore)/i;

  for (const container of containers) {
    const items = container.querySelectorAll<HTMLElement>(SELECTORS.mentionItems);
    for (const item of items) {
      if (!isVisible(item)) continue;
      if (item.getAttribute('aria-disabled') === 'true' || (item as HTMLButtonElement).disabled) {
        continue;
      }
      const primaryEl = item.querySelector<HTMLElement>(
        '[class*="title"], [class*="name"], [class*="label"], .mdc-list-item__primary-text, h3, h4, strong'
      );
      const rawText = primaryEl
        ? primaryEl.innerText || primaryEl.textContent || ''
        : (item.innerText || item.textContent || '').split(/\r?\n/)[0] || '';
      const clean = rawText
        .replace(/\u200B/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^@+/, '')
        .trim();

      if (!clean || clean.length < 2 || clean.length > 64) continue;
      if (NOISE_EXACT_RE.test(clean) || NOISE_PARTIAL_RE.test(clean)) continue;

      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      names.push(clean);
    }
  }
  return names;
}

function clearEditorContent(editor: HTMLElement): void {
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const proto = Object.getPrototypeOf(editor);
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(editor, '');
    else editor.value = '';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  editor.focus();
  let cleared = false;
  try {
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
      cleared = document.execCommand('delete', false);
    }
  } catch {}
  if (!cleared || getEditorText(editor).length > 0) {
    editor.textContent = '';
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

export async function discoverAvailableMcps(): Promise<{
  ok: boolean;
  tools: string[];
  error?: string;
}> {
  const alreadyVisible = extractVisibleMentionNames();
  if (alreadyVisible.length > 0) {
    return { ok: true, tools: alreadyVisible };
  }

  const editor = getEditorElement();
  if (!editor) {
    return { ok: false, tools: [], error: '找不到 Gemini 输入框' };
  }

  if (getEditorText(editor).length > 0) {
    return { ok: false, tools: [], error: '输入框有未发送内容，请清空后再获取工具列表' };
  }

  let tools: string[] = [];
  try {
    editor.focus();
    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const proto = Object.getPrototypeOf(editor);
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(editor, '@');
      else editor.value = '@';
      editor.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      insertTextIntoContentEditable(editor, '@', true);
    }
    editor.dispatchEvent(new KeyboardEvent('keyup', { key: '@', bubbles: true }));

    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      const found = extractVisibleMentionNames();
      if (found.length > 0) {
        await sleep(140);
        tools = extractVisibleMentionNames();
        break;
      }
      await sleep(60);
    }
  } finally {
    clearEditorContent(editor);
    editor.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: false })
    );
    await sleep(40);
  }

  if (tools.length === 0) {
    return {
      ok: false,
      tools: [],
      error: '未检测到 @ 工具菜单，请确认当前账号已开启扩展或 MCP',
    };
  }
  return { ok: true, tools };
}

let cachedCtxSig = '';
let cachedCtxRes: { tokens: number; turns: number; source: 'network' | 'dom' } = {
  tokens: 0,
  turns: 0,
  source: 'dom',
};
let cachedCtxAt = 0;

const networkCtxByPath = new Map<string, { tokens: number; turns: number; updatedAt: number }>();
let liveTps: TpsMetrics = {
  current: 0,
  max: 0,
  min: 0,
  avg: 0,
  samples: [],
  active: false,
  updatedAt: 0,
};
let lastNetworkTpsAt = 0;

// DOM-fallback TPS tracker (used only when no network stream telemetry arrives)
let domTpsLastTokens = 0;
let domTpsLastAt = 0;
let domTpsWasGen = false;

export function updateNetworkContext(pathname: string, tokens: number, turns: number): void {
  if (!pathname || !Number.isFinite(tokens) || tokens <= 0) return;
  const prev = networkCtxByPath.get(pathname);
  networkCtxByPath.set(pathname, {
    tokens: prev ? Math.max(prev.tokens, Math.round(tokens)) : Math.round(tokens),
    turns: Math.max(prev?.turns || 0, Math.round(turns || 0)),
    updatedAt: Date.now(),
  });
  cachedCtxAt = 0;
}

export function updateNetworkTps(next: Partial<TpsMetrics>): void {
  if (!next || typeof next !== 'object') return;
  lastNetworkTpsAt = Date.now();
  liveTps = {
    current: Number(next.current) || 0,
    max: Number(next.max) || 0,
    min: Number(next.min) || 0,
    avg: Number(next.avg) || 0,
    samples: Array.isArray(next.samples) ? next.samples.slice(-40) : liveTps.samples,
    active: Boolean(next.active),
    updatedAt: Number(next.updatedAt) || Date.now(),
  };
}

function sampleDomTpsFallback(generating: boolean, latestText: string): void {
  const now = Date.now();
  // Defer to real network stream TPS if active/recent
  if (now - lastNetworkTpsAt < 2500) return;

  const curTok = estimateTextTokens(latestText);
  if (generating) {
    if (!domTpsWasGen) {
      domTpsWasGen = true;
      domTpsLastTokens = curTok;
      domTpsLastAt = now;
      liveTps = { ...liveTps, active: true, updatedAt: now };
      return;
    }
    const dt = now - domTpsLastAt;
    const delta = curTok - domTpsLastTokens;
    if (delta > 0 && dt >= 450) {
      const inst = Math.min(300, (delta * 1000) / dt);
      const smoothed =
        liveTps.current > 0 && liveTps.active ? liveTps.current * 0.4 + inst * 0.6 : inst;
      const val = Math.round(smoothed * 10) / 10;
      const samples = [...liveTps.samples, val].slice(-40);
      const mx = Math.max(...samples);
      const mn = Math.min(...samples);
      const avg = samples.reduce((a, b) => a + b, 0) / samples.length;
      liveTps = {
        current: val,
        max: Math.round(mx * 10) / 10,
        min: Math.round(mn * 10) / 10,
        avg: Math.round(avg * 10) / 10,
        samples,
        active: true,
        updatedAt: now,
      };
      domTpsLastTokens = curTok;
      domTpsLastAt = now;
    } else if (curTok < domTpsLastTokens) {
      domTpsLastTokens = curTok;
      domTpsLastAt = now;
    }
  } else if (domTpsWasGen) {
    domTpsWasGen = false;
    liveTps = { ...liveTps, active: false, updatedAt: now };
  }
}

function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else if (code > 32) {
      other++;
    }
  }
  return Math.ceil(cjk * 1.0 + other / 3.8);
}

function estimateConversationContext(latestCount: number, latestLen: number): {
  tokens: number;
  turns: number;
  source: 'network' | 'dom';
} {
  const net = networkCtxByPath.get(location.pathname);
  const sig = `${location.pathname}:${latestCount}:${latestLen}:${net?.tokens || 0}`;
  const now = Date.now();
  if (sig === cachedCtxSig && now - cachedCtxAt < 2500) {
    return cachedCtxRes;
  }

  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  let domTokens = 0;
  let domTurns = latestCount;

  if (root) {
    const containers = root.querySelectorAll('conversation-container, .conversation-container');
    if (containers.length > 0) {
      for (const c of containers) {
        domTokens += estimateTextTokens(c.textContent || '');
      }
      domTurns = Math.max(containers.length, latestCount);
    } else {
      const userNodes = root.querySelectorAll('user-query, [data-test-id="user-query"]');
      const seen = new Set<Element>();
      for (const n of userNodes) {
        if (seen.has(n)) continue;
        seen.add(n);
        domTokens += estimateTextTokens(n.textContent || '');
      }
      const modelNodes = root.querySelectorAll(SELECTORS.modelResponseNodes);
      for (const n of modelNodes) {
        if (seen.has(n) || n.closest(SELECTORS.userQueryAncestor)) continue;
        let parent = n.parentElement;
        let nested = false;
        while (parent && parent !== root) {
          if (seen.has(parent)) {
            nested = true;
            break;
          }
          parent = parent.parentElement;
        }
        if (nested) continue;
        seen.add(n);
        domTokens += estimateTextTokens(n.textContent || '');
      }
      domTurns = Math.max(userNodes.length, latestCount);
    }
  }

  if (net && net.tokens > 0) {
    cachedCtxRes = {
      tokens: Math.max(net.tokens, domTokens),
      turns: Math.max(net.turns, domTurns),
      source: 'network',
    };
  } else {
    cachedCtxRes = {
      tokens: domTokens,
      turns: domTurns,
      source: 'dom',
    };
  }

  cachedCtxSig = sig;
  cachedCtxAt = now;
  return cachedCtxRes;
}

const SUBAGENT_RUNNING_STATUS_RE =
  /^(运行中|执行中|进行中|处理中|思考中|排队中|等待中|正在运行|正在执行|Running|In progress|Working|Active|Queued|Pending|Thinking|Waiting)$/i;

export function detectRunningSubagents(): number {
  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  if (!root) return 0;

  const cardSelector = SELECTORS.subagentCards.join(', ');
  const spinnerSelector = SELECTORS.subagentSpinners.join(', ');
  const candidates = Array.from(root.querySelectorAll<HTMLElement>(cardSelector));
  if (candidates.length === 0) return 0;

  const counted: HTMLElement[] = [];

  for (const card of candidates) {
    if (!isVisible(card)) continue;
    // Skip nested sub-elements if an outer card was already counted
    if (counted.some((outer) => outer.contains(card))) continue;

    // 1. Visible spinner / progress indicator inside the task/subagent card
    let active = false;
    const spinners = card.querySelectorAll(spinnerSelector);
    for (const sp of spinners) {
      if (isVisible(sp)) {
        active = true;
        break;
      }
    }

    // 2. Explicit short status chip/label inside the card (avoid matching long body text)
    if (!active) {
      const statusNodes = card.querySelectorAll<HTMLElement>(
        '[class*="status"], [class*="badge"], [class*="state"], [class*="chip"], [class*="subtitle"], [class*="meta"], span, mat-chip'
      );
      for (const node of statusNodes) {
        if (!isVisible(node) || node.children.length > 2) continue;
        const txt = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length <= 28 && SUBAGENT_RUNNING_STATUS_RE.test(txt)) {
          active = true;
          break;
        }
      }
    }

    if (active) {
      counted.push(card);
    }
  }

  return counted.length;
}

export function collectDomObservation(): DomObservation {
  const latest = getLatestModelResponseInfo();
  const generating = isGenerating();
  const runningSubagentsCount = detectRunningSubagents();
  sampleDomTpsFallback(generating, latest.text);
  const err = detectErrorBanner();
  const approval = findActiveApprovalCard();
  const ctx = estimateConversationContext(latest.count, latest.text.length);

  return {
    pathname: location.pathname,
    title: document.title || 'Gemini',
    url: location.href,
    isTaskMode: isInTaskMode(),
    isGenerating: generating,
    runningSubagentsCount,
    latestResponseCount: latest.count,
    latestResponseText: latest.text,
    contextTokens: ctx.tokens,
    contextTurns: ctx.turns,
    contextSource: ctx.source,
    tps: { ...liveTps, samples: [...liveTps.samples] },
    errorBannerText: err.text,
    hasRetryButton: err.hasRetryButton,
    approvalPrompt: approval
      ? {
          id: approval.id,
          toolName: approval.toolName,
          summary: approval.summary,
        }
      : null,
  };
}
