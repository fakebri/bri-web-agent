import type { ModelLockPref, ModelOption } from './types';

const MODEL_OPTION_TEST_ID_RE = /^bard-mode-option-([a-f0-9]{8,})$/i;
const HEX_MODEL_ID_RE = /^[a-f0-9]{8,}$/i;

/** Parse the account's model catalog from otAQ7b's inner[15] array. */
export function parseModelCatalogFromOtAQ7b(inner: unknown): ModelOption[] {
  if (!Array.isArray(inner) || !Array.isArray(inner[15])) return [];
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  for (const entry of inner[15]) {
    if (!Array.isArray(entry)) continue;
    const id = typeof entry[0] === 'string' ? entry[0].trim() : '';
    const label = typeof entry[1] === 'string' ? entry[1].trim() : '';
    if (!id || !HEX_MODEL_ID_RE.test(id) || !label || seen.has(id)) continue;
    seen.add(id);
    const desc = typeof entry[2] === 'string' && entry[2].trim() ? entry[2].trim() : undefined;
    out.push({ id, label, ...(desc && desc !== label ? { desc } : {}) });
  }
  return out;
}

/**
 * Parse the account's model catalog from Luminous/Islands Relay/GraphQL payloads
 * (`bardModeConfigs` inside viewer/status response).
 */
export function parseModelCatalogFromRelayPayload(root: unknown): ModelOption[] {
  const seen = new Set<string>();
  const out: ModelOption[] = [];
  const visited = new Set<object>();

  function walk(node: unknown, depth: number) {
    if (depth > 14 || !node || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj.bardModeConfigs)) {
      for (const entry of obj.bardModeConfigs) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const id = typeof rec.id === 'string' ? rec.id.trim() : '';
        const label = typeof rec.title === 'string' ? rec.title.trim() : '';
        if (!id || !HEX_MODEL_ID_RE.test(id) || !label || seen.has(id)) continue;
        seen.add(id);
        const descRaw =
          typeof rec.description === 'string' && rec.description.trim()
            ? rec.description.trim()
            : typeof rec.titleForPicker === 'string' && rec.titleForPicker.trim()
              ? rec.titleForPicker.trim()
              : undefined;
        out.push({ id, label, ...(descRaw && descRaw !== label ? { desc: descRaw } : {}) });
      }
    }

    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  }

  walk(root, 0);
  return out;
}

function deepCloneJson<T>(val: T): T {
  return val === undefined ? val : (JSON.parse(JSON.stringify(val)) as T);
}

/**
 * Patch a Luminous/Islands `geminiModePolicy` object in-place so `MODE_PICKER_HOST_REMY`
 * (Task mode) entries inherit the full expandable thinking level options from their
 * matching `MODE_PICKER_HOST_CHAT` entries.
 */
