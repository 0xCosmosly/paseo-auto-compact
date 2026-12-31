import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { installCompactMessageHider } from "../client/compact-message-hider";
import { registerAutoCompact } from "../server/compactor";
import { EventLog, getStatePath, loadAgentStates, saveAgentStates } from "../server/state";
import { AUTO_COMPACT_HOLD_METADATA_KEY } from "../server/holds";
import { isAutoCompactMessage } from "../shared/compact-message";
import {
  AUTO_COMPACT_DISABLED_METADATA_KEY,
  AUTO_COMPACT_THRESHOLD_METADATA_KEY,
} from "../shared/thread-toggle";
import {
  compactionMarkerDataFromItem,
  compactionMarkerLabel,
} from "../shared/compaction-marker";
import {
  findAutoCompactWindow,
  historicalNoticeAutoCompactWindow,
  isWithinAutoCompactWindow,
} from "../shared/compaction-windows";
import {
  compactAutoWindowsWatch,
  compactClientSettingsWatch,
  compactStatusRpc,
  testQuotaRpc,
} from "../shared/rpc";
import { idleCardRpc, idleStateRpc, idleVisibleWatch } from "../shared/idle-contracts";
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
  metadata?: Record<string, unknown>;
  commands?: Array<{ name: string; kind?: string }>;
  commandsError?: string;
  commandsReject?: boolean;
  tailEntries?: Array<{ turnId?: string; item?: { type?: string; text?: string } }>;
  onRefresh?: () => Promise<void> | void;
}

