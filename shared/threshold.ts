import type { AutoCompactSettings } from "./settings";
import {
  AUTO_COMPACT_DISABLED_METADATA_KEY,
  AUTO_COMPACT_THRESHOLD_METADATA_KEY,
  getThreadThresholdOverride,
  isAutoCompactDisabledByThread,
  type AgentMetadata,
} from "./thread-toggle";

export type ThresholdSource = "off" | "thread" | "label" | "model" | "provider" | "window" | "default";

export interface ResolvedThreshold {
  threshold: number | null;
  source: ThresholdSource;
  matchedRule?: string;
}

/**
 * Parse human-friendly token quantities like "250k", "1.5m", or "150000".
 * Returns null for invalid or non-positive inputs.
 */
export function parseTokenInput(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  }
  if (typeof raw !== "string") return null;
  const match = /^\s*(\d+(?:\.\d+)?)\s*([km]?)\s*$/i.exec(raw);
  if (!match) return null;
  const unit = match[2].toLowerCase();
  const multiplier = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1;
  const value = Math.round(Number(match[1]) * multiplier);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function formatTokensShort(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return String(tokens);
}

/**
 * Lossless serialization for editable settings inputs so exact values
 * round-trip through parseTokenInput without rounding drift.
 */
export function formatTokensExact(tokens: number): string {
  if (tokens % 1_000_000 === 0) return `${tokens / 1_000_000}M`;
  if (tokens % 100_000 === 0 && tokens >= 1_000_000) return `${tokens / 1_000_000}M`;
  if (tokens % 1_000 === 0) return `${tokens / 1_000}k`;
  return String(tokens);
}

export function formatLimitMap(map: Readonly<Record<string, number>>): string {
  const entries = Object.entries(map);
  if (entries.length === 0) return "";
  return entries.map(([k, v]) => `${k}=${formatTokensExact(v)}`).join(", ");
}

export function parseLimitMap(
  text: string,
): { ok: true; value: Record<string, number> } | { ok: false; error: string } {
  const result = Object.create(null) as Record<string, number>;
  const seenLower = new Set<string>();
  const parts = text
    .split(/[,\n]/)
    .map((p) => p.trim())
    .filter(Boolean);
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) {
      return { ok: false, error: `Invalid entry "${part}". Use key=tokens (e.g. opus=250k).` };
    }
    const key = part.slice(0, eq).trim();
    const keyLower = key.toLowerCase();
    if (!key || keyLower === "__proto__" || keyLower === "constructor" || keyLower === "prototype") {
      return { ok: false, error: `Invalid rule key "${key}".` };
    }
    if (seenLower.has(keyLower)) {
      return { ok: false, error: `Duplicate rule for "${key}". Keep one entry per key.` };
    }
    const rawVal = part.slice(eq + 1).trim();
    const parsed = parseTokenInput(rawVal);
    if (!parsed || parsed < 10_000 || parsed > 10_000_000) {
      return { ok: false, error: `Invalid token count for "${key}": "${rawVal}" (10k–10M).` };
    }
    seenLower.add(keyLower);
    result[key] = parsed;
  }
  return { ok: true, value: { ...result } };
}

/**
 * Resolve the effective compaction threshold for an agent:
 *   1. excluded provider -> disabled (`null`)
 *   2. composer toggle metadata (`paseo-auto-compact.disabled`) -> disabled (`null`)
 *   3. `autocompact=off` label -> disabled (`null`)
 *   4. per-chat metadata threshold (`paseo-auto-compact.threshold`) -> explicit agent override
 *   5. `autocompact.threshold` label -> explicit agent override
 *   6. `modelLimits` (longest case-insensitive substring match on model id)
 *   7. `providerLimits` (exact match on provider id)
 *   8. `contextWindowMaxTokens` -> `min(round(max * windowPercent / 100), maxThresholdCap)`
 *   9. `defaultThreshold`
 */
export function resolveThreshold(
  cfg: AutoCompactSettings,
  input: {
    provider: string;
    model?: string | null;
    contextWindowMaxTokens?: number | null;
    labels?: Readonly<Record<string, string>>;
    metadata?: AgentMetadata;
  },
): ResolvedThreshold {
  if (cfg.excludedProviders.includes(input.provider)) {
    return { threshold: null, source: "off", matchedRule: `excluded:${input.provider}` };
  }
  if (isAutoCompactDisabledByThread(input.metadata)) {
    return {
      threshold: null,
      source: "off",
      matchedRule: `metadata:${AUTO_COMPACT_DISABLED_METADATA_KEY}`,
    };
  }
  if (input.labels?.["autocompact"] === "off" || input.labels?.["idle-compact"] === "off") {
    return { threshold: null, source: "off", matchedRule: "label:autocompact|idle-compact=off" };
  }

  const threadThreshold = getThreadThresholdOverride(input.metadata);
  if (threadThreshold !== null) {
    return {
      threshold: threadThreshold,
      source: "thread",
      matchedRule: `metadata:${AUTO_COMPACT_THRESHOLD_METADATA_KEY}`,
    };
  }

  const labelThreshold = parseTokenInput(input.labels?.["autocompact.threshold"]);
  if (labelThreshold && labelThreshold >= 10_000) {
    return { threshold: labelThreshold, source: "label", matchedRule: "autocompact.threshold" };
  }

  const modelLower = (input.model ?? "").toLowerCase();
  if (modelLower) {
    const matchedKey = Object.keys(cfg.modelLimits)
      .filter((key) => key.trim().length > 0 && modelLower.includes(key.trim().toLowerCase()))
      .sort((a, b) => b.trim().length - a.trim().length)[0];
    if (matchedKey) {
      return {
        threshold: cfg.modelLimits[matchedKey],
        source: "model",
        matchedRule: matchedKey,
      };
    }
  }

  if (Object.prototype.hasOwnProperty.call(cfg.providerLimits, input.provider)) {
    return {
      threshold: cfg.providerLimits[input.provider],
      source: "provider",
      matchedRule: input.provider,
    };
  }

  const maxTokens = input.contextWindowMaxTokens ?? 0;
  if (Number.isFinite(maxTokens) && maxTokens > 0) {
    const pct = Math.round((maxTokens * cfg.windowPercent) / 100);
    return {
      threshold: Math.min(pct, cfg.maxThresholdCap),
      source: "window",
      matchedRule: `${cfg.windowPercent}% of ${formatTokensShort(maxTokens)}, cap ${formatTokensShort(cfg.maxThresholdCap)}`,
    };
  }

  return {
    threshold: cfg.defaultThreshold,
    source: "default",
    matchedRule: "defaultThreshold",
  };
}
