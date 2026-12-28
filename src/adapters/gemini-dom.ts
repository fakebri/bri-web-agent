import { SELECTORS } from './selectors';
import type {
  AgentConfig,
  ApprovalClickAction,
  DomObservation,
  TabModeOverrides,
  TpsMetrics,
} from '../core/types';
import {
  buildManualModeDirective,
  detectSubagentWaitFromTurnTexts,
  getNormalizedMcpList,
} from '../core/state-machine';
import { parseLeadingSlashCommands, slashCommandsToOverrides } from '../core/slash-commands';
import {
  buildSkillInstructionBlock,
  getSkillLibrary,
  hasSkillBlock,
  mergeSkillIds,
  resolveSkills,
} from '../core/skills';
import { estimateGeminiTokens } from '../core/context-telemetry';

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

export function isModeButtonSelected(btn: Element | null): boolean {
  if (!btn) return false;
  return (
    btn.getAttribute('aria-pressed') === 'true' ||
    btn.getAttribute('aria-selected') === 'true' ||
    btn.getAttribute('data-pressed') === 'true' ||
    btn.hasAttribute('data-composite-item-active')
  );
}

export function findTaskModeButtons(): {
  taskBtn: HTMLButtonElement | null;
  chatBtn: HTMLButtonElement | null;
} {
  const scopes: ParentNode[] = Array.from(document.querySelectorAll(SELECTORS.taskToggleScope));
  if (scopes.length === 0) scopes.push(document);

  let fallbackTask: HTMLButtonElement | null = null;
  let fallbackChat: HTMLButtonElement | null = null;
  const btnSel = 'button[aria-pressed], button[role="tab"], [role="tab"]';

  for (const scope of scopes) {
    const btns = Array.from(scope.querySelectorAll<HTMLButtonElement>(btnSel));
    let taskBtn: HTMLButtonElement | null = null;
    let chatBtn: HTMLButtonElement | null = null;
    for (const b of btns) {
      const txt = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
      if (/^(?:任务|Task)$/i.test(txt) || /任务|\bTask\b/i.test(txt)) taskBtn = b;
      else if (/^(?:对话|Chat)$/i.test(txt) || /对话|\bChat\b/i.test(txt)) chatBtn = b;
    }
    if (taskBtn && chatBtn) return { taskBtn, chatBtn };
    if (!fallbackTask && taskBtn) fallbackTask = taskBtn;
    if (!fallbackChat && chatBtn) fallbackChat = chatBtn;
  }

  if (fallbackTask || fallbackChat) {
    return { taskBtn: fallbackTask, chatBtn: fallbackChat };
  }

  const allBtns = Array.from(document.querySelectorAll<HTMLButtonElement>(btnSel));
  for (const b of allBtns) {
    const txt = ((b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '')).trim();
    if (!fallbackTask && /任务|\bTask\b/i.test(txt)) fallbackTask = b;
    else if (!fallbackChat && /对话|\bChat\b/i.test(txt)) fallbackChat = b;
  }
  return { taskBtn: fallbackTask, chatBtn: fallbackChat };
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
    return isModeButtonSelected(taskBtn);
  }
  if (chatBtn && isVisible(chatBtn)) {
    return !isModeButtonSelected(chatBtn);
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
        editor.getAttribute('aria-placeholder') ||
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
    const statusBadges = chatWin.querySelectorAll(
      '[class*="status"], [class*="footer"], [class*="task"]'
    );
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
  if (taskBtn && !isModeButtonSelected(taskBtn)) {
    taskBtn.click();
    return true;
  }
  return false;
}

/**
 * Open a fresh Gemini conversation (used when handing off a full context).
 * Prefers clicking the in-app New Chat button (SPA navigation); falls back to location.assign.
 */
