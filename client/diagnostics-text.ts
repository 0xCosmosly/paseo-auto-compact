import type { IdleSummary } from "../shared/idle-contracts";
import type { CompactionMarkerData } from "../shared/compaction-marker";
import type { LastCompactionData, QuotaSnapshotData } from "../shared/rpc";
import type { HoldLike } from "../shared/diagnostics";
import type { DraftError } from "../shared/settings-draft";
import type { CompactMode } from "../shared/thread-status";
import type { ThresholdSource } from "../shared/threshold";
import { formatTokensShort } from "../shared/threshold";
import type { UiMessageKey, UiTranslate } from "./i18n";

type LooseKeyT = (key: UiMessageKey, options?: Record<string, unknown>) => string;

function pick(t: UiTranslate, key: UiMessageKey, options?: Record<string, unknown>): string {
  return (t as unknown as LooseKeyT)(key, options);
}

const REASON_KEYS: Record<string, UiMessageKey> = {
  "quota-hold": "reasonQuotaHold",
  "quota-over-pace": "reasonQuotaOverPace",
  "quota-unavailable": "reasonQuotaUnavailable",
  "guard-bound": "reasonGuardBound",
  "no-context": "reasonNoContext",
  "no-cache-hit": "reasonNoCacheHit",
  stale: "reasonStale",
  "no-new-activity": "reasonNoNewActivity",
  "low-context": "reasonLowContext",
  "background-agent": "reasonBackgroundAgent",
  "background-work": "reasonBackgroundWork",
  "pending-permission": "reasonPendingPermission",
  "waiting-on": "reasonWaitingOn",
  "next-turn-pending": "reasonNextTurnPending",
  scheduled: "reasonScheduled",
  "no-ttl-rule": "reasonNoTtlRule",
  "no-activity": "reasonNoActivity",
  "recent-compaction": "reasonRecentCompaction",
  cooldown: "reasonCooldown",
  "parent-missing": "reasonParentMissing",
  "parent-active": "reasonParentActive",
  "parent-busy": "reasonParentBusy",
  "open-tab": "reasonOpenTab",
  "archive-disabled": "reasonArchiveDisabled",
  "not-subagent": "reasonNotSubagent",
  "window-already-open": "reasonWindowAlreadyOpen",
  "compact-unavailable": "reasonCompactUnavailable",
  "send-error": "reasonSendError",
  "snapshot-changed": "reasonSnapshotChanged",
  "snapshot-unavailable": "reasonSnapshotUnavailable",
  disabled: "reasonDisabled",
  "opt-out": "reasonOptOut",
};

export const REASON_TRANSLATION_KEYS = Object.values(REASON_KEYS);

export function reasonText(t: UiTranslate, reason: string | null | undefined): string {
  if (!reason) return "—";
  if (reason.startsWith("archive:")) return reasonText(t, reason.slice(8));
  if (reason.startsWith("status:")) {
    return pick(t, "diagStatusLabel", { status: agentStatusText(t, reason.slice(7)) });
  }
  const key = REASON_KEYS[reason];
  return key ? pick(t, key) : reason;
}

export function thresholdSourceText(
  t: UiTranslate,
  source: "off" | "thread" | "label" | "model" | "provider" | "window" | "default",
): string {
  switch (source) {
    case "off":
      return pick(t, "noticeSourceOff");
    case "thread":
      return pick(t, "noticeSourceThread");
    case "label":
      return pick(t, "noticeSourceLabel");
    case "model":
      return pick(t, "noticeSourceModel");
    case "provider":
      return pick(t, "noticeSourceProvider");
    case "window":
      return pick(t, "noticeSourceWindow");
    default:
      return pick(t, "noticeSourceDefault");
  }
}

export function compactionMarkerText(t: UiTranslate, data: CompactionMarkerData): string {
  if (data.status === "loading") return pick(t, "compactLoadingLabel");
  if (data.trigger === "auto") return pick(t, "compactAutoLabel");
  if (data.trigger === "manual") return pick(t, "compactManualContextLabel");
  if (data.preTokens !== null && data.preTokens > 0) {
    return pick(t, "compactWithTokensLabel", {
      tokens: `${Math.round(data.preTokens / 1000)}K`,
    });
  }
  return pick(t, "compactContextLabel");
}

