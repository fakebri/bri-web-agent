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
