import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type AgentState = {
  /** ISO timestamp of the last accepted `/compact` request (survives daemon restarts). */
  lastRequestedAt?: string;
  /** ISO timestamp of the last confirmed completed compaction. */
  lastConfirmedCompactAt?: string;
  /** ISO timestamp when a maintenance `/compact` turn was requested (for confirmation). */
  pendingCompactAt?: string;
  /** ISO timestamp when a threshold-triggered `/compact` was sent; the next turn is maintenance. */
  pendingMaintenanceAt?: string;
  /** ISO timestamp of the last dry-run observation. */
  lastDryRunAt?: string;
  /** ISO timestamp of the last archive action. */
  lastArchiveAt?: string;
  /** ISO timestamp when the last audit card was appended to the timeline. */
  lastAuditAt?: string;
  /** Last turn end observed by the hook; used as compact idle anchor. */
  lastTurnEndAt?: string;
  /** Last non-maintenance turn end; used as subagent archive idle anchor. */
  lastMeaningfulActivityAt?: string;
  contextBefore?: number;
  contextAfter?: number;
  provider?: string;
  model?: string | null;
  lastDecision?: {
    kind: "wait" | "compact" | "archive" | "skip";
    reason: string | null;
    at: string;
    blockers: string[];
  };
};

const SAFE_AGENT_ID = /^[A-Za-z0-9_-]+$/;

export function agentStatePath(dataDir: string, agentId: string): string {
  const name = SAFE_AGENT_ID.test(agentId) ? agentId : encodeURIComponent(agentId);
  return path.join(dataDir, "agents", `${name}.json`);
}

export async function readAgentState(dataDir: string, agentId: string): Promise<AgentState> {
  try {
    const raw = await readFile(agentStatePath(dataDir, agentId), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as AgentState;
  } catch {
    return {};
  }
}

export async function writeAgentState(
  dataDir: string,
  agentId: string,
  state: AgentState,
): Promise<void> {
  const file = agentStatePath(dataDir, agentId);
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}
