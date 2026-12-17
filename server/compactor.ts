import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { autoCompactMessageId } from "../shared/compact-message";
import {
  compactAutoWindowsWatch,
  compactClientSettingsWatch,
  compactStatusRpc,
  NOTICE_KIND,
  type NoticeData,
} from "../shared/rpc";
import { autoCompactWindowEffectiveEnd } from "../shared/compaction-windows";
import {
  autoCompactSettings,
  DEFAULT_AUTO_COMPACT_SETTINGS,
  type AutoCompactSettings,
} from "../shared/settings";
import { formatTokensShort, resolveThreshold } from "../shared/threshold";
import { EventLog, loadAgentStates, saveAgentStates, type AgentCompactState } from "./state";

type PaseoApi = PluginHandlerContext["paseo"];
type AgentHandle = ReturnType<PaseoApi["agents"]["ref"]>;

interface CommandProbeCacheEntry {
  supported: boolean;
  error: string | null;
  checkedAt: number;
}

interface ModelWindowCacheEntry {
  windows: Map<string, number>;
  fetchedAt: number;
}

const COMMAND_CACHE_TTL_MS = 5 * 60_000;
const MODEL_WINDOW_CACHE_TTL_MS = 10 * 60_000;
const MAX_STORED_AUTO_WINDOWS = 25;

