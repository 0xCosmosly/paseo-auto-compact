import type { AutoCompactSettings } from "./settings";
import { formatTokensExact, parseTokenInput } from "./threshold";

export type RuleRow = { id?: string; key: string; value: string };

let ruleIdCounter = 0;

export function newRuleRow(key = "", value = ""): RuleRow {
  ruleIdCounter += 1;
  return { id: `rule-${ruleIdCounter}`, key, value };
}

export type SettingsDraft = {
  maxThresholdCap: string;
  windowPercent: string;
  defaultThreshold: string;
  cooldownMinutes: string;
  retryDeltaTokens: string;
  modelLimits: RuleRow[];
  providerLimits: RuleRow[];
  excludedProviders: string;
  forceCompactProviders: string;
  compactInstructions: string;
  minContextTokens: string;
  ttlMinutes: RuleRow[];
  marginMinutes: string;
  minIdleMinutes: string;
  maxIdleMinutes: string;
  idleCooldownMinutes: string;
  quotaCommand: string;
  archiveAfterMinutes: string;
};

export type DraftField = keyof SettingsDraft;

export type DraftErrorKey =
  | "errMaxThresholdCap"
  | "errWindowPercent"
  | "errDefaultThreshold"
  | "errCooldownMinutes"
  | "errRetryDeltaTokens"
  | "errMinContextTokens"
  | "errMarginMinutes"
  | "errMinIdleMinutes"
  | "errMaxIdleMinutes"
  | "errIdleCooldownMinutes"
  | "errArchiveAfterMinutes"
  | "errRuleKeyRequired"
  | "errRuleValueRequired"
  | "errRuleKeyInvalid"
  | "errRuleDuplicate"
  | "errRuleTokenInvalid"
  | "errRuleTtlWhole"
  | "errRuleTtlRange";

export type DraftError = {
  key: DraftErrorKey;
  params?: Record<string, string | number>;
};

export type DraftValidation =
  | { ok: true; value: AutoCompactSettings; errors: Partial<Record<DraftField, DraftError>>; firstError: null }
  | { ok: false; value: null; errors: Partial<Record<DraftField, DraftError>>; firstError: DraftError };

export function rowsFromMap(
  map: Readonly<Record<string, number>>,
  format: (n: number) => string,
): RuleRow[] {
  return Object.entries(map).map(([key, value]) => newRuleRow(key, format(value)));
}

export function draftFromSettings(values: AutoCompactSettings): SettingsDraft {
  const tokenRows = (map: Readonly<Record<string, number>>) => rowsFromMap(map, formatTokensExact);
  return {
    maxThresholdCap: formatTokensExact(values.maxThresholdCap),
    windowPercent: String(values.windowPercent),
    defaultThreshold: formatTokensExact(values.defaultThreshold),
    cooldownMinutes: String(values.cooldownMinutes),
    retryDeltaTokens:
      values.retryDeltaTokens === 0 ? "0" : formatTokensExact(values.retryDeltaTokens),
    modelLimits: tokenRows(values.modelLimits),
    providerLimits: tokenRows(values.providerLimits),
    excludedProviders: values.excludedProviders.join(", "),
    forceCompactProviders: values.forceCompactProviders.join(", "),
    compactInstructions: values.compactInstructions,
    minContextTokens: formatTokensExact(values.minContextTokens),
    ttlMinutes: rowsFromMap(values.ttlMinutes, (n) => String(n)),
    marginMinutes: String(values.marginMinutes),
    minIdleMinutes: String(values.minIdleMinutes),
    maxIdleMinutes: String(values.maxIdleMinutes),
    idleCooldownMinutes: String(values.idleCooldownMinutes),
    quotaCommand: values.quotaCommand,
    archiveAfterMinutes: String(values.archiveAfterMinutes),
  };
}

