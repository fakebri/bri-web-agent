import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { DEFAULT_CONFIG, type TabSessionState } from '../src/core/types';
import { createInitialUpdateState } from '../src/core/update-check';
import { createInitialSession, pushLog } from '../src/core/state-machine';
import {
  createSnapshotHub,
  toLiteSessionView,
  toSessionView,
  type HubGlobals,
} from '../src/background/snapshot-hub';

class FakePort {
  name = 'gwa-sidepanel';
  sender: { tab?: { id: number } } | undefined;
  messages: any[] = [];
  constructor(ownTabId?: number) {
    this.sender = ownTabId === undefined ? undefined : { tab: { id: ownTabId } };
  }
  postMessage(m: unknown) {
    // Simulate structured clone so tests catch accidental shared references
    this.messages.push(JSON.parse(JSON.stringify(m)));
  }
  get last() {
    return this.messages[this.messages.length - 1];
  }
}

function setup(nTabs = 3) {
  const sessions = new Map<number, TabSessionState>();
  for (let i = 1; i <= nTabs; i++) {
    const s = createInitialSession(i, `https://gemini.google.com/app/${i}`, `T${i}`);
    s.lastModelText = 'x'.repeat(50_000);
    s.recentResponses = ['y'.repeat(2000), 'z'.repeat(2000)];
    for (let k = 0; k < 30; k++) pushLog(s, `log ${k}`);
    sessions.set(i, s);
  }
  const globals: HubGlobals = {
    activeTabId: 1,
    config: { ...DEFAULT_CONFIG },
    usage: { loading: false, error: null, data: null, intervalMs: 180_000 },
    update: createInitialUpdateState('1.0.1'),
    thinking: null,
    modelLock: null,
    availableModels: [],
    availableMcps: [],
    goalQueue: [],
    queueAutoRun: false,
  };
  const hub = createSnapshotHub(
    () => globals,
    () => sessions
  );
  return { sessions, globals, hub };
}

describe('snapshot-hub: views', () => {
  it('strips heavy internal fields from UI views', () => {
    const { sessions } = setup(1);
    const v = toSessionView(sessions.get(1)!);
    assert.equal(v.lastModelText.length, 600);
    assert.deepEqual(v.recentResponses, []);
    assert.equal(v.logs.length, 30);
    const lite = toLiteSessionView(sessions.get(1)!);
    assert.equal(lite.logs.length, 0);
    assert.equal(lite.lastModelText, '');
    // source session untouched
    assert.equal(sessions.get(1)!.lastModelText.length, 50_000);
  });
});

describe('snapshot-hub: diff push', () => {
  it('sends nothing when nothing meaningful changed (heartbeat lastUpdatedAt ticks are ignored)', () => {
    const { hub, sessions } = setup();
    const port = new FakePort();
    hub.addPort(port as unknown as chrome.runtime.Port);
    hub.flush(); // baseline
    const before = port.messages.length;
    for (const s of sessions.values()) s.lastUpdatedAt = Date.now() + 1000;
    hub.flush();
    assert.equal(port.messages.length, before);
  });

  it('sends only the changed session, not all of them', () => {
    const { hub, sessions } = setup(5);
    const port = new FakePort();
    hub.addPort(port as unknown as chrome.runtime.Port);
    hub.flush();
    sessions.get(3)!.currentRound = 7;
    hub.flush();
    const patch = port.last;
    assert.equal(patch.type, 'PATCH');
    assert.deepEqual(Object.keys(patch.sessions), ['3']);
    assert.equal(patch.sessions['3'].currentRound, 7);
    assert.equal(patch.globals, undefined);
  });

  it('sends changed globals only', () => {
    const { hub, globals } = setup(2);
    const port = new FakePort();
    hub.addPort(port as unknown as chrome.runtime.Port);
    hub.flush();
    globals.usage = { ...globals.usage, loading: true };
    hub.flush();
    assert.deepEqual(Object.keys(port.last.globals), ['usage']);
    assert.equal(port.last.sessions, undefined);
  });

  it('reports removed sessions as null', () => {
    const { hub, sessions } = setup(2);
    const port = new FakePort();
    hub.addPort(port as unknown as chrome.runtime.Port);
    hub.flush();
    sessions.delete(2);
    hub.flush();
    assert.deepEqual(port.last.sessions, { 2: null });
  });
});

