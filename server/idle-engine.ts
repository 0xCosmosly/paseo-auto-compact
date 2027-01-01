import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import path from "node:path";
import { autoCompactMessageId } from "../shared/compact-message";
import type { IdleAudit, IdleChildSummary, IdleSummary } from "../shared/idle-contracts";
import type { AutoCompactSettings } from "../shared/settings";
import type { RecentCompactEvent } from "./state";
import {
  evaluateArchive,
  evaluateIdle,
  hasOpenAgentTab,
  isOptedOut,
  parentAgentIdFromLabels,
  resolveTtlMinutes,
  type ArchiveDecision,
  type CompactFacts,
  type CompactRule,
  type IdleDecision,
} from "./idle-policy";
import { paseoHome, scheduledAgentIdsFromPaseo } from "./external";
import { metadataHolds, type CompactionHold, type HoldFacts } from "./holds";
import { readAgentState, writeAgentState, type AgentState } from "./idle-state";

export const DEFAULT_LOG_FILE =
  process.env.PASEO_AUTO_COMPACT_LOG ??
  path.join(paseoHome(), "plugin-data", "paseo-auto-compact", "logs", "paseo-auto-compact.log");

export type SnapshotLike = {
  id?: string;
  workspaceId?: string | null;
  title?: string | null;
  provider?: string;
  model?: string | null;
  status?: string;
  background?: boolean;
  pendingPermissions?: unknown[];
  backgroundWork?: { count?: number; runningCount?: number } | null;
  waitingOn?: number | null;
  nextTurnPending?: unknown;
  labels?: Record<string, unknown> | null;
  metadata?: Record<string, unknown> | null;
  lastUserMessageAt?: string | null;
  lastActivityAt?: string | null;
  updatedAt?: string;
  archivedAt?: string | null;
  lastUsage?: {
    contextWindowUsedTokens?: number;
    contextWindowMaxTokens?: number;
    cachedInputTokens?: number;
  } | null;
};

export type AgentLike = {
  id?: string;
  current?: () => SnapshotLike | null;
  refresh?: () => Promise<{ agent?: SnapshotLike | null } | null>;
  commands?: () => Promise<{ commands?: Array<{ name?: string }>; error?: string | null }>;
  send?: (text: string, options?: unknown) => Promise<void>;
  archive?: () => Promise<{ archivedAt?: string } | void>;
  timeline?: {
    append?: (item: unknown) => Promise<unknown>;
    refetch?: (options?: unknown) => Promise<{
      entries?: Array<{ item?: { type?: string; status?: string } | null; timestamp?: string }>;
    }>;
  };
};

export type PaseoLike = {
  agents: {
    ref: (id: string) => AgentLike;
    list: (options?: unknown) => Promise<{
      entries?: Array<{ agent?: SnapshotLike } | SnapshotLike>;
      subscription?: {
        subscribe?: (handlers: {
          snapshot?: (state: { entries?: Array<{ agent?: SnapshotLike } | SnapshotLike> }) => void;
          update?: (message: { type?: string; payload?: unknown }) => void;
        }) => void;
      };
    }>;
  };
  schedules?: { list?: () => Promise<Array<{ status?: unknown; target?: { type?: unknown; agentId?: unknown } }>> };
};

type EvaluationSource = "turn" | "timer" | "seed" | "directory";
type DecisionKind = "wait" | "compact" | "archive" | "skip";

type Derived = {
  provider: string;
  model: string | null;
  ttlMinutes: number | null;
  triggerAgeMs: number | null;
  idleAgeMs: number | null;
  archiveAgeMs: number | null;
  compact: IdleDecision;
  archive: ArchiveDecision;
  primary: { kind: DecisionKind; reason: string | null; fireAtMs: number | null };
  blockers: string[];
  facts: CompactFacts;
};

export type EngineOptions = {
  dataDir: string;
  getSettings: () => Promise<AutoCompactSettings>;
  getPaseo: () => PaseoLike | undefined;
  logFile?: string;
  /** Delay before retrying an idle window that was already eligible at seed/update time. */
  seedGraceMs?: number;
  /** Latest threshold-triggered compaction timestamp for this agent, if any. */
  recentCompactionAt?: (agentId: string) => number | null;
  /** Generic hold providers (metadata plus local adapters); defaults to metadata only. */
  getHolds?: (facts: HoldFacts) => Promise<CompactionHold[]>;
  /** Receives unified activity entries (idle compaction, archive, errors) for the host log. */
  recordActivity?: (entry: RecentCompactEvent) => void;
};

export const MAX_LOG_BYTES = 5 * 1024 * 1024;

function optedOut(raw: SnapshotLike): boolean {
  return (
    isOptedOut(normalizeLabels(raw.labels)) ||
    raw.metadata?.["paseo-auto-compact.disabled"] === true
  );
}

function laterIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const aMs = Date.parse(a);
  const bMs = Date.parse(b);
  if (!Number.isFinite(aMs)) return b;
  if (!Number.isFinite(bMs)) return a;
  return aMs >= bMs ? a : b;
}

function entryAgent(entry: { agent?: SnapshotLike } | SnapshotLike): SnapshotLike | null {
  if (!entry || typeof entry !== "object") return null;
  const maybe = entry as { agent?: SnapshotLike };
  return maybe.agent ?? (entry as SnapshotLike);
}

function minutes(ms: number | null): number | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return Math.max(0, Math.round(ms / 6000) / 10);
}

function iso(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function normalizeLabels(labels: unknown): Record<string, unknown> | null {
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) return null;
  return labels as Record<string, unknown>;
}

function backgroundWorkCount(raw: SnapshotLike): number {
  const count = raw.backgroundWork?.count;
  const running = raw.backgroundWork?.runningCount;
  if (typeof count === "number" && Number.isFinite(count) && count > 0) return count;
  if (typeof running === "number" && Number.isFinite(running) && running > 0) return running;
  return 0;
}

function snapshotAnchor(raw: SnapshotLike): string | null {
  return raw.lastActivityAt ?? raw.lastUserMessageAt ?? raw.updatedAt ?? null;
}

function latestIso(...values: Array<string | null | undefined>): string | null {
  let best: { ms: number; value: string } | null = null;
  for (const value of values) {
    if (typeof value !== "string" || !value) continue;
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) continue;
    if (!best || ms > best.ms) best = { ms, value };
  }
  return best?.value ?? null;
}

function nextTurnPending(raw: SnapshotLike): boolean {
  const value = raw.nextTurnPending;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value > 0;
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined;
}

function hasPendingWork(raw: SnapshotLike): boolean {
  return (
    raw.background === true ||
    (Array.isArray(raw.pendingPermissions) && raw.pendingPermissions.length > 0) ||
    backgroundWorkCount(raw) > 0 ||
    (typeof raw.waitingOn === "number" && raw.waitingOn > 0) ||
    nextTurnPending(raw)
  );
}

