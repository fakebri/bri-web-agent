import {
  matchSlashAutocomplete,
  type SkillLike,
  type SlashAutocompleteMatch,
  type SlashCommandDef,
} from '../core/slash-commands';
import { getEditorElement, getEditorText, isInTaskMode, replaceEditorText } from './gemini-dom';
import { SELECTORS } from './selectors';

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
  box-sizing: border-box;
  min-width: 300px;
  max-width: 460px;
  max-height: 344px;
  overflow-y: auto;
  padding: 5px;
  border-radius: 12px;
  background: rgba(24, 25, 28, 0.96);
  border: 1px solid rgba(255, 255, 255, 0.12);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(14px);
  color: #f1f3f5;
  color-scheme: dark;
  scrollbar-width: thin;
  scrollbar-color: rgba(255, 255, 255, 0.22) transparent;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 12px;
  user-select: none;
}
.gwa-slash-menu::-webkit-scrollbar {
  width: 6px;
}
.gwa-slash-menu::-webkit-scrollbar-track {
  background: transparent;
  margin: 6px 0;
}
.gwa-slash-menu::-webkit-scrollbar-thumb {
  background: rgba(255, 255, 255, 0.22);
  border-radius: 999px;
}
.gwa-slash-menu::-webkit-scrollbar-thumb:hover {
  background: rgba(255, 255, 255, 0.34);
}
.gwa-slash-menu.light {
  background: rgba(255, 255, 255, 0.97);
  border-color: rgba(0, 0, 0, 0.1);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.14);
  color: #1f2328;
  color-scheme: light;
  scrollbar-color: rgba(0, 0, 0, 0.22) transparent;
}
.gwa-slash-menu.light::-webkit-scrollbar-thumb {
  background: rgba(0, 0, 0, 0.22);
}
.gwa-slash-menu.light::-webkit-scrollbar-thumb:hover {
  background: rgba(0, 0, 0, 0.34);
}
.gwa-slash-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 3px 8px 5px;
  font-size: 10.5px;
  color: #9aa0a6;
}
.gwa-slash-section {
  padding: 5px 8px 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: #9aa0a6;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  margin-top: 3px;
}
.gwa-slash-menu.light .gwa-slash-section {
  color: #5f6368;
  border-top-color: rgba(0, 0, 0, 0.08);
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

type MenuEntry = { kind: 'command'; def: SlashCommandDef } | { kind: 'skill'; skill: SkillLike };

function isLightPage(): boolean {
  const hostTheme =
    document.documentElement?.getAttribute('data-host-theme') ||
    document.body?.getAttribute('data-host-theme') ||
    '';
  if (hostTheme === 'dark') return false;
  if (hostTheme === 'light') return true;
  const cls = `${document.documentElement?.className || ''} ${document.body?.className || ''}`;
  if (cls.includes('dark-theme')) return false;
  if (cls.includes('light-theme')) return true;
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ?? false;
}

export function installSlashCommandMenu(
  getSkills: () => readonly SkillLike[] = () => []
): SlashMenuHandle {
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
  let currentTaskMode = false;
  let flatEntries: MenuEntry[] = [];
  let activeIndex = 0;

  function close() {
    currentMatch = null;
    flatEntries = [];
    activeIndex = 0;
    menuEl.style.display = 'none';
  }

  function applyEntry(entry: MenuEntry) {
    const editor = getEditorElement();
    if (!editor || !currentMatch) {
      close();
      return;
    }
    const token = entry.kind === 'command' ? entry.def.command : `/skill:${entry.skill.name}`;
    const nextText = `${currentMatch.prefix}${token} `;
    replaceEditorText(editor, nextText);
    close();
  }

  function createMenuRow(
    cmdText: string,
    labelText: string,
    descText: string,
    isActive: boolean,
    entry: MenuEntry
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isActive ? 'gwa-slash-item active' : 'gwa-slash-item';

    const cmdSpan = document.createElement('span');
    cmdSpan.className = 'gwa-slash-cmd';
    cmdSpan.textContent = cmdText;
    btn.appendChild(cmdSpan);

    if (labelText) {
      const labelSpan = document.createElement('span');
      labelSpan.className = 'gwa-slash-label';
      labelSpan.textContent = labelText;
      btn.appendChild(labelSpan);
    }

    if (descText) {
      const descSpan = document.createElement('span');
      descSpan.className = 'gwa-slash-desc';
      descSpan.textContent = descText;
      btn.appendChild(descSpan);
    }

    btn.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      applyEntry(entry);
    });
    return btn;
  }

  function render() {
    if (!currentMatch || flatEntries.length === 0) {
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
    menuEl.textContent = '';

    const head = document.createElement('div');
    head.className = 'gwa-slash-head';
    const headTitle = document.createElement('span');
    headTitle.textContent = currentTaskMode ? '任务模式斜杠命令' : 'Skill 命令';
    const headHint = document.createElement('span');
    headHint.textContent = '↑↓ 选择 · Tab/Enter 上屏';
    head.appendChild(headTitle);
    head.appendChild(headHint);
    menuEl.appendChild(head);

    let activeEl: HTMLButtonElement | null = null;
    let idx = 0;

    for (const def of currentMatch.items) {
      const isActive = idx === activeIndex;
      const btn = createMenuRow(def.command, def.label, def.desc, isActive, {
        kind: 'command',
        def,
      });
      if (isActive) activeEl = btn;
      menuEl.appendChild(btn);
      idx++;
    }

    if (currentMatch.skills.length > 0) {
      const section = document.createElement('div');
      section.className = 'gwa-slash-section';
      section.textContent = 'Skill';
      menuEl.appendChild(section);

      for (const skill of currentMatch.skills) {
        const isActive = idx === activeIndex;
        const btn = createMenuRow(`/skill:${skill.name}`, '', skill.description, isActive, {
          kind: 'skill',
          skill,
        });
        if (isActive) activeEl = btn;
        menuEl.appendChild(btn);
        idx++;
      }
    }

    menuEl.style.display = 'block';
    menuEl.style.maxWidth = `${Math.max(240, Math.min(460, window.innerWidth - 24))}px`;
    const menuRect = menuEl.getBoundingClientRect();
    const menuH = Math.ceil(menuRect.height || menuEl.offsetHeight || 160);
    const menuW = Math.ceil(menuRect.width || menuEl.offsetWidth || 380);
    const inputContainer = editor.closest?.(SELECTORS.inputContainers);
    const containerTop = inputContainer?.getBoundingClientRect().top;
    const anchorTop =
      typeof containerTop === 'number' && containerTop > 0 && containerTop < rect.top
        ? containerTop
        : rect.top;
    const top = Math.max(10, anchorTop - menuH - 10);
    const left = Math.max(10, Math.min(rect.left, window.innerWidth - menuW - 12));
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }

  function refresh() {
    const taskMode = isInTaskMode();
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
    const m = matchSlashAutocomplete(fullRaw || raw, getSkills(), { skillsOnly: !taskMode });
    if (!m) {
      close();
      return;
    }
    currentTaskMode = taskMode;
    currentMatch = m;
    flatEntries = [
      ...m.items.map((def): MenuEntry => ({ kind: 'command', def })),
      ...m.skills.map((skill): MenuEntry => ({ kind: 'skill', skill })),
    ];
    if (activeIndex >= flatEntries.length) activeIndex = 0;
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
    if (!currentMatch || flatEntries.length === 0) return;
    const editor = getEditorElement();
    const target = e.target as Node | null;
    if (!editor || !target || (target !== editor && !editor.contains(target))) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = (activeIndex + 1) % flatEntries.length;
      render();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      activeIndex = (activeIndex - 1 + flatEntries.length) % flatEntries.length;
      render();
    } else if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.isComposing)) {
      e.preventDefault();
      e.stopPropagation();
      (e as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.();
      applyEntry(flatEntries[activeIndex]);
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
    isOpen: () => Boolean(currentMatch && flatEntries.length > 0),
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
