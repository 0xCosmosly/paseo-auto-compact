import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { registerAutoCompact } from "../server/compactor";
import { EventLog, getStatePath, loadAgentStates, saveAgentStates } from "../server/state";
import { compactStatusRpc } from "../shared/rpc";
import { DEFAULT_AUTO_COMPACT_SETTINGS, type AutoCompactSettings } from "../shared/settings";

interface MockAgentState {
  id: string;
  provider: string;
  model: string | null;
  title: string | null;
  usedTokens: number;
  maxTokens?: number;
  status?: string;
  archivedAt?: string | null;
  background?: boolean;
  activeTurn?: unknown;
  nextTurnPending?: boolean;
  pendingPermissions?: unknown[];
  waitingOn?: number;
  backgroundWorkCount?: number;
  labels?: Record<string, string>;
  commands?: Array<{ name: string; kind?: string }>;
  commandsError?: string;
  commandsReject?: boolean;
  tailEntries?: Array<{ turnId?: string; item?: { type?: string; text?: string } }>;
  onRefresh?: () => Promise<void> | void;
}

function createHarness(initialSettings?: Partial<AutoCompactSettings>) {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), "pac-home-"));
  const prevHome = process.env.HOME;
  process.env.HOME = tempHome;

  const settingsValues: AutoCompactSettings = {
    ...DEFAULT_AUTO_COMPACT_SETTINGS,
    ...initialSettings,
  };

  const hooks = new Map<string, Array<(event: any, ctx: any) => Promise<void>>>();
  const sent: Array<{ id: string; text: string; options: unknown }> = [];
  const appended: Array<{ id: string; item: any }> = [];
  const agents = new Map<string, MockAgentState>();
  const modelCatalog = new Map<string, Array<{ id: string; aliases?: string[]; contextWindowMaxTokens?: number }>>();
  let rpcHandler: ((input: any, ctx: any) => Promise<any>) | null = null;
  let listModelsRejects = false;

  const makeSnap = (a: MockAgentState) => ({
    id: a.id,
    title: a.title,
    provider: a.provider,
    model: a.model,
    status: a.status ?? "idle",
    archivedAt: a.archivedAt ?? null,
    background: a.background ?? false,
    activeTurn: a.activeTurn ?? null,
    nextTurnPending: a.nextTurnPending ?? false,
    pendingPermissions: a.pendingPermissions ?? [],
    waitingOn: a.waitingOn ?? 0,
    backgroundWork: { count: a.backgroundWorkCount ?? 0, runningCount: a.backgroundWorkCount ?? 0 },
    labels: a.labels ?? {},
    runtimeInfo: a.model ? { model: a.model } : undefined,
    lastUsage: {
      contextWindowUsedTokens: a.usedTokens,
      contextWindowMaxTokens: a.maxTokens,
    },
  });

  const makeRef = (id: string) => ({
    id,
    refresh: async () => {
      const a = agents.get(id);
      if (a?.onRefresh) await a.onRefresh();
      return null;
    },
    current: () => {
      const a = agents.get(id);
      return a ? makeSnap(a) : null;
    },
    commands: async () => {
      const a = agents.get(id);
      if (a?.commandsReject) throw new Error("commands failed");
      return {
        commands: a?.commands ?? [],
        error: a?.commandsError,
      };
    },
    send: async (text: string, options?: unknown) => {
      sent.push({ id, text, options });
    },
    timeline: {
      refetch: async () => ({
        entries: agents.get(id)?.tailEntries ?? [],
      }),
      append: async (item: unknown) => {
        appended.push({ id, item });
      },
    },
  });

  const paseo = {
    agents: {
      ref: (agentOrId: string | { id: string }) =>
        makeRef(typeof agentOrId === "string" ? agentOrId : agentOrId.id),
      list: async () => ({
        entries: [...agents.values()].map((a) => ({ agent: makeSnap(a) })),
      }),
    },
    providers: {
      listModels: async (provider: string) => {
        if (listModelsRejects) throw new Error("catalog error");
        return { models: modelCatalog.get(provider) ?? [] };
      },
    },
  };

  const server: any = {
    registerSettings: () => ({
      read: async () => ({ status: "ready", revision: "r1", values: settingsValues }),
    }),
    addHook: (name: string, fn: (event: any, ctx: any) => Promise<void>) => {
      const list = hooks.get(name) ?? [];
      list.push(fn);
      hooks.set(name, list);
      return () => {};
    },
    handle: (contract: any, fn: (input: any, ctx: any) => Promise<any>) => {
      if (contract.name === compactStatusRpc.name) rpcHandler = fn;
    },
  };

  const cleanup = registerAutoCompact(server);

  const fireTurnAfter = async (agentId: string, kind = "completed", turnId = "t-1") => {
    const a = agents.get(agentId)!;
    for (const fn of hooks.get("agent.turn.after") ?? []) {
      await fn(
        {
          agent: { id: a.id, title: a.title, provider: a.provider, background: a.background ?? false },
          turnId,
          outcome: { kind },
        },
        { paseo },
      );
    }
  };

  const fireArchiveAfter = async (agentId: string) => {
    const a = agents.get(agentId)!;
    for (const fn of hooks.get("agent.archive.after") ?? []) {
      await fn({ agent: { id: a.id } }, { paseo });
    }
  };

  const callStatus = async (probeCommands = true, refresh = false) => {
    assert.ok(rpcHandler);
    return rpcHandler({ probeCommands, refresh }, { paseo });
  };

  const dispose = () => {
    cleanup();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tempHome, { recursive: true, force: true });
  };

  return {
    agents,
    modelCatalog,
    sent,
    appended,
    settingsValues,
    setListModelsRejects: (v: boolean) => {
      listModelsRejects = v;
    },
    fireTurnAfter,
    fireArchiveAfter,
    callStatus,
    dispose,
  };
}

