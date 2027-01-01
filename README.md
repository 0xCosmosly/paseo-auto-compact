# 🗜️ Auto Compact

> **Optional idle cache TTL, holds, subagent archive, and diagnostics.** Threshold compaction works
> out of the box; idle TTL and archive are opt-in, and any plugin can publish holds to pause
> compaction for a session.

Paseo plugin that automatically runs `/compact` on long chats before context fills up, across any AI provider.

![Auto compaction notice below the turn footer and Auto-compact composer pill in Paseo](assets/notice.png)

![Per-chat Auto-compact quick settings popover above the composer pill](assets/quick-settings.png)

![Auto Compact plugin settings in Paseo](assets/settings.png)

## What it does

- **Works with any provider:** Automatically checks if an active chat supports `/compact`, without hardcoding providers.
- **Scales to each model:** Compacts at `70%` of a model's max window, capped at `250k` tokens (`150k` if unknown).
- **Per-model and per-chat rules:** Override limits by thread label, model name, or provider in settings, or click the switch on the **Auto-compact** pill above the composer to toggle one chat. Click anywhere else on the pill, right-click it on desktop, or long-press it on iOS/Android for quick per-chat settings, threshold override, and auto-compact status.
- **Zero extra turns:** Sends `/compact` quietly when a turn finishes, with no pre-compact ask or post-compact resume messages, and can hide the automatic `/compact` command row from the chat timeline.
- **One combined compaction notice:** Replaces Paseo's native compaction marker with a single line showing the token count and limit—taking the `/compact` message's place when hidden (avoiding a second empty turn footer on Paseo 0.22+) or sitting below the finished turn's "Worked for ..." footer when shown. While **Show /compact message in chat** is off, a manually typed `/compact` shows as a "Manual /compact" divider.
- **Built-in loop guards:** Enforces a cooldown timer, no-shrink growth backoff, and skips `/compact` turns, background workers, and pending approvals.
- **Settings & live check:** Includes a Paseo settings screen to tune rules, check which chats support `/compact`, and view recent events.

## Key differences from other Paseo compaction plugins