export function patchGeminiModePolicy(policy: unknown): boolean {
  if (!policy || typeof policy !== 'object') return false;
  const configs = (policy as Record<string, unknown>).configs;
  if (!Array.isArray(configs) || configs.length === 0) return false;

  const chatByExactKey = new Map<string, Record<string, any>>();
  const chatByCategory = new Map<string, Record<string, any>>();

  for (const cfg of configs) {
    if (!cfg || typeof cfg !== 'object') continue;
    const rec = cfg as Record<string, any>;
    const hosts = rec.hosts;
    const mc = rec.modeConfig;
    const tl = rec.thinkingLevelConfigs;
    if (!Array.isArray(hosts) || !hosts.includes('MODE_PICKER_HOST_CHAT')) continue;
    if (!mc || typeof mc !== 'object') continue;

    const isExpandable =
      mc.thinkingLevelMenuDisplayStyle === 'THINKING_LEVEL_MENU_DISPLAY_STYLE_EXPANDABLE' ||
      (Array.isArray(tl) && tl.length > 1);
    if (!isExpandable || !Array.isArray(tl) || tl.length === 0) continue;

    const cat = typeof mc.modeCategory === 'string' ? mc.modeCategory : '';
    if (!cat) continue;
    const variant = typeof mc.modeVariantId === 'string' ? mc.modeVariantId : '';
    chatByExactKey.set(`${cat}|${variant}`, rec);
    if (!chatByCategory.has(cat)) chatByCategory.set(cat, rec);
  }

  if (chatByCategory.size === 0) return false;

  let modified = false;
  for (const cfg of configs) {
    if (!cfg || typeof cfg !== 'object') continue;
    const rec = cfg as Record<string, any>;
    const hosts = rec.hosts;
    const mc = rec.modeConfig;
    if (!Array.isArray(hosts) || !hosts.includes('MODE_PICKER_HOST_REMY')) continue;
    if (!mc || typeof mc !== 'object') continue;

    const cat = typeof mc.modeCategory === 'string' ? mc.modeCategory : '';
    if (!cat) continue;
    const variant = typeof mc.modeVariantId === 'string' ? mc.modeVariantId : '';
    const src = chatByExactKey.get(`${cat}|${variant}`) || chatByCategory.get(cat);
    if (!src) continue;

    const srcMc = src.modeConfig as Record<string, any>;
    const srcTl = deepCloneJson(src.thinkingLevelConfigs as Array<Record<string, any>>);
    for (const item of srcTl) {
      if (item && typeof item === 'object' && Array.isArray(item.disabledFeatureGates)) {
        item.disabledFeatureGates = item.disabledFeatureGates.filter(
          (g: unknown) => typeof g === 'string' && !/REMY|TASK/i.test(g)
        );
      }
    }

    mc.thinkingLevelMenuDisplayStyle = srcMc.thinkingLevelMenuDisplayStyle;
    if (srcMc.thinkingLevelMenuHeaderTitle != null) {
      mc.thinkingLevelMenuHeaderTitle = srcMc.thinkingLevelMenuHeaderTitle;
    }
    rec.thinkingLevelConfigs = srcTl;
    rec.implicitThinkingLevel = src.implicitThinkingLevel ?? null;
    modified = true;
  }

  return modified;
}

/**
 * Walk a parsed Relay/GraphQL response tree and patch every `geminiModePolicy` found in place.
 */
export function patchGeminiModePolicyTree(root: unknown): boolean {
  let modified = false;
  const visited = new Set<object>();

  function walk(node: unknown, depth: number) {
    if (depth > 14 || !node || typeof node !== 'object') return;
    if (visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }

    const obj = node as Record<string, unknown>;
    if (obj.geminiModePolicy && typeof obj.geminiModePolicy === 'object') {
      if (patchGeminiModePolicy(obj.geminiModePolicy)) {
        modified = true;
      }
    }
    for (const val of Object.values(obj)) {
      if (val && typeof val === 'object') walk(val, depth + 1);
    }
  }

  walk(root, 0);
  return modified;
}

/**
 * Extract the balanced JSON `{...}` or `[...]` slice starting at `openIdx` inside a raw JSON string.
 * Returns the end index (exclusive) or -1 if incomplete/unbalanced.
 */
function findBalancedJsonEnd(str: string, openIdx: number): number {
  const openCh = str[openIdx];
  const closeCh = openCh === '{' ? '}' : openCh === '[' ? ']' : '';
  if (!closeCh) return -1;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inStr = false;
      }
      continue;
    }
    if (ch === '"') {
      inStr = true;
    } else if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Patch `"geminiModePolicy":{...}` directly inside a raw JSON or partial Relay chunk string,
 * and extract any `bardModeConfigs` model catalog found in the same string.
 */
export function patchGeminiModePolicyInText(raw: string): {
  text: string;
  modified: boolean;
  catalog: ModelOption[];
} {
  if (typeof raw !== 'string') return { text: raw, modified: false, catalog: [] };
  const hasPolicy = raw.includes('"geminiModePolicy"');
  const hasCatalog = raw.includes('"bardModeConfigs"');
  if (!hasPolicy && !hasCatalog) return { text: raw, modified: false, catalog: [] };

  let catalog: ModelOption[] = [];
  if (hasCatalog) {
    const keyIdx = raw.indexOf('"bardModeConfigs"');
    const arrStart = raw.indexOf('[', keyIdx + 17);
    if (arrStart !== -1) {
      const arrEnd = findBalancedJsonEnd(raw, arrStart);
      if (arrEnd !== -1) {
        try {
          const arr = JSON.parse(raw.slice(arrStart, arrEnd));
          catalog = parseModelCatalogFromRelayPayload({ bardModeConfigs: arr });
        } catch {}
      }
    }
  }

  if (!hasPolicy) return { text: raw, modified: false, catalog };

  let out = raw;
  let modified = false;
  let searchFrom = 0;

  while (searchFrom < out.length) {
    const keyIdx = out.indexOf('"geminiModePolicy"', searchFrom);
    if (keyIdx === -1) break;
    const colonIdx = out.indexOf(':', keyIdx + 18);
    if (colonIdx === -1) break;
    let objStart = colonIdx + 1;
    while (objStart < out.length && /\s/.test(out[objStart])) objStart++;
    if (out[objStart] !== '{') {
      searchFrom = objStart + 1;
      continue;
    }
    const objEnd = findBalancedJsonEnd(out, objStart);
    if (objEnd === -1) break;
    try {
      const parsed = JSON.parse(out.slice(objStart, objEnd));
      if (patchGeminiModePolicy(parsed)) {
        const replacement = JSON.stringify(parsed);
        out = out.slice(0, objStart) + replacement + out.slice(objEnd);
        modified = true;
        searchFrom = objStart + replacement.length;
        continue;
      }
    } catch {}
    searchFrom = objEnd;
  }

  return { text: out, modified, catalog };
}

