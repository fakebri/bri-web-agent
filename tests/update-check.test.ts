import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_RELEASES_PAGE_URL,
  compareVersions,
  createInitialUpdateState,
  hydrateUpdateState,
  isNewerVersion,
  parseLatestReleaseResponse,
  sanitizeReleaseUrl,
  shouldShowUpdateBanner,
  type PersistedUpdateCache,
} from '../src/core/update-check';
import { createUpdateService } from '../src/background/update-service';

describe('update-check: version parsing and comparison', () => {
  it('compares semver numeric segments and pre-releases accurately', () => {
    assert.equal(compareVersions('v1.0.1', '1.0.1'), 0);
    assert.equal(compareVersions('1.0.10', '1.0.9'), 1);
    assert.equal(compareVersions('1.1', '1.0.9'), 1);
    assert.equal(compareVersions('1.0.2-beta.1', '1.0.2'), -1);
    assert.equal(compareVersions('1.0.2-beta.2', '1.0.2-beta.10'), -1);
    assert.equal(isNewerVersion('v1.0.2', '1.0.1'), true);
    assert.equal(isNewerVersion('v1.0.1', '1.0.1'), false);
    assert.equal(isNewerVersion('invalid', '1.0.1'), false);
    assert.equal(isNewerVersion('1.0.2', 'not-a-version'), false);
  });

  it('validates release payloads and sanitizes untrusted URLs', () => {
    assert.equal(parseLatestReleaseResponse({ draft: true, tag_name: 'v2.0.0' }), null);
    assert.equal(parseLatestReleaseResponse({ prerelease: true, tag_name: 'v2.0.0-rc.1' }), null);
    assert.equal(parseLatestReleaseResponse({ tag_name: 'latest' }), null);

    const valid = parseLatestReleaseResponse({
      tag_name: 'v1.0.2',
      html_url: 'https://github.com/fakebri/bri-web-agent/releases/tag/v1.0.2',
      name: 'Release 1.0.2',
      published_at: '2026-12-20T00:00:00Z',
    });
    assert.deepEqual(valid, {
      latestVersion: '1.0.2',
      releaseUrl: 'https://github.com/fakebri/bri-web-agent/releases/tag/v1.0.2',
      releaseName: 'Release 1.0.2',
      publishedAt: '2026-12-20T00:00:00Z',
    });

    assert.equal(sanitizeReleaseUrl('https://evil.example/payload'), UPDATE_RELEASES_PAGE_URL);
    const sanitized = parseLatestReleaseResponse({
      tag_name: 'v1.0.2',
      html_url: 'https://evil.example/download',
    });
    assert.equal(sanitized?.releaseUrl, UPDATE_RELEASES_PAGE_URL);
  });

  it('recomputes hasUpdate on hydrate and respects dismissedVersion', () => {
    const cache: PersistedUpdateCache = {
      latestVersion: '1.0.2',
      releaseUrl: `${UPDATE_RELEASES_PAGE_URL}/tag/v1.0.2`,
      releaseName: null,
      publishedAt: null,
      checkedAt: 1000,
      dismissedVersion: null,
      notifiedVersion: null,
    };
    const outdated = hydrateUpdateState('1.0.1', cache);
    assert.equal(outdated.hasUpdate, true);
    assert.equal(shouldShowUpdateBanner(outdated), true);
    assert.equal(shouldShowUpdateBanner({ ...outdated, dismissedVersion: '1.0.2' }), false);
    assert.equal(
      shouldShowUpdateBanner({ ...outdated, latestVersion: '1.0.3', dismissedVersion: '1.0.2' }),
      true
    );

    const upgraded = hydrateUpdateState('1.0.2', cache);
    assert.equal(upgraded.hasUpdate, false);
    assert.equal(shouldShowUpdateBanner(upgraded), false);
  });
});

describe('update-service: polling, notification dedup, and errors', () => {
  function setup(fetchImpl: typeof fetch, startTime = 1_000_000) {
    let now = startTime;
    let saved: PersistedUpdateCache | null = null;
    const notifications: string[] = [];
    const state = createInitialUpdateState('1.0.1');
    const svc = createUpdateService({
      state,
      getCurrentVersion: () => '1.0.1',
      loadCache: async () => saved,
      saveCache: async (c) => {
        saved = { ...c };
      },
      onChange: () => {},
      onNewVersion: (s) => {
        if (s.latestVersion) notifications.push(s.latestVersion);
      },
      fetchImpl,
      now: () => now,
    });
    return {
      state,
      svc,
      notifications,
      getSaved: () => saved,
      advance: (ms: number) => {
        now += ms;
      },
    };
  }

  it('throttles auto checks, notifies once per version, and allows force refresh', async () => {
    let calls = 0;
    const release = {
      tag_name: 'v1.0.2',
      html_url: `${UPDATE_RELEASES_PAGE_URL}/tag/v1.0.2`,
    };
    const h = setup(async () => {
      calls++;
      return new Response(JSON.stringify(release), { status: 200 });
    });

    await h.svc.hydrate();
    await h.svc.checkForUpdates(false);
    assert.equal(calls, 1);
    assert.equal(h.state.hasUpdate, true);
    assert.equal(h.state.latestVersion, '1.0.2');
    assert.deepEqual(h.notifications, ['1.0.2']);

    // Within 6h window: auto check skipped
    await h.svc.checkForUpdates(false);
    assert.equal(calls, 1);

    // After 6h window: fetches again, does not re-notify same version
    h.advance(UPDATE_CHECK_INTERVAL_MS + 1);
    await h.svc.checkForUpdates(false);
    assert.equal(calls, 2);
    assert.deepEqual(h.notifications, ['1.0.2']);

    // Force check bypasses throttle
    await h.svc.checkForUpdates(true);
    assert.equal(calls, 3);

    await h.svc.dismiss('1.0.2');
    assert.equal(shouldShowUpdateBanner(h.state), false);
    assert.equal(h.getSaved()?.dismissedVersion, '1.0.2');
  });

  it('handles 404, rate limits, and network errors cleanly without erasing prior state', async () => {
    let status = 200;
    let fail = false;
    const h = setup(async () => {
      if (fail) throw new Error('offline');
      if (status === 200) {
        return new Response(
          JSON.stringify({
            tag_name: 'v1.0.2',
            html_url: `${UPDATE_RELEASES_PAGE_URL}/tag/v1.0.2`,
          }),
          { status: 200 }
        );
      }
      return new Response('', { status });
    });

    await h.svc.checkForUpdates(true);
    assert.equal(h.state.latestVersion, '1.0.2');
    assert.equal(h.state.error, null);

    status = 429;
    await h.svc.checkForUpdates(true);
    assert.equal(h.state.latestVersion, '1.0.2');
    assert.equal(h.state.hasUpdate, true);
    assert.match(h.state.error || '', /频繁/);

    fail = true;
    await h.svc.checkForUpdates(true);
    assert.equal(h.state.latestVersion, '1.0.2');
    assert.match(h.state.error || '', /网络异常/);

    fail = false;
    status = 404;
    await h.svc.checkForUpdates(true);
    assert.equal(h.state.latestVersion, null);
    assert.equal(h.state.hasUpdate, false);
    assert.match(h.state.error || '', /暂无已发布版本/);
  });
});
