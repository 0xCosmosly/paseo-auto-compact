import { readFile, readdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export function paseoHome(): string {
  return process.env.PASEO_HOME?.trim() || path.join(homedir(), ".paseo");
}

type ScheduleLike = {
  status?: unknown;
  target?: { type?: unknown; agentId?: unknown };
};

type PaseoWithSchedules = {
  schedules?: { list?: () => Promise<ScheduleLike[]> };
};

async function addActiveSchedules(ids: Set<string>, records: ScheduleLike[]): Promise<void> {
  for (const record of records) {
    if (!record || record.status !== "active") continue;
    if (record.target?.type !== "agent") continue;
    if (typeof record.target.agentId === "string" && record.target.agentId) {
      ids.add(record.target.agentId);
    }
  }
}

/** Agent ids with an active Paseo schedule or heartbeat (files are read-only fallback). */
export async function scheduledAgentIds(home = paseoHome()): Promise<Set<string>> {
  const ids = new Set<string>();
  const dir = path.join(home, "schedules");
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return ids;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const raw = await readFile(path.join(dir, name), "utf8");
      const record = JSON.parse(raw) as ScheduleLike;
      await addActiveSchedules(ids, [record]);
    } catch {
      // A malformed schedule file is the daemon's problem; fail open for scheduling exclusion.
    }
  }
  return ids;
}

/**
 * Prefer the runtime schedule API when present, but union with the read-only file fallback:
 * the CLI hides heartbeats without --all and the SDK surface may evolve independently.
 */
export async function scheduledAgentIdsFromPaseo(
  paseo: unknown,
  home = paseoHome(),
): Promise<Set<string>> {
  const ids = await scheduledAgentIds(home);
  const api = (paseo as PaseoWithSchedules | null | undefined)?.schedules?.list;
  if (typeof api !== "function") return ids;
  try {
    const records = await api.call((paseo as PaseoWithSchedules).schedules);
    if (Array.isArray(records)) await addActiveSchedules(ids, records);
  } catch {
    // Runtime API unavailable/refused: fallback files already ran.
  }
  return ids;
}
