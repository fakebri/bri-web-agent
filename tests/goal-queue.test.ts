import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  enqueueGoal,
  moveGoal,
  popNextGoal,
  removeGoal,
  shouldShowGoalQueue,
} from '../src/core/goal-queue';
import type { AgentStatus } from '../src/core/types';

describe('goal-queue: pure queue operations', () => {
  it('enqueues trimmed goals immutably and ignores empty input', () => {
    const q0 = enqueueGoal([], '   ', 1000, 'empty');
    assert.deepEqual(q0, []);

    const q1 = enqueueGoal(q0, '  Goal 1  ', 1000, 'g1');
    const q2 = enqueueGoal(q1, 'Goal 2', 2000, 'g2');
    assert.equal(q1.length, 1);
    assert.equal(q2.length, 2);
    assert.equal(q2[0].text, 'Goal 1');
    assert.equal(q2[1].text, 'Goal 2');
  });

  it('removes a goal by id without mutating input', () => {
    const q = enqueueGoal(enqueueGoal([], 'A', 1, 'a'), 'B', 2, 'b');
    const after = removeGoal(q, 'a');
    assert.equal(q.length, 2);
    assert.deepEqual(
      after.map((g) => g.id),
      ['b']
    );
  });

  it('moves goals up and down and ignores out-of-bounds moves', () => {
    let q = enqueueGoal([], 'A', 1, 'a');
    q = enqueueGoal(q, 'B', 2, 'b');
    q = enqueueGoal(q, 'C', 3, 'c');

    assert.deepEqual(
      moveGoal(q, 'a', -1).map((g) => g.id),
      ['a', 'b', 'c']
    );
    assert.deepEqual(
      moveGoal(q, 'c', 1).map((g) => g.id),
      ['a', 'b', 'c']
    );
    assert.deepEqual(
      moveGoal(q, 'b', -1).map((g) => g.id),
      ['b', 'a', 'c']
    );
    assert.deepEqual(
      moveGoal(q, 'b', 1).map((g) => g.id),
      ['a', 'c', 'b']
    );
  });

  it('pops the head goal cleanly', () => {
    const empty = popNextGoal([]);
    assert.equal(empty.next, null);
    assert.deepEqual(empty.rest, []);

    const q = enqueueGoal(enqueueGoal([], 'First', 1, 'f'), 'Second', 2, 's');
    const { next, rest } = popNextGoal(q);
    assert.equal(next?.id, 'f');
    assert.deepEqual(
      rest.map((g) => g.id),
      ['s']
    );
  });
});

describe('shouldShowGoalQueue', () => {
  const activeStatuses: readonly AgentStatus[] = [
    'waiting_gen',
    'cooldown',
    'waiting_approval',
    'waiting_quota',
    'pending_plan',
    'pending_review',
    'paused',
  ];

  const inactiveStatuses: readonly (AgentStatus | null | undefined)[] = [
    'idle',
    'completed',
    'stopped',
    null,
    undefined,
  ];

  it('returns true for all active statuses even when queue is empty or negative', () => {
    for (const status of activeStatuses) {
      assert.equal(
        shouldShowGoalQueue(status, 0),
        true,
        `expected true for ${status} with queueLength=0`
      );
      assert.equal(
        shouldShowGoalQueue(status, -1),
        true,
        `expected true for ${status} with queueLength=-1`
      );
      assert.equal(
        shouldShowGoalQueue(status, 2),
        true,
        `expected true for ${status} with queueLength=2`
      );
    }
  });

  it('returns false for inactive, null, or undefined statuses when queueLength <= 0', () => {
    for (const status of inactiveStatuses) {
      assert.equal(
        shouldShowGoalQueue(status, 0),
        false,
        `expected false for ${String(status)} with queueLength=0`
      );
      assert.equal(
        shouldShowGoalQueue(status, -1),
        false,
        `expected false for ${String(status)} with queueLength=-1`
      );
      assert.equal(
        shouldShowGoalQueue(status, Number.NaN),
        false,
        `expected false for ${String(status)} with queueLength=NaN`
      );
    }
  });

  it('returns true for inactive, null, or undefined statuses when queueLength > 0', () => {
    for (const status of inactiveStatuses) {
      assert.equal(
        shouldShowGoalQueue(status, 1),
        true,
        `expected true for ${String(status)} with queueLength=1`
      );
      assert.equal(
        shouldShowGoalQueue(status, 5),
        true,
        `expected true for ${String(status)} with queueLength=5`
      );
    }
  });
});
