// The messages that count fixes in the local stats, and the check made on the
// request. Only other message files are imported here, because the file VS
// Code loads first uses it too.
import { parseList } from "./message-parts.js";
import { isCheck } from "./team-messages.js";

/** The most fixes one save counts: well above the flags of any one page. */
export const MAX_COUNTED_CHECKS = 100_000;

export type CountEvent =
  | { readonly kind: "preview" }
  | {
      readonly kind: "saved";
      /** The check of each fix that went in, so a check can come up again. */
      readonly checks: readonly string[];
    };

export interface CountRequest {
  readonly kind: "count";
  readonly id: number;
  readonly folder: string;
  readonly event: CountEvent;
}

export interface CountReply {
  readonly kind: "count-reply";
  readonly id: number;
}

function parseCountEvent(value: unknown): CountEvent | undefined {
  if (typeof value !== "object" || value === null || !("kind" in value)) {
    return undefined;
  }
  const { kind } = value;
  if (kind === "preview") {
    return { kind };
  }
  if (kind !== "saved" || !("checks" in value)) {
    return undefined;
  }
  const checks = parseList(value.checks, MAX_COUNTED_CHECKS, (check) =>
    isCheck(check) ? check : undefined,
  );
  return checks === undefined ? undefined : { kind, checks };
}

export function parseCountRequest(
  value: object,
  id: number,
  folder: string,
): CountRequest | undefined {
  const event = "event" in value ? parseCountEvent(value.event) : undefined;
  return event === undefined ? undefined : { kind: "count", id, folder, event };
}
