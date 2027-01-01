# Changelog

## Unreleased

### Added
- **Idle cache TTL compaction (opt-in)**: per provider or `provider/model` TTL rules with margin,
  min/max idle, minimum context, warm-cache requirement and idle cooldown. Includes a seed/startup
  grace window, deduplicated confirmation, audit rows that show `before → after` only after a
  real context drop, and a `no-new-activity` guard so an idle chat is not re-compacted until a new
  meaningful turn follows the last compaction.
- **Managed subagent archive (opt-in)**: archives finished Paseo child agents after an idle
  threshold without touching roots or provider-native subagents.
- **Cross-plugin holds**: `paseo-auto-compact.hold` agent metadata (`owner -> { reason, scope }`)
  and an internal hold-provider registry for `all | compact | archive` scopes.
- **Configurable quota command adapter (opt-in)**: runs a user-configured command that prints
  quota JSON (`routing.hold`/`statuses`); `exhausted` blocks compaction, `over_pace` is advisory by
  default, with `quotaFailClosed` and `quotaBlockOverPace` opt-ins.
- **Dry run** mode, unified `compact.status` diagnostics (idle state, holds, quota, last compaction,
  activity), dashboard screen, agent panel, chat footer, sidebar item, conditional workspace badge,
  Command Center actions, and row-based settings with validation, TTL preview, and EN/pt-BR UI.

### Fixed
- Idle compaction no longer re-sends `/compact` on every cooldown while the chat is unchanged:
  a successful request or a recent compaction suppresses idle TTL until new meaningful activity,
  and threshold `/compact` turns are treated as maintenance instead of refreshing the activity
  anchor.
- The desktop quick-settings popover no longer needs internal scrolling: it restores the upstream
  compact layout (inline threshold controls, four status rows, dense 32 px buttons with a 44 px hit
  area) and moves the Diagnostics entry to the Status header; idle timing, holds and quota remain
  in the compact sheet and full Diagnostics dashboard.

## 0.2.3 — 2026-12-30

### Fixed
- Updated `OVERVIEW.md` and `README.md` to match the `0.2.2` behavior for **Show /compact message in chat** and manual `/compact` dividers. (`assets/settings.png` still shows the previous hint wording.)

## 0.2.2 — 2026-12-30

### Fixed
- Auto-compaction no longer leaves a second, empty turn footer (fork, usage, time) under the notice on Paseo 0.22 and later. The notice now takes the `/compact` message's place in the timeline, and a manual `/compact` shows as a "Manual /compact" divider. Compaction markers without a trigger (OpenCode 2) are folded into that row, so OpenCode 2's own mid-reply compaction no longer shows a divider.
- Logged non-missing `state.json` read errors, cleaned up temporary state files when a write fails, cleared auto-window watchers on unload, and ranked `modelLimits` matches by trimmed key length.

### Changed
- Updated the **Show /compact message in chat** settings hint to reflect that a typed `/compact` displays as a "Manual /compact" line while the setting is off.

## 0.2.1 — 2026-12-19

### Fixed
- Matched the auto-compaction notice text size and scissors icon to the turn footer's "Worked for" line. The compact label now reads `Compacted at 346k (250k window limit)` so it stays on one line on narrow phones.

### Changed
- Refreshed `assets/notice.png` for the larger notice text.

## 0.2.0 — 2026-12-19

### Added
- **Auto-compact** composer pill with an iOS-style switch above each chat's composer, toggling auto-compact for that chat through plugin-owned agent metadata.
- Clicking anywhere on the pill outside the switch, right-clicking (desktop), or long-pressing (iOS/Android) opens quick settings for that chat, centered above the pill on wide layouts (bottom sheet on compact layouts): token-threshold override, **Clear** (threshold only), **Reset chat** (threshold and pill off state), link to settings, and plugin-specific status (trigger rule, headroom/guards, `/compact` support, last auto-compaction) without repeating Paseo's native context meter.

