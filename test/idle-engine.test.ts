import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { autoCompactSettingsSchema } from "../shared/settings";
import {
  createIdleCompactEngine,
  type AgentLike,
  type PaseoLike,
  type SnapshotLike,
} from "../server/idle-engine";
import { readAgentState, writeAgentState } from "../server/idle-state";

const MINUTE = 60_000;

function settings(overrides: Record<string, unknown> = {}) {
  return autoCompactSettingsSchema.parse({
    quotaCommand: "",
    ttlMinutes: {
      claude: 60,
      "opencode/opencode-go/deepseek-v4.1-flash": 30,
    },
    archiveSubagents: true,
    ...overrides,
  });
}

function fakeAgent(snapshot: SnapshotLike) {
  const sent: string[] = [];
  const appended: unknown[] = [];
  let archived = false;
  let timelineEntries: Array<{ item: { type: string; status: string }; timestamp: string }> = [];
  const agent: AgentLike & {
    snapshot: SnapshotLike;
    sent: string[];
    appended: unknown[];
    archived: () => boolean;
    setTimeline: (entries: typeof timelineEntries) => void;
  } = {
    snapshot,
    sent,
    appended,
    archived: () => archived,
    setTimeline: (entries) => {
      timelineEntries = entries;
    },
    current: () => agent.snapshot,
    refresh: async () => ({ agent: agent.snapshot }),
    commands: async () => ({ commands: [{ name: "compact" }], error: null }),
    send: async (text: string) => {
      sent.push(text);
    },
    archive: async () => {
      archived = true;
      return { archivedAt: new Date().toISOString() };
    },
    timeline: {
      append: async (item: unknown) => {
        appended.push(item);
        return { seq: appended.length, epoch: "e" };
      },
      refetch: async () => ({ entries: timelineEntries }),
    },
  };
  return agent;
}

function fakePaseo(agents: Map<string, ReturnType<typeof fakeAgent>>, initialList: SnapshotLike[] = []) {
  const handles = new Map<string, ReturnType<typeof fakeAgent>>(agents);
  const paseo: PaseoLike = {
    agents: {
      ref: (id: string) => {
        let handle = handles.get(id);
        if (!handle) {
          handle = fakeAgent({ id, status: "idle", provider: "claude", lastUsage: {} });
          handles.set(id, handle);
        }
        return handle;
      },
      list: async () => ({
        entries: initialList.map((agent) => ({ agent })),
        subscription: { subscribe: () => {} },
      }),
    },
    schedules: { list: async () => [] },
  };
  return { paseo, handles };
}

