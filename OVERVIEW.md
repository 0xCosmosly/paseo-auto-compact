# Auto Compact

Automatically runs `/compact` on long Paseo conversations so context stays below the model window limit, for any provider that supports the compact command.

## How it works

After an interactive agent finishes a turn and goes idle, the plugin checks the conversation token usage against the resolved threshold. When usage is above the threshold and the session advertises a `/compact` command, the plugin sends `/compact` quietly, without adding extra prompts or resume messages to the conversation. When the timeline notice is on, auto-compaction replaces Paseo's native compaction marker with one combined divider showing the token count and limit. Manual compaction markers stay unchanged.

Thresholds resolve in this order:

1. Agent label `autocompact=off` or an excluded provider (disabled)
2. Agent label `autocompact.threshold=<tokens>`
3. Longest model rule match in `modelLimits`
4. Exact provider rule match in `providerLimits`
5. `windowPercent` of the reported context window, capped by `maxThresholdCap`
6. `defaultThreshold` when the window size is unknown

## Setup

Requires Paseo 0.21.5 or later with plugins enabled. No accounts, tokens, or external tools are needed. Settings are in Settings > Plugins > Auto Compact.

## Settings

- **Enable auto-compact** (default on): sends `/compact` after an idle turn above the threshold.
- **Show compact notice in timeline** (default on): replaces Paseo's compaction divider with one combined line showing the token count and limit when auto-compaction runs.
- **Show /compact message in chat** (default off): hides the automatic `/compact` command row in the timeline; turn it on to show it. Manually typed `/compact` messages stay visible.
- **Max token cap** (default 250k): caps percentage-based limits so large-context models compact early.
- **Window percentage** (default 70): percentage of the model context window used as the threshold.
- **Unknown-window fallback** (default 150k): threshold used when a provider does not report its context window size.
- **Cooldown** (default 15 minutes): minimum time before compacting the same chat again.
- **No-shrink retry growth** (default 30k): additional token growth required before retrying when context stays above the threshold after compaction.
- **Model limits** and **provider limits**: per-model or per-provider token thresholds.
- **Excluded providers** and **Force `/compact` providers**: provider overrides for disabling compaction or sending `/compact` to providers that do not advertise the command.
- **Optional `/compact` focus**: extra instructions appended to the `/compact` command.

## Data and limits

The plugin reads agent token usage, model, provider, labels, and provider model metadata through Paseo's plugin API. It makes no network requests of its own and sends nothing beyond the `/compact` command to the active agent session.

Per-agent compaction timestamps, retry thresholds, unsupported-command flags, and recent auto-compaction timeline windows are stored locally in `~/.paseo/plugin-data/paseo-auto-compact/state.json`.

It only acts on idle interactive agents. It skips background agents, running turns, pending approvals, and background work. Loop guards prevent repeated compaction: a cooldown timer, a retry growth threshold, and a check that never compacts the `/compact` turn itself.
