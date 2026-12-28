import { SELECTORS } from './selectors';
import { isInTaskMode, sleep } from './gemini-dom';
import {
  extractModelIdFromOptionTestId,
  formatMenuItemModelLabel,
  hasAnyModelLock,
  mergeModelCatalog,
  resolveTargetModelId,
  updateModelLockPref,
} from '../core/model-lock';
import type { ModelLockPref, ModelOption, ThinkingPref } from '../core/types';
import {
  loadAvailableModels,
  loadModelLockPref,
  loadThinkingPref,
  saveAvailableModels,
  saveModelLockPref,
  saveThinkingPref,
} from '../storage/store';

const LEVEL_LABELS: Record<number, string> = { 1: '低', 4: '中', 2: '高', 3: '极低' };

export interface ThinkingGuardOptions {
  onPrefChanged?: (pref: ThinkingPref) => void;
  onModelLockChanged?: (pref: ModelLockPref | null) => void;
  onModelsChanged?: (models: ModelOption[]) => void;
}

export interface ThinkingGuardHandle {
  notifyHeaderLevel: (level: number) => void;
  updateModelCatalog: (models: ModelOption[]) => void;
  discoverModels: () => Promise<ModelOption[]>;
}

export function installThinkingLevelGuard(
  onPrefChangedOrOpts?: ((pref: ThinkingPref) => void) | ThinkingGuardOptions
): ThinkingGuardHandle {
  const opts: ThinkingGuardOptions =
    typeof onPrefChangedOrOpts === 'function'
      ? { onPrefChanged: onPrefChangedOrOpts }
      : onPrefChangedOrOpts || {};

  let cachedPref: ThinkingPref | null = null;
  let cachedModelLock: ModelLockPref | null = null;
  let cachedModels: ModelOption[] = [];
  let isRestoring = false;
  let checkTimer: number | null = null;
  let verifiedSignature: string | null = null;
  let verifiedModelSignature: string | null = null;
  let lastHeaderLevel: number | null = null;
  let lastHeaderAt = 0;
  const unsupportedModeLevels = new Set<string>();
  const unsupportedModels = new Set<string>();
  const attemptHistory = new Map<string, { count: number; resetAt: number }>();

  function hasActiveGuard(): boolean {
    return Boolean(cachedPref || hasAnyModelLock(cachedModelLock));
  }

  function persistMergedModels(incoming: ModelOption[], notify = true): void {
    const merged = mergeModelCatalog(cachedModels, incoming);
    if (merged.length === 0) return;
    const changed = JSON.stringify(merged) !== JSON.stringify(cachedModels);
    cachedModels = merged;
    if (changed) {
      void saveAvailableModels(merged);
      if (notify) opts.onModelsChanged?.(merged);
    }
  }

  Promise.all([loadThinkingPref(), loadModelLockPref(), loadAvailableModels()]).then(
    ([pref, modelLock, models]) => {
      cachedPref = pref;
      cachedModelLock = modelLock;
      if (models.length > 0) cachedModels = models;
      syncActiveWatchers();
      if (hasActiveGuard()) scheduleCheck(300, 'storage-init');
    }
  );

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.gwa_thinking_pref_v1) {
      cachedPref = (changes.gwa_thinking_pref_v1.newValue as ThinkingPref) || null;
      verifiedSignature = null;
      attemptHistory.clear();
      syncActiveWatchers();
      if (cachedPref) {
        scheduleCheck(120, 'storage-sync');
      }
    }
    if (changes.gwa_model_lock_v1) {
      cachedModelLock = (changes.gwa_model_lock_v1.newValue as ModelLockPref) || null;
      verifiedModelSignature = null;
      unsupportedModels.clear();
      attemptHistory.clear();
      syncActiveWatchers();
      if (hasAnyModelLock(cachedModelLock)) {
        scheduleCheck(120, 'model-lock-sync');
      }
    }
    if (changes.gwa_available_models_v1?.newValue) {
      const incoming = changes.gwa_available_models_v1.newValue as ModelOption[];
      if (Array.isArray(incoming)) cachedModels = mergeModelCatalog(cachedModels, incoming);
    }
  });

  function decodeVeMetadata(jslog: string): unknown {
    if (typeof jslog !== 'string') return null;
    const m = jslog.match(/BardVeMetadataKey:([A-Za-z0-9+/_=-]+)/);
    if (!m) return null;
    try {
      let b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      return JSON.parse(atob(b64));
    } catch {
      return null;
    }
  }

  function extractModeIdFromButton(btn: Element | null): string {
    if (!btn) return '';
    const meta = decodeVeMetadata(btn.getAttribute('jslog') || '');
    if (Array.isArray(meta)) {
      for (let i = meta.length - 1; i >= 0; i--) {
        const entry = meta[i];
        if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[0].length >= 8) {
          return entry[0];
        }
      }
    }
    // Luminous/Islands UI omits jslog; resolve current model from button text / aria-label against catalog
    if (cachedModels.length > 0) {
      const labelEl = btn.querySelector(SELECTORS.modePillLabel);
      const pillText = ((labelEl ? labelEl.textContent : btn.textContent) || '')
        .replace(/\s+/g, ' ')
        .trim();
      const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
      const hay = `${pillText} ${ariaLabel}`.toLowerCase();
      const sorted = [...cachedModels].sort((a, b) => b.label.length - a.label.length);
      for (const m of sorted) {
        const needle = m.label.trim().toLowerCase();
        if (!needle) continue;
        if (pillText.toLowerCase() === needle || hay.includes(needle)) {
          return m.id;
        }
      }
    }
    return '';
  }

  function extractThinkingLevelFromItem(
    item: Element | null
  ): { level: number; modeId: string; label: string } | null {
    if (!item) return null;
    const jslog = item.getAttribute('jslog') || '';
    if (jslog.startsWith('323336;') || jslog.includes(';323336;')) {
      const meta = decodeVeMetadata(jslog);
      if (Array.isArray(meta)) {
        for (let i = meta.length - 1; i >= 0; i--) {
          const entry = meta[i];
          if (Array.isArray(entry) && typeof entry[1] === 'number' && entry[1] > 0) {
            return {
              level: entry[1],
              modeId: typeof entry[0] === 'string' ? entry[0] : '',
              label:
                LEVEL_LABELS[entry[1]] ||
                (item.textContent || '').trim().split(/\s+/)[0] ||
                String(entry[1]),
            };
          }
        }
      }
    }
    const htmlEl = item as HTMLElement;
    const raw = (htmlEl.innerText || item.textContent || '').trim();
    const firstLine = raw.split(/[\r\n]+/)[0]?.trim() || '';
    const firstToken = firstLine.split(/\s+/)[0] || '';
    // Match both standalone token ("高") and concatenated label+desc from textContent ("高超级详尽")
    if (/^(?:极低|Minimal)(?:$|\s|[^a-zA-Z])/i.test(firstToken)) {
      return { level: 3, modeId: '', label: /^Minimal/i.test(firstToken) ? 'Minimal' : '极低' };
    }
    if (/^(?:低|标准|Low|Standard)(?:$|\s|[^a-zA-Z])/i.test(firstToken)) {
      return { level: 1, modeId: '', label: /^(?:Low|Standard)/i.test(firstToken) ? 'Low' : '低' };
    }
    if (/^(?:中|Medium)(?:$|\s|[^a-zA-Z])/i.test(firstToken)) {
      return { level: 4, modeId: '', label: /^Medium/i.test(firstToken) ? 'Medium' : '中' };
    }
    if (/^(?:高|High)(?:$|\s|[^a-zA-Z])/i.test(firstToken)) {
      return { level: 2, modeId: '', label: /^High/i.test(firstToken) ? 'High' : '高' };
    }
    return null;
  }

  function findThinkingSubmenuTrigger(): HTMLElement | null {
    const legacy = document.querySelector<HTMLElement>(SELECTORS.thinkingSubmenuTrigger);
    if (legacy) return legacy;
    const items = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="menu"] [role="menuitem"], [role="menuitem"][aria-haspopup="menu"]'
      )
    );
    for (const el of items) {
      const txt = `${el.textContent || ''} ${el.getAttribute('aria-label') || ''}`
        .replace(/\s+/g, ' ')
        .trim();
      if (/^(?:思考等级|Thinking\s*level|Thinking)/i.test(txt)) {
        return el;
      }
    }
    return null;
  }

  function isThinkingLevelMenuItem(item: Element | null): boolean {
    if (!item || item.getAttribute('role') !== 'menuitemradio') return false;
    if (extractModelIdFromOptionTestId(item.getAttribute('data-test-id'))) return false;
    const jslog = item.getAttribute('jslog') || '';
    if (jslog.startsWith('323336;') || jslog.includes(';323336;')) return true;
    const trigger = findThinkingSubmenuTrigger();
    const controlsId = trigger?.getAttribute('aria-controls');
    if (controlsId) {
      const submenu = document.getElementById(controlsId);
      if (submenu && submenu.contains(item)) return true;
    }
    // Luminous/Islands UI renders thinking level options as menuitemradio without jslog
    return Boolean(extractThinkingLevelFromItem(item));
  }

  function parseLevelFromButtonText(btn: Element | null): number | null {
    if (!btn) return null;
    const labelEl = btn.querySelector(SELECTORS.modePillLabel);
    const pillText = ((labelEl ? labelEl.textContent : btn.textContent) || '')
      .replace(/\s+/g, ' ')
      .trim();
    const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
    const combined = `${pillText} ${ariaLabel}`;

    if (/(?:^|[\s“"'])(?:极低|Minimal)(?:$|[\s”"'])/i.test(combined)) return 3;
    if (/(?:^|[\s“"'])(?:高|High)(?:$|[\s”"'])/i.test(combined)) return 2;
    if (/(?:^|[\s“"'])(?:中|Medium)(?:$|[\s”"'])/i.test(combined)) return 4;
    if (/(?:^|[\s“"'])(?:低|Low)(?:$|[\s”"'])/i.test(combined)) return 1;
    return null;
  }

  function getModeButton(): HTMLButtonElement | null {
    return document.querySelector<HTMLButtonElement>(SELECTORS.modeMenuButton);
  }

  function getButtonSignature(btn: Element, preferredLevel: number): string {
    const modeId = extractModeIdFromButton(btn);
    const labelEl = btn.querySelector(SELECTORS.modePillLabel);
    const pillText = ((labelEl ? labelEl.textContent : btn.textContent) || '')
      .replace(/\s+/g, ' ')
      .trim();
    const ariaLabel = (btn.getAttribute('aria-label') || '').trim();
    return `${modeId}|${pillText}|${ariaLabel}|${preferredLevel}`;
  }

  function ensureRestoreStyle(): void {
    if (document.getElementById('gwa-restore-style')) return;
    const style = document.createElement('style');
    style.id = 'gwa-restore-style';
    style.textContent =
      'html.gwa-restoring .cdk-overlay-container, html.gwa-restoring .cdk-overlay-popover, html.gwa-restoring [role="menu"] { opacity: 0 !important; }';
    (document.head || document.documentElement).appendChild(style);
  }

  function harvestModelOptionsFromDom(): ModelOption[] {
    const items = Array.from(document.querySelectorAll<HTMLElement>(SELECTORS.modelOptionItems));
    const found: ModelOption[] = [];
    for (const item of items) {
      const id = extractModelIdFromOptionTestId(item.getAttribute('data-test-id'));
      if (!id) continue;
      const existing = cachedModels.find((m) => m.id === id);
      const label =
        existing?.label ||
        formatMenuItemModelLabel(
          (item.innerText || item.textContent || '').replace(/\n+/g, ' '),
          id
        );
      found.push({ id, label });
    }
    if (found.length > 0) {
      persistMergedModels(found);
    }
    return found;
  }

  async function waitForElement<T>(finder: () => T | null, timeoutMs: number): Promise<T | null> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const el = finder();
      if (el) return el;
      await sleep(25);
    }
    return null;
  }

  function findThinkingOptionItems(trigger: Element | null): HTMLElement[] {
    const byJslog = Array.from(
      document.querySelectorAll<HTMLElement>(SELECTORS.thinkingOptionItems)
    );
    if (byJslog.length > 0) return byJslog;
    const controlsId = trigger?.getAttribute('aria-controls');
    if (controlsId) {
      const submenu = document.getElementById(controlsId);
      if (submenu) {
        const subItems = Array.from(
          submenu.querySelectorAll<HTMLElement>(
            'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]'
          )
        );
        if (subItems.length > 0) return subItems;
      }
    }
    // Luminous/Islands UI fallback: menuitemradio items without bard-mode-option-* whose label matches a thinking level
    const radios = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[role="menu"] [role="menuitemradio"]:not([data-test-id^="bard-mode-option-"])'
      )
    );
    return radios.filter((el) => Boolean(extractThinkingLevelFromItem(el)));
  }

  function isMenuOpen(modeBtn: HTMLButtonElement): boolean {
    return (
      modeBtn.getAttribute('aria-expanded') === 'true' || modeBtn.hasAttribute('data-popup-open')
    );
  }

  async function closeMenuIfOpen(modeBtn: HTMLButtonElement): Promise<void> {
    if (isMenuOpen(modeBtn)) {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })
      );
      await sleep(40);
      if (isMenuOpen(modeBtn)) {
        modeBtn.click();
        await sleep(40);
      }
    }
  }

  function recordManualSelection(item: Element): void {
    if (isRestoring) return;
    if (item.getAttribute('aria-disabled') === 'true') return;

    const modelId = extractModelIdFromOptionTestId(item.getAttribute('data-test-id'));
    if (modelId) {
      const existing = cachedModels.find((m) => m.id === modelId);
      const label =
        existing?.label ||
        formatMenuItemModelLabel(
          ((item as HTMLElement).innerText || item.textContent || '').replace(/\n+/g, ' '),
          modelId
        );
      persistMergedModels([{ id: modelId, label }]);
      const inTaskMode = isInTaskMode();
      if (resolveTargetModelId(cachedModelLock, inTaskMode)) {
        const nextLock = updateModelLockPref(
          cachedModelLock,
          inTaskMode ? 'task' : 'chat',
          modelId,
          label
        );
        cachedModelLock = nextLock;
        verifiedModelSignature = null;
        attemptHistory.clear();
        syncActiveWatchers();
        void saveModelLockPref(nextLock);
        opts.onModelLockChanged?.(nextLock);
      }
      return;
    }

    if (!isThinkingLevelMenuItem(item)) return;
    const info = extractThinkingLevelFromItem(item);
    if (info && info.level) {
      const pref: ThinkingPref = {
        level: info.level,
        label: info.label || LEVEL_LABELS[info.level] || String(info.level),
        updatedAt: Date.now(),
      };
      cachedPref = pref;
      verifiedSignature = null;
      attemptHistory.clear();
      syncActiveWatchers();
      saveThinkingPref(pref);
      opts.onPrefChanged?.(pref);
    }
  }

  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted || isRestoring) return;
      const target = (e.target as Element | null)?.closest?.(
        'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]'
      );
      if (target) recordManualSelection(target);
    },
    true
  );

  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.isTrusted || isRestoring) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const target =
        (e.target as Element | null)?.closest?.(
          'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]'
        ) ||
        document.activeElement?.closest?.(
          'gem-menu-item[role="menuitemradio"], [role="menuitemradio"]'
        );
      if (target) recordManualSelection(target);
    },
    true
  );

  function canAttempt(key: string): boolean {
    const now = Date.now();
    const hist = attemptHistory.get(key);
    if (hist && now < hist.resetAt) {
      if (hist.count >= 2) return false;
      hist.count += 1;
      return true;
    }
    attemptHistory.set(key, { count: 1, resetAt: now + 6000 });
    return true;
  }

  async function restoreModelLock(modeBtn: HTMLButtonElement, reason: string): Promise<boolean> {
    const inTaskMode = isInTaskMode();
    const targetModelId = resolveTargetModelId(cachedModelLock, inTaskMode);
    if (!targetModelId) return false;

    const modeName = inTaskMode ? 'task' : 'chat';
    const unsupportedKey = `${modeName}:${targetModelId}`;
    if (unsupportedModels.has(unsupportedKey)) return false;

    const currentModelId = extractModeIdFromButton(modeBtn);
    const modelSig = `${modeName}|${currentModelId}|${targetModelId}`;
    if (currentModelId && currentModelId === targetModelId) {
      verifiedModelSignature = modelSig;
      return false;
    }
    if (verifiedModelSignature === modelSig) return false;
    if (!canAttempt(`model:${modelSig}`)) return false;

    isRestoring = true;
    ensureRestoreStyle();
    document.documentElement.classList.add('gwa-restoring');
    try {
      modeBtn.click();
      const options = await waitForElement(() => {
        const items = Array.from(
          document.querySelectorAll<HTMLElement>(SELECTORS.modelOptionItems)
        );
        return items.length > 0 ? items : null;
      }, 650);
      if (!options) {
        await closeMenuIfOpen(modeBtn);
        return false;
      }

      harvestModelOptionsFromDom();
      const targetItem = options.find(
        (el) => extractModelIdFromOptionTestId(el.getAttribute('data-test-id')) === targetModelId
      );
      if (!targetItem || targetItem.getAttribute('aria-disabled') === 'true') {
        unsupportedModels.add(unsupportedKey);
        await closeMenuIfOpen(modeBtn);
        return false;
      }

      if (targetItem.getAttribute('aria-checked') === 'true') {
        verifiedModelSignature = modelSig;
        await closeMenuIfOpen(modeBtn);
        return false;
      }

      const label =
        cachedModels.find((m) => m.id === targetModelId)?.label ||
        formatMenuItemModelLabel(
          (targetItem.innerText || targetItem.textContent || '').replace(/\n+/g, ' '),
          targetModelId
        );
      console.info(
        `[Bri Web Agent] ${inTaskMode ? '任务' : '对话'}模式模型自动切换 (${reason}) -> ${label}`
      );
      targetItem.click();
      await sleep(180);
      await closeMenuIfOpen(modeBtn);
      verifiedModelSignature = `${modeName}|${targetModelId}|${targetModelId}`;
      verifiedSignature = null;
      return true;
    } catch {
      await closeMenuIfOpen(modeBtn);
      return false;
    } finally {
      document.documentElement.classList.remove('gwa-restoring');
      isRestoring = false;
    }
  }

  async function checkAndRestore(reason: string): Promise<void> {
    if (isRestoring || document.hidden) return;
    if (!hasActiveGuard()) return;

    const modeBtn = getModeButton();
    if (!modeBtn || modeBtn.disabled || modeBtn.getAttribute('aria-disabled') === 'true') return;
    if (modeBtn.getAttribute('aria-expanded') === 'true') return;

    // 1. Apply Chat/Task model lock first (switching model can reset thinking level)
    const switchedModel = await restoreModelLock(modeBtn, reason);
    if (switchedModel && cachedPref) {
      await sleep(100);
    }

    // 2. Apply thinking level guard
    const preferred = cachedPref;
    if (!preferred) return;

    const currentBtn = getModeButton();
    if (!currentBtn || currentBtn.disabled || currentBtn.getAttribute('aria-disabled') === 'true')
      return;
    if (currentBtn.getAttribute('aria-expanded') === 'true') return;

    const modeId = extractModeIdFromButton(currentBtn);
    const modeKey = `${modeId}:${preferred.level}`;
    if (modeId && unsupportedModeLevels.has(modeKey)) return;

    const sig = getButtonSignature(currentBtn, preferred.level);
    const detectedLevel = parseLevelFromButtonText(currentBtn);
    const headerMismatch =
      lastHeaderLevel !== null &&
      Date.now() - lastHeaderAt < 4000 &&
      lastHeaderLevel !== preferred.level;

    if (detectedLevel === preferred.level && !headerMismatch) {
      verifiedSignature = sig;
      return;
    }
    if (detectedLevel === null && preferred.level === 1 && !headerMismatch) {
      verifiedSignature = sig;
      return;
    }
    if (verifiedSignature === sig && !headerMismatch) return;

    if (!canAttempt(`think:${sig}`)) return;

    isRestoring = true;
    ensureRestoreStyle();
    document.documentElement.classList.add('gwa-restoring');

    try {
      currentBtn.click();
      // Luminous UI may render thinking options either inline in the main menu or inside a submenu
      const menuReady = await waitForElement(() => {
        const inline = findThinkingOptionItems(null);
        if (inline.length > 0) return { kind: 'inline' as const, items: inline };
        const trig = findThinkingSubmenuTrigger();
        if (trig) return { kind: 'submenu' as const, trigger: trig };
        return null;
      }, 650);

      if (!menuReady) {
        if (modeId) unsupportedModeLevels.add(modeKey);
        await closeMenuIfOpen(currentBtn);
        return;
      }

      let options: HTMLElement[] | null = null;
      if (menuReady.kind === 'inline') {
        options = menuReady.items;
      } else {
        const trigger = menuReady.trigger;
        if (trigger.getAttribute('aria-disabled') === 'true') {
          if (modeId) unsupportedModeLevels.add(modeKey);
          await closeMenuIfOpen(currentBtn);
          return;
        }
        trigger.click();
        options = await waitForElement(() => {
          const items = findThinkingOptionItems(trigger);
          return items.length > 0 ? items : null;
        }, 220);

        if (!options) {
          trigger.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
          trigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
          options = await waitForElement(() => {
            const items = findThinkingOptionItems(trigger);
            return items.length > 0 ? items : null;
          }, 500);
        }
      }

      if (!options || options.length === 0) {
        await closeMenuIfOpen(currentBtn);
        return;
      }

      let targetItem: HTMLElement | null = null;
      for (const item of options) {
        const info = extractThinkingLevelFromItem(item);
        if (info && info.level === preferred.level) {
          targetItem = item;
          break;
        }
      }

      if (!targetItem || targetItem.getAttribute('aria-disabled') === 'true') {
        if (modeId) unsupportedModeLevels.add(modeKey);
        await closeMenuIfOpen(currentBtn);
        return;
      }

      if (targetItem.getAttribute('aria-checked') === 'true') {
        await closeMenuIfOpen(currentBtn);
        verifiedSignature = getButtonSignature(currentBtn, preferred.level);
        lastHeaderLevel = preferred.level;
        lastHeaderAt = Date.now();
        return;
      }

      console.info(
        `[Bri Web Agent] 检测到思考等级被重置 (${reason})，自动还原为 ${preferred.label}`
      );
      targetItem.click();
      await sleep(120);
      await closeMenuIfOpen(currentBtn);
      lastHeaderLevel = preferred.level;
      lastHeaderAt = Date.now();
      verifiedSignature = getButtonSignature(currentBtn, preferred.level);
    } catch {
      await closeMenuIfOpen(currentBtn);
    } finally {
      document.documentElement.classList.remove('gwa-restoring');
      isRestoring = false;
    }
  }

  function scheduleCheck(delayMs: number, reason: string): void {
    if (isRestoring) return;
    if (checkTimer !== null) clearTimeout(checkTimer);
    checkTimer = window.setTimeout(() => {
      checkTimer = null;
      checkAndRestore(reason);
    }, delayMs);
  }

  let observer: MutationObserver | null = null;
  let periodicTimer: number | null = null;
  let observing = false;

  function ensureObserver(): MutationObserver {
    if (!observer) {
      observer = new MutationObserver((mutations) => {
        if (isRestoring || !hasActiveGuard()) return;
        const modeBtn = getModeButton();
        if (!modeBtn) return;

        for (const m of mutations) {
          const target = m.target;
          if (!target) continue;
          if (
            target === modeBtn ||
            modeBtn.contains(target) ||
            (target.nodeType === 1 && (target as Element).querySelector?.(SELECTORS.modeMenuButton))
          ) {
            scheduleCheck(100, 'button-mutation');
            return;
          }
          if (
            m.type === 'attributes' &&
            (m.attributeName === 'aria-pressed' || m.attributeName === 'aria-selected')
          ) {
            scheduleCheck(160, 'host-mode-switch');
            return;
          }
        }
      });
    }
    return observer;
  }

  function syncActiveWatchers(): void {
    const root = document.body || document.documentElement;
    if (hasActiveGuard() && root) {
      if (!observing) {
        ensureObserver().observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['aria-label', 'jslog', 'aria-pressed', 'aria-selected'],
        });
        observing = true;
      }
      if (periodicTimer === null) {
        periodicTimer = window.setInterval(() => {
          if (!document.hidden && !isRestoring && hasActiveGuard()) {
            checkAndRestore('periodic-check');
          }
        }, 2000);
      }
    } else {
      if (observing && observer) {
        observer.disconnect();
        observing = false;
      }
      if (periodicTimer !== null) {
        window.clearInterval(periodicTimer);
        periodicTimer = null;
      }
      if (checkTimer !== null) {
        window.clearTimeout(checkTimer);
        checkTimer = null;
      }
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && hasActiveGuard()) scheduleCheck(150, 'tab-visible');
  });

  async function discoverModels(): Promise<ModelOption[]> {
    if (isRestoring) return cachedModels;
    const modeBtn = getModeButton();
    if (!modeBtn || modeBtn.disabled || modeBtn.getAttribute('aria-disabled') === 'true') {
      return cachedModels;
    }
    if (modeBtn.getAttribute('aria-expanded') === 'true') {
      harvestModelOptionsFromDom();
      return cachedModels;
    }
    isRestoring = true;
    ensureRestoreStyle();
    document.documentElement.classList.add('gwa-restoring');
    try {
      modeBtn.click();
      await waitForElement(() => {
        const items = document.querySelectorAll(SELECTORS.modelOptionItems);
        return items.length > 0 ? items : null;
      }, 650);
      harvestModelOptionsFromDom();
    } finally {
      await closeMenuIfOpen(modeBtn);
      document.documentElement.classList.remove('gwa-restoring');
      isRestoring = false;
    }
    return cachedModels;
  }

  return {
    notifyHeaderLevel(level: number) {
      lastHeaderLevel = level;
      lastHeaderAt = Date.now();
      if (cachedPref && level !== cachedPref.level && !isRestoring) {
        scheduleCheck(120, `header-mismatch:${level}->${cachedPref.level}`);
      }
    },
    updateModelCatalog(models: ModelOption[]) {
      if (Array.isArray(models) && models.length > 0) {
        persistMergedModels(models);
      }
    },
    discoverModels,
  };
}
