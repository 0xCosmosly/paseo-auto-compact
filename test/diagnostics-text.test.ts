import { describe, expect, it } from "vitest";
import { uiMessages, type UiTranslate } from "../client/i18n";
import {
  REASON_TRANSLATION_KEYS,
  actionableText,
  capabilityText,
  compactionMarkerText,
  holdsText,
  idleText,
  lastCompactionText,
  nextCompactionText,
  quotaStateText,
  reasonText,
  thresholdLabelText,
} from "../client/diagnostics-text";
import type { IdleSummary } from "../shared/idle-contracts";

function translator(locale: "en" | "pt-BR"): UiTranslate {
  const resources = uiMessages.resources as Record<string, Record<string, string>>;
  const table = resources[locale];
  const fallback = resources.en;
  return ((key: string, options: Record<string, unknown> = {}) => {
    const template = table[key] ?? fallback[key] ?? key;
    return template.replace(/{{(\w+)}}/g, (_, name) => String(options[name] ?? ""));
  }) as unknown as UiTranslate;
}

const idleBase: IdleSummary = {
  agentId: "a1",
  title: "Chat",
  role: "root",
  parentAgentId: null,
  parentTitle: null,
  provider: "opencode",
  model: "deepseek",
  status: "idle",
  background: false,
  contextUsed: 150_000,
  cachedInputTokens: 120_000,
  minContextTokens: 100_000,
  ttlMinutes: 30,
  marginMinutes: 10,
  triggerAgeMinutes: 20,
  idleMinutes: 10,
  nextCompactAt: "2026-12-31T16:20:00.000Z",
  archiveAfterMinutes: 1440,
  archiveAt: null,
  decision: {
    kind: "wait",
    reason: "ttl",
    at: "2026-12-31T16:00:00.000Z",
    fireAt: "2026-12-31T16:20:00.000Z",
  },
  blockers: [],
  recentCompactionAt: null,
  lastRequestedAt: null,
  lastConfirmedCompactAt: null,
  contextBefore: null,
  contextAfter: null,
  lastArchiveAt: null,
  dryRun: false,
  logPath: "/tmp/log",
  children: [],
};

describe("localized diagnostics text", () => {
  const pt = translator("pt-BR");
  const en = translator("en");

  it("defines every reason key in both locales", () => {
    const resources = uiMessages.resources as Record<string, Record<string, string>>;
    for (const key of REASON_TRANSLATION_KEYS) {
      expect(resources.en[key], `en:${key}`).toBeTypeOf("string");
      expect(resources["pt-BR"][key], `pt-BR:${key}`).toBeTypeOf("string");
    }
  });

  it("localizes reasons, status prefixes, and holds", () => {
    expect(reasonText(pt, "quota-hold")).toBe("Cota do provider esgotada");
    expect(reasonText(pt, "status:running")).toBe("Status do chat: rodando");
    expect(reasonText(pt, "archive:parent-busy")).toBe("Agente pai ocupado");
    expect(reasonText(pt, null)).toBe("—");
    expect(holdsText(pt, [])).toBe("Nenhum");
    expect(holdsText(pt, [{ owner: "quota-command", reason: "quota-hold", scope: "compact" }])).toBe(
      "quota-command: Cota do provider esgotada",
    );
  });

  it("localizes idle waits/skips and durations", () => {
    const now = Date.parse("2026-12-31T16:10:00.000Z");
    expect(idleText(pt, idleBase, now)).toMatchObject({
      label: "Compacta em 10m",
      detail: "TTL 30m · dispara com 20m ocioso",
    });
    expect(
      idleText(
        pt,
        {
          ...idleBase,
          decision: { ...idleBase.decision, kind: "skip", reason: "stale", fireAt: null },
          blockers: ["stale"],
        },
        now,
      ),
    ).toMatchObject({
      label: "pulado — Ocioso além da janela obsoleta",
      detail: null,
    });
    expect(
      idleText(
        en,
        {
          ...idleBase,
          decision: { ...idleBase.decision, kind: "skip", reason: "low-context", fireAt: null },
          blockers: ["low-context", "background-work"],
        },
        now,
      ),
    ).toMatchObject({
      label: "skipped — Context below the idle minimum",
      detail: "Background work running",
    });
  });

  it("localizes quota provider states", () => {
    expect(quotaStateText(en, "over_pace")).toBe("over pace");
    expect(quotaStateText(pt, "exhausted")).toBe("esgotada");
    expect(quotaStateText(pt, "unknown_state")).toBe("unknown_state");
  });

  it("localizes compaction marker labels", () => {
    expect(
      compactionMarkerText(en, { status: "completed", trigger: "auto", preTokens: null }),
    ).toBe("Context automatically compacted");
    expect(
      compactionMarkerText(pt, { status: "completed", trigger: "auto", preTokens: null }),
    ).toBe("Contexto compactado automaticamente");
    expect(
      compactionMarkerText(pt, { status: "completed", trigger: null, preTokens: 5000 }),
    ).toBe("Contexto compactado (5K tokens)");
    expect(compactionMarkerText(pt, { status: "loading", trigger: null, preTokens: null })).toBe(
      "Compactando...",
    );
  });

  it("localizes last compaction, including next-turn semantics", () => {
    const now = 10_000_000;
    expect(
      lastCompactionText(
        pt,
        { at: now - 120_000, source: "idle", before: 352_000, after: 352_000, appliesOnNextTurn: true },
        now,
      ),
    ).toEqual({ label: "há 2m · TTL ocioso", detail: "352k · aplica no próximo turno" });
    expect(lastCompactionText(en, null, now).label).toBe("No auto-compactions recorded.");
  });

  it("localizes next compaction, threshold source, capability, and actions", () => {
    expect(
      nextCompactionText(pt, {
        threshold: 367_000,
        usedTokens: 117_000,
        compactMode: "command",
        awaitingShrinkFrom: null,
        cooldownUntil: null,
        retryDeltaTokens: 33_000,
        now: 1_000,
      }),
    ).toBe("250k abaixo do disparo");
    expect(
      nextCompactionText(pt, {
        threshold: 367_000,
        usedTokens: 400_000,
        compactMode: "command",
        awaitingShrinkFrom: null,
        cooldownUntil: 61_000,
        retryDeltaTokens: 33_000,
        now: 1_000,
      }),
    ).toBe("Em cooldown · 1m restante");
    expect(thresholdLabelText(pt, 367_000, "model", "deepseek")).toBe(
      "367k · regra de modelo “deepseek”",
    );
    expect(thresholdLabelText(pt, null, "off")).toBe("desligado");
    expect(capabilityText(pt, "forced", null)).toEqual({
      label: "/compact forçado",
      detail: "Tenta /compact mesmo se o provider não anunciar.",
    });
  });

  it("localizes actionable badge selection", () => {
    expect(
      actionableText(pt, {
        holds: [{ owner: "quota-command", reason: "quota-hold", scope: "compact" }],
        idle: idleBase,
      }),
    ).toEqual({ badge: "Cota do provider esgotada", tone: "danger" });
    expect(actionableText(en, { holds: [], idle: idleBase })).toBeNull();
  });
});