describe('snapshot-hub: per-port scoping', () => {
  it('overlay port gets its own tab in full and other tabs as lite views', () => {
    const { hub } = setup(3);
    const overlay = new FakePort(2);
    hub.addPort(overlay as unknown as chrome.runtime.Port);
    hub.subscribe(overlay as unknown as chrome.runtime.Port, [2]);
    const snap = overlay.messages[0].snapshot;
    assert.equal(overlay.messages.length, 1);
    assert.equal(overlay.last.ownTabId, 2);
    assert.equal(snap.sessions[2].logs.length, 30);
    assert.equal(snap.sessions[1].logs.length, 0);
    assert.equal(snap.sessions[3].logs.length, 0);
  });

  it('a log line on another tab does not resend that tab to overlays not viewing it', () => {
    const { hub, sessions } = setup(3);
    const overlay = new FakePort(1);
    hub.addPort(overlay as unknown as chrome.runtime.Port);
    hub.subscribe(overlay as unknown as chrome.runtime.Port, [1]);
    hub.flush();
    const before = overlay.messages.length;
    pushLog(sessions.get(3)!, 'something on tab 3');
    hub.flush();
    assert.equal(overlay.messages.length, before, 'lite view of tab 3 unchanged -> no message');

    // But a status change is visible in the overview
    sessions.get(3)!.status = 'waiting_gen';
    hub.flush();
    assert.equal(overlay.last.sessions[3].status, 'waiting_gen');
    assert.equal(overlay.last.sessions[3].logs.length, 0);
  });

  it('subscribing to another tab upgrades it to full detail immediately', () => {
    const { hub } = setup(3);
    const panel = new FakePort();
    hub.addPort(panel as unknown as chrome.runtime.Port);
    hub.subscribe(panel as unknown as chrome.runtime.Port, [1]);
    hub.subscribe(panel as unknown as chrome.runtime.Port, [3]);
    const p = panel.last.sessions;
    assert.equal(p[3].logs.length, 30, 'tab 3 upgraded');
    assert.equal(p[1].logs.length, 0, 'tab 1 downgraded');
  });

  it('total bytes for 5 tabs x 10 heartbeats shrink by >90% vs full broadcast', () => {
    const { hub, sessions } = setup(5);
    const ports = [1, 2, 3, 4, 5].map((id) => new FakePort(id));
    const panel = new FakePort();
    for (const p of [...ports, panel]) hub.addPort(p as unknown as chrome.runtime.Port);
    ports.forEach((p, i) => hub.subscribe(p as unknown as chrome.runtime.Port, [i + 1]));
    hub.subscribe(panel as unknown as chrome.runtime.Port, [1]);
    hub.flush();
    const sizeOf = (ps: FakePort[]) =>
      ps.reduce((n, p) => n + JSON.stringify(p.messages).length, 0);
    const baseline = sizeOf([...ports, panel]);

    let legacyBytes = 0;
    for (let beat = 0; beat < 10; beat++) {
      for (const s of sessions.values()) {
        s.lastUpdatedAt = Date.now() + beat; // heartbeat
      }
      sessions.get(1)!.tps = { ...sessions.get(1)!.tps, current: beat, updatedAt: beat };
      // Legacy behaviour: full snapshot of all raw sessions to all 6 ports
      legacyBytes += 6 * JSON.stringify(Object.fromEntries(sessions)).length;
      hub.flush();
    }
    const newBytes = sizeOf([...ports, panel]) - baseline;
    assert.ok(newBytes < legacyBytes * 0.1, `new=${newBytes} legacy=${legacyBytes}`);
  });
});
