import {
  matchSlashAutocomplete,
  type SlashAutocompleteMatch,
  type SlashCommandDef,
} from '../core/slash-commands';
import { getEditorElement, getEditorText, isInTaskMode, replaceEditorText } from './gemini-dom';

export interface SlashMenuHandle {
  isOpen: () => boolean;
  close: () => void;
  destroy: () => void;
}

const HOST_ID = 'gwa-slash-menu-host';

const MENU_CSS = `
:host {
  all: initial;
}
.gwa-slash-menu {
  position: fixed;
  z-index: 2147483640;
  min-width: 280px;
  max-width: 380px;
  padding: 5px;
  border-radius: 12px;
  background: rgba(24, 25, 28, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(14px);
  color: #f1f3f5;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  user-select: none;
}
.gwa-slash-menu.light {
  background: rgba(255, 255, 255, 0.97);
  border-color: rgba(0, 0, 0, 0.1);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14);
  color: #1f2328;
}
.gwa-slash-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 8px 5px;
  font-size: 10.5px;
  color: #9aa0a6;
}
.gwa-slash-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
  padding: 7px 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font: inherit;
}
.gwa-slash-item:hover,
.gwa-slash-item.active {
  background: rgba(138, 180, 248, 0.16);
}
.gwa-slash-menu.light .gwa-slash-item:hover,
.gwa-slash-menu.light .gwa-slash-item.active {
  background: rgba(26, 115, 232, 0.1);
}
.gwa-slash-cmd {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-weight: 600;
  font-size: 12px;
  color: #8ab4f8;
  flex-shrink: 0;
}
.gwa-slash-menu.light .gwa-slash-cmd {
  color: #1a73e8;
}
.gwa-slash-label {
  font-weight: 600;
  flex-shrink: 0;
}
.gwa-slash-desc {
  color: #9aa0a6;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.gwa-slash-menu.light .gwa-slash-desc {
  color: #5f6368;
}
`;

function isLightPage(): boolean {
  const cls = `${document.documentElement?.className || ''} ${document.body?.className || ''}`;
  if (cls.includes('dark-theme')) return false;
  if (cls.includes('light-theme')) return true;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ?? false;
}

export function installSlashCommandMenu(): SlashMenuHandle {
  let host = document.getElementById(HOST_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = HOST_ID;
    document.documentElement.appendChild(host);
  }
  const shadow = host.shadowRoot || host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '';

  const styleEl = document.createElement('style');
  styleEl.textContent = MENU_CSS;
  shadow.appendChild(styleEl);

  const menuEl = document.createElement('div');
  menuEl.className = 'gwa-slash-menu';
  menuEl.style.display = 'none';
  shadow.appendChild(menuEl);

  let currentMatch: SlashAutocompleteMatch | null = null;
  let activeIndex = 0;

  function close() {
    currentMatch = null;
    activeIndex = 0;
    menuEl.style.display = 'none';
  }

  function applyCommand(def: SlashCommandDef) {
    const editor = getEditorElement();
    if (!editor || !currentMatch) {
      close();
      return;
    }
    const nextText = `${currentMatch.prefix}${def.command} `;
    replaceEditorText(editor, nextText);
    close();
  }

  function render() {
    if (!currentMatch || currentMatch.items.length === 0) {
      close();
      return;
    }
    const editor = getEditorElement();
    if (!editor) {
      close();
      return;
    }
    const rect = editor.getBoundingClientRect();
    menuEl.className = isLightPage() ? 'gwa-slash-menu light' : 'gwa-slash-menu';
    menuEl.innerHTML = '';

    const head = document.createElement('div');
    head.className = 'gwa-slash-head';
    head.innerHTML = '<span>任务模式斜杠命令</span><span>↑↓ 选择 · Tab/Enter 上屏</span>';
    menuEl.appendChild(head);

    currentMatch.items.forEach((def, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === activeIndex ? 'gwa-slash-item active' : 'gwa-slash-item';
      btn.innerHTML = `
        <span class="gwa-slash-cmd">${def.command}</span>
        <span class="gwa-slash-label">${def.label}</span>
        <span class="gwa-slash-desc">${def.desc}</span>
      `;
      btn.addEventListener('mousedown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        applyCommand(def);
      });
      menuEl.appendChild(btn);
    });

    menuEl.style.display = 'block';
    const menuH = menuEl.offsetHeight || 160;
    const top = Math.max(10, rect.top - menuH - 8);
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - 360));
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  }

  function refresh() {
    if (!isInTaskMode()) {
      close();
      return;
    }
    const editor = getEditorElement();
    if (!editor) {
      close();
      return;
    }
    const raw = getEditorText(editor);
    // Preserve trailing space for chained commands like `/plan /`
    const fullRaw =
      editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
        ? editor.value || ''
        : (editor.innerText || editor.textContent || '').replace(/\u200B/g, '').replace(/\n$/, '');
    const m = matchSlashAutocomplete(fullRaw || raw);
    if (!m) {
      close();
      return;
    }
    currentMatch = m;
    if (activeIndex >= m.items.length) activeIndex = 0;
    render();
  }

  const onInput = (e: Event) => {
    if (
      e.type === 'keyup' &&
      ['Escape', 'Tab', 'Enter', 'ArrowUp', 'ArrowDown'].includes((e as KeyboardEvent).key)
    )
      return;
    const editor = getEditorElement();
    const target = e.target as Node | null;
    if (!editor || !target || (target !== editor && !editor.contains(target))) return;
    refresh();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!currentMatch || currentMatch.items.length === 0) return;
    const editor = getEditorElement();
    const target = e.target as Node | null;
    if (!editor || !target || (target !== editor && !editor.contains(target))) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = (activeIndex + 1) % currentMatch.items.length;
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = (activeIndex - 1 + currentMatch.items.length) % currentMatch.items.length;
      render();
    } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
      e.preventDefault();
      e.stopPropagation();
      (e as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();
      applyCommand(currentMatch.items[activeIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  const onDocClick = (e: MouseEvent) => {
    if (!currentMatch) return;
    const target = e.target as Node | null;
    const editor = getEditorElement();
    if (target && (host?.contains(target) || (editor && editor.contains(target)))) return;
    close();
  };

  document.addEventListener('input', onInput, true);
  document.addEventListener('keyup', onInput, true);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('mousedown', onDocClick, true);

  return {
    isOpen: () => Boolean(currentMatch && currentMatch.items.length > 0),
    close,
    destroy: () => {
      close();
      document.removeEventListener('input', onInput, true);
      document.removeEventListener('keyup', onInput, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onDocClick, true);
      host?.remove();
    },
  };
}
