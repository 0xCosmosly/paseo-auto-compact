import type { IdleSummary } from "./idle-contracts";
import type { LastCompactionData, QuotaSnapshotData } from "./rpc";
import { formatRelativeCompactTime, formatDuration } from "./thread-status";
import { formatTokensShort } from "./threshold";

export type HoldLike = { owner: string; reason: string; scope: string };

const REASON_LABELS: Record<string, string> = {
  "quota-hold": "Provider quota exhausted",
  "quota-over-pace": "Provider over pace (blocking policy)",
  "quota-unavailable": "Quota check unavailable (fail-closed)",
  "guard-bound": "Owned by another plugin",
  "no-context": "Provider reports no context usage",
  "no-cache-hit": "No warm prompt cache",
  stale: "Idle past the stale window",
  "no-new-activity": "No new activity since last compaction",
  "low-context": "Context below the idle minimum",
  "background-agent": "Background agent",
  "background-work": "Background work running",
  "pending-permission": "Waiting for permission",
  "waiting-on": "Waiting on another agent",
  "next-turn-pending": "Next turn is queued",
  scheduled: "Scheduled/heartbeat agent",
  "no-ttl-rule": "No TTL rule for this provider/model",
  "no-activity": "No activity timestamp",
  "recent-compaction": "Waiting after a recent compaction",
  cooldown: "Idle cooldown",
  "low-context-archive": "Archive skipped: low context",
  "parent-missing": "Parent agent missing",
  "parent-active": "Parent agent active",
  "parent-busy": "Parent agent busy",
  "open-tab": "Subagent tab is open",
  "archive-disabled": "Archive disabled",
  "not-subagent": "Not a managed subagent",
  "window-already-open": "Idle window was already open",
  "compact-unavailable": "Provider does not advertise /compact",
  "send-error": "Failed to send /compact",
  "snapshot-changed": "Moved while evaluating",
  "snapshot-unavailable": "Agent snapshot unavailable",
  disabled: "Auto-compact disabled",
  "opt-out": "Chat opted out",
};

export function humanizeReason(reason: string | null | undefined): string {
  if (!reason) return "—";
  const mapped = REASON_LABELS[reason];
  if (mapped) return mapped;
  if (reason.startsWith("status:")) return `Chat status: ${reason.slice(7)}`;
  if (reason.startsWith("archive:")) return humanizeReason(reason.slice(8));
  return reason;
}

export function holdLabel(hold: HoldLike): string {
  return `${humanizeReason(hold.reason)} · ${hold.owner} (${hold.scope})`;
}

export function summarizeHolds(holds: readonly HoldLike[]): string {
  if (!holds.length) return "None";
  return holds.map((hold) => `${hold.owner}: ${humanizeReason(hold.reason)}`).join(" · ");
}

export function describeIdleState(
  idle: IdleSummary | null,
  now: number,
): { label: string; detail: string | null; tone: "neutral" | "accent" | "warning" | "danger" } {
  if (!idle) return { label: "No idle state yet", detail: null, tone: "neutral" };
  const decision = idle.decision;
  const fireAtMs = decision.fireAt ? Date.parse(decision.fireAt) : NaN;

  if (decision.kind === "compact") {
    return { label: "Idle compact due", detail: null, tone: "accent" };
  }
  if (decision.kind === "archive") {
    return { label: "Subagent archive due", detail: null, tone: "accent" };
  }
  if (decision.kind === "wait") {
    const remaining = Number.isFinite(fireAtMs) ? formatDuration(Math.max(0, fireAtMs - now)) : null;
    if (decision.reason === "ttl") {
      const ttl = idle.ttlMinutes !== null ? `TTL ${idle.ttlMinutes}m` : "TTL";
      const trigger =
        idle.triggerAgeMinutes !== null ? `fires at ${idle.triggerAgeMinutes}m idle` : "idle TTL";
      return {
        label: remaining ? `Idle compact in ${remaining}` : "Waiting for idle TTL",
        detail: `${ttl} · ${trigger}`,
        tone: "neutral",
      };
    }
    return {
      label: `Idle waiting${remaining ? ` · ${remaining}` : ""}`,
      detail: humanizeReason(decision.reason),
      tone: "neutral",
    };
  }
  const blockers = idle.blockers.length
    ? idle.blockers.map((reason) => humanizeReason(reason)).join(" · ")
    : null;
  return {
    label: `Idle skipped: ${humanizeReason(decision.reason)}`,
    detail: blockers,
    tone: "warning",
  };
}

export function describeQuota(
  quota: QuotaSnapshotData | null,
  commandConfigured = true,
): { label: string; detail: string | null; tone: "neutral" | "success" | "warning" | "danger" } {
  if (!commandConfigured) return { label: "Quota check disabled", detail: null, tone: "neutral" };
  if (!quota) return { label: "Quota not checked yet", detail: null, tone: "neutral" };
  if (!quota.ok) {
    return {
      label: "Quota unavailable",
      detail: quota.error ?? "quota check failed",
      tone: "warning",
    };
  }
  if (quota.exhausted.length > 0) {
    return {
      label: `Quota exhausted: ${quota.exhausted.join(", ")}`,
      detail: quota.overPace.length ? `Over pace: ${quota.overPace.join(", ")}` : null,
      tone: "danger",
    };
  }
  if (quota.overPace.length > 0) {
    return {
      label: `Over pace (advisory): ${quota.overPace.join(", ")}`,
      detail: "Existing sessions still compact while quota remains.",
      tone: "warning",
    };
  }
  return { label: "Quota ok", detail: null, tone: "success" };
}

export function describeLastCompaction(
  last: LastCompactionData | null,
  now: number,
): { label: string; detail: string | null } {
  if (!last || last.at === null) {
    return { label: formatRelativeCompactTime(null, now), detail: null };
  }
  const source = last.source === "idle" ? "idle TTL" : "threshold";
  const label = `${formatRelativeCompactTime(last.at, now)} · ${source}`;
  if (last.before !== null && last.after !== null) {
    if (last.after < last.before) {
      return {
        label,
        detail: `${formatTokensShort(last.before)} → ${formatTokensShort(last.after)}`,
      };
    }
    return {
      label,
      detail: `${formatTokensShort(last.before)} · applies on next turn`,
    };
  }
  if (last.before !== null) {
    return {
      label,
      detail: `${formatTokensShort(last.before)}${last.appliesOnNextTurn ? " · applies on next turn" : ""}`,
    };
  }
  return { label, detail: null };
}

function dangerTone(reason: string): "danger" | "warning" | "info" {
  return reason === "quota-hold" || reason === "quota-unavailable" ? "danger" : "warning";
}

/** True when a workspace badge should call attention to this agent. */
export function hasActionableState(agent: {
  holds: readonly HoldLike[];
  idle: IdleSummary | null;
}): { badge: string; tone: "danger" | "warning" | "info" } | null {
  const hold = agent.holds.find((item) => item.scope === "all" || item.scope === "compact");
  if (hold) {
    return { badge: humanizeReason(hold.reason), tone: dangerTone(hold.reason) };
  }
  if (agent.idle?.decision.kind === "skip" && agent.idle.decision.reason) {
    const reason = agent.idle.decision.reason;
    if (reason === "compact-unavailable" || reason === "send-error") {
      return { badge: humanizeReason(reason), tone: "warning" };
    }
  }
  return null;
}