export function parseList(text: string): string[] {
  return text
    .split(/[,\n]/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function parseRuleRows(
  rows: readonly RuleRow[],
  mode: "tokens" | "minutes",
): { ok: true; value: Record<string, number> } | { ok: false; error: DraftError } {
  const result = Object.create(null) as Record<string, number>;
  const seen = new Set<string>();
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    const key = row.key.trim();
    const rawValue = row.value.trim();
    if (!key && !rawValue) continue;
    const rowNumber = index + 1;
    if (!key) {
      return { ok: false, error: { key: "errRuleKeyRequired", params: { row: rowNumber } } };
    }
    if (!rawValue) {
      return { ok: false, error: { key: "errRuleValueRequired", params: { row: rowNumber, key } } };
    }
    const lower = key.toLowerCase();
    if (["__proto__", "constructor", "prototype"].includes(lower)) {
      return { ok: false, error: { key: "errRuleKeyInvalid", params: { key } } };
    }
    if (seen.has(lower)) {
      return { ok: false, error: { key: "errRuleDuplicate", params: { key } } };
    }
    seen.add(lower);
    if (mode === "tokens") {
      const value = parseTokenInput(rawValue);
      if (!value || value < 10_000 || value > 10_000_000) {
        return {
          ok: false,
          error: { key: "errRuleTokenInvalid", params: { key, value: rawValue } },
        };
      }
      result[key] = value;
    } else {
      if (!/^\d+$/.test(rawValue)) {
        return { ok: false, error: { key: "errRuleTtlWhole", params: { key } } };
      }
      const value = Number(rawValue);
      if (!Number.isInteger(value) || value < 1 || value > 1_440) {
        return { ok: false, error: { key: "errRuleTtlRange", params: { key } } };
      }
      result[key] = value;
    }
  }
  return { ok: true, value: { ...result } };
}

export function parseRulesSafe(
  rows: readonly RuleRow[],
  mode: "tokens" | "minutes",
): { ok: true; value: Record<string, number> } | { ok: false; error: DraftError } {
  return parseRuleRows(rows, mode);
}

function parseIntegerRange(
  raw: string,
  min: number,
  max: number,
): { ok: true; value: number } | { ok: false } {
  const trimmed = raw.trim();
  const n = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) return { ok: false };
  return { ok: true, value: n };
}

function parseTokens(raw: string, min: number, max: number): { ok: true; value: number } | { ok: false } {
  const value = parseTokenInput(raw);
  if (!value || value < min || value > max) return { ok: false };
  return { ok: true, value };
}

