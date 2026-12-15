# Auto Compact

Automatically compacts long Paseo conversations in place without adding extra pre-compaction or post-compaction turns.

## How it works

When an interactive agent finishes a turn (`agent.turn.after`) and goes idle above its resolved token threshold, the plugin checks whether the live session advertises a `compact` slash command (`agent.commands()`) and sends `/compact`. Per-agent compaction timestamps and retry thresholds are persisted locally in `~/.paseo/plugin-data/paseo-auto-compact/state.json`.

Thresholds resolve in order:

1. Excluded provider list (`excludedProviders`) or agent label `autocompact=off` (disables)
2. Agent label `autocompact.threshold=<tokens>`
3. Longest case-insensitive substring match in `modelLimits`
4. Exact match in `providerLimits`
5. `min(windowPercent% of contextWindowMaxTokens, maxThresholdCap)` when window size is reported
6. `defaultThreshold` fallback

## Settings and limits

- **Max token cap** (default `250k`): caps dynamic window percentages so 1M-context models still compact early to save quota.
- **Window percentage** (default `70%`): scales automatically for smaller-window providers.
- **Unknown-window fallback** (default `150k`): used when a provider omits `contextWindowMaxTokens`.
- **Cooldown** (default `15` minutes) and **no-shrink retry growth** (default `30k`): prevents repeated compaction loops if context does not shrink.
- **Force `/compact` providers** and **Excluded providers**: overrides for providers that either lack a command list or should never be compacted.
