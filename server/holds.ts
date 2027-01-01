/**
 * Generic compaction-hold contract.
 *
 * A hold is a reason for this plugin to yield a session. Providers can be built in (agent
 * metadata) or registered adapters (quota, another plugin's ownership). No provider knows about
 * another; any hold with a matching scope blocks the action.
 */

export const AUTO_COMPACT_HOLD_METADATA_KEY = "paseo-auto-compact.hold";
/** Forward-compatible name for a native Paseo contract; metadata from both keys is honored. */
export const NATIVE_COMPACTION_HOLD_METADATA_KEY = "paseo.compaction.hold";

export type HoldScope = "all" | "compact" | "archive";

export type CompactionHold = {
  owner: string;
  reason: string;
  scope: HoldScope;
};

export type HoldFacts = {
  agentId: string;
  provider: string;
  model: string | null;
  metadata?: Record<string, unknown> | null;
  labels?: Record<string, unknown> | null;
};

export type HoldProviderResult =
  | readonly CompactionHold[]
  | CompactionHold
  | null
  | undefined
  | void;

export type CompactionHoldProvider = {
  id: string;
  /** Higher runs first; only used to make the reported reason deterministic. */
  priority?: number;
  evaluate(facts: HoldFacts): Promise<HoldProviderResult> | HoldProviderResult;
};

export type HoldRegistryOptions = {
  timeoutMs?: number;
  onError?: (providerId: string, error: unknown) => void;
};

function normalizeScope(value: unknown): HoldScope {
  return value === "compact" || value === "archive" ? value : "all";
}

function parseOneHold(owner: string, raw: unknown): CompactionHold | null {
  if (raw === null || raw === undefined || raw === false) return null;
  if (raw === true) {
    return { owner, reason: `held:${owner}`, scope: "all" };
  }
  if (typeof raw === "string") {
    const reason = raw.trim();
    return { owner, reason: reason || `held:${owner}`, scope: "all" };
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const reason =
    typeof record.reason === "string" && record.reason.trim()
      ? record.reason.trim()
      : `held:${owner}`;
  return { owner, reason, scope: normalizeScope(record.scope) };
}

function parseHoldMetadataValue(key: string, raw: unknown): CompactionHold[] {
  if (raw === null || raw === undefined || raw === false) return [];
  if (raw === true) return [{ owner: "metadata", reason: `held:${key}`, scope: "all" }];
  if (typeof raw === "string") {
    const reason = raw.trim();
    return [{ owner: "metadata", reason: reason || `held:${key}`, scope: "all" }];
  }
  if (typeof raw !== "object" || Array.isArray(raw)) return [];
  const record = raw as Record<string, unknown>;

  // A single descriptor { owner?, reason?, scope? } is accepted in addition to the owner map.
  if (
    (typeof record.owner === "string" && record.owner.trim()) ||
    typeof record.reason === "string"
  ) {
    const owner =
      typeof record.owner === "string" && record.owner.trim() ? record.owner.trim() : "metadata";
    const hold = parseOneHold(owner, record);
    return hold ? [hold] : [];
  }

  const holds: CompactionHold[] = [];
  for (const [owner, value] of Object.entries(record)) {
    const cleanOwner = owner.trim();
    if (!cleanOwner) continue;
    const hold = parseOneHold(cleanOwner, value);
    if (hold) holds.push(hold);
  }
  return holds;
}

/** Extracts holds from agent metadata without reading another plugin's private files. */
export function metadataHolds(metadata: Record<string, unknown> | null | undefined): CompactionHold[] {
  if (!metadata) return [];
  const holds: CompactionHold[] = [];
  for (const key of [AUTO_COMPACT_HOLD_METADATA_KEY, NATIVE_COMPACTION_HOLD_METADATA_KEY]) {
    if (!(key in metadata)) continue;
    holds.push(...parseHoldMetadataValue(key, metadata[key]));
  }
  return holds;
}

export const metadataHoldProvider: CompactionHoldProvider = {
  id: "metadata",
  priority: 1_000,
  evaluate: ({ metadata }) => metadataHolds(metadata),
};

function normalizeProviderResult(value: HoldProviderResult, providerId: string): CompactionHold[] {
  if (!value) return [];
  const raw = Array.isArray(value) ? value : [value];
  const holds: CompactionHold[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<CompactionHold>;
    if (typeof candidate.owner !== "string" || !candidate.owner.trim()) continue;
    holds.push({
      owner: candidate.owner.trim(),
      reason:
        typeof candidate.reason === "string" && candidate.reason.trim()
          ? candidate.reason.trim()
          : `held:${providerId}`,
      scope: normalizeScope(candidate.scope),
    });
  }
  return holds;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`hold provider timed out after ${timeoutMs}ms`)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export type HoldRegistry = {
  evaluate(facts: HoldFacts): Promise<CompactionHold[]>;
  readonly providerIds: readonly string[];
};

export function createHoldRegistry(
  providers: readonly CompactionHoldProvider[],
  options: HoldRegistryOptions = {},
): HoldRegistry {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const allProviders = [metadataHoldProvider, ...providers]
    .slice()
    .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0));

  return {
    providerIds: allProviders.map((provider) => provider.id),
    async evaluate(facts) {
      const chunks = await Promise.all(
        allProviders.map(async (provider) => {
          try {
            const result = await withTimeout(
              Promise.resolve().then(() => provider.evaluate(facts)),
              timeoutMs,
            );
            return normalizeProviderResult(result, provider.id);
          } catch (error) {
            options.onError?.(provider.id, error);
            // A broken hold source must not break the engine; fail open like the quota adapter.
            return [];
          }
        }),
      );

      const holds: CompactionHold[] = [];
      const seen = new Set<string>();
      for (const hold of chunks.flat()) {
        const key = `${hold.owner}\u0000${hold.reason}\u0000${hold.scope}`;
        if (seen.has(key)) continue;
        seen.add(key);
        holds.push(hold);
      }
      return holds;
    },
  };
}

/** First hold blocking a given scope, or null when the session is free. */
export function blockingHold(holds: readonly CompactionHold[], scope: "compact" | "archive"): CompactionHold | null {
  return (
    holds.find((hold) => hold.scope === "all" || hold.scope === scope) ?? null
  );
}