test("EventLog keeps newest 25 events", () => {
  const log = new EventLog();
  for (let i = 0; i < 30; i += 1) {
    log.push({
      at: i,
      agentId: `a-${i}`,
      agentTitle: null,
      provider: "claude",
      model: null,
      action: "compacted",
      reason: "test",
      usedTokens: 1000,
      threshold: 1000,
    });
  }
  const items = log.list();
  assert.equal(items.length, 25);
  assert.equal(items[0].at, 29);
  assert.equal(items[24].at, 5);
});

test("saveAgentStates and loadAgentStates isolate via lazy getStatePath", () => {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), "pac-state-"));
  const prevHome = process.env.HOME;
  process.env.HOME = tempHome;
  try {
    assert.equal(getStatePath().startsWith(tempHome), true);
    const map = new Map([["a1", { lastCompactedAt: 123, awaitingShrinkFrom: 250_000 }]]);
    saveAgentStates(map);
    const loaded = loadAgentStates();
    assert.equal(loaded.get("a1")?.lastCompactedAt, 123);
    assert.equal(loaded.get("a1")?.awaitingShrinkFrom, 250_000);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("compacts any provider advertising /compact and appends unique timeline notice", async () => {
  const h = createHarness({ compactInstructions: "keep file paths" });
  try {
    h.agents.set("a1", {
      id: "a1",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Main thread",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      commands: [{ name: "/compact", kind: "command" }],
    });

    await h.fireTurnAfter("a1", "completed", "turn-99");

    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].text, "/compact keep file paths");
    assert.equal(h.appended.length, 1);
    assert.equal(h.appended[0].item.id, "auto-compact-turn-99");

    const status = await h.callStatus(true);
    assert.equal(status.agents[0].supportsCompact, true);
    assert.equal(status.agents[0].threshold, 250_000);
    assert.equal(status.recentEvents[0].action, "compacted");
  } finally {
    h.dispose();
  }
});

test("skips providers without /compact unless listed in forceCompactProviders", async () => {
  const h = createHarness();
  try {
    h.agents.set("a1", {
      id: "a1",
      provider: "omp",
      model: "deepseek-v4",
      title: "OMP chat",
      usedTokens: 180_000,
      maxTokens: 200_000,
      commands: [{ name: "help", kind: "command" }],
    });

    await h.fireTurnAfter("a1");
    assert.equal(h.sent.length, 0);

    h.settingsValues.forceCompactProviders = ["omp"];
    await h.fireTurnAfter("a1");
    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].text, "/compact");
  } finally {
    h.dispose();
  }
});

