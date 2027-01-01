/** Pure eligibility and timing rules for idle compaction and subagent archival. */

import { blockingHold, type CompactionHold } from "./holds";

export type CompactRule = {
  enabled: boolean;
  dryRun: boolean;
  minContextTokens: number;
  marginMinutes: number;
  minIdleMinutes: number;
  maxIdleMinutes: number;
  cooldownMinutes: number;
  requireCacheHit: boolean;
  archiveSubagents: boolean;
  archiveAfterMinutes: number;
};

export type CompactFacts = {
  provider: string;
  model: string | null;
  status: string;
  background: boolean;
  pendingPermissions: number;
  backgroundWork: number;
  waitingOn: number;
  /** A queued next turn/message is waiting to start; never compact or archive under it. */
  nextTurnPending: boolean;
  labels: Record<string, unknown> | null;
  /** ISO timestamp of the last provider turn end; used for the idle cache TTL. */
  lastActivityAt: string | null;
  /** ISO timestamp of the last non-maintenance turn; used for subagent archival. */
  lastMeaningfulActivityAt: string | null;
  /** Current context window usage reported by the provider, in tokens. */
  contextUsed: number | null;
  /** Cache-read input tokens on the last step; > 0 means the cache was warm. */
  cachedInputTokens: number | null;
  /** External owners/quota adapters yielding this session; any matching hold blocks action. */
  holds: CompactionHold[];
  /** An active Paseo schedule/heartbeat targets this agent. */
  scheduled: boolean;
  /** Epoch ms of the last idle compaction request (persisted across restarts). */
  lastRequestedAt: number | null;
  /** ISO timestamp of the latest completed provider/other-owner compaction, if known. */
  recentCompactionAt: string | null;
  /** Whether the parent agent is present in the active directory snapshot. */
  parentPresent: boolean;
  /** Current status of the parent agent, when present. */
  parentStatus: string | null;
  /** Parent has pending permissions, background work, waitingOn or a queued turn. */
  parentBusy: boolean;
  /** Agent opted out with label `idle-compact=off`. */
  optOut: boolean;
  /** Epoch ms, injectable for tests. */
  now: number;
};

export type IdleWaitReason = "ttl" | "cooldown" | "recent-compaction";

export type IdleDecision =
  | { kind: "skip"; reason: string }
  | {
      kind: "wait";
      fireAtMs: number;
      delayMs: number;
      triggerAgeMs: number;
      reason: IdleWaitReason;
    }
  | { kind: "compact"; triggerAgeMs: number; contextUsed: number };

export type ArchiveDecision =
  | { kind: "skip"; reason: string }
  | { kind: "wait"; archiveAtMs: number; delayMs: number }
  | { kind: "archive"; archiveAtMs: number };

const PARENT_LABEL = "paseo.parent-agent-id";

export function parentAgentIdFromLabels(labels: Record<string, unknown> | null): string | null {
  const value = labels?.[PARENT_LABEL];
  return typeof value === "string" && value.trim() ? value : null;
}

export function hasOpenAgentTab(labels: Record<string, unknown> | null): boolean {
  if (!labels) return false;
  return Object.entries(labels).some(
    ([key, value]) => key.startsWith("paseo.open-agent-tab.") && value === "true",
  );
}

export function isOptedOut(labels: Record<string, unknown> | null): boolean {
  return labels?.["autocompact"] === "off" || labels?.["idle-compact"] === "off";
}

export function resolveTtlMinutes(
  ttlMinutes: Record<string, number>,
  provider: string,
  model: string | null,
): number | null {
  if (model) {
    const byModel = ttlMinutes[`${provider}/${model}`];
    if (typeof byModel === "number" && Number.isFinite(byModel) && byModel > 0) return byModel;
  }
  const byProvider = ttlMinutes[provider];
  if (typeof byProvider === "number" && Number.isFinite(byProvider) && byProvider > 0) {
    return byProvider;
  }
  return null;
}

/** Idle age at which the compaction should fire. */
export function triggerAgeMs(rule: CompactRule, ttlMinutes: number): number {
  const ttlMs = ttlMinutes * 60_000;
  const marginMs = rule.marginMinutes * 60_000;
  const minMs = rule.minIdleMinutes * 60_000;
  // Never before one minute, never before minIdleMinutes; for short TTLs below the margin,
  // minIdleMinutes wins (the cache may already be cold, but a too-early compaction is worse).
  return Math.max(minMs, Math.max(60_000, ttlMs - marginMs));
}

