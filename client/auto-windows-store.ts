import type { PluginClientContext } from "@getpaseo/plugin/client";
import {
  historicalNoticeAutoCompactWindow,
  type AutoCompactWindow,
} from "../shared/compaction-windows";
import { compactAutoWindowsWatch } from "../shared/rpc";

type WindowsByAgent = Record<string, AutoCompactWindow[]>;

const EMPTY: readonly AutoCompactWindow[] = [];
let serverWindowsByAgent: WindowsByAgent = {};
let mergedWindowsByAgent: WindowsByAgent = {};
const localWindowsByAgent = new Map<string, Map<number, AutoCompactWindow>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of [...listeners]) listener();
}

function rebuildMerged(): void {
  const merged: WindowsByAgent = {};
  for (const [agentId, windows] of Object.entries(serverWindowsByAgent)) {
    merged[agentId] = [...windows];
  }
  for (const [agentId, local] of localWindowsByAgent) {
    const existing = merged[agentId] ?? [];
    for (const [startedAt, range] of local) {
      const overlapsServer = existing.some(
        (candidate) => Math.abs(candidate.startedAt - range.startedAt) <= 1_000,
      );
      if (overlapsServer) {
        local.delete(startedAt);
        continue;
      }
      existing.push(range);
    }
    if (local.size > 0) merged[agentId] = existing;
    else localWindowsByAgent.delete(agentId);
  }
  mergedWindowsByAgent = merged;
  notify();
}

export function getAutoCompactWindows(agentId: string): readonly AutoCompactWindow[] {
  return mergedWindowsByAgent[agentId] ?? EMPTY;
}

export function subscribeAutoCompactWindows(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Fallback for timeline notice rows that predate the server-side window
 * tracking. The notice row is rendered before Paseo's compaction marker, so
 * registering its timestamp lets the marker renderer merge historical rows too.
 */
export function registerNoticeTimelineWindow(agentId: string, startedAt: number): void {
  const serverWindows = serverWindowsByAgent[agentId] ?? [];
  if (serverWindows.some((range) => Math.abs(range.startedAt - startedAt) <= 1_000)) return;
  const local = localWindowsByAgent.get(agentId) ?? new Map<number, AutoCompactWindow>();
  if (local.has(startedAt)) return;
  local.set(startedAt, historicalNoticeAutoCompactWindow(startedAt));
  localWindowsByAgent.set(agentId, local);
  rebuildMerged();
}

export function installAutoCompactWindowsSync(client: PluginClientContext): () => void {
  let disposed = false;
  const subscription = client.subscribe(compactAutoWindowsWatch, {}, (event) => {
    if (disposed) return;
    serverWindowsByAgent = event.byAgent;
    rebuildMerged();
  });
  void subscription.ready.catch(() => {});

  return () => {
    disposed = true;
    subscription();
    serverWindowsByAgent = {};
    localWindowsByAgent.clear();
    rebuildMerged();
  };
}