export function holdsText(t: UiTranslate, holds: readonly HoldLike[]): string {
  if (!holds.length) return pick(t, "diagHoldsNone");
  return holds
    .map((hold) =>
      pick(t, "diagHoldsSummary", { owner: hold.owner, reason: reasonText(t, hold.reason) }),
    )
    .join(" · ");
}

export function durationText(t: UiTranslate, ms: number): string {
  if (ms < 60_000) return pick(t, "durationUnderMinute");
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

export function idleText(
  t: UiTranslate,
  idle: IdleSummary | null,
  now: number,
): { label: string; detail: string | null; tone: "neutral" | "accent" | "warning" | "danger" } {
  if (!idle) return { label: pick(t, "diagNoIdleState"), detail: null, tone: "neutral" };
  const decision = idle.decision;
  const fireAtMs = decision.fireAt ? Date.parse(decision.fireAt) : NaN;

  if (decision.kind === "compact") {
    return { label: pick(t, "diagIdleCompactDue"), detail: null, tone: "accent" };
  }
  if (decision.kind === "archive") {
    return { label: pick(t, "diagArchiveDue"), detail: null, tone: "accent" };
  }
  if (decision.kind === "wait") {
    const remaining = Number.isFinite(fireAtMs)
      ? durationText(t, Math.max(0, fireAtMs - now))
      : null;
    if (decision.reason === "ttl") {
      const detail =
        idle.ttlMinutes !== null
          ? idle.triggerAgeMinutes !== null
            ? pick(t, "diagIdleTtlDetail", {
                ttl: idle.ttlMinutes,
                trigger: idle.triggerAgeMinutes,
              })
            : pick(t, "diagIdleTtlNoTrigger", { ttl: idle.ttlMinutes })
          : null;
      return {
        label: remaining
          ? pick(t, "diagIdleCompactIn", { duration: remaining })
          : pick(t, "diagIdleWaitingTtl"),
        detail,
        tone: "neutral",
      };
    }
    return {
      label: remaining
        ? pick(t, "diagIdleWaiting", { duration: remaining })
        : pick(t, "diagIdleWaitingNoDuration"),
      detail: reasonText(t, decision.reason),
      tone: "neutral",
    };
  }
  const blockers = idle.blockers.length
    ? idle.blockers
        .filter((reason) => reason !== decision.reason)
        .map((reason) => reasonText(t, reason))
        .join(" · ") || null
    : null;
  return {
    label: pick(t, "diagIdleSkipped", { reason: reasonText(t, decision.reason) }),
    detail: blockers,
    tone: "warning",
  };
}

export function quotaStateText(t: UiTranslate, status: string): string {
  switch (status) {
    case "ok":
      return pick(t, "quotaStateOk");
    case "over_pace":
      return pick(t, "quotaStateOverPace");
    case "exhausted":
      return pick(t, "quotaStateExhausted");
    case "unavailable":
      return pick(t, "quotaStateUnavailable");
    case "held":
      return pick(t, "quotaStateHeld");
    default:
      return status;
  }
}

export function quotaText(
  t: UiTranslate,
  quota: QuotaSnapshotData | null,
  commandConfigured = true,
): { label: string; detail: string | null; tone: "neutral" | "success" | "warning" | "danger" } {
  if (!commandConfigured) return { label: pick(t, "diagQuotaDisabled"), detail: null, tone: "neutral" };
  if (!quota) return { label: pick(t, "diagQuotaNotChecked"), detail: null, tone: "neutral" };
  if (!quota.ok) {
    return {
      label: pick(t, "diagQuotaUnavailable"),
      detail: quota.error ?? pick(t, "diagQuotaUnavailableDetail"),
      tone: "warning",
    };
  }
  if (quota.exhausted.length > 0) {
    return {
      label: pick(t, "diagQuotaExhausted", { providers: quota.exhausted.join(", ") }),
      detail: quota.overPace.length
        ? pick(t, "diagQuotaOverPace", { providers: quota.overPace.join(", ") })
        : null,
      tone: "danger",
    };
  }
  if (quota.overPace.length > 0) {
    return {
      label: pick(t, "diagQuotaOverPace", { providers: quota.overPace.join(", ") }),
      detail: pick(t, "diagQuotaOverPaceDetail"),
      tone: "warning",
    };
  }
  return { label: pick(t, "diagQuotaOk"), detail: null, tone: "success" };
}

function relativeTime(t: UiTranslate, at: number | null, now: number): string {
  if (at === null) return pick(t, "diagLastNone");
  const diff = Math.max(0, now - at);
  if (diff < 60_000) return pick(t, "diagRelJustNow");
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return pick(t, "diagRelMinutes", { minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return pick(t, "diagRelHours", { hours });
  return pick(t, "diagRelDays", { days: Math.floor(hours / 24) });
}

export function lastCompactionText(
  t: UiTranslate,
  last: LastCompactionData | null,
  now: number,
): { label: string; detail: string | null } {
  if (!last || last.at === null) {
    return { label: pick(t, "diagLastNone"), detail: null };
  }
  const source =
    last.source === "idle" ? pick(t, "diagSourceIdle") : pick(t, "diagSourceThreshold");
  const label = pick(t, "diagLastAgo", { ago: relativeTime(t, last.at, now), source });
  if (last.before !== null && last.after !== null) {
    if (last.after < last.before) {
      return {
        label,
        detail: pick(t, "diagLastTransition", {
          before: formatTokensShort(last.before),
          after: formatTokensShort(last.after),
        }),
      };
    }
    return {
      label,
      detail: pick(t, "diagLastNextTurn", { tokens: formatTokensShort(last.before) }),
    };
  }
  if (last.before !== null) {
    return {
      label,
      detail: last.appliesOnNextTurn
        ? pick(t, "diagLastNextTurn", { tokens: formatTokensShort(last.before) })
        : formatTokensShort(last.before),
    };
  }
  return { label, detail: null };
}

export function nextCompactionText(
  t: UiTranslate,
  input: {
    threshold: number | null;
    usedTokens: number | null;
    compactMode: CompactMode;
    awaitingShrinkFrom: number | null;
    cooldownUntil: number | null;
    retryDeltaTokens: number;
    now: number;
  },
): string {
  if (input.threshold === null) return pick(t, "nextOff");
  const used = input.usedTokens;
  if (used === null || !Number.isFinite(used) || used <= 0) return pick(t, "nextNoUsage");
  const cooling =
    input.cooldownUntil !== null && input.cooldownUntil > input.now
      ? input.cooldownUntil - input.now
      : null;
  if (used < input.threshold) {
    const tokens = formatTokensShort(input.threshold - used);
    return cooling !== null
      ? pick(t, "nextBelowCooldown", { tokens, duration: durationText(t, cooling) })
      : pick(t, "nextBelow", { tokens });
  }
  if (cooling !== null) {
    return pick(t, "nextCooling", { duration: durationText(t, cooling) });
  }
  if (input.awaitingShrinkFrom !== null) {
    const retryMin = input.awaitingShrinkFrom + Math.max(0, input.retryDeltaTokens);
    if (used < retryMin) {
      return pick(t, "nextWaitingGrowth", { tokens: formatTokensShort(retryMin - used) });
    }
  }
  if (input.compactMode === "unsupported") return pick(t, "nextUnsupported");
  if (input.compactMode === "unknown") return pick(t, "nextUnknown");
  return pick(t, "nextAtTrigger");
}

export function thresholdLabelText(
  t: UiTranslate,
  threshold: number | null,
  source: ThresholdSource,
  matchedRule?: string | null,
): string {
  if (threshold === null) return pick(t, "sourceOff");
  let sourceText: string = pick(t, "sourceOff");
  switch (source) {
    case "thread":
      sourceText = pick(t, "sourceThread");
      break;
    case "label":
      sourceText = pick(t, "sourceLabel");
      break;
    case "model":
      sourceText = matchedRule
        ? pick(t, "sourceModel", { rule: matchedRule })
        : pick(t, "sourceModel", { rule: "?" });
      break;
    case "provider":
      sourceText = matchedRule
        ? pick(t, "sourceProvider", { rule: matchedRule })
        : pick(t, "sourceProvider", { rule: "?" });
      break;
    case "window":
      sourceText = pick(t, "sourceWindow");
      break;
    case "default":
      sourceText = pick(t, "sourceDefault");
      break;
    case "off":
      sourceText = pick(t, "sourceOff");
      break;
  }
  return `${formatTokensShort(threshold)} · ${sourceText}`;
}

export function capabilityText(
  t: UiTranslate,
  mode: CompactMode,
  commandError: string | null | undefined,
): { label: string; detail: string | null } {
  if (mode === "command") return { label: pick(t, "capReady"), detail: null };
  if (mode === "forced") {
    return { label: pick(t, "capForced"), detail: pick(t, "capForcedDetail") };
  }
  if (mode === "unsupported") {
    if (commandError) {
      return { label: pick(t, "capUnsupportedCheckError"), detail: commandError };
    }
    return { label: pick(t, "capNoAdvertised"), detail: pick(t, "capUnsupportedDetail") };
  }
  return { label: pick(t, "capNotChecked"), detail: null };
}

export function lockedReasonText(t: UiTranslate, reason: string | null): string | null {
  if (!reason) return null;
  if (reason === "Auto-compact is off in Auto Compact settings.") {
    return pick(t, "lockGlobalOff");
  }
  const providerMatch = /provider "([^"]+)" is excluded/.exec(reason);
  if (providerMatch) {
    return pick(t, "lockProviderExcluded", { provider: providerMatch[1] });
  }
  if (reason.includes("autocompact=off")) return pick(t, "lockLabelOff");
  return reason;
}

export function draftErrorText(t: UiTranslate, error: DraftError): string {
  return pick(t, error.key as UiMessageKey, error.params);
}

export function eventSourceText(
  t: UiTranslate,
  source: "threshold" | "idle" | "archive" | undefined,
): string | null {
  if (!source) return null;
  if (source === "idle") return pick(t, "diagSourceIdle");
  if (source === "archive") return pick(t, "diagSourceArchive");
  return pick(t, "diagSourceThreshold");
}

export function agentStatusText(t: UiTranslate, status: string): string {
  switch (status) {
    case "idle":
      return pick(t, "agentStatusIdle");
    case "running":
      return pick(t, "agentStatusRunning");
    case "error":
      return pick(t, "agentStatusError");
    case "closed":
      return pick(t, "agentStatusClosed");
    case "initializing":
      return pick(t, "agentStatusInitializing");
    default:
      return status;
  }
}

export function eventActionText(
  t: UiTranslate,
  action: "compacted" | "idle-compacted" | "archived" | "skipped" | "error",
): string {
  switch (action) {
    case "compacted":
      return pick(t, "actionCompacted");
    case "idle-compacted":
      return pick(t, "actionIdleCompacted");
    case "archived":
      return pick(t, "actionArchived");
    case "skipped":
      return pick(t, "actionSkipped");
    case "error":
      return pick(t, "actionError");
  }
}

export function actionableText(
  t: UiTranslate,
  agent: { holds: readonly HoldLike[]; idle: IdleSummary | null },
): { badge: string; tone: "danger" | "warning" | "info" } | null {
  const hold = agent.holds.find((item) => item.scope === "all" || item.scope === "compact");
  if (hold) {
    const danger = hold.reason === "quota-hold" || hold.reason === "quota-unavailable";
    return { badge: reasonText(t, hold.reason), tone: danger ? "danger" : "warning" };
  }
  if (agent.idle?.decision.kind === "skip" && agent.idle.decision.reason) {
    const reason = agent.idle.decision.reason;
    if (reason === "compact-unavailable" || reason === "send-error") {
      return { badge: reasonText(t, reason), tone: "warning" };
    }
  }
  return null;
}