export function mergeModelCatalog(existing: ModelOption[], incoming: ModelOption[]): ModelOption[] {
  const map = new Map<string, ModelOption>();
  for (const item of existing) {
    if (item && typeof item.id === 'string' && HEX_MODEL_ID_RE.test(item.id) && item.label) {
      map.set(item.id, {
        id: item.id,
        label: item.label,
        ...(item.desc ? { desc: item.desc } : {}),
      });
    }
  }
  for (const item of incoming) {
    if (item && typeof item.id === 'string' && HEX_MODEL_ID_RE.test(item.id) && item.label) {
      const prev = map.get(item.id);
      map.set(item.id, {
        id: item.id,
        label: item.label,
        ...(item.desc ? { desc: item.desc } : prev?.desc ? { desc: prev.desc } : {}),
      });
    }
  }
  return Array.from(map.values());
}

export function extractModelIdFromOptionTestId(testId: string | null | undefined): string | null {
  if (!testId) return null;
  const match = testId.trim().match(MODEL_OPTION_TEST_ID_RE);
  return match?.[1] || null;
}

export function hasAnyModelLock(pref: ModelLockPref | null | undefined): boolean {
  return Boolean(pref && (pref.chatModelId || pref.taskModelId));
}

export function resolveTargetModelId(
  pref: ModelLockPref | null | undefined,
  isTaskMode: boolean
): string | null {
  if (!pref) return null;
  const id = isTaskMode ? pref.taskModelId : pref.chatModelId;
  return typeof id === 'string' && id.trim() ? id.trim() : null;
}

export function updateModelLockPref(
  current: ModelLockPref | null | undefined,
  mode: 'chat' | 'task',
  modelId: string | null,
  label?: string
): ModelLockPref | null {
  const cleanId = modelId && modelId.trim() ? modelId.trim() : null;
  const next: ModelLockPref = {
    chatModelId: current?.chatModelId ?? null,
    taskModelId: current?.taskModelId ?? null,
    ...(current?.chatModelLabel ? { chatModelLabel: current.chatModelLabel } : {}),
    ...(current?.taskModelLabel ? { taskModelLabel: current.taskModelLabel } : {}),
    updatedAt: Date.now(),
  };

  if (mode === 'chat') {
    next.chatModelId = cleanId;
    if (cleanId && label) next.chatModelLabel = label;
    else if (!cleanId) delete next.chatModelLabel;
  } else {
    next.taskModelId = cleanId;
    if (cleanId && label) next.taskModelLabel = label;
    else if (!cleanId) delete next.taskModelLabel;
  }

  return hasAnyModelLock(next) ? next : null;
}

export function setBothModelLocks(modelId: string | null, label?: string): ModelLockPref | null {
  const cleanId = modelId && modelId.trim() ? modelId.trim() : null;
  if (!cleanId) return null;
  return {
    chatModelId: cleanId,
    taskModelId: cleanId,
    ...(label ? { chatModelLabel: label, taskModelLabel: label } : {}),
    updatedAt: Date.now(),
  };
}

export function formatMenuItemModelLabel(rawText: string, fallbackId: string): string {
  const cleaned = (rawText || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return fallbackId;
  const tokens = cleaned.split(' ').filter(Boolean);
  // Gemini labels like "更深入的分析 Neon" put the model name at the end; strip trailing "新" badge if attached
  const last = tokens[tokens.length - 1] || cleaned;
  return last.replace(/新$/, '') || last;
}
