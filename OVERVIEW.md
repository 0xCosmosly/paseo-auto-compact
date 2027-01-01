# Auto Compact

Automatically runs `/compact` on long Paseo conversations so context stays below the model window limit, for any provider that supports the compact command. Optional policies add idle cache TTL compaction, managed subagent archival, cross-plugin holds, a configurable quota command adapter, and a dry-run mode.

## How it works

After an interactive agent finishes a turn and goes idle, the plugin checks the conversation token usage against the resolved threshold. When usage is above the threshold and the session advertises a `/compact` command, the plugin sends `/compact` quietly, without adding extra prompts or resume messages to the conversation. When the timeline notice is on and **Show /compact message in chat** is off (default), the notice takes the `/compact` message's place in the timeline to avoid an empty turn footer on Paseo 0.22+, and a manually typed `/compact` shows as a "Manual /compact" divider. When **Show /compact message in chat** is on, the `/compact` message stays visible and the notice renders below the turn footer while manual compaction markers stay unchanged. Removing the plugin unregisters the timeline transform and renderer so Paseo's native compaction marker and turn footer render normally again.

Thresholds resolve in this order:

1. Excluded provider, composer pill off toggle (`paseo-auto-compact.disabled` agent metadata), or agent label `autocompact=off` (disabled)
2. Per-chat threshold override (`paseo-auto-compact.threshold` agent metadata)
3. Agent label `autocompact.threshold=<tokens>`
4. Longest model rule match in `modelLimits`
5. Exact provider rule match in `providerLimits`
6. `windowPercent` of the reported context window, capped by `maxThresholdCap`
7. `defaultThreshold` when the window size is unknown

Every chat tab shows an **Auto-compact** pill with an iOS-style switch above the composer. Clicking the switch turns auto-compact on or off for that chat only by setting the plugin's agent metadata key; the switch stays disabled when global settings, an excluded provider, or an `autocompact=off` label already turn auto-compact off.

Clicking anywhere else on the pill, right-clicking it on desktop, or long-pressing it on iOS/Android opens quick settings for that chat, centered above the pill on wide layouts (a bottom sheet on compact layouts). The popover sets or clears a per-chat token threshold override (accepting token counts such as `180k`, `1.5m`, or `250000` from `10k–10M`; blank uses global rules), resets the chat's plugin overrides, and opens the full settings screen. **Clear** clears only the chat threshold override; **Reset chat** clears both the threshold override and the per-chat off state set by the pill switch. The popover also shows plugin-specific status that does not repeat Paseo's native context meter: the effective trigger threshold and rule source, distance to the trigger or any active cooldown/retry guard, `/compact` capability, and when auto-compaction last ran for that chat.

## Setup

Requires Paseo 0.23.2 or later with plugins enabled. No accounts, tokens, or external tools are needed. Settings are in Settings > Plugins > Auto Compact.

## Additional policies

- **Idle cache TTL (opt-in)**: TTL rules per provider or `provider/model` in minutes, with margin,
  min/max idle, minimum context, warm-cache requirement, and idle cooldown. Rules are empty by
  default so only configured providers are idle-compacted. Once compacted, the chat needs a new
  meaningful turn before the idle TTL can fire again.
- **Subagent archive (opt-in)**: archives finished managed Paseo subagents (never roots) after
  `archiveAfterMinutes`; skipped while a parent, tab, hold, schedule, or pending work is active.
- **Holds**: `paseo-auto-compact.hold` metadata maps `owner -> {reason, scope}` with scope
  `all | compact | archive`. Hold providers can also be registered internally; any matching hold
  blocks the action and is surfaced in diagnostics.
- **Quota command (opt-in)**: `quotaCommand` prints JSON with `routing.hold` and optional
  `routing.statuses`. `exhausted` (or held without an `over_pace` status) blocks compaction;
  `over_pace` is advisory by default. Fail-open unless `quotaFailClosed` is on.
- **Dry run**: logs decisions without sending `/compact` or archiving.
- **Diagnostics**: the desktop quick popover stays compact like the upstream one (threshold,
  Trigger/Next/`/compact`/Last compact, Diagnóstico link, no internal scroll); the compact sheet,
  settings live view, chat footer, agent panel, optional workspace badge, sidebar item and full
  dashboard share `compact.status` (threshold, idle decision/blockers, holds, quota snapshot, last
  compaction, activity).

## Settings

- **Enable auto-compact** (default on): sends `/compact` after an idle turn above the threshold.
- **Show compact notice in timeline** (default on): replaces Paseo's compaction divider with one combined line showing the token count and limit when auto-compaction runs.
- **Show /compact message in chat** (default off): hides `/compact` command rows in the timeline; while off, a typed `/compact` shows as a "Manual /compact" line. Turn it on to show `/compact` command rows.
- **Max token cap** (default 250k): caps percentage-based limits so large-context models compact early.
- **Window percentage** (default 70): percentage of the model context window used as the threshold.
- **Unknown-window fallback** (default 150k): threshold used when a provider does not report its context window size.
- **Cooldown** (default 15 minutes): minimum time before compacting the same chat again.
- **No-shrink retry growth** (default 30k): additional token growth required before retrying when context stays above the threshold after compaction.
- **Model limits** and **provider limits**: per-model or per-provider token thresholds.
- **Excluded providers** and **Force `/compact` providers**: provider overrides for disabling compaction or sending `/compact` to providers that do not advertise the command.
- **Optional `/compact` focus**: extra instructions appended to the `/compact` command.

## Data and limits

The plugin reads agent token usage, model, provider, labels, metadata, and provider model metadata through Paseo's plugin API. It makes no network requests of its own and sends nothing beyond the `/compact` command to the active agent session.

Per-chat quick settings store the switch (`paseo-auto-compact.disabled`) and threshold override (`paseo-auto-compact.threshold`) in that agent's plugin-owned metadata.

Per-agent compaction timestamps, retry thresholds, unsupported-command flags, and recent auto-compaction timeline windows are stored locally in `~/.paseo/plugin-data/paseo-auto-compact/state.json`.

It only acts on idle interactive agents. It skips background agents, running turns, pending approvals, and background work. Loop guards prevent repeated compaction: a cooldown timer, a retry growth threshold, and a check that never compacts the `/compact` turn itself.
