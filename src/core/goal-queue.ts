import type { QueuedGoal } from './types';

export function enqueueGoal(
  queue: readonly QueuedGoal[],
  text: string,
  now = Date.now(),
  id?: string
): QueuedGoal[] {
  const clean = (text || '').trim();
  if (!clean) return [...queue];
  const item: QueuedGoal = {
    id: id || `${now}_${Math.random().toString(36).slice(2, 8)}`,
    text: clean,
    createdAt: now,
  };
  return [...queue, item];
}

export function removeGoal(queue: readonly QueuedGoal[], id: string): QueuedGoal[] {
  return queue.filter((g) => g.id !== id);
}

export function moveGoal(queue: readonly QueuedGoal[], id: string, dir: -1 | 1): QueuedGoal[] {
  const idx = queue.findIndex((g) => g.id === id);
  if (idx < 0) return [...queue];
  const target = idx + dir;
  if (target < 0 || target >= queue.length) return [...queue];
  const next = [...queue];
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item);
  return next;
}

export function popNextGoal(queue: readonly QueuedGoal[]): {
  next: QueuedGoal | null;
  rest: QueuedGoal[];
} {
  if (queue.length === 0) return { next: null, rest: [] };
  const [next, ...rest] = queue;
  return { next, rest };
}