### Fixed
- **Open settings** in the per-chat quick-settings popover now opens the plugin's Auto Compact settings screen instead of trying to navigate to an unregistered plugin surface.
- Automatic compaction notices now render from Paseo's native compaction marker using saved auto-compact window data, instead of storing a plugin timeline row. Disabling or uninstalling the plugin no longer leaves Paseo's unavailable-item placeholder for new auto-compactions. Notice rows saved by older versions still cannot be removed because Paseo has no plugin timeline-row delete API.
- Auto-compaction notice placement and left alignment scale with Paseo's base font size, sitting below the turn footer in the gap before the next message and staying below the footer when the `/compact` message is shown.
- On compact mobile layouts, the compaction notice uses a shorter label that fits narrow screens and wraps instead of truncating, so it no longer overlaps or crowds the next message.
- Chat threshold input now shows accepted token formats (`180k`, `1.5m`, `250000`; `10k–10M`) and that leaving it blank uses global rules.

### Changed
- Automatic compaction's combined timeline notice now renders below the finished turn's native "Worked for ..." footer, left-aligned to the chat content, instead of as a separate centered divider. Removing the plugin unregisters the timeline transform and renderer so Paseo's native compaction marker and turn footer render normally again.
- Refreshed the chat notice screenshot and README wording for the below-footer notice, and updated the settings hint wording.

## 0.1.2 — 2026-12-16

### Changed
- **Show /compact message in chat** now defaults off, so plugin-sent `/compact` rows stay hidden on fresh installs while manually typed `/compact` messages remain visible.
- Automatic compactions now render as one combined native-style divider (`Context compacted at 289k tokens (250k window limit)`) instead of a separate plugin chip plus Paseo's `Context compacted` marker. Manual compaction markers still render normally, and uninstalling the plugin restores Paseo's default marker.
- Updated the Settings and chat notice screenshots for the combined divider and default-off `/compact` setting.

## 0.1.1 — 2026-12-15

### Added
- **Show /compact message in chat** setting (default on) to hide plugin-sent `/compact` rows in real time while keeping manual `/compact` messages visible.
- Plugin icon (`assets/icon.png`), updated English Settings screenshot (`assets/settings.png`), chat compaction notice screenshot (`assets/notice.png`), and `OVERVIEW.md`.

### Fixed
- Prevented duplicate compaction attempts when two turn completions arrive before settings finish loading.
- Cleared per-agent archive blocking properly so restored workspaces continue compacting normally.
- Fixed real-time client settings stream startup races, late subscription callbacks after plugin reload, stale toggle error messages, and uncleaned probe timeouts.

## 0.1.0 — 2026-12-15

### Added
- Dynamic `/compact` discovery across any Paseo provider that advertises the command, plus **Force `/compact` providers** and **Excluded providers** overrides.
- Percentage-based threshold scaling (`70%` of model window capped at `250k`, `150k` unknown-window fallback) with `modelLimits`, `providerLimits`, and `autocompact` / `autocompact.threshold` agent labels.
- Quiet in-place compaction (`agent.turn.after`) with optional `/compact` focus instructions and a one-line timeline notice chip (`NoticeRow`).
- Settings UI (`SettingsScreen`) with live `/compact` compatibility probes, per-chat token limits, and recent event log.
- Cooldown timer (`15m`), `+30k` no-shrink retry backoff, and persisted per-agent state in `~/.paseo/plugin-data/paseo-auto-compact/state.json`.

### Fixed
- Prevented infinite `/compact` turn loops even when cooldown and retry growth are set to `0`.
- Preserved exact token limits across settings saves, prevented duplicate or prototype-polluting rule keys, and required explicit integer validation on numeric fields.
- Preserved unsaved draft inputs when toggling switches or when a settings reset fails.
- Skipped caching transient `listModels()` or `commands()` failures and allowed manual **Refresh** to bypass the probe cache.
- Guarded against archiving races, added loading/error states to the live compatibility list, and assigned unique timeline notice IDs.
