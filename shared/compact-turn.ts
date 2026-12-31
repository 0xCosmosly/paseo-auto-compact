import { z } from "zod";

/** Timeline row that stands in for a `/compact` user message. */
export const COMPACT_TURN_KIND = "auto-compact-turn";

export const compactTurnDataSchema = z.object({ auto: z.boolean() });

export type CompactTurnData = z.infer<typeof compactTurnDataSchema>;