test("does not re-compact a /compact turn even when cooldown and retryDeltaTokens are 0", async () => {
  const h = createHarness({ cooldownMinutes: 0, retryDeltaTokens: 0 });
  try {
    h.agents.set("a1", {
      id: "a1",
      provider: "antigravity",
      model: "gemini-4-hydrogen",
      title: "Zero-guard chat",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
      tailEntries: [{ turnId: "t-compact", item: { type: "user_message", text: "/compact" } }],
    });

    await h.fireTurnAfter("a1", "completed", "t-compact");
    assert.equal(h.sent.length, 0);
  } finally {
    h.dispose();
  }
});

test("respects live retryDeltaTokens updates, cooldown, and archive race guard", async () => {
  const h = createHarness({ cooldownMinutes: 0, retryDeltaTokens: 30_000 });
  try {
    h.agents.set("a1", {
      id: "a1",
      provider: "antigravity",
      model: "gemini-4-hydrogen",
      title: "Agy chat",
      usedTokens: 255_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });

    await h.fireTurnAfter("a1", "completed", "t-1");
    assert.equal(h.sent.length, 1);

    // Lowering retryDeltaTokens to 5k should apply immediately to existing awaitingShrinkFrom.
    h.agents.get("a1")!.usedTokens = 262_000;
    await h.fireTurnAfter("a1", "completed", "t-2");
    assert.equal(h.sent.length, 1);

    h.settingsValues.retryDeltaTokens = 5_000;
    await h.fireTurnAfter("a1", "completed", "t-3");
    assert.equal(h.sent.length, 2);

    // Archiving mid-flight must not resurrect persisted state.
    h.agents.set("racer", {
      id: "racer",
      provider: "claude",
      model: "opus",
      title: "Racing agent",
      usedTokens: 280_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
      onRefresh: async () => {
        await h.fireArchiveAfter("racer");
      },
    });
    await h.fireTurnAfter("racer", "completed", "t-4");
    assert.equal(h.sent.length, 2);
    assert.equal(loadAgentStates().has("racer"), false);
  } finally {
    h.dispose();
  }
});

test("does not cache transient command or model errors and supports manual refresh", async () => {
  const h = createHarness();
  try {
    h.setListModelsRejects(true);
    h.agents.set("a1", {
      id: "a1",
      provider: "claude",
      model: "opus-5",
      title: "Recovering chat",
      usedTokens: 200_000,
      commandsReject: true,
    });

    const first = await h.callStatus(true, false);
    assert.equal(first.agents[0].supportsCompact, false);
    assert.equal(first.agents[0].threshold, 150_000);

    // Recover both APIs and verify cache didn't poison subsequent call.
    h.setListModelsRejects(false);
    h.modelCatalog.set("claude", [{ id: "opus-5", contextWindowMaxTokens: 1_000_000 }]);
    h.agents.get("a1")!.commandsReject = false;
    h.agents.get("a1")!.commands = [{ name: "compact", kind: "command" }];

    const second = await h.callStatus(true, false);
    assert.equal(second.agents[0].supportsCompact, true);
    assert.equal(second.agents[0].threshold, 250_000);

    // Now simulate provider removing /compact: cached without refresh, updated with refresh=true.
    h.agents.get("a1")!.commands = [];
    const cached = await h.callStatus(true, false);
    assert.equal(cached.agents[0].supportsCompact, true);

    const refreshed = await h.callStatus(true, true);
    assert.equal(refreshed.agents[0].supportsCompact, false);
  } finally {
    h.dispose();
  }
});

test("skips background, busy, and permission-blocked agents", async () => {
  const h = createHarness();
  try {
    h.agents.set("bg", {
      id: "bg",
      provider: "claude",
      model: "opus",
      title: "Worker",
      usedTokens: 300_000,
      maxTokens: 1_000_000,
      background: true,
      commands: [{ name: "compact", kind: "command" }],
    });
    h.agents.set("perm", {
      id: "perm",
      provider: "claude",
      model: "opus",
      title: "Waiting perm",
      usedTokens: 300_000,
      maxTokens: 1_000_000,
      pendingPermissions: [{}],
      commands: [{ name: "compact", kind: "command" }],
    });
    h.agents.set("wait", {
      id: "wait",
      provider: "claude",
      model: "opus",
      title: "Waiting child",
      usedTokens: 300_000,
      maxTokens: 1_000_000,
      waitingOn: 1,
      commands: [{ name: "compact", kind: "command" }],
    });

    await h.fireTurnAfter("bg");
    await h.fireTurnAfter("perm");
    await h.fireTurnAfter("wait");
    assert.equal(h.sent.length, 0);
  } finally {
    h.dispose();
  }
});
