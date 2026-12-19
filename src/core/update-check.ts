import type { UpdateState } from './types';

export type { UpdateState };

export const UPDATE_REPO = 'fakebri/bri-web-agent';
export const UPDATE_RELEASES_API_URL = `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
export const UPDATE_RELEASES_PAGE_URL = `https://github.com/${UPDATE_REPO}/releases`;
export const UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const UPDATE_CHECK_INTERVAL_MINUTES = UPDATE_CHECK_INTERVAL_MS / 60_000;

export interface ParsedReleaseInfo {
  latestVersion: string;
  releaseUrl: string;
  releaseName: string | null;
  publishedAt: string | null;
}

export interface PersistedUpdateCache {
  latestVersion: string | null;
  releaseUrl: string;
  releaseName: string | null;
  publishedAt: string | null;
  checkedAt: number | null;
  dismissedVersion: string | null;
  notifiedVersion: string | null;
}

interface ParsedSemver {
  core: number[];
  pre: string[];
}

const SEMVER_RE = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const ALLOWED_RELEASE_URL_PREFIX = `https://github.com/${UPDATE_REPO}/releases`;

export function normalizeVersion(raw: string): string {
  return (raw || '').trim().replace(/^v/i, '');
}

export function parseSemver(raw: string): ParsedSemver | null {
  const clean = (raw || '').trim();
  const match = clean.match(SEMVER_RE);
  if (!match) return null;
  const core = match[1].split('.').map((part) => Number(part));
  if (core.some((n) => !Number.isSafeInteger(n) || n < 0)) return null;
  while (core.length < 3) core.push(0);
  const pre = match[2] ? match[2].split('.').filter(Boolean) : [];
  return { core, pre };
}

function comparePrerelease(a: string[], b: string[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  if (a.length === 0) return 1;
  if (b.length === 0) return -1;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const ai = a[i];
    const bi = b[i];
    if (ai === undefined) return -1;
    if (bi === undefined) return 1;
    if (ai === bi) continue;
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff > 0 ? 1 : -1;
      continue;
    }
    if (aNum !== bNum) return aNum ? -1 : 1;
    return ai > bi ? 1 : -1;
  }
  return 0;
}

export function compareVersions(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  const len = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa.core[i] ?? 0) - (pb.core[i] ?? 0);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  return comparePrerelease(pa.pre, pb.pre);
}

export function isNewerVersion(latest: string | null | undefined, current: string): boolean {
  if (!latest) return false;
  if (!parseSemver(latest) || !parseSemver(current)) return false;
  return compareVersions(latest, current) > 0;
}

export function sanitizeReleaseUrl(raw: unknown): string {
  if (typeof raw !== 'string') return UPDATE_RELEASES_PAGE_URL;
  const trimmed = raw.trim();
  if (
    trimmed === ALLOWED_RELEASE_URL_PREFIX ||
    trimmed.startsWith(`${ALLOWED_RELEASE_URL_PREFIX}/`)
  ) {
    return trimmed;
  }
  return UPDATE_RELEASES_PAGE_URL;
}

export function parseLatestReleaseResponse(payload: unknown): ParsedReleaseInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as Record<string, unknown>;
  if (rec.draft === true || rec.prerelease === true) return null;
  if (typeof rec.tag_name !== 'string') return null;
  const parsed = parseSemver(rec.tag_name);
  if (!parsed) return null;
  const latestVersion = normalizeVersion(rec.tag_name);
  const releaseUrl = sanitizeReleaseUrl(rec.html_url);
  const releaseName = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : null;
  const publishedAt =
    typeof rec.published_at === 'string' && rec.published_at.trim()
      ? rec.published_at.trim()
      : null;
  return { latestVersion, releaseUrl, releaseName, publishedAt };
}

export function createInitialUpdateState(currentVersion: string): UpdateState {
  return {
    currentVersion: normalizeVersion(currentVersion) || '0.0.0',
    latestVersion: null,
    hasUpdate: false,
    releaseUrl: UPDATE_RELEASES_PAGE_URL,
    releaseName: null,
    publishedAt: null,
    checkedAt: null,
    checking: false,
    error: null,
    dismissedVersion: null,
  };
}

export function hydrateUpdateState(
  currentVersion: string,
  cache: PersistedUpdateCache | null
): UpdateState {
  const base = createInitialUpdateState(currentVersion);
  if (!cache) return base;
  const latestVersion =
    typeof cache.latestVersion === 'string' && parseSemver(cache.latestVersion)
      ? normalizeVersion(cache.latestVersion)
      : null;
  return {
    ...base,
    latestVersion,
    hasUpdate: isNewerVersion(latestVersion, base.currentVersion),
    releaseUrl: sanitizeReleaseUrl(cache.releaseUrl),
    releaseName: cache.releaseName ?? null,
    publishedAt: cache.publishedAt ?? null,
    checkedAt: typeof cache.checkedAt === 'number' ? cache.checkedAt : null,
    dismissedVersion:
      typeof cache.dismissedVersion === 'string' && cache.dismissedVersion.trim()
        ? normalizeVersion(cache.dismissedVersion)
        : null,
  };
}

export function shouldShowUpdateBanner(state: UpdateState | null | undefined): boolean {
  return Boolean(
    state &&
    state.hasUpdate &&
    state.latestVersion &&
    state.dismissedVersion !== state.latestVersion
  );
}