export function openNewChat(): boolean {
  try {
    for (const sel of SELECTORS.newChatButtons) {
      const candidates = document.querySelectorAll<HTMLElement>(sel);
      for (const el of candidates) {
        if (isVisible(el)) {
          el.click();
          invalidateDomObservation();
          return true;
        }
      }
    }
    const prefixMatch = location.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
    const prefix = prefixMatch ? prefixMatch[1] : '';
    location.assign(`${prefix}/app`);
    return true;
  } catch {
    return false;
  }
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

function collectTopLevelModelResponseNodes(root: ParentNode): HTMLElement[] {
  // Fast path: <model-response> (legacy Angular) or [data-test-id="model-response"] (Luminous Islands)
  const primary = root.querySelectorAll<HTMLElement>(
    'model-response, [data-test-id="model-response"], [data-testid="vega-assistant-turn-stack"]'
  );
  if (primary.length > 0) {
    const seenPrimary = new Set<Element>();
    const top: HTMLElement[] = [];
    for (const n of primary) {
      if (n.closest(SELECTORS.userQueryAncestor)) continue;
      let parent = n.parentElement;
      let isNested = false;
      while (parent && parent !== root) {
        if (seenPrimary.has(parent)) {
          isNested = true;
          break;
        }
        parent = parent.parentElement;
      }
      if (isNested) continue;
      seenPrimary.add(n);
      top.push(n);
    }
    if (top.length > 0) return top;
  }

  // Fallback: deduplicate nested descendants so count & text reflect complete turns
  const raw = root.querySelectorAll<HTMLElement>(SELECTORS.modelResponseNodes);
  const seen = new Set<Element>();
  const top: HTMLElement[] = [];
  for (const node of raw) {
    if (node.closest(SELECTORS.userQueryAncestor)) continue;
    let parent = node.parentElement;
    let isNested = false;
    while (parent && parent !== root) {
      if (seen.has(parent)) {
        isNested = true;
        break;
      }
      parent = parent.parentElement;
    }
    if (isNested) continue;
    seen.add(node);
    top.push(node);
  }
  return top;
}

export function getLatestModelResponseInfo(): {
  count: number;
  text: string;
  signalText: string;
  /** Lazily reads the previous turn's text (layout-heavy innerText; only needed occasionally). */
  getPrevText: () => string;
} {
  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  const empty = { count: 0, text: '', signalText: '', getPrevText: () => '' };
  if (!root) return empty;

  const topNodes = collectTopLevelModelResponseNodes(root);
  if (topNodes.length === 0) return empty;

  // Bind strictly to the latest top-level turn node (O(1) single .innerText read, prevents
  // falling back to turn N's completion keyword when turn N+1 mounts an empty skeleton node)
  const latestNode = topNodes[topNodes.length - 1];
  const latestText = (latestNode.innerText || latestNode.textContent || '').trim();
  const prevNode = topNodes.length >= 2 ? topNodes[topNodes.length - 2] : null;
  let prevCache: string | null = null;
  const getPrevText = () => {
    if (prevCache === null) {
      prevCache = prevNode ? (prevNode.innerText || prevNode.textContent || '').trim() : '';
    }
    return prevCache;
  };

  // Strip rendered <pre> fenced code blocks from signalText so code samples never false-trigger control tokens
  let signalText = latestText;
  const preNodes = latestNode.querySelectorAll<HTMLElement>('pre');
  if (preNodes.length > 0) {
    for (const pre of preNodes) {
      const preTxt = (pre.innerText || pre.textContent || '').trim();
      if (preTxt) {
        signalText = signalText.split(preTxt).join('\n');
      }
    }
  }

  return { count: topNodes.length, text: latestText, signalText, getPrevText };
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

const ONCE_BTN_RE =
  /^(?:仅允许一次|允许一次|仅此一次|本次允许|Allow once(?: only)?|Allow this time)$/i;
const SESSION_ALLOW_BTN_RE =
  /^(?:(?:在)?(?:本|此|当前)(?:会话|对话)(?:中|内)?(?:始终)?允许|(?:会话|对话)内(?:始终)?允许|始终允许\s*[（(](?:本|此|当前)?(?:会话|对话)[）)]|Always allow (?:in|for) this (?:session|conversation|chat)|Allow (?:in|for) this (?:session|conversation|chat)|Always allow\s*\(this (?:session|conversation|chat)\))$/i;
const ALWAYS_BTN_RE =
  /^(?:始终允许|总是允许|永久允许|一直允许|Always allow|Always approve|Allow always)$/i;
const GENERIC_ALLOW_BTN_RE = /^(?:允许|确认|批准|同意|继续执行|Allow|Approve|Confirm|Accept|Run)$/i;
const DENY_BTN_RE = /^(?:拒绝|取消|不允许|Deny|Decline|Reject|Cancel|Block)$/i;

export interface ApprovalAllowButtons {
  once: HTMLButtonElement | null;
  session: HTMLButtonElement | null;
  always: HTMLButtonElement | null;
  generic: HTMLButtonElement | null;
}

export interface ActiveApprovalCard {
  id: string;
  toolName: string;
  summary: string;
  rawText: string;
  /** Safe default button (once or generic allow); never points to session/always buttons. */
  allowBtn: HTMLButtonElement | null;
  allowButtons: ApprovalAllowButtons;
  denyBtn: HTMLButtonElement | null;
}

export function resolveApprovalAllowButton(
  card: ActiveApprovalCard,
  action: ApprovalClickAction = 'allow_once'
): HTMLButtonElement | null {
  const { once, session, always, generic } = card.allowButtons;
  if (action === 'always_allow') return always ?? session ?? once ?? generic;
  if (action === 'allow_session') return session ?? once ?? generic;
  return once ?? generic;
}

function normalizeButtonLabel(raw: string | null | undefined): string {
  return (raw || '').replace(/\s+/g, ' ').trim();
}

function matchesButtonLabel(b: HTMLButtonElement, re: RegExp): boolean {
  const candidates = [
    normalizeButtonLabel(b.innerText),
    normalizeButtonLabel(b.textContent),
    normalizeButtonLabel(b.getAttribute('aria-label')),
  ];
  return candidates.some((label) => Boolean(label) && re.test(label));
}

export function getApprovalButtonLabel(b: HTMLButtonElement): string {
  return (
    normalizeButtonLabel(b.textContent) ||
    normalizeButtonLabel(b.innerText) ||
    normalizeButtonLabel(b.getAttribute('aria-label'))
  );
}

const GENERIC_APPROVAL_HEADING_RE =
  /^(确认|需要确认|请求权限|工具调用|运行工具|允许运行|Confirm|Confirmation|Permission|Approval|Tool call|Run tool)$/i;

function extractApprovalToolName(container: Element, fullText: string): string {
  const titleNodes = container.querySelectorAll<HTMLElement>(
    'h1, h2, h3, h4, [class*="tool-name"], [class*="function-name"], [class*="title"], [class*="header"]'
  );
  for (const node of titleNodes) {
    const txt = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt && txt.length >= 2 && txt.length <= 96 && !GENERIC_APPROVAL_HEADING_RE.test(txt)) {
      return txt;
    }
  }
  const inlineCode = container.querySelector('code:not(pre code)');
  const codeTxt = inlineCode?.textContent?.replace(/\s+/g, ' ').trim() || '';
  if (codeTxt && codeTxt.length >= 2 && codeTxt.length <= 80 && !/[\\/\n]/.test(codeTxt)) {
    return codeTxt;
  }
  return fullText.slice(0, 60).replace(/\s+/g, ' ').trim();
}

// A new DOM card, button, or payload is a new decision, even with identical visible prefixes.
const approvalIds = new WeakMap<
  Element,
  {
    body: string;
    once: Element | null;
    session: Element | null;
    always: Element | null;
    generic: Element | null;
    deny: Element | null;
    id: string;
  }
>();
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

      let onceBtn: HTMLButtonElement | null = null;
      let sessionBtn: HTMLButtonElement | null = null;
      let alwaysBtn: HTMLButtonElement | null = null;
      let genericAllowBtn: HTMLButtonElement | null = null;
      let denyBtn: HTMLButtonElement | null = null;

      for (const b of buttons) {
        if (!onceBtn && matchesButtonLabel(b, ONCE_BTN_RE)) {
          onceBtn = b;
        } else if (!sessionBtn && matchesButtonLabel(b, SESSION_ALLOW_BTN_RE)) {
          sessionBtn = b;
        } else if (!alwaysBtn && matchesButtonLabel(b, ALWAYS_BTN_RE)) {
          alwaysBtn = b;
        } else if (!genericAllowBtn && matchesButtonLabel(b, GENERIC_ALLOW_BTN_RE)) {
          genericAllowBtn = b;
        } else if (!denyBtn && matchesButtonLabel(b, DENY_BTN_RE)) {
          denyBtn = b;
        }
      }

      const hasAnyAllow = Boolean(onceBtn || sessionBtn || alwaysBtn || genericAllowBtn);
      // Require at least an Allow + Deny pair (or explicit Allow inside dialog/confirmation container)
      if (!hasAnyAllow) continue;
      if (
        !denyBtn &&
        !container.matches(
          '[role="dialog"], mat-dialog-container, [class*="confirmation"], [class*="approval"], [class*="permission"]'
        )
      ) {
        continue;
      }

      const fullText = (container.innerText || container.textContent || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!fullText || fullText.length > 8000) continue;

      // Skip unrelated dialogs like settings/delete chat/sign out
      if (/删除对话|Delete chat|退出登录|Sign out|快捷键|Keyboard shortcuts/i.test(fullText)) {
        continue;
      }

      const toolName = extractApprovalToolName(container, fullText);
      const rawText = fullText;
      const summary = fullText.slice(0, 600);
      const previous = approvalIds.get(container);
      const body = JSON.stringify([location.pathname, toolName, rawText]);
      const id =
        previous?.body === body &&
        previous.once === onceBtn &&
        previous.session === sessionBtn &&
        previous.always === alwaysBtn &&
        previous.generic === genericAllowBtn &&
        previous.deny === denyBtn
          ? previous.id
          : crypto.randomUUID();
      approvalIds.set(container, {
        body,
        once: onceBtn,
        session: sessionBtn,
        always: alwaysBtn,
        generic: genericAllowBtn,
        deny: denyBtn,
        id,
      });

      const allowButtons: ApprovalAllowButtons = {
        once: onceBtn,
        session: sessionBtn,
        always: alwaysBtn,
        generic: genericAllowBtn,
      };
      return {
        id,
        toolName,
        summary,
        rawText,
        allowBtn: onceBtn ?? genericAllowBtn,
        allowButtons,
        denyBtn,
      };
    }
  }

  return null;
}

