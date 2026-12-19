import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_RELEASES_API_URL,
  hydrateUpdateState,
  isNewerVersion,
  normalizeVersion,
  parseLatestReleaseResponse,
  type PersistedUpdateCache,
  type UpdateState,
} from '../core/update-check';

export interface UpdateServiceDeps {
  /** Mutable update state shared with the UI snapshot. */
  state: UpdateState;
  getCurrentVersion(): string;
  loadCache(): Promise<PersistedUpdateCache | null>;
  saveCache(cache: PersistedUpdateCache): Promise<void>;
  onChange(): void;
  onNewVersion?(state: UpdateState): void;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export function createUpdateService(deps: UpdateServiceDeps) {
  const getNow = deps.now ?? (() => Date.now());
  const timeoutMs = deps.timeoutMs ?? 10_000;
  let notifiedVersion: string | null = null;
  let lastAttemptAt = 0;
  let inFlight: Promise<UpdateState> | null = null;

  function toCache(): PersistedUpdateCache {
    return {
      latestVersion: deps.state.latestVersion,
      releaseUrl: deps.state.releaseUrl,
      releaseName: deps.state.releaseName,
      publishedAt: deps.state.publishedAt,
      checkedAt: deps.state.checkedAt,
      dismissedVersion: deps.state.dismissedVersion,
      notifiedVersion,
    };
  }

  function applyState(next: UpdateState) {
    Object.assign(deps.state, next);
  }

  async function hydrate(): Promise<UpdateState> {
    const cache = await deps.loadCache();
    notifiedVersion = cache?.notifiedVersion ? normalizeVersion(cache.notifiedVersion) : null;
    applyState(hydrateUpdateState(deps.getCurrentVersion(), cache));
    deps.onChange();
    return deps.state;
  }

  async function checkForUpdates(force = false): Promise<UpdateState> {
    if (inFlight) return inFlight;

    const now = getNow();
    const lastReference = Math.max(deps.state.checkedAt ?? 0, lastAttemptAt);
    if (!force && lastReference > 0 && now - lastReference < UPDATE_CHECK_INTERVAL_MS) {
      return deps.state;
    }

    const fetchFn = deps.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      deps.state.error = '当前环境不支持网络请求';
      deps.onChange();
      return deps.state;
    }

    lastAttemptAt = now;
    deps.state.checking = true;
    deps.state.error = null;
    deps.onChange();

    const task = (async (): Promise<UpdateState> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetchFn(UPDATE_RELEASES_API_URL, {
          method: 'GET',
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.status === 404) {
          deps.state.latestVersion = null;
          deps.state.hasUpdate = false;
          deps.state.releaseName = null;
          deps.state.publishedAt = null;
          deps.state.checkedAt = getNow();
          deps.state.error = '暂无已发布版本';
          await deps.saveCache(toCache());
          return deps.state;
        }
        if (res.status === 403 || res.status === 429) {
          deps.state.error = '请求过于频繁，请稍后再试';
          return deps.state;
        }
        if (!res.ok) {
          deps.state.error = `检查失败（HTTP ${res.status}）`;
          return deps.state;
        }

        const payload = (await res.json()) as unknown;
        const parsed = parseLatestReleaseResponse(payload);
        if (!parsed) {
          deps.state.error = '未获取到有效正式版信息';
          return deps.state;
        }

        const currentVersion = normalizeVersion(deps.getCurrentVersion()) || '0.0.0';
        deps.state.currentVersion = currentVersion;
        deps.state.latestVersion = parsed.latestVersion;
        deps.state.hasUpdate = isNewerVersion(parsed.latestVersion, currentVersion);
        deps.state.releaseUrl = parsed.releaseUrl;
        deps.state.releaseName = parsed.releaseName;
        deps.state.publishedAt = parsed.publishedAt;
        deps.state.checkedAt = getNow();
        deps.state.error = null;

        const shouldNotify =
          !force &&
          deps.state.hasUpdate &&
          parsed.latestVersion !== deps.state.dismissedVersion &&
          parsed.latestVersion !== notifiedVersion;
        if (shouldNotify) {
          notifiedVersion = parsed.latestVersion;
        }
        await deps.saveCache(toCache());
        if (shouldNotify) {
          deps.onNewVersion?.({ ...deps.state });
        }
        return deps.state;
      } catch (err) {
        deps.state.error =
          err instanceof Error && err.name === 'AbortError'
            ? '检查超时，请稍后再试'
            : '检查失败：网络异常';
        return deps.state;
      } finally {
        clearTimeout(timer);
        deps.state.checking = false;
        inFlight = null;
        deps.onChange();
      }
    })();

    inFlight = task;
    return task;
  }

  async function dismiss(version?: string): Promise<void> {
    const target = normalizeVersion(version || deps.state.latestVersion || '');
    if (!target) return;
    deps.state.dismissedVersion = target;
    await deps.saveCache(toCache());
    deps.onChange();
  }

  return {
    hydrate,
    checkForUpdates,
    dismiss,
  };
}
