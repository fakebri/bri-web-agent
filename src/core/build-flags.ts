/**
 * Compile-time build channel flag injected via Vite `define` in `wxt.config.ts`.
 * Defaults to `false` under Node unit tests (no bundler).
 *
 * When `true` (`STORE_BUILD=1`), store-sensitive behaviors are compiled out:
 * - GitHub Releases self-update checks and download banners
 * - `/devmode` `WIZ_global_data.TSDtV` flag patching, redirects, and shortcuts
 */
export const IS_STORE_BUILD: boolean =
  typeof __STORE_BUILD__ === 'boolean' ? __STORE_BUILD__ : false;
