# Store Submission Guide & Reviewer Notes

Checklist and review notes for submitting **Bri Web Agent** (`STORE_BUILD=1`) to **Chrome Web Store**, **Microsoft Edge Add-ons**, and **Firefox Add-ons (AMO)**.

## 1. Build Store Packages

```bash
pnpm zip:store:all
```

Outputs in `.output/`:

- Chrome Web Store: `bri-web-agent-<version>-chrome.zip`
- Microsoft Edge Add-ons: `bri-web-agent-<version>-edge.zip`
- Firefox AMO: `bri-web-agent-<version>-firefox.zip`

What `STORE_BUILD=1` (`pnpm zip:store:all`) changes compared to GitHub Releases builds:

- Removes GitHub Releases self-update checks (`api.github.com`), update alarm, and download banners.
- Removes `WIZ_global_data.TSDtV` `/devmode` flag patching, `/devmode` redirect, `Ctrl+Alt+D` shortcut, and `/devmode` UI links.
- Sets Firefox desktop `strict_min_version` to `140.0` and `gecko_android.strict_min_version` to `142.0` so `browser_specific_settings.gecko.data_collection_permissions` (`required: ["none"]`) is natively supported.

## 2. Single Purpose & Listing Copy

- **Title suggestion**: `Bri Web Agent — Workflow Console for Gemini Web` (clearly mark as **unofficial**; avoid implying Google affiliation).
- **Single Purpose statement**:
  > Helps authenticated users of `gemini.google.com` manage multi-turn workflows, monitor usage quotas and response speed, reuse local prompt skills, and apply local tool-approval guardrails inside a compact overlay and side panel.
- **Privacy Policy URL**: Host/link `https://github.com/fakebri/bri-web-agent/blob/master/PRIVACY.md` (or a GitHub Pages URL).

## 3. Permission Justifications

| Permission                    | Justification                                                                                                                                                          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `storage`                     | Persists user settings, workflow presets, custom skills, approval rules, task queue, and session recovery state locally.                                               |
| `alarms`                      | Drives periodic quota checks, stall watchdog ticks, and wake-up timers after quota reset windows.                                                                      |
| `notifications`               | Notifies the user when a goal completes, awaits manual review, triggers an approval guardrail, or pauses for quota limits.                                             |
| `tabs`                        | Matches the active Gemini tab and focuses the target tab when clicking notifications or switching sessions in the panel.                                               |
| `scripting`                   | Executes the same-origin quota GraphQL fetch inside an open Gemini tab's main world using the user's existing session.                                                 |
| `sidePanel`                   | Opens the extension's side panel console in Chrome/Edge.                                                                                                               |
| `https://gemini.google.com/*` | Core target host where the overlay, slash command menu, workflow automation, and telemetry run.                                                                        |
| `https://www.gstatic.com/*`   | Read-only fetch of Gemini's static asset bundle strictly to extract the current `UsagePageQuery` GraphQL signature via regex when rotated. No remote code is executed. |

## 4. Reviewer Notes (English — paste into CWS / Edge / AMO review notes)

> Bri Web Agent is an unofficial local productivity extension for `https://gemini.google.com`. No developer account or external backend is required — testing requires signing in to a standard Google Gemini Web account.
>
> **How to test:**
>
> 1. Sign in to `https://gemini.google.com/app`.
> 2. A floating status pill appears in the top-right corner; click it to open the control panel (Usage, Goal, Modes & Skills, Tools, Tabs), or click the toolbar icon to open the side panel / sidebar.
> 3. Type `/` in the Gemini input box to trigger the local command/skill autocomplete menu.
>
> **Notes on technical implementation:**
>
> - **No remote code execution**: When rotating the quota query signature, the extension performs a read-only `fetch()` of Gemini's static asset bundle on `https://www.gstatic.com/*` and extracts the query signature ID string with a regular expression (`src/adapters/usage-api.ts`). The fetched text is never executed (`eval` / `new Function` / script injection are never used).
> - **Main-world script (`world: "MAIN"`)**: Reads the account's `WIZ` path prefix for same-origin quota calls, observes streaming telemetry locally for token/TPS estimates, and parses/syncs the account's own model catalog (`otAQ7b`) so Task Mode displays the same thinking-level options already available to the user's account. It does not bypass server-side authorization or billing checks, and does not send any data outside the browser.
> - **No external telemetry**: All settings, logs, skills, and session states stay strictly in local `chrome.storage`. In this store build, GitHub self-update polling and `/devmode` flag overrides are compiled out.

## 5. Store-Specific Checklist

- **Chrome Web Store ($5 one-time fee)**:
  - Upload `bri-web-agent-<version>-chrome.zip`.
  - Complete the Privacy Practices tab (User data disclosure: declare local-only processing, no selling/sharing/ads).
  - Provide 128×128 icon (`src/public/icon/128.png`) and clean screenshots (`docs/images/*.png` resized to 1280×800 or 640×400 if required).
- **Microsoft Edge Add-ons (free)**:
  - Reuse `bri-web-agent-<version>-edge.zip` (or Chrome zip).
  - Upload Edge-required promotional tiles / screenshots and privacy policy URL.
- **Firefox AMO (free)**:
  - Before the **first** submission, confirm `browser_specific_settings.gecko.id` in `wxt.config.ts` (currently `bri-web-agent@local.dev`) — changing it later breaks updates for existing users.
  - Run `npx addons-linter .output/firefox-mv2` before uploading.
  - Because Vite/WXT bundles and minifies the code, upload a **source code archive** (`git archive --format=zip HEAD -o source.zip`) with build instructions:
    - Node.js 24, `pnpm` 11
    - `pnpm install --frozen-lockfile && pnpm build:store:firefox`
    - Output artifact: `.output/firefox-mv2`
  - Smoke-test on real Firefox 140+: sidebar panel (`sidebar_action`), notification button fallback, `world: "MAIN"` bridge, and slash menu.