export async function clickApprovalDecision(
  decision: 'allow' | 'deny',
  expectedId: string,
  pathname: string,
  allowAction: ApprovalClickAction = 'allow_once'
): Promise<boolean> {
  const card = findActiveApprovalCard();
  if (!card || card.id !== expectedId || location.pathname !== pathname) return false;
  const button =
    decision === 'allow' ? resolveApprovalAllowButton(card, allowAction) : card.denyBtn;
  if (!button) return false;
  button.click();
  invalidateDomObservation();
  for (let n = 0; n < 15; n++) {
    await sleep(80);
    if (location.pathname !== pathname) return false;
    if (!button.isConnected || !isVisible(button)) return true;
  }
  return false;
}

// ==================== Prompt Injection & @MCP Mention ====================

function isLexicalEditor(editor: HTMLElement): boolean {
  return (
    editor.getAttribute('data-test-id') === 'prompt-input' ||
    editor.getAttribute('data-lexical-editor') === 'true' ||
    Boolean(editor.querySelector('[data-lexical-text]'))
  );
}

function findEdgeTextNode(root: Node, edge: 'first' | 'last'): Text | null {
  const children = root.childNodes;
  if (edge === 'first') {
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.nodeType === Node.TEXT_NODE && (child.textContent || '').length > 0) {
        return child as Text;
      }
      const found = findEdgeTextNode(child, 'first');
      if (found) return found;
    }
  } else {
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child.nodeType === Node.TEXT_NODE && (child.textContent || '').length > 0) {
        return child as Text;
      }
      const found = findEdgeTextNode(child, 'last');
      if (found) return found;
    }
  }
  return null;
}

function syncSelectionChange(): void {
  try {
    document.dispatchEvent(new Event('selectionchange'));
  } catch {}
}

function selectAllInEditor(editor: HTMLElement): void {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    sel.removeAllRanges();
    sel.addRange(range);
    syncSelectionChange();
  } catch {}
}

function moveCaretToStart(editor: HTMLElement): void {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    const firstText = findEdgeTextNode(editor, 'first');
    if (firstText) {
      range.setStart(firstText, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(editor);
      range.collapse(true);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    syncSelectionChange();
  } catch {}
}

function moveCaretToEnd(editor: HTMLElement): void {
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    const lastText = findEdgeTextNode(editor, 'last');
    if (lastText) {
      range.setStart(lastText, lastText.data.length);
      range.collapse(true);
    } else {
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    syncSelectionChange();
  } catch {}
}

function normalizeComparableText(text: string): string {
  return (text || '').replace(/[\s\u200B]+/g, ' ').trim();
}

function didEditorAcceptText(
  editor: HTMLElement,
  beforeNorm: string,
  insertedText: string,
  mode: 'replace' | 'end' | 'start'
): boolean {
  const afterNorm = normalizeComparableText(getEditorText(editor));
  const needle = normalizeComparableText(insertedText);
  if (!needle) return afterNorm !== beforeNorm;
  if (mode === 'replace') {
    return afterNorm === needle || afterNorm.includes(needle);
  }
  if (afterNorm === beforeNorm) return false;
  // Verify at least the first meaningful chunk of insertedText landed in the editor
  const probe = needle.slice(0, Math.min(needle.length, 32));
  return afterNorm.includes(probe);
}

/**
 * Gemini's Luminous/Islands Lexical editor handles `ClipboardEvent('paste')` synchronously via
 * `PASTE_COMMAND` (`C.update(..., { discrete: true })`), splitting `\n` into paragraphs and
 * committing React's controlled `value` state.
 */
function dispatchPasteText(
  editor: HTMLElement,
  text: string,
  beforeNorm: string,
  mode: 'replace' | 'end' | 'start'
): boolean {
  try {
    if (typeof DataTransfer === 'undefined' || typeof ClipboardEvent === 'undefined') {
      return false;
    }
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const evt = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: dt,
    });
    editor.dispatchEvent(evt);
    return didEditorAcceptText(editor, beforeNorm, text, mode);
  } catch {
    return false;
  }
}

function insertTextIntoContentEditable(
  editor: HTMLElement,
  text: string,
  mode: boolean | 'replace' | 'end' | 'start'
): void {
  const pos = mode === true ? 'replace' : mode === false ? 'end' : mode;
  const beforeNorm = normalizeComparableText(getEditorText(editor));
  editor.focus();
  if (pos === 'replace') {
    selectAllInEditor(editor);
  } else if (pos === 'start') {
    moveCaretToStart(editor);
  } else {
    moveCaretToEnd(editor);
  }

  let ok = false;
  const preferPaste = isLexicalEditor(editor) || text.includes('\n');

  if (preferPaste) {
    ok = dispatchPasteText(editor, text, beforeNorm, pos);
  }

  if (!ok) {
    try {
      const cmdOk = document.execCommand('insertText', false, text);
      ok = cmdOk && didEditorAcceptText(editor, beforeNorm, text, pos);
    } catch {}
  }

  if (!ok && !preferPaste) {
    ok = dispatchPasteText(editor, text, beforeNorm, pos);
  }

  if (!ok) {
    // Fallback: synthetic beforeinput for modern contentEditable editors
    try {
      editor.dispatchEvent(
        new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: text,
        })
      );
      ok = didEditorAcceptText(editor, beforeNorm, text, pos);
    } catch {}
  }

  if (!ok) {
    if (pos === 'replace') editor.textContent = '';
    if (pos === 'start') {
      const textNode = document.createTextNode(text);
      editor.insertBefore(textNode, editor.firstChild);
    } else {
      const lines = text.split('\n');
      lines.forEach((line, idx) => {
        if (idx > 0 || pos === 'replace') {
          const p = document.createElement('p');
          p.textContent = line || '\u00A0';
          editor.appendChild(p);
        } else {
          editor.appendChild(document.createTextNode(line));
        }
      });
      moveCaretToEnd(editor);
    }
    editor.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text })
    );
    editor.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