export function evaluateIdle(
  facts: CompactFacts,
  rule: CompactRule,
  ttlMinutes: number | null,
): IdleDecision {
  if (!rule.enabled) return { kind: "skip", reason: "disabled" };
  if (facts.optOut) return { kind: "skip", reason: "opt-out" };
  if (ttlMinutes === null) return { kind: "skip", reason: "no-ttl-rule" };
  if (facts.status !== "idle") return { kind: "skip", reason: `status:${facts.status}` };
  if (facts.background) return { kind: "skip", reason: "background-agent" };
  if (facts.pendingPermissions > 0) return { kind: "skip", reason: "pending-permission" };
  if (facts.backgroundWork > 0) return { kind: "skip", reason: "background-work" };
  if (facts.waitingOn > 0) return { kind: "skip", reason: "waiting-on" };
  if (facts.nextTurnPending) return { kind: "skip", reason: "next-turn-pending" };
  const compactHold = blockingHold(facts.holds, "compact");
  if (compactHold) return { kind: "skip", reason: compactHold.reason };
  if (facts.scheduled) return { kind: "skip", reason: "scheduled" };
  if (facts.contextUsed === null || !Number.isFinite(facts.contextUsed)) {
    return { kind: "skip", reason: "no-context" };
  }
  if (facts.contextUsed < rule.minContextTokens) return { kind: "skip", reason: "low-context" };
  if (rule.requireCacheHit && !(facts.cachedInputTokens !== null && facts.cachedInputTokens > 0)) {
    return { kind: "skip", reason: "no-cache-hit" };
  }
  if (!facts.lastActivityAt) return { kind: "skip", reason: "no-activity" };
  const lastActivity = Date.parse(facts.lastActivityAt);
  if (!Number.isFinite(lastActivity)) return { kind: "skip", reason: "bad-activity" };
  if (lastActivity > facts.now) return { kind: "skip", reason: "future-activity" };

  // maxIdle follows real activity, not maintenance compaction turns: otherwise a
  // compaction-triggered turn would keep resetting the stale horizon forever.
  const meaningfulAnchor = facts.lastMeaningfulActivityAt ?? facts.lastActivityAt;
  const meaningful = Date.parse(meaningfulAnchor);
  if (!Number.isFinite(meaningful)) return { kind: "skip", reason: "bad-activity" };
  if (meaningful > facts.now) return { kind: "skip", reason: "future-activity" };
  if (facts.now - meaningful > rule.maxIdleMinutes * 60_000) {
    return { kind: "skip", reason: "stale" };
  }

  // One idle compaction per activity window. A compaction turn is maintenance (it does not
  // refresh lastMeaningfulActivityAt), and some providers keep reporting the pre-compaction
  // context usage until the next real turn, so cooldown alone would re-send `/compact` every
  // hour on an unchanged idle chat.
  if (
    (facts.lastRequestedAt !== null && meaningful <= facts.lastRequestedAt) ||
    (() => {
      if (!facts.recentCompactionAt) return false;
      const recentCompaction = Date.parse(facts.recentCompactionAt);
      return Number.isFinite(recentCompaction) && recentCompaction >= meaningful;
    })()
  ) {
    return { kind: "skip", reason: "no-new-activity" };
  }

  const trigger = triggerAgeMs(rule, ttlMinutes);
  const cooldownMs = rule.cooldownMinutes * 60_000;

  if (facts.recentCompactionAt) {
    const compacted = Date.parse(facts.recentCompactionAt);
    if (Number.isFinite(compacted) && facts.now >= compacted && facts.now - compacted < cooldownMs) {
      const fireAtMs = compacted + cooldownMs;
      return {
        kind: "wait",
        fireAtMs,
        delayMs: fireAtMs - facts.now,
        triggerAgeMs: trigger,
        reason: "recent-compaction",
      };
    }
  }

  if (facts.lastRequestedAt !== null && facts.now - facts.lastRequestedAt < cooldownMs) {
    const fireAtMs = facts.lastRequestedAt + cooldownMs;
    return {
      kind: "wait",
      fireAtMs,
      delayMs: fireAtMs - facts.now,
      triggerAgeMs: trigger,
      reason: "cooldown",
    };
  }

  const age = facts.now - lastActivity;
  if (age < trigger) {
    return {
      kind: "wait",
      fireAtMs: lastActivity + trigger,
      delayMs: trigger - age,
      triggerAgeMs: trigger,
      reason: "ttl",
    };
  }
  return { kind: "compact", triggerAgeMs: trigger, contextUsed: facts.contextUsed };
}

/**
 * Managed Paseo subagents only. Roots are never archived; provider-native subagents are not
 * agents in Paseo's directory and never reach this decision.
 */
export function evaluateArchive(facts: CompactFacts, rule: CompactRule): ArchiveDecision {
  if (!rule.archiveSubagents) return { kind: "skip", reason: "archive-disabled" };
  if (facts.optOut) return { kind: "skip", reason: "opt-out" };
  const parentAgentId = parentAgentIdFromLabels(facts.labels);
  if (!parentAgentId) return { kind: "skip", reason: "not-subagent" };
  if (hasOpenAgentTab(facts.labels)) return { kind: "skip", reason: "open-tab" };
  if (facts.background) return { kind: "skip", reason: "background-agent" };
  if (!["idle", "error", "closed"].includes(facts.status)) {
    return { kind: "skip", reason: `status:${facts.status}` };
  }
  if (facts.pendingPermissions > 0) return { kind: "skip", reason: "pending-permission" };
  if (facts.backgroundWork > 0) return { kind: "skip", reason: "background-work" };
  if (facts.waitingOn > 0) return { kind: "skip", reason: "waiting-on" };
  if (facts.nextTurnPending) return { kind: "skip", reason: "next-turn-pending" };
  const archiveHold = blockingHold(facts.holds, "archive");
  if (archiveHold) return { kind: "skip", reason: archiveHold.reason };
  if (facts.scheduled) return { kind: "skip", reason: "scheduled" };
  if (!facts.parentPresent) return { kind: "skip", reason: "parent-missing" };
  if (facts.parentStatus === "running" || facts.parentStatus === "initializing") {
    return { kind: "skip", reason: "parent-active" };
  }
  if (facts.parentBusy) return { kind: "skip", reason: "parent-busy" };
  const anchor = facts.lastMeaningfulActivityAt ?? facts.lastActivityAt;
  if (!anchor) return { kind: "skip", reason: "no-activity" };
  const lastActivity = Date.parse(anchor);
  if (!Number.isFinite(lastActivity)) return { kind: "skip", reason: "bad-activity" };
  if (lastActivity > facts.now) return { kind: "skip", reason: "future-activity" };

  const threshold = rule.archiveAfterMinutes * 60_000;
  const age = facts.now - lastActivity;
  if (age >= threshold) {
    return { kind: "archive", archiveAtMs: lastActivity + threshold };
  }
  return {
    kind: "wait",
    archiveAtMs: lastActivity + threshold,
    delayMs: threshold - age,
  };
}
