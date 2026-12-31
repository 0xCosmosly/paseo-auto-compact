import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { AutoCompactWindow } from "../shared/compaction-windows";

export interface AgentCompactState {
  lastCompactedAt?: number;
  lastCompactedTokens?: number;
  awaitingShrinkFrom?: number;
  /** @deprecated Legacy precomputed threshold; normalized to awaitingShrinkFrom. */
  nextMinTokens?: number;
  loggedUnsupported?: boolean;
  /** Recent auto-compactions that have a combined timeline notice row. */
  autoCompactWindows?: AutoCompactWindow[];
}

export interface RecentCompactEvent {
  at: number;
  agentId: string;
  agentTitle: string | null;
  provider: string;
  model: string | null;
  action: "compacted" | "skipped" | "error";
  reason: string;
  usedTokens: number;
  threshold: number | null;
}

const MAX_RECENT_EVENTS = 25;
let tempCounter = 0;

export function getStatePath(): string {
  return join(homedir(), ".paseo", "plugin-data", "paseo-auto-compact", "state.json");
}

export function loadAgentStates(statePath = getStatePath()): Map<string, AgentCompactState> {
  const map = new Map<string, AgentCompactState>();
  try {
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
        if (value && typeof value === "object" && !Array.isArray(value)) {
          const state = value as AgentCompactState;
          if (state.nextMinTokens !== undefined) {
            if (state.awaitingShrinkFrom === undefined) {
              const baseline = state.lastCompactedTokens ?? state.nextMinTokens;
              if (typeof baseline === "number" && Number.isFinite(baseline)) {
                state.awaitingShrinkFrom = baseline;
              }
            }
            delete state.nextMinTokens;
          }
          map.set(id, state);
        }
      }
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT") {
      console.error("[auto-compact] failed to load state.json, starting with empty backoff:", error);
    }
  }
  return map;
}

export function saveAgentStates(states: Map<string, AgentCompactState>, statePath = getStatePath()): void {
  let tmp: string | undefined;
  try {
    mkdirSync(dirname(statePath), { recursive: true });
    const obj: Record<string, AgentCompactState> = {};
    for (const [id, st] of states) {
      obj[id] = st;
    }
    tempCounter += 1;
    tmp = `${statePath}.tmp.${process.pid}.${tempCounter}`;
    writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
    renameSync(tmp, statePath);
    tmp = undefined;
  } catch (err) {
    if (tmp) {
      try {
        unlinkSync(tmp);
      } catch {
        // Ignore cleanup failure for temp file.
      }
    }
    console.error("[auto-compact] failed to save state:", err);
  }
}

export class EventLog {
  private readonly items: RecentCompactEvent[] = [];

  push(entry: RecentCompactEvent): void {
    this.items.unshift(entry);
    if (this.items.length > MAX_RECENT_EVENTS) {
      this.items.length = MAX_RECENT_EVENTS;
    }
  }

  list(): RecentCompactEvent[] {
    return [...this.items];
  }
}