function findMatchingMentionOption(cleanName: string): HTMLElement | null {
  const needle = cleanName.toLowerCase().replace(/\s+/g, ' ');
  const containers = Array.from(document.querySelectorAll(SELECTORS.mentionContainers)).filter(
    (c) => isVisible(c)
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

export function buildProjectDocsInstruction(filesRaw: string, projectPathRaw = ''): string {
  const projectPath = (projectPathRaw || '').trim();
  const files = (filesRaw || '')
    .split(/[,，\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!projectPath && files.length === 0) return '';
  if (projectPath && files.length > 0) {
    return `[Project Context] 本次项目目录：\`${projectPath}\`。请先读取该目录下的 ${files.join('、')}（若存在）以了解项目规范与结构，再继续执行。`;
  }
  if (projectPath) {
    return `[Project Context] 本次项目目录：\`${projectPath}\`。`;
  }
  return `[Project Context] 若本次任务涉及本地项目目录，请先读取根目录下的 ${files.join('、')}（若存在）以了解项目规范与结构，再继续执行。`;
}

function getFirstTurnProjectDocsHint(cfg: AgentConfig | null, currentText: string): string {
  if (!cfg || !cfg.autoLoadProjectDocs) return '';
  if (currentText.includes('[Project Context]')) return '';
  if (getLatestModelResponseInfo().count > 0) return '';
  if (Date.now() - lastProjectDocsInjectedAt < 4000) return '';
  if (cfg.projectDocsScope === 'task_mode' && !isInTaskMode()) return '';
  return buildProjectDocsInstruction(cfg.projectDocFiles, cfg.projectPath);
}

async function triggerNativeSend(
  editor: HTMLElement,
  valid: () => boolean = () => true
): Promise<boolean> {
  let sendBtn: HTMLButtonElement | null = null;
  for (let i = 0; i < 12; i++) {
    await sleep(80);
    if (!valid() || !editor.isConnected) return false;
    const btn = getSendButton();
    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
      sendBtn = btn;
      break;
    }
  }

  if (sendBtn) {
    sendBtn.click();
    return true;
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
  return true;
}

// Correlate the submitted query across SPA route assignment without sending its text to the worker.
let lastQuery: { text: string; id: string } | undefined;
function latestQueryId(): string | undefined {
  const queries = document.querySelectorAll(SELECTORS.sentQueries);
  const text = queries.item(queries.length - 1)?.textContent?.trim();
  if (!text) {
    lastQuery = undefined;
    return undefined;
  }
  if (lastQuery?.text !== text) lastQuery = { text, id: crypto.randomUUID() };
  return lastQuery.id;
}

export async function fillAndSendPrompt(
  text: string,
  mcpMention: string,
  autoPickMention: boolean,
  valid: () => boolean = () => true
): Promise<{ ok: boolean; error?: string; pickedMcps?: string[]; queryId?: string }> {
  const editor = getEditorElement();
  if (!editor) {
    return { ok: false, error: '找不到聊天输入框' };
  }

  if (!valid()) return { ok: false, error: 'CANCELLED' };
  const existing = getEditorText(editor);
  if (existing.length > 0) {
    return { ok: false, error: 'INPUT_NOT_EMPTY' };
  }

  const mcpList = isInTaskMode() ? getNormalizedMcpList(mcpMention) : [];
  let bodyText = (text || '').trim();
  const docsHint = getFirstTurnProjectDocsHint(
    liveConfigGetter ? liveConfigGetter() : null,
    bodyText
  );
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

  if (!bodyText.replace(/\u200B/g, '').trim()) return { ok: false, error: 'CANCELLED' };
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
        if (!valid()) return { ok: false, error: 'CANCELLED' };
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
          if (!valid()) return { ok: false, error: 'CANCELLED' };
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

      if (!valid()) return { ok: false, error: 'CANCELLED' };
      const curTxt = getEditorText(editor);
      const prefix = curTxt && !/\s$/.test(curTxt) ? ' ' : '';
      insertTextIntoContentEditable(editor, `${prefix}${bodyText}`, false);
    } else {
      const prefix = mcpList.length > 0 ? mcpList.map((n) => `@${n}`).join(' ') + ' ' : '';
      insertTextIntoContentEditable(editor, `${prefix}${bodyText}`, true);
    }

    const sendPath = location.pathname;
    const before = new Set(document.querySelectorAll(SELECTORS.sentQueries));
    const draft = getEditorText(editor);
    if (
      !draft ||
      !(await triggerNativeSend(
        editor,
        () => valid() && !isGenerating() && getEditorText(editor) === draft
      ))
    ) {
      return { ok: false, error: 'CANCELLED' };
    }
    const normalize = (v: string) => v.replace(/\s|\u200B/g, '');
    const expected = normalize(bodyText);
    // On first send, Gemini may start generating before attaching the new query and URL.
    const entryPath = /^(?:\/u\/\d+)?\/(?:app|devmode|gem\/[^/]+)?\/?$/.test(sendPath);
    for (let n = 0; n < 40; n++) {
      await sleep(100);
      const queries = document.querySelectorAll(SELECTORS.sentQueries);
      const latest = queries.item(queries.length - 1);
      const submitted =
        latest && !before.has(latest) && normalize(latest.textContent || '').includes(expected);
      if (
        submitted ||
        ((!entryPath || n >= 14) &&
          location.pathname === sendPath &&
          isGenerating() &&
          !getEditorText(editor))
      ) {
        invalidateDomObservation();
        return { ok: true, pickedMcps, queryId: submitted ? latestQueryId() : undefined };
      }
    }
    return { ok: false, error: 'UNCONFIRMED' };
  } finally {
    isReplayingSend = false;
  }
}

export function replaceEditorText(editor: HTMLElement, nextText: string): void {
  editor.focus();
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const proto = Object.getPrototypeOf(editor);
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(editor, nextText);
    else editor.value = nextText;
    try {
      editor.setSelectionRange(nextText.length, nextText.length);
    } catch {}
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  const beforeNorm = normalizeComparableText(getEditorText(editor));
  selectAllInEditor(editor);

  let replaced = false;
  if (nextText) {
    if (isLexicalEditor(editor) || nextText.includes('\n')) {
      replaced = dispatchPasteText(editor, nextText, beforeNorm, 'replace');
    }
    if (!replaced) {
      try {
        const cmdOk = document.execCommand('insertText', false, nextText);
        replaced = cmdOk && didEditorAcceptText(editor, beforeNorm, nextText, 'replace');
      } catch {}
    }
    if (!replaced && !isLexicalEditor(editor)) {
      replaced = dispatchPasteText(editor, nextText, beforeNorm, 'replace');
    }
  } else {
    try {
      const cmdOk = document.execCommand('delete', false);
      replaced = cmdOk && getEditorText(editor).length === 0;
    } catch {}
    if (!replaced) {
      try {
        editor.dispatchEvent(
          new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            inputType: 'deleteContentBackward',
            data: null,
          })
        );
        replaced = getEditorText(editor).length === 0;
      } catch {}
    }
  }

  if (!replaced) {
    editor.textContent = nextText;
    moveCaretToEnd(editor);
    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: nextText ? 'insertText' : 'deleteContentBackward',
        data: nextText || null,
      })
    );
  }
}