/** Validates all draft fields and returns settings merged over `base` when clean. */
export function validateDraft(draft: SettingsDraft, base: AutoCompactSettings): DraftValidation {
  const errors: Partial<Record<DraftField, DraftError>> = {};
  let firstError: DraftError | null = null;
  const fail = (field: DraftField, error: DraftError) => {
    if (!errors[field]) errors[field] = error;
    if (!firstError) firstError = error;
  };

  const cap = parseTokens(draft.maxThresholdCap, 10_000, 10_000_000);
  if (!cap.ok) fail("maxThresholdCap", { key: "errMaxThresholdCap" });
  const pct = parseIntegerRange(draft.windowPercent, 10, 95);
  if (!pct.ok) fail("windowPercent", { key: "errWindowPercent" });
  const fallback = parseTokens(draft.defaultThreshold, 10_000, 10_000_000);
  if (!fallback.ok) fail("defaultThreshold", { key: "errDefaultThreshold" });
  const cooldown = parseIntegerRange(draft.cooldownMinutes, 0, 10_000);
  if (!cooldown.ok) fail("cooldownMinutes", { key: "errCooldownMinutes" });
  const retryRaw = draft.retryDeltaTokens.trim();
  const retry =
    retryRaw === "0"
      ? ({ ok: true, value: 0 } as const)
      : parseTokens(draft.retryDeltaTokens, 0, 5_000_000);
  if (!retry.ok) fail("retryDeltaTokens", { key: "errRetryDeltaTokens" });
  const models = parseRulesSafe(draft.modelLimits, "tokens");
  if (!models.ok) fail("modelLimits", models.error);
  const providers = parseRulesSafe(draft.providerLimits, "tokens");
  if (!providers.ok) fail("providerLimits", providers.error);
  const minContext = parseTokens(draft.minContextTokens, 1_000, 2_000_000);
  if (!minContext.ok) fail("minContextTokens", { key: "errMinContextTokens" });
  const ttl = parseRulesSafe(draft.ttlMinutes, "minutes");
  if (!ttl.ok) fail("ttlMinutes", ttl.error);
  const margin = parseIntegerRange(draft.marginMinutes, 1, 240);
  if (!margin.ok) fail("marginMinutes", { key: "errMarginMinutes" });
  const minIdle = parseIntegerRange(draft.minIdleMinutes, 1, 1_440);
  if (!minIdle.ok) fail("minIdleMinutes", { key: "errMinIdleMinutes" });
  const maxIdle = parseIntegerRange(draft.maxIdleMinutes, 1, 10_080);
  if (!maxIdle.ok) fail("maxIdleMinutes", { key: "errMaxIdleMinutes" });
  const idleCooldown = parseIntegerRange(draft.idleCooldownMinutes, 0, 1_440);
  if (!idleCooldown.ok) fail("idleCooldownMinutes", { key: "errIdleCooldownMinutes" });
  const archiveAfter = parseIntegerRange(draft.archiveAfterMinutes, 60, 43_200);
  if (!archiveAfter.ok) fail("archiveAfterMinutes", { key: "errArchiveAfterMinutes" });

  if (
    firstError ||
    !cap.ok ||
    !pct.ok ||
    !fallback.ok ||
    !cooldown.ok ||
    !retry.ok ||
    !models.ok ||
    !providers.ok ||
    !minContext.ok ||
    !ttl.ok ||
    !margin.ok ||
    !minIdle.ok ||
    !maxIdle.ok ||
    !idleCooldown.ok ||
    !archiveAfter.ok
  ) {
    const resolvedFirst = firstError ?? Object.values(errors)[0];
    return {
      ok: false,
      value: null,
      errors,
      firstError: resolvedFirst ?? { key: "errMaxThresholdCap" },
    };
  }

  return {
    ok: true,
    errors,
    firstError: null,
    value: {
      ...base,
      maxThresholdCap: cap.value,
      windowPercent: pct.value,
      defaultThreshold: fallback.value,
      cooldownMinutes: cooldown.value,
      retryDeltaTokens: retry.value,
      modelLimits: models.value,
      providerLimits: providers.value,
      excludedProviders: parseList(draft.excludedProviders),
      forceCompactProviders: parseList(draft.forceCompactProviders),
      compactInstructions: draft.compactInstructions.trim(),
      minContextTokens: minContext.value,
      ttlMinutes: ttl.value,
      marginMinutes: margin.value,
      minIdleMinutes: minIdle.value,
      maxIdleMinutes: maxIdle.value,
      idleCooldownMinutes: idleCooldown.value,
      quotaCommand: draft.quotaCommand.trim(),
      archiveAfterMinutes: archiveAfter.value,
    },
  };
}

export function effectiveTriggerMinutes(
  ttlMinutes: number,
  marginMinutes: number,
  minIdleMinutes: number,
): number {
  return Math.max(minIdleMinutes, Math.max(1, ttlMinutes - marginMinutes));
}

export type TtlWarning = "stale-before-trigger" | "ttl-below-margin" | "min-idle-above-ttl" | null;

export type TtlPreview = {
  key: string;
  ttlMinutes: number;
  triggerMinutes: number;
  staleAfterMinutes: number;
  warning: TtlWarning;
};

export function previewTtlRules(input: {
  ttlMinutes: Readonly<Record<string, number>>;
  marginMinutes: number;
  minIdleMinutes: number;
  maxIdleMinutes: number;
}): TtlPreview[] {
  return Object.entries(input.ttlMinutes).map(([key, ttlMinutes]) => {
    const triggerMinutes = effectiveTriggerMinutes(
      ttlMinutes,
      input.marginMinutes,
      input.minIdleMinutes,
    );
    let warning: TtlWarning = null;
    if (ttlMinutes <= input.marginMinutes) {
      warning = "ttl-below-margin";
    } else if (triggerMinutes >= input.maxIdleMinutes) {
      warning = "stale-before-trigger";
    } else if (triggerMinutes >= ttlMinutes) {
      warning = "min-idle-above-ttl";
    }
    return {
      key,
      ttlMinutes,
      triggerMinutes,
      staleAfterMinutes: input.maxIdleMinutes,
      warning,
    };
  });
}
