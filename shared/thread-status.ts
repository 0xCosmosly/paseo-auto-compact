import { formatTokensShort, type ThresholdSource } from "./threshold";

export type CompactMode = "command" | "forced" | "unsupported" | "unknown";

export function describeThresholdSource(
  source: ThresholdSource,
  matchedRule: string | null | undefined,
): string {
  switch (source) {
    case "thread":
      return "per-chat override";
    case "label":
      return "thread label";
    case "model":
      return matchedRule ? `model rule “${matchedRule}”` : "model rule";
    case "provider":
      return matchedRule ? `provider rule “${matchedRule}”` : "provider rule";
    case "window":
      return "window rule";
    case "default":
      return "fallback rule";
    case "off":
      return "off";
  }
}

export function formatThreadThresholdLabel(
  threshold: number | null,
  source: ThresholdSource,
  matchedRule?: string | null,
): string {
  if (threshold === null) return "Off";
  return `${formatTokensShort(threshold)} · ${describeThresholdSource(source, matchedRule)}`;
}

export function formatCompactCapability(
  compactMode: CompactMode,
  commandError: string | null | undefined,
): { label: string; detail: string | null } {
  if (compactMode === "command") {
    return { label: "/compact ready", detail: null };
  }
  if (compactMode === "forced") {
    return { label: "/compact forced", detail: "Tries /compact even if the provider does not advertise it." };
  }
  if (compactMode === "unsupported") {
    if (commandError) {
      return { label: "Couldn't check /compact", detail: commandError };
    }
    return { label: "No /compact advertised", detail: "Auto-compact will skip this chat." };
  }
  return { label: "/compact not checked yet", detail: null };
}

export function formatDuration(ms: number): string {
  if (ms < 60_000) return "under 1m";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

export interface NextCompactionInput {
  threshold: number | null;
  usedTokens: number | null;
  compactMode: CompactMode;
  awaitingShrinkFrom: number | null;
  cooldownUntil: number | null;
  retryDeltaTokens: number;
  now: number;
}

/**
 * Plugin-specific compaction state. Deliberately avoids repeating Paseo's native context meter
 * (used / max); it only reports distance to the plugin's trigger and any loop guard.
 */
export function describeNextCompaction(input: NextCompactionInput): string {
  if (input.threshold === null) return "Auto-compact is off for this chat.";

  const used = input.usedTokens;
  if (used === null || !Number.isFinite(used) || used <= 0) {
    return "No token usage reported yet.";
  }

  const cooling =
    input.cooldownUntil !== null && input.cooldownUntil > input.now
      ? input.cooldownUntil - input.now
      : null;

  if (used < input.threshold) {
    const below = `${formatTokensShort(input.threshold - used)} below trigger`;
    return cooling !== null ? `${below} · cooldown ${formatDuration(cooling)} left` : below;
  }

  if (cooling !== null) return `Cooling down · ${formatDuration(cooling)} left`;

  if (input.awaitingShrinkFrom !== null) {
    const retryMin = input.awaitingShrinkFrom + Math.max(0, input.retryDeltaTokens);
    if (used < retryMin) {
      return `Waiting for growth before retrying · ${formatTokensShort(retryMin - used)} to go`;
    }
  }

  if (input.compactMode === "unsupported") {
    return "At trigger — provider does not advertise /compact.";
  }
  if (input.compactMode === "unknown") {
    return "At trigger — /compact support not checked yet.";
  }
  return "At trigger — compacts after the next idle turn.";
}

export function formatRelativeCompactTime(lastCompactedAt: number | null, now: number): string {
  if (lastCompactedAt === null) return "No auto-compactions recorded.";
  const diff = Math.max(0, now - lastCompactedAt);
  if (diff < 60_000) return "Just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}