async function augmentAndReplaySend(
  editor: HTMLElement,
  rawText: string,
  missingMcps: string[],
  autoPickMention: boolean,
  docsHint: string,
  replaceBody?: string
): Promise<void> {
  isReplayingSend = true;
  try {
    if (docsHint) {
      lastProjectDocsInjectedAt = Date.now();
    }

    const effectiveRaw = replaceBody !== undefined ? replaceBody : rawText;

    // Case 1: Only replace/append without prepending @ MCP mentions
    if (missingMcps.length === 0 && (docsHint || replaceBody !== undefined)) {
      if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
        const nextVal = docsHint ? `${effectiveRaw}\n\n${docsHint}` : effectiveRaw;
        replaceEditorText(editor, nextVal);
      } else {
        if (replaceBody !== undefined) {
          replaceEditorText(editor, replaceBody);
          await sleep(40);
        }
        if (docsHint) {
          insertTextIntoContentEditable(editor, `\n\n${docsHint}`, false);
          await sleep(50);
        }
      }
      await triggerNativeSend(editor);
      await sleep(120);
      return;
    }

    // Case 2: Prepend missing @ MCP mentions
    editor.focus();

    if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
      const finalBody = docsHint ? `${effectiveRaw}\n\n${docsHint}` : effectiveRaw;
      const prefix = missingMcps.length > 0 ? missingMcps.map((n) => `@${n}`).join(' ') + ' ' : '';
      replaceEditorText(editor, `${prefix}${finalBody}`);
    } else {
      if (replaceBody !== undefined) {
        replaceEditorText(editor, replaceBody);
        await sleep(40);
      }

      if (autoPickMention) {
        for (let i = missingMcps.length - 1; i >= 0; i--) {
          const mcpName = missingMcps[i];
          insertTextIntoContentEditable(editor, `@${mcpName}`, 'start');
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
            // Insert separating space right after the typed @mention if menu didn't open
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) {
              try {
                document.execCommand('insertText', false, ' ');
              } catch {}
            }
            await sleep(60);
          }
        }

        if (docsHint) {
          insertTextIntoContentEditable(editor, `\n\n${docsHint}`, 'end');
        }
      } else {
        if (missingMcps.length > 0) {
          const prefix = missingMcps.map((n) => `@${n}`).join(' ') + ' ';
          insertTextIntoContentEditable(editor, prefix, 'start');
        }
        if (docsHint) {
          insertTextIntoContentEditable(editor, `\n\n${docsHint}`, 'end');
        }
      }
    }

    await triggerNativeSend(editor);
    await sleep(120);
  } finally {
    isReplayingSend = false;
  }
}

export interface SendInterceptorOptions {
  isGoalActive?: () => boolean;
  isSlashMenuOpen?: () => boolean;
  onStartGoalCommand?: (
    goalText: string,
    modeOverrides?: TabModeOverrides,
    skillIds?: string[]
  ) => Promise<boolean>;
}