Built on the quiet pattern of **[getpaseo/agy-auto-compact](https://github.com/getpaseo/agy-auto-compact)**, with threshold and safety ideas adapted from **[Quuantum-Studios/paseo-plugin-auto-compact](https://github.com/Quuantum-Studios/paseo-plugin-auto-compact)**:

- **Any provider, not Antigravity-only:** Unlike `agy-auto-compact` (hardcoded to Antigravity), this plugin detects `/compact` on Claude, Antigravity, OpenCode, or any provider exposing the command, plus force/exclude lists.
- **Smart window caps, not one fixed number:** Scales `min(70% of window, 250k)` automatically instead of using a single `250k` constant, and supports `modelLimits`, `providerLimits`, and chat labels.
- **Quiet interactive flow, no extra prompts:** Unlike `quuantum-studios/auto-compact`, it never injects `[compact-check]`, pre-compact save skills, or post-compact resume turns, and doesn't skip finished idle chats.
- **Full settings UI & loop protection:** Adds a live Paseo settings screen, `/compact` compatibility probes, custom instructions, cooldown + no-shrink backoff, and one combined compaction notice.

## Who it's for

People using **Paseo** across multiple AI providers who want automatic context savings on 1M-window and smaller-window models without changing how chats feel.

## Install

From the [Paseo plugin gallery](https://paseo.sh/plugins/0xcosmosly/auto-compact):

```bash
paseo plugin add 0xcosmosly/auto-compact
```

Or directly from GitHub:

```bash
paseo plugin add git:0xCosmosly/paseo-auto-compact
```

## How to use

1. Enable plugins in Paseo and install this plugin.
2. Open **Settings → Plugins → Auto Compact** to keep the `70% / 250k cap` defaults or add model and provider rules.
3. Click **Refresh** under **Live Agent Compatibility** to see which active chats advertise `/compact` and what limit each uses.
4. Click the switch on the **Auto-compact** pill above the composer to toggle auto-compact for the current chat. Click elsewhere on the pill, right-click it (desktop), or long-press it (iOS/Android) to open quick settings for that chat: threshold override (enter a token count like `180k`, `1.5m`, or `250000`, or leave blank to use global rules), Clear (threshold only), Reset chat (threshold and pill off state), status, and a link to full settings. You can also add `autocompact=off` / `autocompact.threshold=180k` labels.

## Idle cache TTL, holds, archive and diagnostics

- **Idle cache TTL (opt-in)**: per provider/model TTL rules (empty by default; no provider ids are
  built in), with margin/min/max idle, minimum context, warm-cache requirement and idle cooldown.
  The idle engine skips scheduled/heartbeat agents, active background work, recently compacted
  sessions, and sessions paused by a hold. After a successful idle or threshold compaction it waits
  for a new meaningful turn before firing again, so an unchanged idle chat is not compacted on
  every cooldown cycle; maintenance `/compact` turns do not refresh the activity anchor.
- **Generic holds**: any plugin can publish `paseo-auto-compact.hold` metadata (map
  `owner -> {reason, scope, since}`) or register a hold provider; the core only knows
  owner/reason/scope. Labels `autocompact=off` and legacy `idle-compact=off` disable both
  triggers/archive.
- **Quota command adapter (opt-in)**: set `quotaCommand` to a command that prints JSON with
  `routing.hold` (provider ids) and optional `routing.statuses`; `exhausted` blocks compaction,
  `over_pace` is advisory by default, and an unavailable command is fail-open unless `quotaFailClosed`
  is enabled.
- **Subagent archive (opt-in)**: archives finished managed Paseo subagents (never roots) after the
  configured idle threshold; provider-native subagents are never touched.
- **Dry run**: observe threshold/idle/archive decisions without sending `/compact` or archiving.
- **Conservative defaults**: `ttlMinutes: {}`, `archiveSubagents: false` and `quotaCommand: ""`.
- **Observable status**: the popover's `Last compact` merges threshold and idle confirmations;
  idle audit cards show `before → after` only when context shrank, otherwise
  `(N · applies on next turn)` (some providers report the compaction call's usage until the next
  turn). Idle confirmation is deduplicated, and an already-eligible window at plugin startup waits
  `seedGraceMs` (60 s) before retrying.
- **Diagnostics & views**: the desktop quick-settings popover keeps the original compact layout
  (chat threshold + Trigger/Next/`/compact`/Last compact + a Diagnóstico link; no internal scroll),
  while the compact sheet and full Diagnostics dashboard carry Idle timing, holds, quota and the
  activity log (sidebar item, chat footer, agent panel, conditional workspace badge, Command
  Center/actions). `compact.status` carries per-agent holds/idle/lastCompaction and the unified
  persisted activity log; idle RPCs and a quota test RPC are registered.
- **Settings UX**: row editors for limits/TTL with inline validation and TTL preview, a “Test quota
  command” action, `quotaFailClosed` / `quotaBlockOverPace` switches (both off by default: fail-open
  with observable status, `over_pace` advisory), single dirty-state Save, EN/pt-BR UI strings, and
  an Interface section to toggle the pill, chat footer, sidebar item and workspace badge.

## Requirements

- **Paseo** `>=0.23.2` with plugins enabled
- At least one provider session that supports `/compact` (or listed under **Force /compact providers**)

## FAQ

**Does it add extra prompts or summaries to my chat history?**
No. It sends `/compact` directly after an idle turn ends. By default (**Show /compact message in chat** off), the `/compact` command row is replaced in the timeline so there is no extra turn footer on Paseo 0.22+: auto-compaction shows one combined notice line with the token count and limit, and a manually typed `/compact` shows as a "Manual /compact" line. Turn **Show /compact message in chat** on to show `/compact` rows (with the notice below the turn's "Worked for ..." footer and manual markers unchanged), or turn the notice off in settings for Paseo's standard marker. Uninstalling the plugin restores Paseo's normal compaction marker and footer rendering. Notice rows saved by older versions can still show Paseo's unavailable-item placeholder once the plugin is disabled.

**Why isn't one of my providers compacting?**
Check **Live Agent Compatibility** in plugin settings. If a provider supports `/compact` without advertising it, add its provider ID to **Force /compact providers**.

**Can I pass custom instructions to `/compact`?**
Yes. Fill in **Optional /compact focus** in settings and the plugin sends `/compact <your instructions>`.

## Credits

- Inspired by the minimal `agent.turn.after` `/compact` pattern in [getpaseo/agy-auto-compact](https://github.com/getpaseo/agy-auto-compact).
- Multi-provider limits, agent labels, and cooldown/backoff concepts adapted from [Quuantum-Studios/paseo-plugin-auto-compact](https://github.com/Quuantum-Studios/paseo-plugin-auto-compact).

## For AI agents

- **What this is:** TypeScript Paseo plugin (`server/` turn hook, loop guards, RPC; `client/` React Native settings screen & timeline divider; `shared/` settings & threshold resolver).
- **Typecheck and test:** `npm run typecheck && npm test`
- **Entry points:** `index.server.ts` (daemon plugin) and `index.client.tsx` (app client plugin)
- **Main files:** `shared/threshold.ts` (limit resolution & parsing), `shared/compact-message.ts` (auto-compact message matching), `server/compactor.ts` (`agent.turn.after` hook, `compact.status` RPC & client settings subscription), `server/state.ts` (persisted state), `client/SettingsScreen.tsx` (settings & live probe UI), `client/compact-message-hider.ts` (timeline transformer)
- **Don't change:** Use `@getpaseo/plugin/client/ui` and `react-native` primitives only in client code (no DOM tags or `window`/`document`), and keep `resolveThreshold()` precedence intact.

## License

MIT — see [LICENSE](LICENSE).
