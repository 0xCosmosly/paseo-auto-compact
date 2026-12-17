import { z } from "zod";

export const COMPACTION_MARKER_KIND = "auto-compact-marker";

export const compactionMarkerDataSchema = z.object({
  status: z.enum(["loading", "completed"]),
  trigger: z.enum(["auto", "manual"]).nullable(),
  preTokens: z.number().nullable(),
});

export type CompactionMarkerData = z.infer<typeof compactionMarkerDataSchema>;

export function compactionMarkerDataFromItem(input: {
  status: "loading" | "completed";
  trigger?: "auto" | "manual";
  preTokens?: number;
}): CompactionMarkerData {
  return {
    status: input.status,
    trigger: input.trigger ?? null,
    preTokens:
      typeof input.preTokens === "number" && Number.isFinite(input.preTokens)
        ? input.preTokens
        : null,
  };
}

export function compactionMarkerLabel(data: CompactionMarkerData): string {
  if (data.status === "loading") return "Compacting...";
  if (data.trigger === "auto") return "Context automatically compacted";
  if (data.trigger === "manual") return "Context manually compacted";
  if (data.preTokens !== null && data.preTokens > 0) {
    return `Context compacted (${Math.round(data.preTokens / 1000)}K tokens)`;
  }
  return "Context compacted";
}