/** Snapshot block that makes any immediate action unsafe. */
function snapshotWorkReason(raw: SnapshotLike): string | null {
  if (raw.archivedAt) return "archived";
  if (raw.background === true) return "background-agent";
  if (Array.isArray(raw.pendingPermissions) && raw.pendingPermissions.length > 0) {
    return "pending-permission";
  }
  if (backgroundWorkCount(raw) > 0) return "background-work";
  if (typeof raw.waitingOn === "number" && raw.waitingOn > 0) return "waiting-on";
  if (nextTurnPending(raw)) return "next-turn-pending";
  return null;
}

type CompactProbe = { available: boolean; transient: boolean };

/** Time-based skips get a retry timer so a transient hold does not strand an idle session. */
function skipRetryAt(
  derived: Derived,
  settings: AutoCompactSettings,
  state: AgentState,
): number | null {
  if (derived.compact.kind !== "skip") return null;
  if (
    derived.idleAgeMs !== null &&
    derived.idleAgeMs > settings.maxIdleMinutes * 60_000
  ) {
    return null;
  }
  const now = derived.facts.now;
  let at: number | null = null;
  if (derived.compact.reason === "quota-hold") {
    at = now + 15 * 60_000;
  } else if (derived.compact.reason === "cooldown") {
    const base = state.lastRequestedAt ? Date.parse(state.lastRequestedAt) : NaN;
    if (Number.isFinite(base)) at = base + settings.idleCooldownMinutes * 60_000;
  } else if (derived.compact.reason === "recent-compaction") {
    const base = derived.facts.recentCompactionAt
      ? Date.parse(derived.facts.recentCompactionAt)
      : NaN;
    if (Number.isFinite(base)) at = base + settings.idleCooldownMinutes * 60_000;
  }
  return at !== null && at > now ? at : null;
}

function ruleFromSettings(settings: AutoCompactSettings): CompactRule {
  return {
    enabled: settings.enabled,
    dryRun: settings.dryRun,
    minContextTokens: settings.minContextTokens,
    marginMinutes: settings.marginMinutes,
    minIdleMinutes: settings.minIdleMinutes,
    maxIdleMinutes: settings.maxIdleMinutes,
    cooldownMinutes: settings.idleCooldownMinutes,
    requireCacheHit: settings.requireCacheHit,
    archiveSubagents: settings.archiveSubagents,
    archiveAfterMinutes: settings.archiveAfterMinutes,
  };
}

async function latestCompletedCompaction(agent: AgentLike | undefined): Promise<string | null> {
  if (!agent?.timeline?.refetch) return null;
  try {
    const page = await agent.timeline.refetch({ direction: "tail", limit: 50 });
    const entries = page?.entries ?? [];
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      const item = entry?.item;
      if (!item || item.type !== "compaction" || item.status !== "completed") continue;
      const stamp = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
      if (Number.isFinite(stamp)) return new Date(stamp).toISOString();
    }
  } catch {
    // Timeline is advisory; a failed read never blocks the idle decision.
  }
  return null;
}