export function installGlobalSendInterceptor(
  getConfig: () => AgentConfig | null,
  opts?: SendInterceptorOptions
): () => void {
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

    const inTaskMode = isInTaskMode();
    const parsedSlash = parseLeadingSlashCommands(rawText, getSkillLibrary(cfg.customSkills), {
      skillsOnly: !inTaskMode,
    });

    // /goal command in Task Mode: clear editor and launch Goal directly
    if (inTaskMode && parsedSlash.commands.includes('goal')) {
      e.preventDefault();
      e.stopPropagation();
      (e as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();
      if (opts?.isGoalActive?.() || !opts?.onStartGoalCommand) return;
      const modeOverrides = slashCommandsToOverrides(parsedSlash.commands);
      const skillIds = parsedSlash.skillIds.length > 0 ? parsedSlash.skillIds : undefined;
      const path = location.pathname;
      replaceEditorText(editor, '');
      void opts
        .onStartGoalCommand(
          parsedSlash.body,
          Object.keys(modeOverrides).length > 0 ? modeOverrides : undefined,
          skillIds
        )
        .then((accepted) => {
          if (
            !accepted &&
            path === location.pathname &&
            editor.isConnected &&
            !getEditorText(editor)
          )
            replaceEditorText(editor, rawText);
        });
      return;
    }

    // Bare mode slash command with no prompt body (e.g. just "/plan"): don't hijack empty send
    if (parsedSlash.hasCommands && !parsedSlash.body) return;

    const effectiveText = parsedSlash.hasCommands ? parsedSlash.body : rawText;
    const effectiveCfg = parsedSlash.hasCommands
      ? { ...cfg, ...slashCommandsToOverrides(parsedSlash.commands) }
      : cfg;

    const mcpList = inTaskMode ? getNormalizedMcpList(effectiveCfg.mcpMention) : [];
    const editorLower = effectiveText.toLowerCase();
    const missingMcps = mcpList.filter((name) => {
      const lower = name.toLowerCase();
      return !editorLower.includes(`@${lower}`) && !editorLower.includes(lower);
    });

    const alreadyHasModeDirective =
      effectiveText.includes('【计划模式】') ||
      effectiveText.includes('【先出计划模式】') ||
      effectiveText.includes('【主从并行') ||
      effectiveText.includes('【独立验收');
    const manualModeHint =
      inTaskMode && !opts?.isGoalActive?.() && !alreadyHasModeDirective
        ? buildManualModeDirective(
            effectiveCfg,
            getLatestModelResponseInfo().count,
            parsedSlash.commands.includes('plan')
          )
        : '';

    const skillBlock =
      !opts?.isGoalActive?.() && !hasSkillBlock(effectiveText)
        ? buildSkillInstructionBlock(
            resolveSkills(
              mergeSkillIds(effectiveCfg.enabledSkillIds, parsedSlash.skillIds),
              effectiveCfg.customSkills
            ),
            { hideNames: Boolean(effectiveCfg.hideSkillNames) }
          )
        : '';

    const docsHint = getFirstTurnProjectDocsHint(effectiveCfg, effectiveText);
    const extraSuffix = [skillBlock, manualModeHint, docsHint].filter(Boolean).join('\n\n');
    if (missingMcps.length === 0 && !extraSuffix && !parsedSlash.hasCommands) return;

    e.preventDefault();
    e.stopPropagation();
    (e as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();

    void augmentAndReplaySend(
      editor,
      rawText,
      missingMcps,
      effectiveCfg.autoPickMention,
      extraSuffix,
      parsedSlash.hasCommands ? parsedSlash.body : undefined
    );
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isReplayingSend) return;
    if (e.key !== 'Enter' || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) {
      return;
    }
    if (opts?.isSlashMenuOpen?.()) return;
    const editor = getEditorElement();
    if (!editor) return;
    const target = e.target as Node | null;
    if (!target || (target !== editor && !editor.contains(target))) return;
    // If @ mention autocomplete menu is open, let Enter pick the mention instead of sending
    if (hasActiveMentionAutocomplete(editor)) return;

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

function hasActiveMentionAutocomplete(editor: HTMLElement): boolean {
  // Explicit Luminous/Islands (#at-mentions-v2-panel) or legacy (at-mentions-menu-v2) @-mentions container
  const islandsMenu = document.getElementById('at-mentions-v2-panel');
  if (islandsMenu && isVisible(islandsMenu)) return true;
  const legacyMenu = document.querySelector('at-mentions-menu-v2');
  if (legacyMenu && isVisible(legacyMenu)) return true;

  // Luminous/Islands Lexical sets aria-controls / aria-expanded on prompt-input when @-menu is open
  const controlsId = editor.getAttribute('aria-controls');
  if (controlsId) {
    const controlled = document.getElementById(controlsId);
    if (controlled && isVisible(controlled)) return true;
  }
  if (editor.getAttribute('aria-expanded') === 'true') return true;

  // Fallback: only treat generic [role="listbox"]/[role="menu"] as mention popup if user is actively typing @...
  const text = getEditorText(editor);
  if (/(?:^|\s)@\S*$/.test(text) && extractVisibleMentionNames().length > 0) {
    return true;
  }
  return false;
}

function extractVisibleMentionNames(): string[] {
  const containers = Array.from(document.querySelectorAll(SELECTORS.mentionContainers)).filter(
    (c) => isVisible(c)
  );
  const seen = new Set<string>();
  const names: string[] = [];
  const NOISE_EXACT_RE = /^(管理|设置|关闭|取消|更多|manage|settings|close|cancel|more|new|beta)$/i;
  const NOISE_PARTIAL_RE =
    /(查看所有|view all|browse all|管理扩展|manage extensions|探索|explore)/i;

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
  replaceEditorText(editor, '');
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

const MAX_NET_CTX_PATHS = 50;
const networkCtxByPath = new Map<string, { tokens: number; turns: number; updatedAt: number }>();
let lastObservedPathname = '';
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

function resetLiveTps(): void {
  liveTps = {
    current: 0,
    max: 0,
    min: 0,
    avg: 0,
    samples: [],
    active: false,
    updatedAt: 0,
  };
  lastNetworkTpsAt = 0;
  domTpsLastTokens = 0;
  domTpsLastAt = 0;
  domTpsWasGen = false;
}

export function updateNetworkContext(pathname: string, tokens: number, turns: number): void {
  if (!pathname || !Number.isFinite(tokens) || tokens <= 0) return;
  const prev = networkCtxByPath.get(pathname);
  if (prev) networkCtxByPath.delete(pathname);
  networkCtxByPath.set(pathname, {
    tokens: prev ? Math.max(prev.tokens, Math.round(tokens)) : Math.round(tokens),
    turns: Math.max(prev?.turns || 0, Math.round(turns || 0)),
    updatedAt: Date.now(),
  });
  if (networkCtxByPath.size > MAX_NET_CTX_PATHS) {
    const oldest = networkCtxByPath.keys().next().value;
    if (oldest !== undefined) networkCtxByPath.delete(oldest);
  }
  cachedCtxAt = 0;
}

export function updateNetworkTps(next: Partial<TpsMetrics>): void {
  if (!next || typeof next !== 'object') return;
  // A stream may open or finish without measurements. Keep the DOM sample history.
  if (!next.samples?.length && !next.current) {
    liveTps = {
      ...liveTps,
      active: Boolean(next.active),
      updatedAt: Number(next.updatedAt) || Date.now(),
    };
    return;
  }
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
  return estimateGeminiTokens(text);
}

function estimateConversationContext(
  latestCount: number,
  latestLen: number
): {
  tokens: number;
  turns: number;
  source: 'network' | 'dom';
} {
  const net = networkCtxByPath.get(location.pathname);
  const now = Date.now();

  // Fast path: when network telemetry is active/fresh, skip full-DOM textContent traversal during streaming
  if (net && net.tokens > 0 && now - net.updatedAt < 12_000) {
    cachedCtxRes = {
      tokens: net.tokens,
      turns: Math.max(net.turns, latestCount),
      source: 'network',
    };
    cachedCtxSig = `${location.pathname}:${latestCount}:${latestLen}:${net.tokens}`;
    cachedCtxAt = now;
    return cachedCtxRes;
  }

  const sig = `${location.pathname}:${latestCount}:${latestLen}:${net?.tokens || 0}`;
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
      const modelNodes = collectTopLevelModelResponseNodes(root);
      for (const n of modelNodes) {
        if (seen.has(n)) continue;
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

export function detectRunningSubagents(
  latestTurnText = '',
  prevTurnText: string | (() => string) = ''
): number {
  // The previous turn is only consulted when the latest turn is empty/short ("paused while
  // waiting for subagents"), so read it lazily to avoid an extra layout-heavy innerText per beat.
  const latestTrimmedLen = (latestTurnText || '').trim().length;
  const needsPrev = latestTrimmedLen <= 260;
  const resolvePrev = (): string =>
    needsPrev ? (typeof prevTurnText === 'function' ? prevTurnText() : prevTurnText) : '';
  // 0. Direct detection of Gemini's native <remy-subagents-status-row> / .subagents-status-row.
  //    Query `document` directly and read `textContent` without requiring non-zero bounding rect,
  //    so background tabs or `content-visibility: auto` offscreen turns never miss active subagents.
  let statusRowCount = 0;
  const statusRows = document.querySelectorAll<HTMLElement>(
    'remy-subagents-status-row, .subagents-status-row'
  );
  for (const row of statusRows) {
    if (!row.isConnected || row.hidden || row.getAttribute('aria-hidden') === 'true') continue;
    const style = getComputedStyle(row);
    if (style.display === 'none' || style.visibility === 'hidden') continue;

    const txt = (row.textContent || '').replace(/\s+/g, ' ').trim();
    const parsed = detectSubagentWaitFromTurnTexts(txt);
    if (parsed > 0) {
      statusRowCount = Math.max(statusRowCount, parsed);
    } else if (row.querySelector('thinking-dots-animation')) {
      statusRowCount = Math.max(statusRowCount, 1);
    }
  }
  if (statusRowCount > 0) {
    return statusRowCount;
  }

  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  let cardCount = 0;

  if (root) {
    const cardSelector = SELECTORS.subagentCards.join(', ');
    const spinnerSelector = SELECTORS.subagentSpinners.join(', ');
    const candidates = Array.from(root.querySelectorAll<HTMLElement>(cardSelector));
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
          if (
            txt &&
            txt.length <= 60 &&
            (SUBAGENT_RUNNING_STATUS_RE.test(txt) || detectSubagentWaitFromTurnTexts(txt) > 0)
          ) {
            active = true;
            break;
          }
        }
      }

      if (active) {
        counted.push(card);
      }
    }
    cardCount = counted.length;
  }

  // 3. Native Gemini inline subagent status banner (e.g. "7个子智能体正在运行", "1个子智能体正在运行（共3个）",
  //    or "Task processing was paused while waiting for subagents.")
  const textCount = detectSubagentWaitFromTurnTexts(latestTurnText, resolvePrev());
  if (cardCount > 0 || textCount > 0) {
    // Cheaper signals already found running subagents; skip the expensive container scan
    return Math.max(cardCount, textCount);
  }

  // 4. Tag-agnostic scan on the latest conversation-container(s) excluding <user-query>,
  //    in case Gemini renders the subagent status bar outside <model-response> (e.g. sibling footer/status component).
  let containerCount = 0;
  if (root) {
    const extractAssistantContainerText = (el: HTMLElement | null): string => {
      if (!el) return '';
      let txt = (el.innerText || el.textContent || '').trim();
      if (!txt) return '';
      const uqs = el.querySelectorAll<HTMLElement>(SELECTORS.userQueryAncestor);
      for (const uq of uqs) {
        const uqTxt = (uq.innerText || uq.textContent || '').trim();
        if (uqTxt) {
          txt = txt.split(uqTxt).join('\n');
        }
      }
      return txt.trim();
    };

    const containers = root.querySelectorAll<HTMLElement>(
      'conversation-container, .conversation-container'
    );
    if (containers.length > 0) {
      const latestContainerText = extractAssistantContainerText(containers[containers.length - 1]);
      const prevContainerText =
        containers.length >= 2
          ? extractAssistantContainerText(containers[containers.length - 2])
          : '';
      containerCount = detectSubagentWaitFromTurnTexts(latestContainerText, prevContainerText);
    } else {
      // Fallback: inspect parent of latest <model-response> if conversation-container is absent
      const topNodes = collectTopLevelModelResponseNodes(root);
      const latestParent = topNodes.length > 0 ? topNodes[topNodes.length - 1].parentElement : null;
      if (latestParent && latestParent !== root) {
        containerCount = detectSubagentWaitFromTurnTexts(
          extractAssistantContainerText(latestParent),
          resolvePrev()
        );
      }
    }
  }

  return Math.max(cardCount, textCount, containerCount);
}

// ==================== Observation cache (mutation-driven) ====================
// Idle Gemini tabs used to pay for ~10 DOM scans + several layout-forcing innerText /
// getBoundingClientRect reads every second. A MutationObserver now marks the page dirty, and
// clean pages reuse the previous observation (refreshing only cheap fields). A max age keeps
// CSS-only changes (no DOM mutation) from going unnoticed for long.
const OBS_CACHE_MAX_AGE_MS = 3000;
let domDirty = true;
let domObserver: MutationObserver | null = null;
let cachedObs: DomObservation | null = null;
let cachedObsAt = 0;
let cachedObsPath = '';

function ensureDomObserver(): void {
  if (domObserver || typeof MutationObserver === 'undefined') return;
  const target = document.body || document.documentElement;
  if (!target) return;
  domObserver = new MutationObserver(() => {
    domDirty = true;
  });
  domObserver.observe(target, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'aria-pressed',
      'aria-selected',
      'aria-busy',
      'aria-disabled',
      'aria-hidden',
      'aria-label',
      'disabled',
      'hidden',
      'class',
      'style',
      'fonticon',
      'data-mat-icon-name',
      'data-turn-status',
      'data-popup-open',
    ],
  });
}