export function registerAutoCompact(server: PluginServerContext): () => void {
  const settingsHandle = server.registerSettings(autoCompactSettings);
  const states = loadAgentStates();
  const events = new EventLog();
  const inFlight = new Set<string>();
  const abortedWhileInFlight = new Set<string>();
  const commandCache = new Map<string, CommandProbeCacheEntry>();
  const modelWindowCache = new Map<string, ModelWindowCacheEntry>();
  const autoWindowWatchers = new Set<() => void>();

  const buildAutoWindowsEvent = () => {
    const byAgent: Record<string, Array<{ startedAt: number; endedAt: number | null }>> = {};
    for (const [agentId, st] of states) {
      if (!st.autoCompactWindows?.length) continue;
      byAgent[agentId] = st.autoCompactWindows.map((window) => ({
        startedAt: window.startedAt,
        endedAt: window.endedAt ?? null,
      }));
    }
    return { byAgent };
  };

  const notifyAutoWindows = () => {
    for (const watcher of [...autoWindowWatchers]) watcher();
  };

  const closeOpenAutoCompactWindows = (agentId: string): boolean => {
    const st = states.get(agentId);
    if (!st?.autoCompactWindows?.length) return false;
    let changed = false;
    const now = Date.now();
    for (const window of st.autoCompactWindows) {
      if (window.endedAt == null) {
        window.endedAt = Math.min(now, autoCompactWindowEffectiveEnd(window));
        changed = true;
      }
    }
    if (changed) {
      saveAgentStates(states);
      notifyAutoWindows();
    }
    return changed;
  };

  const readConfig = async (): Promise<AutoCompactSettings> => {
    try {
      const res = await settingsHandle.read();
      if (res.status === "ready") return res.values;
      console.error("[auto-compact] settings invalid:", res.status);
    } catch (err) {
      console.error("[auto-compact] failed to read settings:", err);
    }
    return DEFAULT_AUTO_COMPACT_SETTINGS;
  };

  const getContextWindowMaxTokens = async (
    paseo: PaseoApi,
    provider: string,
    model: string | null,
    usageMax: number | undefined,
  ): Promise<number | null> => {
    if (typeof usageMax === "number" && Number.isFinite(usageMax) && usageMax > 0) {
      return usageMax;
    }
    if (!model) return null;

    let cached = modelWindowCache.get(provider);
    if (!cached || Date.now() - cached.fetchedAt > MODEL_WINDOW_CACHE_TTL_MS) {
      const windows = new Map<string, number>();
      let fetchedOk = false;
      try {
        const res = await paseo.providers.listModels(provider as never);
        for (const m of res.models ?? []) {
          if (typeof m.contextWindowMaxTokens === "number" && m.contextWindowMaxTokens > 0) {
            windows.set(m.id.toLowerCase(), m.contextWindowMaxTokens);
            for (const alias of m.aliases ?? []) {
              windows.set(alias.toLowerCase(), m.contextWindowMaxTokens);
            }
          }
        }
        fetchedOk = true;
      } catch {
        // Provider may transiently fail or not expose model metadata; don't cache errors.
      }
      if (fetchedOk) {
        cached = { windows, fetchedAt: Date.now() };
        modelWindowCache.set(provider, cached);
      }
    }

    return cached?.windows.get(model.toLowerCase()) ?? null;
  };

  const probeCompactCommand = async (
    ref: AgentHandle,
    provider: string,
    useCache: boolean,
  ): Promise<CommandProbeCacheEntry> => {
    const key = `${ref.id}:${provider}`;
    const existing = commandCache.get(key);
    if (useCache && existing && Date.now() - existing.checkedAt < COMMAND_CACHE_TTL_MS) {
      return existing;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        ref.commands(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("commands() timed out")), 3_000);
        }),
      ]);
      const hasCompact = (res.commands ?? []).some(
        (cmd) => cmd.name.replace(/^\//, "").trim().toLowerCase() === "compact",
      );
      const entry: CommandProbeCacheEntry = {
        supported: hasCompact,
        error: res.error ?? null,
        checkedAt: Date.now(),
      };
      // Only cache authoritative responses without errors so transient failures retry.
      if (!entry.error && !abortedWhileInFlight.has(ref.id)) {
        commandCache.set(key, entry);
      }
      return entry;
    } catch (err) {
      return {
        supported: false,
        error: err instanceof Error ? err.message : String(err),
        checkedAt: Date.now(),
      };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };

  const wasCompactionTurn = async (ref: AgentHandle, turnId: string | null): Promise<boolean> => {
    try {
      const { entries } = await ref.timeline.refetch({
        direction: "tail",
        limit: 1,
        wholeTurns: true,
      });
      return entries.some(
        ({ turnId: rowTurnId, item }) =>
          (!turnId || rowTurnId === turnId) &&
          item.type === "user_message" &&
          /^\/compact(?:\s|$)/.test(item.text.trimStart()),
      );
    } catch {
      return false;
    }
  };

  server.addHook("agent.turn.after", async (event, { paseo }) => {
    const id = event.agent.id;
    if (event.outcome.kind !== "completed") {
      closeOpenAutoCompactWindows(id);
      return;
    }
    // The /compact turn is the next turn after the plugin opens a window.
    // Close it before any guard can return early (disabled, busy, background, etc.).
    closeOpenAutoCompactWindows(id);
    if (event.agent.background) return;

    if (inFlight.has(id)) return;

    inFlight.add(id);
    abortedWhileInFlight.delete(id);
    try {
      const cfg = await readConfig();
      if (abortedWhileInFlight.has(id)) return;
      if (!cfg.enabled) return;
      if (cfg.excludedProviders.includes(event.agent.provider)) return;

      const ref = paseo.agents.ref(id);
      await ref.refresh();
      if (abortedWhileInFlight.has(id)) return;

      const snap = ref.current();
      if (!snap || snap.archivedAt || snap.background) return;
      if (snap.activeTurn || snap.nextTurnPending || snap.status === "running") return;
      if ((snap.pendingPermissions?.length ?? 0) > 0) return;
      if ((snap.waitingOn ?? 0) > 0 || (snap.backgroundWork?.runningCount ?? 0) > 0) return;

      let compactionTurnChecked = false;
      let compactionTurn = false;
      const checkCompactionTurn = async (): Promise<boolean> => {
        if (!compactionTurnChecked) {
          compactionTurnChecked = true;
          compactionTurn = await wasCompactionTurn(ref, event.turnId);
        }
        return compactionTurn;
      };

      const used = snap.lastUsage?.contextWindowUsedTokens ?? 0;
      if (!Number.isFinite(used) || used <= 0) return;

      const model = snap.runtimeInfo?.model ?? snap.model ?? null;
      const maxTokens = await getContextWindowMaxTokens(
        paseo,
        snap.provider,
        model,
        snap.lastUsage?.contextWindowMaxTokens,
      );
      if (abortedWhileInFlight.has(id)) return;

      const resolved = resolveThreshold(cfg, {
        provider: snap.provider,
        model,
        contextWindowMaxTokens: maxTokens,
        labels: snap.labels,
      });

      const st: AgentCompactState = states.get(id) ?? {};
      if (resolved.threshold === null) return;

      // Clear no-shrink backoff once context actually shrank meaningfully below threshold.
      const shrinkBaseline = st.awaitingShrinkFrom ?? st.lastCompactedTokens;
      if (shrinkBaseline !== undefined && used < Math.round(resolved.threshold * 0.85)) {
        delete st.awaitingShrinkFrom;
        delete st.nextMinTokens;
        if (!abortedWhileInFlight.has(id)) {
          states.set(id, st);
          saveAgentStates(states);
        }
      }

      if (used < resolved.threshold) return;

      // Never compact the /compact turn itself, even when cooldown and retry delta are 0.
      if (await checkCompactionTurn()) return;
      if (abortedWhileInFlight.has(id)) return;

      const minRetryTokens =
        st.awaitingShrinkFrom !== undefined
          ? st.awaitingShrinkFrom + cfg.retryDeltaTokens
          : st.nextMinTokens;
      if (minRetryTokens !== undefined && used < minRetryTokens) {
        events.push({
          at: Date.now(),
          agentId: id,
          agentTitle: snap.title,
          provider: snap.provider,
          model,
          action: "skipped",
          reason: `awaiting context shrink or +${formatTokensShort(cfg.retryDeltaTokens)} growth`,
          usedTokens: used,
          threshold: resolved.threshold,
        });
        return;
      }

      if (st.lastCompactedAt && Date.now() - st.lastCompactedAt < cfg.cooldownMinutes * 60_000) {
        return;
      }

      const forced = cfg.forceCompactProviders.includes(snap.provider);
      if (!forced) {
        const probe = await probeCompactCommand(ref, snap.provider, true);
        if (abortedWhileInFlight.has(id)) return;
        if (!probe.supported) {
          if (!st.loggedUnsupported) {
            st.loggedUnsupported = true;
            states.set(id, st);
            saveAgentStates(states);
            console.log(
              `[auto-compact] skipped ${id.slice(0, 8)} (${snap.provider}): /compact not advertised` +
                (probe.error ? ` (${probe.error})` : ""),
            );
            events.push({
              at: Date.now(),
              agentId: id,
              agentTitle: snap.title,
              provider: snap.provider,
              model,
              action: "skipped",
              reason: probe.error
                ? `commands() error: ${probe.error}`
                : "provider does not advertise /compact",
              usedTokens: used,
              threshold: resolved.threshold,
            });
          }
          return;
        }
      }

      const instructions = cfg.compactInstructions.trim();
      const commandText = instructions ? `/compact ${instructions}` : "/compact";

      await ref.send(commandText, {
        activeTurnBehavior: "queue",
        messageId: autoCompactMessageId(event.turnId ?? randomUUID()),
      });
      if (abortedWhileInFlight.has(id)) return;

      const compactedAt = Date.now();
      st.lastCompactedAt = compactedAt;
      st.lastCompactedTokens = used;
      st.awaitingShrinkFrom = used;
      delete st.nextMinTokens;
      st.loggedUnsupported = false;
      let noticeWindowStart: number | null = null;
      if (cfg.showTimelineNotice) {
        noticeWindowStart = compactedAt;
        const windows = st.autoCompactWindows ?? [];
        windows.push({ startedAt: compactedAt, endedAt: null });
        st.autoCompactWindows = windows.slice(-MAX_STORED_AUTO_WINDOWS);
      }
      states.set(id, st);
      saveAgentStates(states);
      notifyAutoWindows();

      console.log(
        `[auto-compact] compacted ${id.slice(0, 8)} (${snap.provider}${model ? "/" + model : ""}) at ${used} >= ${resolved.threshold} (${resolved.source})`,
      );
      events.push({
        at: Date.now(),
        agentId: id,
        agentTitle: snap.title,
        provider: snap.provider,
        model,
        action: "compacted",
        reason: `${resolved.source}${resolved.matchedRule ? ` (${resolved.matchedRule})` : ""}`,
        usedTokens: used,
        threshold: resolved.threshold,
      });

      if (cfg.showTimelineNotice && noticeWindowStart !== null) {
        const data: NoticeData = {
          tokens: used,
          threshold: resolved.threshold,
          source: resolved.source,
          provider: snap.provider,
          model,
        };
        try {
          await ref.timeline.append({
            type: "plugin",
            id: `auto-compact-${event.turnId ?? Date.now()}`,
            kind: NOTICE_KIND,
            version: 1,
            data,
          });
        } catch (err) {
          console.error("[auto-compact] failed to append timeline notice:", err);
          const current = states.get(id);
          if (current?.autoCompactWindows) {
            current.autoCompactWindows = current.autoCompactWindows.filter(
              (window) => window.startedAt !== noticeWindowStart,
            );
            if (current.autoCompactWindows.length === 0) delete current.autoCompactWindows;
            saveAgentStates(states);
            notifyAutoWindows();
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[auto-compact] error on ${id.slice(0, 8)}:`, msg);
      events.push({
        at: Date.now(),
        agentId: id,
        agentTitle: event.agent.title,
        provider: event.agent.provider,
        model: null,
        action: "error",
        reason: msg.slice(0, 160),
        usedTokens: 0,
        threshold: null,
      });
    } finally {
      inFlight.delete(id);
      abortedWhileInFlight.delete(id);
    }
  });

  server.addHook("agent.archive.after", async (event) => {
    if (inFlight.has(event.agent.id)) abortedWhileInFlight.add(event.agent.id);
    let changed = false;
    if (states.delete(event.agent.id)) changed = true;
    for (const key of commandCache.keys()) {
      if (key.startsWith(`${event.agent.id}:`)) commandCache.delete(key);
    }
    if (changed) {
      saveAgentStates(states);
      notifyAutoWindows();
    }
  });

  server.handle(compactAutoWindowsWatch, async (_input, context) => {
    if (context.signal?.aborted) return () => {};

    let stopped = false;
    let flushing = false;
    let dirty = false;

    const flush = async () => {
      if (stopped || context.signal?.aborted) return;
      if (flushing) {
        dirty = true;
        return;
      }
      flushing = true;
      try {
        do {
          dirty = false;
          await context.push(buildAutoWindowsEvent());
        } while (dirty && !stopped && !context.signal?.aborted);
      } catch {
        // Subscriber disconnected or plugin stopping.
      } finally {
        flushing = false;
      }
    };

    const onUpdate = () => {
      dirty = true;
      void flush();
    };

    autoWindowWatchers.add(onUpdate);
    await flush();
    if (context.signal?.aborted) {
      autoWindowWatchers.delete(onUpdate);
      return () => {};
    }

    return () => {
      stopped = true;
      autoWindowWatchers.delete(onUpdate);
    };
  });

  server.handle(compactClientSettingsWatch, async (_input, context) => {
    if (context.signal?.aborted) return () => {};

    let lastSent: boolean | undefined;
    let latestDesired: boolean | undefined;
    let flushing = false;
    let unsub: (() => void) | undefined;

    const flush = async () => {
      if (flushing || context.signal?.aborted) return;
      flushing = true;
      try {
        while (!context.signal?.aborted && latestDesired !== undefined && latestDesired !== lastSent) {
          const next = latestDesired;
          lastSent = next;
          await context.push({ showCompactMessage: next });
        }
      } catch {
        // Subscriber disconnected or plugin stopping.
      } finally {
        flushing = false;
      }
    };

    const enqueue = (value: boolean) => {
      latestDesired = value;
      void flush();
    };

    unsub = settingsHandle.subscribe((state) => {
      if (state.status === "ready") {
        enqueue(state.values.showCompactMessage);
      } else if (state.status === "invalid") {
        enqueue(DEFAULT_AUTO_COMPACT_SETTINGS.showCompactMessage);
      }
    });

    const initial = await readConfig();
    if (context.signal?.aborted) {
      unsub?.();
      return () => {};
    }
    if (latestDesired === undefined) {
      enqueue(initial.showCompactMessage);
      await flush();
    }

    return () => {
      unsub?.();
    };
  });

  server.handle(compactStatusRpc, async ({ probeCommands, refresh }, { paseo }) => {
    const cfg = await readConfig();
    const list = await paseo.agents.list({ scope: "active", includeBackground: false });
    const candidates = list.entries
      .filter((e) => !e.agent.archivedAt && !e.agent.background)
      .slice(0, 15);

    const diagnostics = await Promise.all(
      candidates.map(async ({ agent: snap }) => {
        const ref = paseo.agents.ref(snap);
        const model = snap.runtimeInfo?.model ?? snap.model ?? null;
        const maxTokens = await getContextWindowMaxTokens(
          paseo,
          snap.provider,
          model,
          snap.lastUsage?.contextWindowMaxTokens,
        );
        const resolved = resolveThreshold(cfg, {
          provider: snap.provider,
          model,
          contextWindowMaxTokens: maxTokens,
          labels: snap.labels,
        });

        const forced = cfg.forceCompactProviders.includes(snap.provider);
        let supportsCompact: boolean | null = null;
        let compactMode: "command" | "forced" | "unsupported" | "unknown" = "unknown";
        let commandError: string | null = null;

        if (forced) {
          supportsCompact = true;
          compactMode = "forced";
        } else if (probeCommands) {
          const probe = await probeCompactCommand(ref, snap.provider, !refresh);
          supportsCompact = probe.supported;
          commandError = probe.error;
          compactMode = probe.supported ? "command" : "unsupported";
        } else {
          const cached = commandCache.get(`${snap.id}:${snap.provider}`);
          if (cached) {
            supportsCompact = cached.supported;
            commandError = cached.error;
            compactMode = cached.supported ? "command" : "unsupported";
          }
        }

        return {
          id: snap.id,
          title: snap.title ?? null,
          provider: snap.provider,
          model,
          status: snap.status,
          usedTokens: snap.lastUsage?.contextWindowUsedTokens ?? null,
          maxTokens,
          threshold: resolved.threshold,
          thresholdSource: resolved.source,
          matchedRule: resolved.matchedRule ?? null,
          supportsCompact,
          compactMode,
          commandError,
          lastCompactedAt: states.get(snap.id)?.lastCompactedAt ?? null,
        };
      }),
    );

    return {
      enabled: cfg.enabled,
      agents: diagnostics,
      recentEvents: events.list(),
    };
  });

  return () => {
    inFlight.clear();
    abortedWhileInFlight.clear();
    commandCache.clear();
    modelWindowCache.clear();
  };
}