describe("idle-compact engine", () => {
  let home: string;
  let dataDir: string;
  let logFile: string;
  const previousHome = process.env.PASEO_HOME;

  beforeEach(async () => {
    home = await mkdtemp(path.join(tmpdir(), "idle-compact-engine-home-"));
    dataDir = path.join(home, "plugin-data", "idle-compact");
    logFile = path.join(home, "idle-compact.log");
    await mkdir(path.join(home, "schedules"), { recursive: true });
    process.env.PASEO_HOME = home;
  });

  afterEach(() => {
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
  });

  it("sends /compact at the TTL trigger for a warm, large, idle root", async () => {
    const now = Date.now();
    const root = fakeAgent({
      id: "root-1",
      provider: "claude",
      model: "claude-opus-5",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const { paseo } = fakePaseo(new Map([["root-1", root]]));
    await writeAgentState(dataDir, "root-1", {
      lastTurnEndAt: new Date(now - 51 * MINUTE).toISOString(),
      lastMeaningfulActivityAt: new Date(now - 51 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-1");
      expect(root.sent).toEqual(["/compact"]);
      const state = await readAgentState(dataDir, "root-1");
      expect(state.lastRequestedAt).toBeTruthy();
      expect(state.contextBefore).toBe(180_000);
      const log = await readFile(logFile, "utf8");
      expect(log).toContain("compact agent=root-1");
    } finally {
      engine.stop();
    }
  });

  it("does not compact a provider/model without a TTL rule or an opted-out agent", async () => {
    const now = Date.now();
    const local = fakeAgent({
      id: "root-local",
      provider: "pi",
      model: "llama-swap/qwen",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const optedOut = fakeAgent({
      id: "root-off",
      provider: "claude",
      status: "idle",
      labels: { "idle-compact": "off" },
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const { paseo } = fakePaseo(
      new Map([
        ["root-local", local],
        ["root-off", optedOut],
      ]),
    );
    for (const id of ["root-local", "root-off"]) {
      await writeAgentState(dataDir, id, {
        lastTurnEndAt: new Date(now - 51 * MINUTE).toISOString(),
      });
    }
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-local");
      await engine.evaluateAgent("root-off");
      expect(local.sent).toEqual([]);
      expect(optedOut.sent).toEqual([]);
    } finally {
      engine.stop();
    }
  });

  it("retries an idle window eligible at seed time after the grace delay", async () => {
    const now = Date.now();
    const root = fakeAgent({
      id: "root-seed",
      provider: "claude",
      model: "claude-opus-5",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const { paseo } = fakePaseo(new Map([["root-seed", root]]));
    await writeAgentState(dataDir, "root-seed", {
      lastTurnEndAt: new Date(now - 51 * MINUTE).toISOString(),
      lastMeaningfulActivityAt: new Date(now - 51 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
      seedGraceMs: 5,
    });
    try {
      await engine.evaluateAgent("root-seed", false, "seed");
      expect(root.sent).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(root.sent).toEqual(["/compact"]);
    } finally {
      engine.stop();
    }
  });

  it("honors a generic metadata hold from another plugin", async () => {
    const now = Date.now();
    const held = fakeAgent({
      id: "root-held",
      provider: "claude",
      model: "claude-opus-5",
      status: "idle",
      metadata: {
        "paseo-auto-compact.hold": {
          "other-plugin": { reason: "owner-hold", scope: "all", since: new Date(now).toISOString() },
        },
      },
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const { paseo } = fakePaseo(new Map([["root-held", held]]));
    await writeAgentState(dataDir, "root-held", {
      lastTurnEndAt: new Date(now - 51 * MINUTE).toISOString(),
      lastMeaningfulActivityAt: new Date(now - 51 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-held");
      expect(held.sent).toEqual([]);
      const state = await readAgentState(dataDir, "root-held");
      expect(state.lastDecision?.reason).toBe("owner-hold");
    } finally {
      engine.stop();
    }
  });

  it("suppresses compaction after a completed timeline compaction until new activity", async () => {
    const now = Date.now();
    const root = fakeAgent({
      id: "root-2",
      provider: "claude",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    root.setTimeline([
      { item: { type: "compaction", status: "completed" }, timestamp: new Date(now - 5 * MINUTE).toISOString() },
    ]);
    const { paseo } = fakePaseo(new Map([["root-2", root]]));
    await writeAgentState(dataDir, "root-2", {
      lastTurnEndAt: new Date(now - 51 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-2");
      expect(root.sent).toEqual([]);
      const state = await readAgentState(dataDir, "root-2");
      expect(state.lastDecision?.kind).toBe("skip");
      expect(state.lastDecision?.reason).toBe("no-new-activity");
    } finally {
      engine.stop();
    }
    void now;
  });

  it("confirms a compaction from the timeline and appends an audit card", async () => {
    const now = Date.now();
    const root = fakeAgent({
      id: "root-3",
      provider: "claude",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 42_000, cachedInputTokens: 30_000 },
    });
    root.setTimeline([
      { item: { type: "compaction", status: "completed" }, timestamp: new Date(now - 1 * MINUTE).toISOString() },
    ]);
    const { paseo } = fakePaseo(new Map([["root-3", root]]));
    await writeAgentState(dataDir, "root-3", {
      lastRequestedAt: new Date(now - 2 * MINUTE).toISOString(),
      pendingCompactAt: new Date(now - 2 * MINUTE).toISOString(),
      contextBefore: 180_000,
      lastTurnEndAt: new Date(now - 4 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-3");
      const state = await readAgentState(dataDir, "root-3");
      expect(state.lastConfirmedCompactAt).toBeTruthy();
      expect(state.contextAfter).toBe(42_000);
      expect(root.appended.some((item) => (item as { kind?: string }).kind === "auto-compact-idle-audit")).toBe(
        true,
      );
    } finally {
      engine.stop();
    }
  });

  it("does not re-compact an idle chat hourly when nothing changed after the last compaction", async () => {
    const now = Date.now();
    const root = fakeAgent({
      id: "root-4",
      provider: "claude",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    root.setTimeline([
      {
        item: { type: "compaction", status: "completed" },
        timestamp: new Date(now - 70 * MINUTE).toISOString(),
      },
    ]);
    const { paseo } = fakePaseo(new Map([["root-4", root]]));
    await writeAgentState(dataDir, "root-4", {
      lastRequestedAt: new Date(now - 75 * MINUTE).toISOString(),
      lastConfirmedCompactAt: new Date(now - 70 * MINUTE).toISOString(),
      lastMeaningfulActivityAt: new Date(now - 120 * MINUTE).toISOString(),
      lastTurnEndAt: new Date(now - 70 * MINUTE).toISOString(),
      contextBefore: 180_000,
      contextAfter: 180_000,
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-4");
      expect(root.sent).toEqual([]);
      const state = await readAgentState(dataDir, "root-4");
      expect(state.lastDecision).toMatchObject({ kind: "skip", reason: "no-new-activity" });
    } finally {
      engine.stop();
    }
  });

  it("re-arms the idle TTL after a new meaningful turn following a compaction", async () => {
    const now = Date.now();
    const root = fakeAgent({
      id: "root-5",
      provider: "claude",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    root.setTimeline([
      {
        item: { type: "compaction", status: "completed" },
        timestamp: new Date(now - 70 * MINUTE).toISOString(),
      },
    ]);
    const { paseo } = fakePaseo(new Map([["root-5", root]]));
    await writeAgentState(dataDir, "root-5", {
      lastRequestedAt: new Date(now - 75 * MINUTE).toISOString(),
      lastConfirmedCompactAt: new Date(now - 70 * MINUTE).toISOString(),
      lastMeaningfulActivityAt: new Date(now - 50 * MINUTE).toISOString(),
      lastTurnEndAt: new Date(now - 50 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.evaluateAgent("root-5");
      expect(root.sent).toEqual(["/compact"]);
    } finally {
      engine.stop();
    }
  });

  it("treats the turn after a threshold /compact request as maintenance", async () => {
    const now = Date.now();
    const meaningful = new Date(now - 100 * MINUTE).toISOString();
    const root = fakeAgent({
      id: "root-6",
      provider: "claude",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const { paseo } = fakePaseo(new Map([["root-6", root]]), [root.snapshot]);
    await writeAgentState(dataDir, "root-6", {
      lastMeaningfulActivityAt: meaningful,
      lastTurnEndAt: new Date(now - 10 * MINUTE).toISOString(),
    });
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      await engine.setMaintenancePending("root-6", true);
      await engine.onTurnAfter("root-6", paseo);
      const state = await readAgentState(dataDir, "root-6");
      expect(state.lastMeaningfulActivityAt).toBe(meaningful);
      expect(state.pendingMaintenanceAt).toBeUndefined();
    } finally {
      engine.stop();
    }
  });

  it("archives a managed subagent after the archive threshold without compacting it", async () => {
    const now = Date.now();
    const parent = fakeAgent({ id: "parent-1", provider: "claude", status: "idle" });
    const child = fakeAgent({
      id: "child-1",
      provider: "pi",
      model: "llama-swap/qwen",
      status: "idle",
      labels: { "paseo.parent-agent-id": "parent-1" },
      lastUsage: { contextWindowUsedTokens: 180_000, cachedInputTokens: 120_000 },
    });
    const { paseo } = fakePaseo(
      new Map([
        ["parent-1", parent],
        ["child-1", child],
      ]),
      [{ id: "parent-1", provider: "claude", status: "idle" }],
    );
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      engine.start();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await writeAgentState(dataDir, "child-1", {
        lastMeaningfulActivityAt: new Date(now - 25 * 60 * MINUTE).toISOString(),
        lastTurnEndAt: new Date(now - 25 * 60 * MINUTE).toISOString(),
      });
      await engine.evaluateAgent("child-1");
      expect(child.archived()).toBe(true);
      expect(child.sent).toEqual([]);
      const state = await readAgentState(dataDir, "child-1");
      expect(state.lastArchiveAt).toBeTruthy();
      const log = await readFile(logFile, "utf8");
      expect(log).toContain("archive agent=child-1");
    } finally {
      engine.stop();
    }
  });

  it("does not archive a child with an open tab or while the parent is active", async () => {
    const now = Date.now();
    const parent = fakeAgent({ id: "parent-2", provider: "claude", status: "running" });
    const child = fakeAgent({
      id: "child-2",
      provider: "pi",
      status: "idle",
      labels: { "paseo.parent-agent-id": "parent-2" },
    });
    const { paseo } = fakePaseo(
      new Map([
        ["parent-2", parent],
        ["child-2", child],
      ]),
      [{ id: "parent-2", provider: "claude", status: "running" }],
    );
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      engine.start();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await writeAgentState(dataDir, "child-2", {
        lastMeaningfulActivityAt: new Date(now - 25 * 60 * MINUTE).toISOString(),
        lastTurnEndAt: new Date(now - 25 * 60 * MINUTE).toISOString(),
      });
      await engine.evaluateAgent("child-2");
      expect(child.archived()).toBe(false);
      const state = await readAgentState(dataDir, "child-2");
      expect(state.lastDecision?.blockers).toContain("archive:parent-active");
    } finally {
      engine.stop();
    }
  });

  it("describes roots and their managed children for the UI", async () => {
    const now = Date.now();
    const parent = fakeAgent({
      id: "parent-3",
      provider: "claude",
      title: "Parent work",
      status: "idle",
      lastUsage: { contextWindowUsedTokens: 120_000, cachedInputTokens: 80_000 },
    });
    const child = fakeAgent({
      id: "child-3",
      provider: "pi",
      title: "Child task",
      status: "idle",
      labels: { "paseo.parent-agent-id": "parent-3" },
    });
    const { paseo } = fakePaseo(
      new Map([
        ["parent-3", parent],
        ["child-3", child],
      ]),
      [
        { id: "parent-3", provider: "claude", title: "Parent work", status: "idle" },
        {
          id: "child-3",
          provider: "pi",
          title: "Child task",
          status: "idle",
          labels: { "paseo.parent-agent-id": "parent-3" },
        },
      ],
    );
    const engine = createIdleCompactEngine({
      dataDir,
      getSettings: async () => settings(),
      getPaseo: () => paseo,
      logFile,
    });
    try {
      engine.start();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await writeAgentState(dataDir, "parent-3", {
        lastTurnEndAt: new Date(now - 10 * MINUTE).toISOString(),
      });
      await writeAgentState(dataDir, "child-3", {
        lastMeaningfulActivityAt: new Date(now - 25 * 60 * MINUTE).toISOString(),
        lastTurnEndAt: new Date(now - 25 * 60 * MINUTE).toISOString(),
      });
      await engine.evaluateAgent("parent-3");
      const described = await engine.describe("parent-3");
      expect(described.error).toBeNull();
      expect(described.summary?.role).toBe("root");
      expect(described.summary?.children.map((item) => item.agentId)).toEqual(["child-3"]);
      expect(described.summary?.decision.kind).toBe("wait");
      const childDescribed = await engine.describe("child-3");
      expect(childDescribed.summary?.role).toBe("subagent");
      expect(childDescribed.summary?.parentAgentId).toBe("parent-3");
    } finally {
      engine.stop();
    }
  });
});