export function createIdleCompactEngine(options: EngineOptions) {
  const logFile = options.logFile ?? DEFAULT_LOG_FILE;
  const { dataDir } = options;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const snapshots = new Map<string, SnapshotLike>();
  const generations = new Map<string, number>();
  const supportCache = new Map<string, { ok: boolean; at: number }>();
  const chains = new Map<string, Promise<unknown>>();
  const changeListeners = new Set<() => void>();
  let capturedPaseo: PaseoLike | undefined;
  let directoryUnsubscribe: (() => void) | undefined;
  let directoryStarted = false;
  let stopped = false;

  const rotateLogIfNeeded = (): void => {
    try {
      if (statSync(logFile).size > MAX_LOG_BYTES) renameSync(logFile, `${logFile}.1`);
    } catch {
      // Missing file or rotation race: append will recreate it.
    }
  };

  const log = (message: string): void => {
    try {
      mkdirSync(path.dirname(logFile), { recursive: true });
      rotateLogIfNeeded();
      appendFileSync(logFile, `${new Date().toISOString()} ${message}\n`, "utf8");
    } catch {
      // Logging must never break the plugin.
    }
  };

  const activity = (
    action: RecentCompactEvent["action"],
    input: {
      agentId: string;
      title?: string | null;
      provider: string;
      model?: string | null;
      reason: string;
      usedTokens: number;
      threshold?: number | null;
      source: RecentCompactEvent["source"];
    },
  ): void => {
    try {
      options.recordActivity?.({
        at: Date.now(),
        agentId: input.agentId,
        agentTitle: input.title ?? null,
        provider: input.provider,
        model: input.model ?? null,
        action,
        source: input.source,
        reason: input.reason,
        usedTokens: input.usedTokens,
        threshold: input.threshold ?? null,
      });
    } catch {
      // Activity persistence must never break the engine.
    }
  };

  const notifyChange = (): void => {
    for (const listener of changeListeners) {
      try {
        listener();
      } catch {
        // watcher errors are isolated
      }
    }
  };

  const paseo = (): PaseoLike | undefined => options.getPaseo() ?? capturedPaseo;
  const capturePaseo = (value: unknown): void => {
    if (value && typeof value === "object") capturedPaseo = value as PaseoLike;
  };

  const serialize = <T>(agentId: string, fn: () => Promise<T>): Promise<T> => {
    const previous = chains.get(agentId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(fn);
    chains.set(
      agentId,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  };

  const clearTimer = (agentId: string): void => {
    const timer = timers.get(agentId);
    if (timer) {
      clearTimeout(timer);
      timers.delete(agentId);
    }
  };

  const generationOf = (agentId: string): number => generations.get(agentId) ?? 0;
  /** Cancels queued/in-flight evaluations for a turn, close, archive or removal. */
  const invalidateAgent = (agentId: string): void => {
    clearTimer(agentId);
    generations.set(agentId, generationOf(agentId) + 1);
  };

  const schedule = (agentId: string, fireAtMs: number): void => {
    clearTimer(agentId);
    const delay = Math.max(0, Math.min(fireAtMs - Date.now(), 2_147_483_000));
    const timer = setTimeout(() => {
      timers.delete(agentId);
      void evaluateAgent(agentId, true, "timer");
    }, delay);
    timer.unref?.();
    timers.set(agentId, timer);
  };

  const compactAvailable = async (
    agentId: string,
    agent: AgentLike,
    allowQuery: boolean,
  ): Promise<CompactProbe> => {
    const cached = supportCache.get(agentId);
    if (cached && Date.now() - cached.at < 10 * 60_000) {
      return { available: cached.ok, transient: false };
    }
    if (!allowQuery) return { available: false, transient: false };
    try {
      const result = await agent.commands?.();
      if (result?.error || !Array.isArray(result?.commands)) {
        // Runtime initialization or a transient RPC failure: do not poison the support cache.
        if (result?.error) log(`commands_error agent=${agentId} ${result.error}`);
        return { available: false, transient: true };
      }
      const ok = result.commands.some(
        (command) => String(command?.name ?? "").replace(/^\//, "") === "compact",
      );
      supportCache.set(agentId, { ok, at: Date.now() });
      return { available: ok, transient: false };
    } catch (error) {
      log(`commands_error agent=${agentId} ${error instanceof Error ? error.message : String(error)}`);
      return { available: false, transient: true };
    }
  };

  const derive = async (
    agentId: string,
    raw: SnapshotLike,
    state: AgentState,
    settings: AutoCompactSettings,
    recentCompactionAt: string | null,
    scheduledIds: Set<string>,
  ): Promise<Derived> => {
    const provider = String(raw.provider ?? "");
    const model = typeof raw.model === "string" ? raw.model : null;
    const ttlMinutes = resolveTtlMinutes(settings.ttlMinutes, provider, model);
    const labels = normalizeLabels(raw.labels);
    const parentAgentId = parentAgentIdFromLabels(labels);
    const parent = parentAgentId ? snapshots.get(parentAgentId) : undefined;
    const snapshotAt = snapshotAnchor(raw);
    const snapshotMeaningful = raw.lastUserMessageAt ?? snapshotAt;
    const stateTurnMs = state.lastTurnEndAt ? Date.parse(state.lastTurnEndAt) : NaN;
    const snapshotMs = snapshotMeaningful ? Date.parse(snapshotMeaningful) : NaN;
    // If the snapshot shows activity newer than the last hook-observed turn (e.g. the plugin was
    // disabled during a turn), prefer it. Otherwise persisted state keeps maintenance turns out
    // of the meaningful/archive anchor.
    const missedWhileInactive =
      Number.isFinite(snapshotMs) &&
      (!Number.isFinite(stateTurnMs) || snapshotMs > stateTurnMs);
    const lastActivityAt = missedWhileInactive
      ? (latestIso(state.lastTurnEndAt, snapshotAt) ?? snapshotAt)
      : (state.lastTurnEndAt ?? snapshotAt);
    const lastMeaningfulActivityAt = missedWhileInactive
      ? (latestIso(state.lastMeaningfulActivityAt, snapshotMeaningful) ?? snapshotMeaningful)
      : (state.lastMeaningfulActivityAt ?? snapshotAt);
    const parentPresent = parentAgentId ? parent !== undefined && !parent.archivedAt : false;
    const parentBusy = parent ? hasPendingWork(parent) : false;
    const holds = options.getHolds
      ? await options.getHolds({
          agentId,
          provider,
          model,
          metadata: raw.metadata ?? null,
          labels,
        })
      : metadataHolds(raw.metadata ?? null);
    const contextUsed =
      typeof raw.lastUsage?.contextWindowUsedTokens === "number"
        ? raw.lastUsage.contextWindowUsedTokens
        : null;
    const cachedInputTokens =
      typeof raw.lastUsage?.cachedInputTokens === "number"
        ? raw.lastUsage.cachedInputTokens
        : null;
    const lastRequestedAt = state.lastRequestedAt ? Date.parse(state.lastRequestedAt) : null;
    const facts: CompactFacts = {
      provider,
      model,
      status: String(raw.status ?? "unknown"),
      background: raw.background === true,
      pendingPermissions: Array.isArray(raw.pendingPermissions) ? raw.pendingPermissions.length : 0,
      backgroundWork: backgroundWorkCount(raw),
      waitingOn: typeof raw.waitingOn === "number" && raw.waitingOn > 0 ? raw.waitingOn : 0,
      nextTurnPending: nextTurnPending(raw),
      labels,
      lastActivityAt,
      lastMeaningfulActivityAt,
      contextUsed,
      cachedInputTokens,
      holds,
      scheduled: scheduledIds.has(agentId),
      lastRequestedAt:
        lastRequestedAt !== null && Number.isFinite(lastRequestedAt) ? lastRequestedAt : null,
      recentCompactionAt,
      parentPresent,
      parentStatus: parent ? String(parent.status ?? "unknown") : null,
      parentBusy,
      optOut: optedOut(raw),
      now: Date.now(),
    };
    const rule = ruleFromSettings(settings);
    const compact = evaluateIdle(facts, rule, ttlMinutes);
    const archive = evaluateArchive(facts, rule);

    const blockers: string[] = [];
    if (compact.kind === "skip") blockers.push(compact.reason);
    else if (compact.kind === "wait" && compact.reason !== "ttl") blockers.push(compact.reason);
    if (
      parentAgentId &&
      archive.kind === "skip" &&
      !["archive-disabled", "not-subagent", "opt-out"].includes(archive.reason)
    ) {
      blockers.push(`archive:${archive.reason}`);
    }

    const waitTimes: number[] = [];
    if (compact.kind === "wait") waitTimes.push(compact.fireAtMs);
    if (archive.kind === "wait") waitTimes.push(archive.archiveAtMs);
    let primary: Derived["primary"];
    if (archive.kind === "archive") {
      primary = { kind: "archive", reason: null, fireAtMs: archive.archiveAtMs };
    } else if (compact.kind === "compact") {
      primary = { kind: "compact", reason: null, fireAtMs: facts.now };
    } else if (waitTimes.length > 0) {
      primary = {
        kind: "wait",
        reason:
          compact.kind === "wait"
            ? compact.reason
            : compact.kind === "skip"
              ? compact.reason
              : null,
        fireAtMs: Math.min(...waitTimes),
      };
    } else {
      primary = {
        kind: "skip",
        reason: compact.kind === "skip" ? compact.reason : "waiting",
        fireAtMs: null,
      };
    }

    const parsedActivity = lastActivityAt ? Date.parse(lastActivityAt) : NaN;
    const parsedMeaningful = lastMeaningfulActivityAt
      ? Date.parse(lastMeaningfulActivityAt)
      : NaN;
    return {
      provider,
      model,
      ttlMinutes,
      triggerAgeMs: compact.kind === "wait" || compact.kind === "compact" ? compact.triggerAgeMs : null,
      idleAgeMs: Number.isFinite(parsedActivity) ? Math.max(0, facts.now - parsedActivity) : null,
      archiveAgeMs: Number.isFinite(parsedMeaningful) ? Math.max(0, facts.now - parsedMeaningful) : null,
      compact,
      archive,
      primary,
      blockers,
      facts,
    };
  };

  const summaryFor = (
    agentId: string,
    raw: SnapshotLike,
    state: AgentState,
    settings: AutoCompactSettings,
    derived: Derived,
    children: IdleChildSummary[],
  ): IdleSummary => {
    const labels = normalizeLabels(raw.labels);
    const parentAgentId = parentAgentIdFromLabels(labels);
    const parent = parentAgentId ? snapshots.get(parentAgentId) : undefined;
    const archiveAtMs =
      derived.archive.kind === "wait" || derived.archive.kind === "archive"
        ? derived.archive.archiveAtMs
        : null;
    const nextCompactAtMs =
      derived.compact.kind === "wait" ? derived.compact.fireAtMs : null;
    return {
      agentId,
      title: typeof raw.title === "string" ? raw.title : null,
      role: parentAgentId ? "subagent" : "root",
      parentAgentId,
      parentTitle: parent && typeof parent.title === "string" ? parent.title : null,
      provider: derived.provider,
      model: derived.model,
      status: String(raw.status ?? "unknown"),
      background: raw.background === true,
      contextUsed: derived.facts.contextUsed,
      cachedInputTokens: derived.facts.cachedInputTokens,
      minContextTokens: settings.minContextTokens,
      ttlMinutes: derived.ttlMinutes,
      marginMinutes: settings.marginMinutes,
      triggerAgeMinutes:
        derived.triggerAgeMs !== null ? Math.round(derived.triggerAgeMs / 60_000) : null,
      idleMinutes: minutes(derived.idleAgeMs),
      nextCompactAt: iso(nextCompactAtMs),
      archiveAfterMinutes: settings.archiveAfterMinutes,
      archiveAt: iso(archiveAtMs),
      decision: {
        kind: derived.primary.kind,
        reason: derived.primary.reason,
        at: new Date().toISOString(),
        fireAt: iso(derived.primary.fireAtMs),
      },
      blockers: derived.blockers,
      recentCompactionAt: derived.facts.recentCompactionAt,
      lastRequestedAt: state.lastRequestedAt ?? null,
      lastConfirmedCompactAt: state.lastConfirmedCompactAt ?? null,
      contextBefore: typeof state.contextBefore === "number" ? state.contextBefore : null,
      contextAfter: typeof state.contextAfter === "number" ? state.contextAfter : null,
      lastArchiveAt: state.lastArchiveAt ?? null,
      dryRun: settings.dryRun,
      logPath: logFile,
      children,
    };
  };

  const childSummaryFor = (
    childId: string,
    childRaw: SnapshotLike,
    childState: AgentState,
    derived: Derived,
  ): IdleChildSummary => ({
    agentId: childId,
    title: typeof childRaw.title === "string" ? childRaw.title : null,
    provider: derived.provider,
    model: derived.model,
    status: String(childRaw.status ?? "unknown"),
    idleMinutes: minutes(derived.idleAgeMs),
    decision: derived.primary.kind,
    reason:
      derived.primary.reason ??
      (derived.archive.kind === "skip" ? derived.archive.reason : null),
    nextAt: iso(derived.primary.fireAtMs),
    contextUsed: derived.facts.contextUsed,
    lastConfirmedCompactAt: childState.lastConfirmedCompactAt ?? null,
  });

  const scheduleAfterCompaction = (
    agentId: string,
    archive: ArchiveDecision,
    confirmAtMs: number | null = null,
  ): void => {
    const times: number[] = [];
    if (archive.kind === "wait") times.push(archive.archiveAtMs);
    if (confirmAtMs !== null) times.push(confirmAtMs);
    if (times.length > 0) schedule(agentId, Math.min(...times));
    else clearTimer(agentId);
  };

  const retryAtWithinWindow = (
    derived: Derived,
    settings: AutoCompactSettings,
    delayMs: number,
  ): number | null => {
    const anchor = derived.facts.lastMeaningfulActivityAt ?? derived.facts.lastActivityAt;
    const anchorMs = anchor ? Date.parse(anchor) : NaN;
    const staleAt = Number.isFinite(anchorMs)
      ? anchorMs + settings.maxIdleMinutes * 60_000
      : null;
    const retryAt = Date.now() + delayMs;
    if (staleAt !== null && retryAt >= staleAt) return null;
    return retryAt;
  };

  const appendAudit = async (
    agent: AgentLike,
    audit: IdleAudit,
  ): Promise<void> => {
    if (typeof agent.timeline?.append !== "function") return;
    try {
      await agent.timeline.append({
        type: "plugin",
        id: "auto-compact-idle-audit",
        kind: "auto-compact-idle-audit",
        version: 1,
        data: audit,
      });
    } catch (error) {
      log(`audit_append_error agent=${audit.agentId} ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const rereadSnapshot = async (
    agentId: string,
    ref: AgentLike,
    token: number,
  ): Promise<SnapshotLike | null> => {
    if (stopped || token !== generationOf(agentId)) return null;
    try {
      const refreshed =
        typeof ref.refresh === "function"
          ? (await ref.refresh())?.agent ?? null
          : ref.current?.() ?? null;
      if (!refreshed || stopped || token !== generationOf(agentId)) return null;
      snapshots.set(agentId, refreshed);
      return refreshed;
    } catch (error) {
      log(`refresh_error agent=${agentId} ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  };

  const evaluateLocked = async (
    agentId: string,
    raw: SnapshotLike,
    allowCompact: boolean,
    source: EvaluationSource,
    logSkips: boolean,
    token: number,
  ): Promise<void> => {
    if (stopped || token !== generationOf(agentId)) return;
    const client = paseo();
    if (!client) return;
    const settings = await options.getSettings();
    if (!settings.enabled) {
      clearTimer(agentId);
      return;
    }

    let state = await readAgentState(dataDir, agentId);
    const agent = client.agents.ref(agentId);
    const thresholdAt = options.recentCompactionAt?.(agentId) ?? null;
    const thresholdIso =
      thresholdAt !== null && Number.isFinite(thresholdAt)
        ? new Date(thresholdAt).toISOString()
        : null;
    const latestCompaction = laterIso(await latestCompletedCompaction(agent), thresholdIso);
    let stateDirty = false;
    const requestedMs = state.lastRequestedAt ? Date.parse(state.lastRequestedAt) : NaN;
    const pendingMs = state.pendingCompactAt ? Date.parse(state.pendingCompactAt) : NaN;
    const referenceMs = Number.isFinite(requestedMs)
      ? requestedMs
      : Number.isFinite(pendingMs)
        ? pendingMs
        : NaN;
    const alreadyConfirmedMs = state.lastConfirmedCompactAt
      ? Date.parse(state.lastConfirmedCompactAt)
      : Number.NaN;
    if (latestCompaction && Number.isFinite(referenceMs)) {
      const latestMs = Date.parse(latestCompaction);
      const alreadyConfirmed =
        Number.isFinite(alreadyConfirmedMs) && latestMs <= alreadyConfirmedMs;
      if (Number.isFinite(latestMs) && latestMs > referenceMs && !alreadyConfirmed) {
        const confirmedAt = latestCompaction;
        const contextAfter = raw.lastUsage?.contextWindowUsedTokens;
        state = {
          ...state,
          lastConfirmedCompactAt: confirmedAt,
          contextAfter: typeof contextAfter === "number" ? contextAfter : state.contextAfter,
          pendingCompactAt: undefined,
        };
        stateDirty = true;
        if (state.lastAuditAt !== confirmedAt) {
          await appendAudit(agent, {
            agentId,
            action: "compact",
            at: confirmedAt,
            provider: String(raw.provider ?? state.provider ?? ""),
            model: typeof raw.model === "string" ? raw.model : state.model ?? null,
            ttlMinutes: resolveTtlMinutes(settings.ttlMinutes, String(raw.provider ?? ""), typeof raw.model === "string" ? raw.model : null),
            contextBefore: typeof state.contextBefore === "number" ? state.contextBefore : null,
            contextAfter: typeof contextAfter === "number" ? contextAfter : null,
            note: "confirmed via timeline compaction item",
          });
          state.lastAuditAt = confirmedAt;
        }
        log(
          `compact_confirmed agent=${agentId} at=${confirmedAt} contextBefore=${state.contextBefore ?? "-"} contextAfter=${contextAfter ?? "-"}`,
        );
      }
    }
    const pendingAfterConfirmMs = state.pendingCompactAt
      ? Date.parse(state.pendingCompactAt)
      : NaN;
    if (
      Number.isFinite(pendingAfterConfirmMs) &&
      Date.now() - pendingAfterConfirmMs > 15 * 60_000
    ) {
      state = { ...state, pendingCompactAt: undefined };
      stateDirty = true;
    }

    const scheduledIds = await scheduledAgentIdsFromPaseo(client, paseoHome());
    const derived = await derive(
      agentId,
      raw,
      state,
      settings,
      latestCompaction,
      scheduledIds,
    );
    const nowIso = new Date().toISOString();
    const decisionRecord = (kind: DecisionKind, reason: string | null): AgentState["lastDecision"] => ({
      kind,
      reason,
      at: nowIso,
      blockers: derived.blockers,
    });

    if (derived.archive.kind === "archive") {
      if (token !== generationOf(agentId)) {
        log(`abort agent=${agentId} action=archive reason=superseded`);
        return;
      }
      clearTimer(agentId);
      if (settings.dryRun) {
        state = {
          ...state,
          lastDryRunAt: nowIso,
          lastDecision: decisionRecord("archive", "dry-run"),
        };
        await writeAgentState(dataDir, agentId, state);
        log(
          `dry_run_action=archive agent=${agentId} provider=${derived.provider} idle=${Math.round((derived.archiveAgeMs ?? 0) / 60_000)}m`,
        );
        notifyChange();
        return;
      }
      const fresh = await rereadSnapshot(agentId, client.agents.ref(agentId), token);
      const freshLabels = fresh ? normalizeLabels(fresh.labels) : null;
      const freshParentId = parentAgentIdFromLabels(freshLabels);
      const freshStatus = String(fresh?.status ?? "unknown");
      const abortReason = !fresh
        ? "snapshot-unavailable"
        : snapshotWorkReason(fresh) ??
          (!["idle", "error", "closed"].includes(freshStatus)
            ? `status:${freshStatus}`
            : optedOut(fresh)
              ? "opt-out"
              : !freshParentId
                ? "parent-missing"
                : null);
      if (abortReason) {
        log(`abort agent=${agentId} action=archive reason=${abortReason}`);
        notifyChange();
        return;
      }
      const parentRef = client.agents.ref(freshParentId!);
      let freshParent = snapshots.get(freshParentId!) ?? null;
      try {
        const refreshedParent =
          typeof parentRef.refresh === "function"
            ? (await parentRef.refresh())?.agent ?? null
            : parentRef.current?.() ?? null;
        if (refreshedParent) {
          freshParent = refreshedParent;
          snapshots.set(freshParentId!, refreshedParent);
        }
      } catch {
        // Fall back to the last snapshot for the parent check.
      }
      const parentReason =
        !freshParent || freshParent.archivedAt
          ? "parent-missing"
          : ["running", "initializing"].includes(String(freshParent.status ?? ""))
            ? "parent-active"
            : hasPendingWork(freshParent)
              ? "parent-busy"
              : null;
      if (parentReason) {
        log(`abort agent=${agentId} action=archive reason=${parentReason}`);
        notifyChange();
        return;
      }
      const finalFresh = await rereadSnapshot(agentId, agent, token);
      const finalStatus = String(finalFresh?.status ?? "unknown");
      if (
        !finalFresh ||
        snapshotWorkReason(finalFresh) ||
        !["idle", "error", "closed"].includes(finalStatus) ||
        !parentAgentIdFromLabels(normalizeLabels(finalFresh.labels))
      ) {
        log(`abort agent=${agentId} action=archive reason=snapshot-changed`);
        notifyChange();
        return;
      }
      try {
        if (typeof agent.archive !== "function") throw new Error("agent.archive unavailable");
        await agent.archive();
        state = {
          ...state,
          lastArchiveAt: nowIso,
          lastDecision: decisionRecord("archive", null),
          provider: derived.provider,
          model: derived.model,
        };
        await writeAgentState(dataDir, agentId, state);
        log(
          `archive agent=${agentId} provider=${derived.provider} model=${derived.model ?? "-"} ` +
            `idle=${Math.round((derived.archiveAgeMs ?? 0) / 60_000)}m source=${source}`,
        );
        activity("archived", {
          agentId,
          title: typeof raw.title === "string" ? raw.title : null,
          provider: derived.provider,
          model: derived.model,
          reason: `idle ${Math.round((derived.archiveAgeMs ?? 0) / 60_000)}m`,
          usedTokens: derived.facts.contextUsed ?? 0,
          source: "archive",
        });
        snapshots.delete(agentId);
      } catch (error) {
        log(
          `archive_error agent=${agentId} ${error instanceof Error ? error.message : String(error)}`,
        );
        activity("error", {
          agentId,
          title: typeof raw.title === "string" ? raw.title : null,
          provider: derived.provider,
          model: derived.model,
          reason: `archive: ${error instanceof Error ? error.message : String(error)}`,
          usedTokens: derived.facts.contextUsed ?? 0,
          source: "archive",
        });
        state = {
          ...state,
          lastDecision: decisionRecord("skip", "archive-error"),
        };
        await writeAgentState(dataDir, agentId, state);
      }
      notifyChange();
      return;
    }

    if (derived.compact.kind === "compact") {
      if (!allowCompact) {
        const graceMs = Math.max(0, options.seedGraceMs ?? 60_000);
        state = {
          ...state,
          lastDecision: decisionRecord("skip", "window-already-open"),
        };
        scheduleAfterCompaction(agentId, derived.archive, Date.now() + graceMs);
        await writeAgentState(dataDir, agentId, state);
        log(
          `missed agent=${agentId} provider=${derived.provider} reason=window-already-open ` +
            `context=${derived.compact.contextUsed} retryInMs=${graceMs}`,
        );
        notifyChange();
        return;
      }
      if (settings.dryRun) {
        state = {
          ...state,
          lastDryRunAt: nowIso,
          lastDecision: decisionRecord("compact", "dry-run"),
          provider: derived.provider,
          model: derived.model,
        };
        scheduleAfterCompaction(agentId, derived.archive);
        await writeAgentState(dataDir, agentId, state);
        log(
          `dry_run agent=${agentId} provider=${derived.provider} model=${derived.model ?? "-"} ` +
            `context=${derived.compact.contextUsed} cached=${derived.facts.cachedInputTokens ?? "-"} ` +
            `ttl=${derived.ttlMinutes}m trigger=${Math.round(derived.compact.triggerAgeMs / 60_000)}m`,
        );
        notifyChange();
        return;
      }
      const probe = await compactAvailable(agentId, agent, true);
      if (!probe.available) {
        state = {
          ...state,
          lastDecision: decisionRecord("skip", "compact-unavailable"),
        };
        const retryAt = probe.transient
          ? retryAtWithinWindow(derived, settings, 120_000)
          : null;
        scheduleAfterCompaction(agentId, derived.archive, retryAt);
        await writeAgentState(dataDir, agentId, state);
        log(
          `skip agent=${agentId} provider=${derived.provider} reason=compact-unavailable` +
            `${probe.transient ? " transient=true" : ""}`,
        );
        notifyChange();
        return;
      }

      const fresh = await rereadSnapshot(agentId, agent, token);
      const freshLabels = fresh ? normalizeLabels(fresh.labels) : null;
      const freshContext =
        typeof fresh?.lastUsage?.contextWindowUsedTokens === "number"
          ? fresh.lastUsage.contextWindowUsedTokens
          : null;
      const freshCache =
        typeof fresh?.lastUsage?.cachedInputTokens === "number"
          ? fresh.lastUsage.cachedInputTokens
          : null;
      const abortReason = !fresh
        ? "snapshot-unavailable"
        : snapshotWorkReason(fresh) ??
          (String(fresh.status ?? "unknown") !== "idle"
            ? `status:${String(fresh.status ?? "unknown")}`
            : optedOut(fresh)
              ? "opt-out"
              : String(fresh.provider ?? "") !== derived.provider ||
                  (typeof fresh.model === "string" ? fresh.model : null) !== derived.model
                ? "provider-changed"
                : freshContext !== null && freshContext < settings.minContextTokens
                  ? "low-context"
                  : settings.requireCacheHit && freshCache !== null && freshCache <= 0
                    ? "no-cache-hit"
                    : null);
      if (abortReason) {
        state = {
          ...state,
          lastDecision: decisionRecord("skip", "snapshot-changed"),
        };
        await writeAgentState(dataDir, agentId, state);
        log(`abort agent=${agentId} action=compact reason=${abortReason}`);
        notifyChange();
        return;
      }

      const requestedAt = nowIso;
      const nextState: AgentState = {
        ...state,
        lastRequestedAt: requestedAt,
        pendingCompactAt: requestedAt,
        contextBefore: derived.compact.contextUsed,
        provider: derived.provider,
        model: derived.model,
        lastDecision: decisionRecord("compact", null),
      };
      await writeAgentState(dataDir, agentId, nextState);
      if (stopped || token !== generationOf(agentId)) {
        await writeAgentState(dataDir, agentId, state);
        log(`abort agent=${agentId} action=compact reason=superseded`);
        return;
      }
      try {
        await agent.send?.("/compact", {
          activeTurnBehavior: "queue",
          messageId: autoCompactMessageId(`idle:${agentId}:${requestedAt}`),
        });
        state = nextState;
        log(
          `compact agent=${agentId} provider=${derived.provider} model=${derived.model ?? "-"} ` +
            `context=${derived.compact.contextUsed} cached=${derived.facts.cachedInputTokens ?? "-"} ` +
            `ttl=${derived.ttlMinutes}m source=${source}`,
        );
        activity("idle-compacted", {
          agentId,
          title: typeof raw.title === "string" ? raw.title : null,
          provider: derived.provider,
          model: derived.model,
          reason: `ttl ${derived.ttlMinutes}m (${source})`,
          usedTokens: derived.compact.contextUsed,
          threshold: settings.minContextTokens,
          source: "idle",
        });
        scheduleAfterCompaction(agentId, derived.archive, Date.now() + 90_000);
      } catch (error) {
        state = {
          ...state,
          lastRequestedAt: undefined,
          pendingCompactAt: undefined,
          lastDecision: decisionRecord("skip", "send-error"),
        };
        await writeAgentState(dataDir, agentId, state);
        log(
          `compact_error agent=${agentId} provider=${derived.provider} ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
        activity("error", {
          agentId,
          title: typeof raw.title === "string" ? raw.title : null,
          provider: derived.provider,
          model: derived.model,
          reason: `idle compact: ${error instanceof Error ? error.message : String(error)}`,
          usedTokens: derived.compact.contextUsed,
          threshold: settings.minContextTokens,
          source: "idle",
        });
      }
      notifyChange();
      return;
    }

    if (stopped || token !== generationOf(agentId)) return;
    const waitTimes: number[] = [];
    if (derived.compact.kind === "wait") waitTimes.push(derived.compact.fireAtMs);
    if (derived.archive.kind === "wait") waitTimes.push(derived.archive.archiveAtMs);
    const retryAt = skipRetryAt(derived, settings, state);
    const pendingAtMs = state.pendingCompactAt ? Date.parse(state.pendingCompactAt) : NaN;
    const confirmAt =
      Number.isFinite(pendingAtMs) && Date.now() - pendingAtMs < 15 * 60_000
        ? Date.now() + 90_000
        : null;
    const scheduleTimes = [
      ...waitTimes,
      ...(retryAt !== null ? [retryAt] : []),
      ...(confirmAt !== null ? [confirmAt] : []),
    ];
    if (scheduleTimes.length > 0) {
      schedule(agentId, Math.min(...scheduleTimes));
    } else {
      clearTimer(agentId);
    }

    const primary: DecisionKind = waitTimes.length > 0 ? "wait" : "skip";
    const reason =
      derived.compact.kind === "wait" || derived.compact.kind === "skip"
        ? derived.compact.reason
        : derived.archive.kind === "skip"
          ? `archive:${derived.archive.reason}`
          : null;
    const nextDecision = decisionRecord(primary, reason);
    const changed =
      stateDirty ||
      JSON.stringify(state.lastDecision ?? null) !== JSON.stringify(nextDecision) ||
      state.provider !== derived.provider ||
      state.model !== derived.model;
    if (changed) {
      state = {
        ...state,
        lastDecision: nextDecision,
        provider: derived.provider,
        model: derived.model,
      };
      await writeAgentState(dataDir, agentId, state);
    }
    if (logSkips) {
      const compactReason = derived.compact.kind === "skip" ? derived.compact.reason : "-";
      const archiveReason = derived.archive.kind === "skip" ? derived.archive.reason : "-";
      log(
        `skip agent=${agentId} provider=${derived.provider} reason=${compactReason} archive=${archiveReason} ` +
          `context=${derived.facts.contextUsed ?? "-"} cached=${derived.facts.cachedInputTokens ?? "-"}`,
      );
    }
    if (changed) notifyChange();
  };

  const evaluateAgent = async (
    agentId: string,
    allowCompact: boolean,
    source: EvaluationSource,
    logSkips = source === "timer",
  ): Promise<void> => {
    if (stopped) return;
    const client = paseo();
    if (!client) return;
    const token = generationOf(agentId);
    try {
      await serialize(agentId, async () => {
        if (stopped || token !== generationOf(agentId)) return;
        const ref = client.agents.ref(agentId);
        let raw: SnapshotLike | null = null;
        try {
          raw = ref.current?.() ?? (await ref.refresh?.())?.agent ?? null;
        } catch (error) {
          log(`refresh_error agent=${agentId} ${error instanceof Error ? error.message : String(error)}`);
          return;
        }
        if (!raw || stopped || token !== generationOf(agentId)) return;
        snapshots.set(agentId, raw);
        try {
          await evaluateLocked(agentId, raw, allowCompact, source, logSkips, token);
        } catch (error) {
          log(
            `evaluate_error agent=${agentId} source=${source} ` +
              `${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
    } catch {
      // serialize already logs via evaluateLocked
    }
  };

  const relevant = (raw: SnapshotLike, settings: AutoCompactSettings): boolean => {
    if (!settings.enabled) return false;
    const labels = normalizeLabels(raw.labels);
    if (settings.archiveSubagents && parentAgentIdFromLabels(labels)) return true;
    return resolveTtlMinutes(settings.ttlMinutes, String(raw.provider ?? ""), typeof raw.model === "string" ? raw.model : null) !== null;
  };

  const handleDirectoryEntries = async (
    entries: Array<{ agent?: SnapshotLike } | SnapshotLike>,
    initial: boolean,
  ): Promise<void> => {
    const settings = await options.getSettings();
    const seen = new Set<string>();
    const idleIds: string[] = [];
    for (const entry of entries) {
      const agent = entryAgent(entry);
      if (!agent?.id) continue;
      seen.add(agent.id);
      snapshots.set(agent.id, agent);
      if (agent.status !== "idle") {
        invalidateAgent(agent.id);
        continue;
      }
      if (!relevant(agent, settings)) {
        clearTimer(agent.id);
        continue;
      }
      // Full snapshots are initial seed, reconnect replay or resync: never compact a window that
      // was already open before the update stream observed the transition.
      idleIds.push(agent.id);
    }
    let changed = false;
    for (const id of [...snapshots.keys()]) {
      if (!seen.has(id)) {
        snapshots.delete(id);
        invalidateAgent(id);
        changed = true;
      }
    }
    for (const id of idleIds) {
      await evaluateAgent(id, false, initial ? "seed" : "directory", false);
    }
    if (changed || idleIds.length > 0) notifyChange();
  };

  const handleDirectoryUpdate = async (message: { type?: string; payload?: unknown }): Promise<void> => {
    if (message.type !== "agent_update") return;
    const payload = message.payload as
      | { kind?: string; agent?: SnapshotLike; agentId?: string }
      | undefined;
    if (!payload) return;
    if (payload.kind === "remove" && payload.agentId) {
      snapshots.delete(payload.agentId);
      invalidateAgent(payload.agentId);
      notifyChange();
      return;
    }
    const agent = payload.kind === "upsert" ? payload.agent : undefined;
    if (!agent?.id) return;
    const previous = snapshots.get(agent.id);
    snapshots.set(agent.id, agent);
    if (agent.status !== "idle") {
      invalidateAgent(agent.id);
      notifyChange();
      return;
    }
    const transitionedToIdle = previous !== undefined && previous.status !== "idle";
    const holdReleased =
      metadataHolds(previous?.metadata).length > 0 && metadataHolds(agent.metadata).length === 0;
    const settings = await options.getSettings();
    if (relevant(agent, settings)) {
      await evaluateAgent(agent.id, transitionedToIdle || holdReleased, "directory", false);
    } else {
      clearTimer(agent.id);
      notifyChange();
    }
  };

  const start = (): void => {
    if (directoryStarted) return;
    directoryStarted = true;
    const client = paseo();
    if (!client) {
      directoryStarted = false;
      return;
    }
    void (async () => {
      try {
        const list = await client.agents.list({
          filter: { includeArchived: false },
          subscribe: {},
        });
        await handleDirectoryEntries(list.entries ?? [], true);
        if (list.subscription?.subscribe) {
          directoryUnsubscribe = list.subscription.subscribe({
            snapshot: ({ entries }) => {
              void handleDirectoryEntries(entries ?? [], false).catch((error) =>
                log(`snapshot_error ${error instanceof Error ? error.message : String(error)}`),
              );
            },
            update: (message) => {
              void handleDirectoryUpdate(message).catch((error) =>
                log(`update_error ${error instanceof Error ? error.message : String(error)}`),
              );
            },
          }) as unknown as () => void;
        }
      } catch (error) {
        directoryStarted = false;
        log(`directory_unavailable ${error instanceof Error ? error.message : String(error)}`);
      }
    })();
  };

  const resync = async (): Promise<void> => {
    const known = new Set<string>([...timers.keys(), ...snapshots.keys()]);
    for (const id of known) invalidateAgent(id);
    const client = paseo();
    if (stopped || !client) return;
    try {
      const list = await client.agents.list({ filter: { includeArchived: false } });
      await handleDirectoryEntries(list.entries ?? [], false);
    } catch (error) {
      log(`resync_error ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const onTurnBefore = (agentId: string): void => {
    invalidateAgent(agentId);
  };

  const setMaintenancePending = async (agentId: string, pending: boolean): Promise<void> => {
    await serialize(agentId, async () => {
      const state = await readAgentState(dataDir, agentId);
      await writeAgentState(dataDir, agentId, {
        ...state,
        ...(pending
          ? { pendingMaintenanceAt: new Date().toISOString() }
          : { pendingMaintenanceAt: undefined }),
      });
    });
  };

  const onTurnAfter = async (agentId: string, hookPaseo?: unknown): Promise<void> => {
    capturePaseo(hookPaseo);
    start();
    await serialize(agentId, async () => {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const client = paseo();
      let raw: SnapshotLike | null = null;
      let latestCompaction: string | null = null;
      if (client) {
        const ref = client.agents.ref(agentId);
        try {
          raw = ref.current?.() ?? (await ref.refresh?.())?.agent ?? null;
        } catch (error) {
          log(`refresh_error agent=${agentId} ${error instanceof Error ? error.message : String(error)}`);
        }
        if (raw) snapshots.set(agentId, raw);
        latestCompaction = await latestCompletedCompaction(ref);
      }
      let state = await readAgentState(dataDir, agentId);
      const pendingMs = state.pendingCompactAt ? Date.parse(state.pendingCompactAt) : NaN;
      const pendingActive = Number.isFinite(pendingMs) && now - pendingMs < 15 * 60_000;
      const latestMs = latestCompaction ? Date.parse(latestCompaction) : NaN;
      const latestKnown = Number.isFinite(latestMs);
      const confirmedForPending = pendingActive && latestKnown && latestMs > pendingMs;
      const maintenancePendingMs = state.pendingMaintenanceAt
        ? Date.parse(state.pendingMaintenanceAt)
        : NaN;
      const maintenancePending =
        Number.isFinite(maintenancePendingMs) && now - maintenancePendingMs < 15 * 60_000;
      // Only the compaction turn that actually produced the confirmed timeline item, or the
      // turn following a threshold `/compact` send, is maintenance. A definitive non-matching
      // turn clears the pending flag; if the timeline read failed, keep it only so the short
      // confirmation retry can still resolve it.
      const maintenance = confirmedForPending || maintenancePending;
      const clearPending =
        state.pendingCompactAt !== undefined &&
        (!pendingActive || (latestKnown && !confirmedForPending));
      state = {
        ...state,
        lastTurnEndAt: nowIso,
        lastMeaningfulActivityAt: maintenance
          ? state.lastMeaningfulActivityAt ?? nowIso
          : nowIso,
        ...(state.pendingMaintenanceAt !== undefined ? { pendingMaintenanceAt: undefined } : {}),
        ...(clearPending ? { pendingCompactAt: undefined } : {}),
      };
      await writeAgentState(dataDir, agentId, state);
      if (!client || !raw) return;
      const token = generationOf(agentId);
      try {
        await evaluateLocked(agentId, raw, true, "turn", false, token);
      } catch (error) {
        log(
          `evaluate_error agent=${agentId} source=turn ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
      }
      notifyChange();
    });
  };

  const onInactive = (agentId: string): void => {
    invalidateAgent(agentId);
    snapshots.delete(agentId);
    notifyChange();
  };

  const describe = async (
    agentId: string,
    callerPaseo?: unknown,
  ): Promise<{ summary: IdleSummary | null; error: string | null }> => {
    capturePaseo(callerPaseo);
    const client = paseo();
    if (!client) return { summary: null, error: "Paseo client unavailable" };
    let raw = snapshots.get(agentId) ?? null;
    try {
      const ref = client.agents.ref(agentId);
      raw = ref.current?.() ?? (await ref.refresh?.())?.agent ?? raw;
    } catch (error) {
      return {
        summary: null,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    if (!raw) return { summary: null, error: "agent not found" };
    snapshots.set(agentId, raw);
    const settings = await options.getSettings();
    const state = await readAgentState(dataDir, agentId);
    const agent = client.agents.ref(agentId);
    const latestCompaction = await latestCompletedCompaction(agent);
    const scheduledIds = await scheduledAgentIdsFromPaseo(client, paseoHome());
    const derived = await derive(
      agentId,
      raw,
      state,
      settings,
      latestCompaction,
      scheduledIds,
    );
    const children: IdleChildSummary[] = [];
    for (const [childId, childRaw] of snapshots) {
      if (childId === agentId) continue;
      if (parentAgentIdFromLabels(normalizeLabels(childRaw.labels)) !== agentId) continue;
      const childState = await readAgentState(dataDir, childId);
      const childDerived = await derive(
        childId,
        childRaw,
        childState,
        settings,
        null,
        scheduledIds,
      );
      children.push(childSummaryFor(childId, childRaw, childState, childDerived));
    }
    children.sort((a, b) => (b.idleMinutes ?? -1) - (a.idleMinutes ?? -1));
    return {
      summary: summaryFor(agentId, raw, state, settings, derived, children.slice(0, 20)),
      error: null,
    };
  };

  const appendCard = async (
    agentId: string,
    callerPaseo?: unknown,
  ): Promise<{ appended: boolean; error: string | null }> => {
    const described = await describe(agentId, callerPaseo);
    if (!described.summary) {
      return { appended: false, error: described.error ?? "agent not found" };
    }
    const client = paseo();
    if (!client) return { appended: false, error: "Paseo client unavailable" };
    try {
      await client.agents.ref(agentId).timeline?.append?.({
        type: "plugin",
        id: "idle-compact-card",
        kind: "idle-compact",
        version: 1,
        data: described.summary,
      });
      return { appended: true, error: null };
    } catch (error) {
      return {
        appended: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  const visibleAgentIds = async (settings: AutoCompactSettings): Promise<string[]> => {
    const ids: string[] = [];
    for (const [id, raw] of snapshots) {
      if (!relevant(raw, settings)) continue;
      ids.push(id);
    }
    return ids.sort();
  };

  const subscribeChanges = (listener: () => void): (() => void) => {
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  };

  const stop = (): void => {
    stopped = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    try {
      directoryUnsubscribe?.();
    } catch {
      // ignore cleanup errors
    }
    changeListeners.clear();
  };

  return {
    start,
    stop,
    resync,
    capturePaseo,
    onTurnBefore,
    onTurnAfter,
    setMaintenancePending,
    onClose: onInactive,
    onArchive: onInactive,
    evaluateAgent: (agentId: string, allowCompact = true, source: EvaluationSource = "timer") =>
      evaluateAgent(agentId, allowCompact, source),
    describe,
    appendCard,
    visibleAgentIds,
    subscribeChanges,
    hasSnapshot: (id: string) => snapshots.has(id),
  };
}

export type IdleCompactEngine = ReturnType<typeof createIdleCompactEngine>;
