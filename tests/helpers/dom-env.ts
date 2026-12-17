/**
 * Minimal browser-like globals for testing DOM adapters under node:test using happy-dom.
 * Call installDomEnv() BEFORE dynamically importing modules that touch `document`.
 */
import { Window } from 'happy-dom';

export interface DomEnv {
  window: Window;
  document: Document;
  setHtml(html: string): void;
  /** Wait for MutationObserver callbacks to run. */
  flushMutations(): Promise<void>;
}

let current: DomEnv | null = null;

export function installDomEnv(url = 'https://gemini.google.com/app/abc123'): DomEnv {
  if (current) return current;
  const window = new Window({ url });
  const g = globalThis as Record<string, unknown>;
  const w = window as unknown as Record<string, unknown>;
  for (const key of [
    'document',
    'location',
    'navigator',
    'MutationObserver',
    'HTMLElement',
    'HTMLButtonElement',
    'HTMLTextAreaElement',
    'HTMLInputElement',
    'Element',
    'Node',
    'Event',
    'KeyboardEvent',
    'InputEvent',
    'CustomEvent',
  ]) {
    Object.defineProperty(g, key, { value: w[key], configurable: true, writable: true });
  }
  Object.defineProperty(g, 'window', { value: window, configurable: true, writable: true });
  g.getComputedStyle = window.getComputedStyle.bind(window);

  // happy-dom does no layout: report a non-zero box for connected, non-hidden elements so
  // visibility checks behave like a real page.
  const proto = (window.HTMLElement as unknown as { prototype: HTMLElement }).prototype;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const visible = this.isConnected && !this.closest('[hidden]');
    const w = visible ? 120 : 0;
    const h = visible ? 24 : 0;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: w,
      bottom: h,
      width: w,
      height: h,
      toJSON() {},
    } as DOMRect;
  };

  current = {
    window,
    document: window.document as unknown as Document,
    setHtml(html: string) {
      (window.document.body as unknown as HTMLElement).innerHTML = html;
    },
    async flushMutations() {
      await new Promise((r) => setTimeout(r, 0));
      await new Promise((r) => setTimeout(r, 0));
    },
  };
  return current;
}
