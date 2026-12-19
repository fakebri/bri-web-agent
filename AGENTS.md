# AGENTS.md

Guidance for coding agents working in **Bri Web Agent** (`gemini-web-agent` repo) — a WXT + Vue 3 + TypeScript browser extension (Chrome MV3, Edge MV3, Firefox MV2) for `https://gemini.google.com/*`.

## Commands

Use `pnpm` (v11+, Node 20+):

```bash
pnpm dev             # Chrome dev server
pnpm dev:edge        # Edge dev server
pnpm dev:firefox     # Firefox dev server

pnpm format          # Prettier write
pnpm format:check    # Prettier check (required by CI)
pnpm lint            # ESLint 10
pnpm typecheck       # vue-tsc --noEmit
pnpm test            # Node native test runner + happy-dom fixtures
pnpm build           # Build Chrome + Edge (.output/chrome-mv3, .output/edge-mv3)
pnpm build:all       # Build Chrome + Edge + Firefox (.output/firefox-mv2)
pnpm zip:all         # Package Chrome, Edge, Firefox .zip archives into .output/
```

Before finishing code changes, run:

```bash
pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm build:all
```

## Architecture

- **`src/core/`** — Pure TypeScript domain logic (no browser/Vue globals; must stay directly testable in Node):
  - `types.ts`: Shared state types, config keys (`GOAL_SCOPED_CONFIG_KEYS`, `TAB_MODE_OVERRIDE_KEYS`), RPC message contracts.
  - `state-machine.ts`: Session lifecycle, `WORKFLOW_PRESETS`, `resolveEffectiveTabConfig`, `resolveSessionConfig`, manual mode directives.
  - `engine/goal-engine.ts`: Pure turn settlement (`settleTurn`, `isTurnFinished`, plan/verify/review gates, handoff, loop detection).
  - `slash-commands.ts`: Parser and autocomplete matcher for `/plan`, `/multi` (`/team`), `/verify` (`/eval`), `/goal`, and `/skill:<name>`.
  - `skills.ts`: Built-in Skill presets, local `.md`/`.txt` parsing & export, validation, deduplication, and prompt instruction formatting.
  - `context-telemetry.ts`: SentencePiece-calibrated Gemini token estimator, `hNvQHb` history parser, Task-Mode `processSession` Base64 Protobuf string extractor.
  - `permission-guard.ts`: MCP tool approval whitelist/blacklist and shell command safety rules.
  - `goal-queue.ts`, `serial-queue.ts`, `watchdog.ts`, `report.ts`.
- **`src/adapters/`** — Gemini Web DOM & network adapters:
  - `selectors.ts`: Single source of truth for all Gemini DOM selectors. Keep all selector changes here and sync `tests/fixtures/gemini-task-turn.html`.
  - `gemini-dom.ts`: Editor manipulation, Task Mode detection (`isInTaskMode`), `@MCP` auto-pick, project path/docs injection, subagent DOM detection, mutation-cached observation.
  - `slash-menu.ts`: Shadow DOM `/` autocomplete popup above Gemini's editor.
  - `health.ts`: Page health self-check (DOM selectors, MAIN-world bridge ping, telemetry, usage API).
  - `thinking-guard.ts`, `usage-api.ts`.
- **`src/entrypoints/`** — WXT entrypoints:
  - `main-world.content.ts` (`document_start`, `world: 'MAIN'`): `WIZ_global_data` `/devmode` patch, `otAQ7b` thinking-level unlock, `hNvQHb` & `processSession` passive network telemetry.
  - `gemini.content.ts`: Isolated-world content script bridging DOM, slash menu, floating overlay, and background SW.
  - `background.ts` + `src/background/` (`snapshot-hub.ts`, `usage-service.ts`): Service worker scheduler, per-tab serial queues, diff-based snapshot broadcasting, quota alarms.
  - `sidepanel/`: Native Side Panel (Chrome/Edge) and `sidebar_action` (Firefox).
- **`src/components/` & `src/composables/usePanelController.ts`** — Vue 3 UI shared by `FloatingOverlay.vue` and `sidepanel/App.vue`.
- **`src/storage/store.ts`** — `chrome.storage.local` / `session` persistence.

## Core Invariants & Gotchas

1. **Config Precedence**: `goalSpec (frozen when Goal starts) > tabOverrides (per-tab Mode panel) > global config`.
   - `waitForSubagents` is strictly **global** (lives in the Multi-Agent card in `ModePanel.vue`, intentionally excluded from `GOAL_SCOPED_CONFIG_KEYS`, `TAB_MODE_OVERRIDE_KEYS`, and `WORKFLOW_PRESETS`).
   - `enabledSkillIds` is in `TAB_MODE_OVERRIDE_KEYS` (per-tab overridable) and intentionally excluded from `GOAL_SCOPED_CONFIG_KEYS` and `WORKFLOW_PRESETS`; active Goals freeze resolved Skill contents into `session.skillSnapshot`, attach them once via `skillsDelivered`, and reset `skillsDelivered` on context handoff. `hideSkillNames` is strictly global (not tab-overridable or Goal-frozen).
2. **Task-Mode-Only Features**:
   - `@MCP` auto-attach / auto-pick and mode `/` slash commands (`/plan`, `/multi`, `/verify`, `/goal`) must stay gated on `isInTaskMode()`; `/skill:` menu/parsing and panel Skill attachment work in both Task Mode and chat mode (skipped while a Goal is active).
   - Goal start attempts to auto-switch to Task Mode and warns/pauses on non-Task-Mode chats when `taskModeOnly` is enabled.
3. **Mode Trigger Rules**:
   - On non-Goal manual sends, **Plan mode** is strictly command-triggered (`/plan`), never auto-triggered by a toggle.
   - **Multi-Agent** (`/multi`) and **Independent Evaluator** (`/verify`) support both toggle auto-trigger and on-demand slash commands.
4. **Gemini Web DOM Quirks**:
   - After Turn 1 in Task Mode, Gemini hides `chat-spark-toggle` and renders `remy-plan-pill`, `spark-thinking-steps`, and `spark-waiting-for-user-banner`. Do **not** use sidebar `remy-goal-status-badge` to detect active-chat Task Mode.
   - Hidden `0x0` `mat-progress-spinner` elements remain in the DOM when idle — always check visibility (`firstVisibleMatching`) when detecting busy state.
   - Gemini Web exposes no server-side token count API; context telemetry relies on `hNvQHb` + `processSession` + DOM fallback with `estimateGeminiTokens`.
5. **Storage Compatibility**:
   - Product display name is **Bri Web Agent**, package name is `bri-web-agent`, but persisted storage keys (`gwa_config_v1`, etc.) must stay unchanged so existing users do not lose settings.
6. **UI & Panel RPC**:
   - `onUpdateConfig` is debounced in `usePanelController.ts`; actions that rely on the latest form state (e.g. `onStartGoal`) must `await flushPendingConfig()` first.
   - Keep UI copy and layout compact and minimal (no verbose helper banners or redundant section headers).

## Testing & CI

- Unit tests live in `tests/*.test.ts` and run directly in Node via `tests/ts-loader.mjs` (DOM tests use `happy-dom` in `tests/helpers/dom-env.ts`).
- CI (`.github/workflows/ci.yml`) runs on every `push` (ignoring `*.md` and `docs/**`), on all `pull_request` events, and manually via `workflow_dispatch`.
- Tagging `v*` triggers `.github/workflows/release.yml` to verify, run `pnpm zip:all`, and publish a GitHub Release with all `.zip` artifacts.