function createHarness(initialSettings?: Partial<AutoCompactSettings>, servicePaseo?: unknown) {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), "pac-home-"));
  const prevHome = process.env.HOME;
  const prevPaseoHome = process.env.PASEO_HOME;
  process.env.HOME = tempHome;
  process.env.PASEO_HOME = path.join(tempHome, ".paseo");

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
  const subscriptionHandlers = new Map<string, (input: any, ctx: any) => Promise<any>>();
  let settingsListener: ((state: any) => void | Promise<void>) | null = null;
  let listModelsRejects = false;
  let pendingReadGate: Promise<void> | null = null;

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
    metadata: a.metadata ?? {},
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
    paseo: servicePaseo,
    registerSettings: () => ({
      read: async () => {
        if (pendingReadGate) await pendingReadGate;
        return { status: "ready", revision: "r1", values: settingsValues };
      },
      subscribe: (listener: (state: any) => void | Promise<void>) => {
        settingsListener = listener;
        return () => {
          if (settingsListener === listener) settingsListener = null;
        };
      },
    }),
    addHook: (name: string, fn: (event: any, ctx: any) => Promise<void>) => {
      const list = hooks.get(name) ?? [];
      list.push(fn);
      hooks.set(name, list);
      return () => {};
    },
    handle: (contract: any, fn: (input: any, ctx: any) => Promise<any>) => {
      if (contract.name === compactStatusRpc.name) rpcHandler = fn;
      else subscriptionHandlers.set(contract.name, fn);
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

  const callStatus = async (probeCommands = true, refresh = false, agentId?: string) => {
    assert.ok(rpcHandler);
    return rpcHandler({ agentId, probeCommands, refresh }, { paseo });
  };

  const callSubscription = async (name: string, input: any, ctx: any) => {
    const handler = subscriptionHandlers.get(name);
    assert.ok(handler, `missing subscription handler ${name}`);
    return handler(input, ctx);
  };

  const callRpc = async (name: string, input: any) => {
    const handler =
      name === compactStatusRpc.name ? rpcHandler : subscriptionHandlers.get(name);
    assert.ok(handler, `missing rpc handler ${name}`);
    return handler(input, { paseo });
  };

  const notifySettingsChanged = async (revision = "r2") => {
    if (!settingsListener) return;
    await settingsListener({ status: "ready", revision, values: settingsValues });
  };

  const dispose = () => {
    cleanup();
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevPaseoHome;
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
    setReadGate: (gate: Promise<void> | null) => {
      pendingReadGate = gate;
    },
    fireTurnAfter,
    fireArchiveAfter,
    callStatus,
    callSubscription,
    callRpc,
    notifySettingsChanged,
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

test("EventLog persists unified activity and reloads it", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "pac-activity-"));
  const file = path.join(dir, "activity.json");
  try {
    const log = new EventLog(file);
    log.push({
      at: 10,
      agentId: "a1",
      agentTitle: "Chat",
      provider: "opencode",
      model: "deepseek",
      action: "idle-compacted",
      source: "idle",
      reason: "ttl 30m (turn)",
      usedTokens: 120_000,
      threshold: 100_000,
    });
    const reloaded = new EventLog(file);
    assert.deepEqual(reloaded.list(), log.list());
    assert.equal(reloaded.list()[0].source, "idle");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("registers idle RPCs and exposes unified diagnostics", async () => {
  const h = createHarness();
  try {
    h.agents.set("a1", {
      id: "a1",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Main thread",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      status: "idle",
      metadata: {
        [AUTO_COMPACT_HOLD_METADATA_KEY]: {
          "other-plugin": { reason: "guard-bound", scope: "all" },
        },
      },
      commands: [{ name: "/compact", kind: "command" }],
    });

    const described = await h.callRpc(idleStateRpc.name, { agentId: "a1" });
    assert.equal(described.error, null);
    assert.equal(described.summary.agentId, "a1");

    const card = await h.callRpc(idleCardRpc.name, { agentId: "a1" });
    assert.equal(card.appended, true);

    const status = await h.callStatus(true, false);
    assert.equal(status.agents[0].holds[0].owner, "other-plugin");
    assert.equal(status.agents[0].holds[0].reason, "guard-bound");
    assert.equal(status.agents[0].idle.agentId, "a1");
    assert.equal(status.agents[0].lastCompaction, null);
    assert.equal(status.agents[0].workspaceId, null);
    assert.ok(status.holdProviders.includes("quota-command"));
    assert.equal(status.quota, null);

    const quota = await h.callRpc(testQuotaRpc.name, { command: "/definitely/missing --json" });
    assert.equal(quota.ok, false);
    assert.match(quota.error, /not found|ENOENT/);

    const visible = await h.callSubscription(idleVisibleWatch.name, {}, {
      signal: { aborted: false },
      push: async () => {},
    });
    if (typeof visible === "function") visible();
  } finally {
    h.dispose();
  }
});

test("starts the idle engine on plugin load with the service-account client", () => {
  let listed = false;
  const servicePaseo = {
    agents: {
      list: async () => {
        listed = true;
        return { entries: [], subscription: { subscribe: () => () => {} } };
      },
      ref: (id: string) => ({ id }),
    },
    schedules: { list: async () => [] },
  };
  const h = createHarness(undefined, servicePaseo);
  try {
    assert.equal(listed, true);
  } finally {
    h.dispose();
  }
});

test("saveAgentStates and loadAgentStates isolate via lazy getStatePath", () => {
  const tempHome = mkdtempSync(path.join(os.tmpdir(), "pac-state-"));
  const prevHome = process.env.HOME;
  const prevPaseoHome = process.env.PASEO_HOME;
  process.env.HOME = tempHome;
  delete process.env.PASEO_HOME;
  try {
    assert.equal(getStatePath().startsWith(tempHome), true);
    process.env.PASEO_HOME = path.join(tempHome, "custom-paseo");
    assert.equal(getStatePath().startsWith(path.join(tempHome, "custom-paseo")), true);
    const map = new Map([
      ["a1", { lastCompactedAt: 123, awaitingShrinkFrom: 250_000 }],
      ["legacy", { lastCompactedAt: 456, lastCompactedTokens: 260_000, nextMinTokens: 290_000 }],
    ]);
    saveAgentStates(map);
    const loaded = loadAgentStates();
    assert.equal(loaded.get("a1")?.lastCompactedAt, 123);
    assert.equal(loaded.get("a1")?.awaitingShrinkFrom, 250_000);
    assert.equal(loaded.get("legacy")?.awaitingShrinkFrom, 260_000);
    assert.equal(loaded.get("legacy")?.nextMinTokens, undefined);
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevPaseoHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = prevPaseoHome;
    rmSync(tempHome, { recursive: true, force: true });
  }
});

test("compacts any provider advertising /compact and records notice window data without storing a plugin row", async () => {
  const h = createHarness({ compactInstructions: "keep file paths" });
  try {
    const events: Array<{ byAgent: Record<string, any[]> }> = [];
    const cleanup = await h.callSubscription(compactAutoWindowsWatch.name, {}, {
      push: async (event: (typeof events)[number]) => {
        events.push(event);
      },
    });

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
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(h.sent.length, 1);
    assert.equal(h.sent[0].text, "/compact keep file paths");
    assert.match((h.sent[0].options as { messageId?: string }).messageId ?? "", /^auto-compact:/);
    assert.equal(h.appended.length, 0);
    const window = events.at(-1)?.byAgent.a1?.[0];
    assert.equal(window?.endedAt, null);
    assert.deepEqual(window?.notice, {
      tokens: 260_000,
      threshold: 250_000,
      source: "window",
      provider: "claude",
      model: "claude-opus-5-5",
    });

    const status = await h.callStatus(true);
    assert.equal(status.agents[0].supportsCompact, true);
    assert.equal(status.agents[0].threshold, 250_000);
    assert.equal(status.recentEvents[0].action, "compacted");
    if (typeof cleanup === "function") cleanup();
  } finally {
    h.dispose();
  }
});

test("per-thread toggle metadata disables auto-compact for only that chat", async () => {
  const h = createHarness();
  try {
    h.agents.set("off", {
      id: "off",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Life thread",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      metadata: { [AUTO_COMPACT_DISABLED_METADATA_KEY]: true },
      commands: [{ name: "/compact", kind: "command" }],
    });
    h.agents.set("on", {
      id: "on",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Project thread",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      commands: [{ name: "/compact", kind: "command" }],
    });

    await h.fireTurnAfter("off");
    await h.fireTurnAfter("on");
    assert.deepEqual(h.sent.map((item) => item.id), ["on"]);

    const status = await h.callStatus(true);
    const offStatus = status.agents.find((agent: any) => agent.id === "off");
    assert.equal(offStatus.threshold, null);
    assert.equal(offStatus.thresholdSource, "off");

    // Turning the chat back on (null removes the metadata key) resumes compaction.
    h.agents.get("off")!.metadata = {};
    await h.fireTurnAfter("off", "completed", "t-2");
    assert.deepEqual(h.sent.map((item) => item.id), ["on", "off"]);
  } finally {
    h.dispose();
  }
});

test("per-chat threshold metadata overrides the global limit for only that chat", async () => {
  const h = createHarness();
  try {
    h.agents.set("low", {
      id: "low",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Low-limit chat",
      usedTokens: 190_000,
      maxTokens: 1_000_000,
      metadata: { [AUTO_COMPACT_THRESHOLD_METADATA_KEY]: 180_000 },
      commands: [{ name: "/compact", kind: "command" }],
    });
    h.agents.set("normal", {
      id: "normal",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Normal chat",
      usedTokens: 190_000,
      maxTokens: 1_000_000,
      commands: [{ name: "/compact", kind: "command" }],
    });

    await h.fireTurnAfter("low");
    await h.fireTurnAfter("normal");
    assert.deepEqual(h.sent.map((item) => item.id), ["low"]);

    const status = await h.callStatus(true, false, "low");
    assert.equal(status.agents.length, 1);
    const diagnostic = status.agents[0];
    assert.equal(diagnostic.threshold, 180_000);
    assert.equal(diagnostic.thresholdSource, "thread");
    assert.equal(diagnostic.matchedRule, `metadata:${AUTO_COMPACT_THRESHOLD_METADATA_KEY}`);
    assert.equal(typeof diagnostic.lastCompactedAt, "number");
    assert.equal(diagnostic.awaitingShrinkFrom, 190_000);
    assert.equal(diagnostic.cooldownUntil, diagnostic.lastCompactedAt + 15 * 60_000);
  } finally {
    h.dispose();
  }
});

test("status reports idle compaction confirmations in lastCompactedAt", async () => {
  const h = createHarness();
  try {
    h.agents.set("idle1", {
      id: "idle1",
      provider: "claude",
      model: "claude-opus-5-5",
      title: "Idle compacted chat",
      usedTokens: 120_000,
      maxTokens: 1_000_000,
    });
    const idleDir = path.join(
      process.env.PASEO_HOME!,
      "plugin-data",
      "paseo-auto-compact",
      "idle",
      "agents",
    );
    mkdirSync(idleDir, { recursive: true });
    const confirmedAt = "2026-12-31T16:04:26.047Z";
    writeFileSync(
      path.join(idleDir, "idle1.json"),
      JSON.stringify({ lastConfirmedCompactAt: confirmedAt }),
      "utf8",
    );
    const status = await h.callStatus(false, false, "idle1");
    assert.equal(status.agents.length, 1);
    assert.equal(status.agents[0].lastCompactedAt, Date.parse(confirmedAt));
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

test("skips held agents and dry-run never sends", async () => {
  const h = createHarness();
  try {
    h.agents.set("held", {
      id: "held",
      provider: "claude",
      model: "opus",
      title: "Held",
      usedTokens: 300_000,
      maxTokens: 1_000_000,
      metadata: {
        [AUTO_COMPACT_HOLD_METADATA_KEY]: {
          "other-plugin": { reason: "owner-hold", scope: "compact" },
        },
      },
      commands: [{ name: "compact", kind: "command" }],
    });
    await h.fireTurnAfter("held");
    assert.equal(h.sent.length, 0);

    h.settingsValues.dryRun = true;
    h.agents.set("observe", {
      id: "observe",
      provider: "claude",
      model: "opus",
      title: "Observe",
      usedTokens: 300_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });
    await h.fireTurnAfter("observe");
    assert.equal(h.sent.length, 0);
    const status = await h.callStatus(false);
    assert.match(status.recentEvents[0].reason, /dry-run/);
  } finally {
    h.dispose();
  }
});

test("skips threshold compaction when another plugin publishes a metadata hold", async () => {
  const h = createHarness();
  try {
    h.agents.set("a1", {
      id: "a1",
      provider: "claude",
      model: "opus",
      title: "held",
      usedTokens: 260_000,
      metadata: {
        [AUTO_COMPACT_HOLD_METADATA_KEY]: {
          "other-plugin": { reason: "owner-hold", scope: "compact" },
        },
      },
      commands: [{ name: "/compact", kind: "command" }],
    });
    await h.fireTurnAfter("a1", "completed", "turn-1");
    assert.equal(h.sent.length, 0);
  } finally {
    h.dispose();
  }
});

test("honors the legacy idle-compact=off label and skips excluded providers", async () => {
  const h = createHarness();
  try {
    h.agents.set("alias", {
      id: "alias",
      provider: "claude",
      model: "opus",
      title: "Alias off",
      usedTokens: 300_000,
      maxTokens: 1_000_000,
      labels: { "idle-compact": "off" },
      commands: [{ name: "compact", kind: "command" }],
    });
    await h.fireTurnAfter("alias");
    assert.equal(h.sent.length, 0);
  } finally {
    h.dispose();
  }
});

test("recognizes only plugin-sent /compact rows as hideable", () => {
  assert.equal(isAutoCompactMessage({ text: "/compact", messageId: "auto-compact:x" }), true);
  assert.equal(
    isAutoCompactMessage({ text: "/compact focus on files", clientMessageId: "auto-compact:y" }),
    true,
  );
  assert.equal(isAutoCompactMessage({ text: "/compact", messageId: "user-1" }), false);
  assert.equal(isAutoCompactMessage({ text: "hello", messageId: "auto-compact:x" }), false);
});

test("compaction marker data and labels match Paseo's native marker", () => {
  assert.equal(compactionMarkerLabel(compactionMarkerDataFromItem({ status: "loading" })), "Compacting...");
  assert.equal(
    compactionMarkerLabel(compactionMarkerDataFromItem({ status: "completed" })),
    "Context compacted",
  );
  assert.equal(
    compactionMarkerLabel(
      compactionMarkerDataFromItem({ status: "completed", trigger: "auto" }),
    ),
    "Context automatically compacted",
  );
  assert.equal(
    compactionMarkerLabel(
      compactionMarkerDataFromItem({ status: "completed", trigger: "manual" }),
    ),
    "Context manually compacted",
  );
  assert.equal(
    compactionMarkerLabel(
      compactionMarkerDataFromItem({ status: "completed", preTokens: 289_400 }),
    ),
    "Context compacted (289K tokens)",
  );
  assert.deepEqual(compactionMarkerDataFromItem({ status: "completed" }), {
    status: "completed",
    trigger: null,
    preTokens: null,
  });
});

test("matches compaction timestamps only inside auto-compact windows", () => {
  const windows = [{ startedAt: 100_000, endedAt: 130_000 }];
  assert.equal(isWithinAutoCompactWindow(99_000, windows), true);
  assert.equal(isWithinAutoCompactWindow(95_000, windows), true);
  assert.equal(isWithinAutoCompactWindow(94_000, windows), false);
  assert.equal(isWithinAutoCompactWindow(120_000, windows), true);
  assert.equal(isWithinAutoCompactWindow(131_000, windows), true);
  assert.equal(isWithinAutoCompactWindow(131_500, windows), false);
  assert.equal(isWithinAutoCompactWindow(120_000, []), false);

  const notice = {
    tokens: 289_000,
    threshold: 250_000,
    source: "window" as const,
    provider: "opencode",
    model: "deepseek-v4",
  };
  assert.deepEqual(findAutoCompactWindow(120_000, [{ ...windows[0], notice }])?.notice, notice);
  assert.equal(findAutoCompactWindow(200_000, [{ ...windows[0], notice }]), undefined);

  const open = [{ startedAt: 1_000, endedAt: null }];
  assert.equal(isWithinAutoCompactWindow(1_000 + 15 * 60_000, open), true);
  assert.equal(isWithinAutoCompactWindow(1_000 + 15 * 60_000 + 1, open), false);

  // A stale late close cannot widen the window past the open bound.
  const stale = [{ startedAt: 1_000, endedAt: 1_000 + 30 * 60_000 }];
  assert.equal(isWithinAutoCompactWindow(1_000 + 20 * 60_000, stale), false);
  assert.equal(isWithinAutoCompactWindow(1_000 + 15 * 60_000 + 1_000, stale), true);
  assert.deepEqual(historicalNoticeAutoCompactWindow(1_000), {
    startedAt: 1_000,
    endedAt: 1_000 + 2 * 60_000,
  });
});

test("publishes auto-compact windows and closes them on the /compact turn", async () => {
  const h = createHarness();
  try {
    const events: Array<{
    byAgent: Record<string, Array<{ startedAt: number; endedAt: number | null; notice?: any }>>;
  }> = [];
    const cleanup = await h.callSubscription(compactAutoWindowsWatch.name, {}, {
      push: async (event: (typeof events)[number]) => {
        events.push(event);
      },
    });
    assert.deepEqual(events.at(-1), { byAgent: {} });

    h.agents.set("a1", {
      id: "a1",
      provider: "opencode",
      model: "deepseek-v4",
      title: "Window chat",
      usedTokens: 289_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });

    await h.fireTurnAfter("a1", "completed", "turn-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    const windows = events.at(-1)?.byAgent.a1;
    assert.equal(windows?.length, 1);
    assert.equal(typeof windows?.[0].startedAt, "number");
    assert.equal(windows?.[0].endedAt, null);
    assert.equal(windows?.[0].notice.tokens, 289_000);
    assert.equal(windows?.[0].notice.threshold, 250_000);
    assert.equal(windows?.[0].notice.source, "window");

    const agent = h.agents.get("a1")!;
    agent.usedTokens = 140_000;
    agent.tailEntries = [{ turnId: "compact-1", item: { type: "user_message", text: "/compact" } }];
    await h.fireTurnAfter("a1", "completed", "compact-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const closed = events.at(-1)?.byAgent.a1?.[0];
    assert.equal(typeof closed?.endedAt, "number");
    assert.ok((closed?.endedAt ?? 0) >= (closed?.startedAt ?? Infinity));
    if (typeof cleanup === "function") cleanup();
  } finally {
    h.dispose();
  }
});

test("closes an open auto-compact window even when auto-compact is disabled before the /compact turn", async () => {
  const h = createHarness();
  try {
    const events: Array<{
    byAgent: Record<string, Array<{ startedAt: number; endedAt: number | null; notice?: any }>>;
  }> = [];
    const cleanup = await h.callSubscription(compactAutoWindowsWatch.name, {}, {
      push: async (event: (typeof events)[number]) => {
        events.push(event);
      },
    });
    h.agents.set("a1", {
      id: "a1",
      provider: "opencode",
      model: "deepseek-v4",
      title: "Disabled mid-compact chat",
      usedTokens: 289_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });

    await h.fireTurnAfter("a1", "completed", "turn-1");
    const opened = events.at(-1)?.byAgent.a1?.[0];
    assert.equal(opened?.endedAt, null);

    h.settingsValues.enabled = false;
    const agent = h.agents.get("a1")!;
    agent.usedTokens = 140_000;
    agent.tailEntries = [{ turnId: "compact-1", item: { type: "user_message", text: "/compact" } }];
    await h.fireTurnAfter("a1", "completed", "compact-1");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const closed = events.at(-1)?.byAgent.a1?.[0];
    assert.equal(typeof closed?.endedAt, "number");
    assert.equal(h.sent.length, 1);
    if (typeof cleanup === "function") cleanup();
  } finally {
    h.dispose();
  }
});

test("does not record an auto-compact window when timeline notices are off", async () => {
  const h = createHarness({ showTimelineNotice: false });
  try {
    const events: Array<{ byAgent: Record<string, unknown> }> = [];
    const cleanup = await h.callSubscription(compactAutoWindowsWatch.name, {}, {
      push: async (event: { byAgent: Record<string, unknown> }) => {
        events.push(event);
      },
    });

    h.agents.set("a1", {
      id: "a1",
      provider: "opencode",
      model: "deepseek-v4",
      title: "No notice chat",
      usedTokens: 289_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });

    await h.fireTurnAfter("a1", "completed", "turn-1");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(h.sent.length, 1);
    assert.equal(h.appended.length, 0);
    assert.deepEqual(events.at(-1), { byAgent: {} });
    if (typeof cleanup === "function") cleanup();
  } finally {
    h.dispose();
  }
});

test("streams showCompactMessage setting and pushes changes", async () => {
  assert.equal(DEFAULT_AUTO_COMPACT_SETTINGS.showCompactMessage, false);
  const h = createHarness({ showCompactMessage: true });
  try {
    const events: Array<{ showCompactMessage: boolean }> = [];
    const cleanup = await h.callSubscription(
      compactClientSettingsWatch.name,
      {},
      {
        push: async (event: { showCompactMessage: boolean }) => {
          events.push(event);
        },
      },
    );
    assert.deepEqual(events, [{ showCompactMessage: true }]);

    h.settingsValues.showCompactMessage = false;
    await h.notifySettingsChanged();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(events, [
      { showCompactMessage: true },
      { showCompactMessage: false },
    ]);

    if (typeof cleanup === "function") cleanup();
  } finally {
    h.dispose();
  }
});

test("deduplicates concurrent turn.after runs while readConfig is pending", async () => {
  const h = createHarness();
  try {
    h.agents.set("race", {
      id: "race",
      provider: "claude",
      model: "opus",
      title: "Race",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });

    let release!: () => void;
    h.setReadGate(new Promise<void>((r) => { release = r; }));

    const p1 = h.fireTurnAfter("race", "completed", "t-1");
    const p2 = h.fireTurnAfter("race", "completed", "t-2");
    release();
    await Promise.all([p1, p2]);

    assert.equal(h.sent.length, 1);
  } finally {
    h.dispose();
  }
});

test("compacts again if an archived agent is later restored", async () => {
  const h = createHarness();
  try {
    h.agents.set("restored", {
      id: "restored",
      provider: "claude",
      model: "opus",
      title: "Restored",
      usedTokens: 260_000,
      maxTokens: 1_000_000,
      commands: [{ name: "compact", kind: "command" }],
    });

    await h.fireArchiveAfter("restored");
    await h.fireTurnAfter("restored", "completed", "t-after-restore");

    assert.equal(h.sent.length, 1);
  } finally {
    h.dispose();
  }
});

test("compactClientSettingsWatch delivers changes made during startup read", async () => {
  const h = createHarness({ showCompactMessage: true });
  try {
    let release!: () => void;
    h.setReadGate(new Promise<void>((r) => { release = r; }));

    const events: Array<{ showCompactMessage: boolean }> = [];
    const subPromise = h.callSubscription(
      compactClientSettingsWatch.name,
      {},
      {
        push: async (event: { showCompactMessage: boolean }) => {
          events.push(event);
        },
      },
    );

    h.settingsValues.showCompactMessage = false;
    await h.notifySettingsChanged("r-startup");
    release();

    const cleanup = await subPromise;
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(events.at(-1)?.showCompactMessage, false);
    if (typeof cleanup === "function") cleanup();
  } finally {
    h.dispose();
  }
});

test("installCompactMessageHider folds a /compact turn into one user-message row", () => {
  const transformers: Record<string, any> = {};

  const mockClient: any = {
    addTimelineTransformer: (registration: any) => {
      transformers[registration.query.itemType] = registration;
      return () => {};
    },
    subscribe: () => {
      const cancel: any = () => {};
      cancel.ready = Promise.resolve();
      cancel.release = async () => {};
      return cancel;
    },
  };

  const stop = installCompactMessageHider(mockClient);
  const message = (text: string, messageId: string) =>
    transformers.user_message.transform({ item: { type: "user_message", text, messageId } });
  const marker = (trigger?: string) =>
    transformers.compaction.transform({
      item: { type: "compaction", status: "completed", ...(trigger ? { trigger } : {}) },
    });

  assert.deepEqual(message("/compact", "auto-compact:x").items[0].data, { auto: true });
  assert.deepEqual(message("/compact", "user-1").items[0].data, { auto: false });
  assert.equal(message("/compaction notes", "user-2"), undefined);
  assert.deepEqual(marker("manual"), { items: [] });
  assert.deepEqual(marker(), { items: [] }); // OpenCode 2 sends no trigger
  assert.equal(marker("auto").items.length, 1);
  stop();
});

test("installCompactMessageHider ignores late events after cleanup", () => {
  let activeTransformers = 0;
  let listener: ((event: { showCompactMessage: boolean }) => void) | null = null;
  let released = false;

  const mockClient: any = {
    addTimelineTransformer: () => {
      activeTransformers += 1;
      return () => {
        activeTransformers -= 1;
      };
    },
    subscribe: (_contract: unknown, _input: unknown, onEvent: (e: { showCompactMessage: boolean }) => void) => {
      listener = onEvent;
      const cancel: any = () => {
        released = true;
      };
      cancel.ready = Promise.resolve();
      cancel.release = async () => {
        released = true;
      };
      return cancel;
    },
  };

  const stop = installCompactMessageHider(mockClient);
  assert.equal(activeTransformers, 2);
  stop();
  assert.equal(released, true);
  assert.equal(activeTransformers, 0);

  (listener as ((e: { showCompactMessage: boolean }) => void) | null)?.({ showCompactMessage: false });
  assert.equal(activeTransformers, 0);
});
