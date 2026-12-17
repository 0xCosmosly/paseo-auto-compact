# Changelog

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
