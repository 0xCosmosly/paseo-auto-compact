# 🗜️ Auto Compact

Paseo plugin that automatically runs `/compact` on long chats before context fills up, across any AI provider.

![Auto Compact plugin settings in Paseo](assets/settings.png)

![Combined compaction divider in a Paseo chat](assets/notice.png)

## What it does

- **Works with any provider:** Automatically checks if an active chat supports `/compact`, without hardcoding providers.
- **Scales to each model:** Compacts at `70%` of a model's max window, capped at `250k` tokens (`150k` if unknown).
- **Per-model and per-chat rules:** Override limits by thread label, model name, or provider in settings.
- **Zero extra turns:** Sends `/compact` quietly when a turn finishes, with no pre-compact ask or post-compact resume messages, and can hide the automatic `/compact` command row from the chat timeline.
- **One combined compaction divider:** Replaces Paseo's native compaction marker with a single divider showing the token count and limit, while manual `/compact` markers stay unchanged.
- **Built-in loop guards:** Enforces a cooldown timer, no-shrink growth backoff, and skips `/compact` turns, background workers, and pending approvals.
- **Settings & live check:** Includes a Paseo settings screen to tune rules, check which chats support `/compact`, and view recent events.

## Key differences from other Paseo compaction plugins

Built on the quiet pattern of **`getpaseo/agy-auto-compact`**, with threshold and safety ideas adapted from **`quuantum-studios/auto-compact`**:

- **Any provider, not Antigravity-only:** Unlike `agy-auto-compact` (hardcoded to Antigravity), this plugin detects `/compact` on Claude, Antigravity, OpenCode, or any provider exposing the command, plus force/exclude lists.
- **Smart window caps, not one fixed number:** Scales `min(70% of window, 250k)` automatically instead of using a single `250k` constant, and supports `modelLimits`, `providerLimits`, and chat labels.
- **Quiet interactive flow, no extra prompts:** Unlike `quuantum-studios/auto-compact`, it never injects `[compact-check]`, pre-compact save skills, or post-compact resume turns, and doesn't skip finished idle chats.
- **Full settings UI & loop protection:** Adds a live Paseo settings screen, `/compact` compatibility probes, custom instructions, cooldown + no-shrink backoff, and one combined compaction divider.

## Who it's for

People using **Paseo** across multiple AI providers who want automatic context savings on 1M-window and smaller-window models without changing how chats feel.

## Install

From the Paseo plugin gallery:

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
4. Optionally add `autocompact=off` or `autocompact.threshold=180k` labels to any thread to override settings per chat.

## Requirements

- **Paseo** `>=0.21.5` with plugins enabled
- At least one provider session that supports `/compact` (or listed under **Force /compact providers**)

## FAQ

**Does it add extra prompts or summaries to my chat history?**
No. It sends `/compact` directly after an idle turn ends. The automatic `/compact` message is hidden from the timeline by default and can be shown in settings. Auto-compaction shows one combined divider with the token count and limit; turn it off in settings for Paseo's standard marker.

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
