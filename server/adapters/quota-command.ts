import { execFile } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { QuotaSnapshotData } from "../../shared/rpc";
import type { CompactionHoldProvider, CompactionHold } from "../holds";

export type QuotaSnapshot = QuotaSnapshotData;

type QuotaCache = {
  command: string;
  at: number;
  snapshot: QuotaSnapshot;
};

function resolveExecutable(command: string): string | null {
  if (!command) return null;
  if (command.includes(path.sep)) return command;
  const paths = [
    ...(process.env.PATH ?? "").split(path.delimiter),
    path.join(homedir(), ".local", "bin"),
  ].filter(Boolean);
  for (const dir of paths) {
    const candidate = path.join(dir, command);
    try {
      accessSync(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // try next PATH entry
    }
  }
  return null;
}

/** Normalize a provider id from quota JSON to match Paseo's lowercase provider ids. */
export function normalizeQuotaProvider(provider: string): string {
  return provider.trim().toLowerCase();
}

function failedSnapshot(command: string, error: string, checkedAt: number): QuotaSnapshot {
  return {
    ok: false,
    command,
    checkedAt,
    error,
    exhausted: [],
    overPace: [],
    statuses: {},
  };
}

function parseQuotaOutput(command: string, stdout: string, checkedAt: number): QuotaSnapshot {
  let parsed: {
    routing?: { hold?: unknown; statuses?: Record<string, unknown> };
  };
  try {
    parsed = JSON.parse(stdout) as typeof parsed;
  } catch {
    return failedSnapshot(command, "quota command returned invalid JSON", checkedAt);
  }
  const hold = parsed.routing?.hold;
  if (!Array.isArray(hold)) {
    return failedSnapshot(command, "quota JSON has no routing.hold array", checkedAt);
  }
  const rawStatuses =
    parsed.routing?.statuses && typeof parsed.routing.statuses === "object"
      ? parsed.routing.statuses
      : {};
  const statuses: Record<string, string> = {};
  for (const [key, value] of Object.entries(rawStatuses)) {
    const provider = normalizeQuotaProvider(key);
    if (provider && typeof value === "string") statuses[provider] = value;
  }
  const exhausted = new Set<string>();
  const overPace = new Set<string>();
  for (const item of hold) {
    if (typeof item !== "string") continue;
    const provider = normalizeQuotaProvider(item);
    if (!provider) continue;
    const rawStatus =
      typeof rawStatuses[item] === "string"
        ? (rawStatuses[item] as string)
        : statuses[provider];
    if (rawStatus === undefined) statuses[provider] = "held";
    if (!(provider in statuses)) statuses[provider] = rawStatus ?? "held";
    // routing.hold is paced routing advice: `over_pace` still has quota remaining and existing
    // sessions continue; only an `exhausted` provider pauses maintenance compaction.
    if (rawStatus === "over_pace") {
      overPace.add(provider);
      continue;
    }
    exhausted.add(provider);
  }
  return {
    ok: true,
    command,
    checkedAt,
    error: null,
    exhausted: [...exhausted].sort(),
    overPace: [...overPace].sort(),
    statuses,
  };
}

/**
 * Runs the configured quota command (argv split on whitespace, no shell) and returns a snapshot
 * of routing.hold. `ok:false` means the source was unavailable/invalid.
 */
export async function checkQuota(command: string): Promise<QuotaSnapshot> {
  const checkedAt = Date.now();
  const argv = command.trim().split(/\s+/).filter(Boolean);
  if (argv.length === 0) return failedSnapshot(command, "quota command is empty", checkedAt);
  const executable = resolveExecutable(argv[0]);
  if (!executable) {
    return failedSnapshot(command, `quota command not found: ${argv[0]}`, checkedAt);
  }
  return await new Promise((resolve) => {
    execFile(
      executable,
      argv.slice(1),
      { timeout: 15_000, maxBuffer: 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr ?? "").trim();
          resolve(
            failedSnapshot(
              command,
              detail ? `${error.message} (${detail.slice(0, 160)})` : error.message,
              checkedAt,
            ),
          );
          return;
        }
        resolve(parseQuotaOutput(command, String(stdout), checkedAt));
      },
    );
  });
}

/** Back-compat helper: exhausted providers, or null when the source is unavailable/invalid. */
export async function quotaHold(command: string): Promise<Set<string> | null> {
  const snapshot = await checkQuota(command);
  return snapshot.ok ? new Set(snapshot.exhausted) : null;
}

export type QuotaCommandPolicy = {
  failClosed?: boolean;
  blockOverPace?: boolean;
};

export type QuotaCommandProviderOptions = {
  getCommand: () => Promise<string>;
  getPolicy?: () => Promise<QuotaCommandPolicy>;
  cacheMs?: number;
  now?: () => number;
  onUnavailable?: (command: string, snapshot: QuotaSnapshot) => void;
  onStatus?: (snapshot: QuotaSnapshot) => void;
};

export type QuotaCommandHoldProvider = CompactionHoldProvider & {
  /** Last cached snapshot, when available (for diagnostics). */
  status(): QuotaSnapshot | null;
};

/**
 * Generic hold provider over a user-configured quota command. The command must print JSON with
 * `routing.hold` (provider ids to pause) and optional `routing.statuses` (`over_pace` is advisory,
 * `exhausted`/other values block compaction). Empty command disables it.
 */
export function createQuotaCommandHoldProvider(
  options: QuotaCommandProviderOptions,
): QuotaCommandHoldProvider {
  const cacheMs = options.cacheMs ?? 60_000;
  const now = options.now ?? (() => Date.now());
  let cache: QuotaCache | null = null;
  let loggedUnavailable: string | null = null;
  let lastSnapshot: QuotaSnapshot | null = null;

  const refresh = async (command: string): Promise<QuotaSnapshot> => {
    const at = now();
    if (!cache || cache.command !== command || at - cache.at >= cacheMs) {
      const snapshot = await checkQuota(command);
      cache = { command, at, snapshot };
      lastSnapshot = snapshot;
      options.onStatus?.(snapshot);
      if (!snapshot.ok && loggedUnavailable !== command) {
        loggedUnavailable = command;
        options.onUnavailable?.(command, snapshot);
      }
    }
    return cache.snapshot;
  };

  return {
    id: "quota-command",
    priority: 100,
    async evaluate({ provider }) {
      const command = (await options.getCommand()).trim();
      if (!command) {
        const snapshot = failedSnapshot("", "quota command disabled", now());
        if (!lastSnapshot || lastSnapshot.ok !== false || lastSnapshot.command !== "") {
          lastSnapshot = snapshot;
        }
        return [];
      }
      const snapshot = await refresh(command);
      const policy = (await options.getPolicy?.()) ?? {};
      if (!snapshot.ok) {
        if (policy.failClosed) {
          return [
            {
              owner: "quota-command",
              reason: "quota-unavailable",
              scope: "compact",
            } satisfies CompactionHold,
          ];
        }
        return [];
      }
      if (snapshot.exhausted.includes(provider)) {
        return [
          {
            owner: "quota-command",
            reason: "quota-hold",
            scope: "compact",
          } satisfies CompactionHold,
        ];
      }
      if (policy.blockOverPace && snapshot.overPace.includes(provider)) {
        return [
          {
            owner: "quota-command",
            reason: "quota-over-pace",
            scope: "compact",
          } satisfies CompactionHold,
        ];
      }
      return [];
    },
    status(): QuotaSnapshot | null {
      return lastSnapshot;
    },
  };
}
