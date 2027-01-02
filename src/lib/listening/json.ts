/** Small guards for reading untyped API responses. */
export type JsonRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is JsonRecord => typeof value === "object" && value !== null;

/** The value when it's a string, otherwise "". */
export const asText = (value: unknown): string => (typeof value === "string" ? value : "");
