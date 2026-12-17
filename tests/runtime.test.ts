import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createSerialQueue, secondsUntil } from '../src/core/serial-queue';
import { createInitialSession } from '../src/core/state-machine';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('serial-queue: per-tab task serialization', () => {
  it('runs tasks of the same key strictly one at a time, in order', async () => {
    const q = createSerialQueue<number>();
    const events: string[] = [];
    let running = 0;
    let maxRunning = 0;
    const task = (name: string, ms: number) => async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      events.push(`start:${name}`);
      await tick(ms);
      events.push(`end:${name}`);
      running--;
    };
    await Promise.all([q.run(1, task('a', 15)), q.run(1, task('b', 1)), q.run(1, task('c', 5))]);
    assert.equal(maxRunning, 1);
    assert.deepEqual(events, ['start:a', 'end:a', 'start:b', 'end:b', 'start:c', 'end:c']);
  });

  it('runs different keys concurrently', async () => {
    const q = createSerialQueue<number>();
    let running = 0;
    let maxRunning = 0;
    const task = async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await tick(10);
      running--;
    };
    await Promise.all([q.run(1, task), q.run(2, task), q.run(3, task)]);
    assert.equal(maxRunning, 3);
  });

  it('a failing task does not block later tasks, and the caller still sees the error', async () => {
    const q = createSerialQueue<number>();
    const failed = q.run(1, async () => {
      throw new Error('boom');
    });
    const ok = q.run(1, async () => 'ok');
    await assert.rejects(failed, /boom/);
    assert.equal(await ok, 'ok');
  });

  it('cleans up idle keys', async () => {
    const q = createSerialQueue<number>();
    await q.run(1, async () => {});
    await tick();
    assert.equal(q.size(), 0);
  });
});

describe('serial-queue: heartbeat coalescing', () => {
  it('processes only the latest observation while a slow task is running', async () => {
    const q = createSerialQueue<number, string>();
    const processed: string[] = [];
    const handler = async (v: string) => {
      processed.push(v);
      await tick(15);
    };
    // A slow panel action occupies the tab queue (e.g. filling the editor)
    const slow = q.run(1, () => tick(20));
    // 5 heartbeats arrive meanwhile
    for (const v of ['h1', 'h2', 'h3', 'h4', 'h5']) void q.coalesce(1, v, handler);
    await slow;
    await tick(40);
    assert.deepEqual(processed, ['h5']);
  });

  it('schedules exactly one more pass for values arriving during processing', async () => {
    const q = createSerialQueue<number, string>();
    const processed: string[] = [];
    const handler = async (v: string) => {
      processed.push(v);
      await tick(15);
    };
    void q.coalesce(1, 'a', handler);
    await tick(2); // 'a' is now being processed
    void q.coalesce(1, 'b', handler);
    void q.coalesce(1, 'c', handler);
    await tick(60);
    assert.deepEqual(processed, ['a', 'c']);
  });

  it('forget() drops a pending value (e.g. tab closed)', async () => {
    const q = createSerialQueue<number, string>();
    const processed: string[] = [];
    const slow = q.run(1, () => tick(10));
    void q.coalesce(1, 'stale', async (v) => {
      processed.push(v);
    });
    q.forget(1);
    await slow;
    await tick(10);
    assert.deepEqual(processed, []);
  });
});

describe('wall-clock cooldown', () => {
  it('counts real seconds regardless of how often it is checked', () => {
    const now = 1_000_000;
    const deadline = now + 4000;
    assert.equal(secondsUntil(deadline, now), 4);
    assert.equal(secondsUntil(deadline, now + 100), 4);
    assert.equal(secondsUntil(deadline, now + 3001), 1);
    assert.equal(secondsUntil(deadline, now + 4000), 0);
    // A hidden tab checked only once a minute: already over, no extra minutes of waiting
    assert.equal(secondsUntil(deadline, now + 60_000), 0);
  });
});

describe('runtime state survives service-worker restarts', () => {
  it('new sessions carry persisted runtime fields instead of in-memory maps', () => {
    const s = createInitialSession(7);
    assert.equal(s.cooldownUntil, 0);
    assert.equal(s.pausedByPathSwitch, false);
    assert.equal(s.lastAutoAllowed, null);
    assert.equal(s.lastStallReloadAt, 0);
    // Round-trips through storage (structured clone / JSON)
    const restored = JSON.parse(
      JSON.stringify({ ...s, pausedByPathSwitch: true, lastAutoAllowed: { id: 'x', at: 1 } })
    );
    assert.equal(restored.pausedByPathSwitch, true);
    assert.deepEqual(restored.lastAutoAllowed, { id: 'x', at: 1 });
  });
});