/** Force the next collectDomObservation() to rescan (e.g. right after we clicked something). */
export function invalidateDomObservation(): void {
  domDirty = true;
}

// ==================== Text transfer dedupe ====================
// The full latest response (often tens of KB) used to be sent to the background every second.
// It is now sent only when it changes, plus a periodic full resend so a restarted service worker
// (which lost its cache) recovers within a few seconds.
const TEXT_FULL_RESEND_MS = 5000;
let lastSentTextSig = '';
let lastFullTextSentAt = 0;

function textSignature(text: string, signal: string | undefined): string {
  // Cheap FNV-1a over the tail plus lengths (texts only grow/replace at the end in practice)
  const sample = text.length > 4096 ? text.slice(-4096) : text;
  let h = 0x811c9dc5;
  for (let i = 0; i < sample.length; i++) {
    h ^= sample.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${text.length}:${(signal ?? text).length}:${(h >>> 0).toString(36)}`;
}

/** Force the next heartbeat to carry the full text (e.g. after the background reconnects). */
export function forceFullTextOnNextHeartbeat(): void {
  lastFullTextSentAt = 0;
}

/**
 * Heartbeat payload: like collectDomObservation() but omits the response text when it has not
 * changed since the last heartbeat (the background re-hydrates it from its per-tab cache).
 */
export function collectHeartbeatObservation(): DomObservation {
  const obs = collectDomObservation();
  const sig = obs.pathname + ':' + textSignature(obs.latestResponseText, obs.latestSignalText);
  const now = Date.now();
  if (sig === lastSentTextSig && now - lastFullTextSentAt < TEXT_FULL_RESEND_MS) {
    return { ...obs, latestResponseText: '', latestSignalText: '', textUnchanged: true };
  }
  lastSentTextSig = sig;
  lastFullTextSentAt = now;
  return obs;
}

export function collectDomObservation(): DomObservation {
  ensureDomObserver();
  const now = Date.now();
  const path = location.pathname;

  if (
    cachedObs &&
    !domDirty &&
    path === cachedObsPath &&
    now - cachedObsAt < OBS_CACHE_MAX_AGE_MS
  ) {
    const ctx = estimateConversationContext(
      cachedObs.latestResponseCount,
      cachedObs.latestResponseText.length
    );
    return {
      ...cachedObs,
      title: document.title || 'Gemini',
      url: location.href,
      contextTokens: ctx.tokens,
      contextTurns: ctx.turns,
      contextSource: ctx.source,
      tps: { ...liveTps, samples: [...liveTps.samples] },
    };
  }

  const obs = collectDomObservationUncached();
  domDirty = false;
  cachedObs = obs;
  cachedObsAt = now;
  cachedObsPath = path;
  return obs;
}

// ==================== Long-Chat Offscreen Virtualization ====================
const LONG_CHAT_STYLE_ID = 'gwa-long-chat-perf-style';
const RECENT_TURN_ATTR = 'data-gwa-recent-turn';
const LONG_CHAT_PERF_CSS = `
  infinite-scroller conversation-container:not([${RECENT_TURN_ATTR}]),
  .conversation-container:not([${RECENT_TURN_ATTR}]),
  user-query:not([${RECENT_TURN_ATTR}]),
  model-response:not([${RECENT_TURN_ATTR}]),
  [data-test-id="user-query"]:not([${RECENT_TURN_ATTR}]),
  [data-test-id="model-response"][data-turn-status="settled"]:not([${RECENT_TURN_ATTR}]),
  [data-test-id="model-response"]:not([data-turn-status]):not([${RECENT_TURN_ATTR}]) {
    content-visibility: auto !important;
    contain-intrinsic-size: auto 320px !important;
  }
`;

let longChatPerfEnabled = false;
let stampedRecentElements = new Set<Element>();

function refreshRecentTurnMarkers(): void {
  const root = document.querySelector(SELECTORS.chatRoot) || document.body;
  if (!root) return;

  const keep = new Set<Element>();
  const keepTail = (nodes: ArrayLike<Element>, count = 2) => {
    const start = Math.max(0, nodes.length - count);
    for (let i = start; i < nodes.length; i++) {
      keep.add(nodes[i]);
    }
  };

  keepTail(root.querySelectorAll('conversation-container, .conversation-container'), 2);
  keepTail(root.querySelectorAll('user-query, [data-test-id="user-query"]'), 2);

  const modelNodes = collectTopLevelModelResponseNodes(root);
  keepTail(modelNodes, 2);

  // Also protect any turn that is actively streaming/unsynced, scroll-anchored, or hosting an elicitation/dialog
  for (const node of modelNodes) {
    const status = node.getAttribute('data-turn-status');
    if ((status && status !== 'settled') || node.getAttribute('data-scroll-anchor') === 'true') {
      keep.add(node);
      continue;
    }
    if (
      node.querySelector(
        '[data-testid*="elicitation"], [data-test-id*="elicitation"], [role="dialog"]'
      )
    ) {
      keep.add(node);
    }
  }

  for (const prev of stampedRecentElements) {
    if (!keep.has(prev)) {
      prev.removeAttribute(RECENT_TURN_ATTR);
    }
  }
  for (const el of keep) {
    if (!el.hasAttribute(RECENT_TURN_ATTR)) {
      el.setAttribute(RECENT_TURN_ATTR, '1');
    }
  }
  stampedRecentElements = keep;
}

export function applyLongChatPerfOpt(enabled: boolean): void {
  longChatPerfEnabled = Boolean(enabled);
  const existing = document.getElementById(LONG_CHAT_STYLE_ID);

  if (longChatPerfEnabled) {
    refreshRecentTurnMarkers();
    if (!existing) {
      const style = document.createElement('style');
      style.id = LONG_CHAT_STYLE_ID;
      style.textContent = LONG_CHAT_PERF_CSS;
      (document.head || document.documentElement).appendChild(style);
    } else if (existing.textContent !== LONG_CHAT_PERF_CSS) {
      existing.textContent = LONG_CHAT_PERF_CSS;
    }
  } else {
    if (existing) existing.remove();
    for (const el of stampedRecentElements) {
      el.removeAttribute(RECENT_TURN_ATTR);
    }
    stampedRecentElements.clear();
    for (const el of document.querySelectorAll(`[${RECENT_TURN_ATTR}]`)) {
      el.removeAttribute(RECENT_TURN_ATTR);
    }
  }
}

function collectDomObservationUncached(): DomObservation {
  if (longChatPerfEnabled) {
    refreshRecentTurnMarkers();
  }
  if (lastObservedPathname && lastObservedPathname !== location.pathname) {
    const entry = lastObservedPathname.match(/^(\/u\/\d+)?\/(?:app|devmode)?\/?$/);
    if (!entry || !location.pathname.startsWith((entry[1] || '') + '/app/')) resetLiveTps();
  }
  lastObservedPathname = location.pathname;

  const latest = getLatestModelResponseInfo();
  const generating = isGenerating();
  const runningSubagentsCount = detectRunningSubagents(latest.text, latest.getPrevText);
  sampleDomTpsFallback(generating, latest.text);
  const err = detectErrorBanner();
  const approval = findActiveApprovalCard();
  const ctx = estimateConversationContext(latest.count, latest.text.length);

  return {
    pathname: location.pathname,
    latestQueryId: latestQueryId(),
    title: document.title || 'Gemini',
    url: location.href,
    isTaskMode: isInTaskMode(),
    isGenerating: generating,
    runningSubagentsCount,
    latestResponseCount: latest.count,
    latestResponseText: latest.text,
    latestSignalText: latest.signalText,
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
          rawText: approval.rawText,
        }
      : null,
  };
}
