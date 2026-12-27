/**
 * How the state of a cell reads: in words, as one sign, and as a token for styling.
 *
 * Terminals, the auditor and agents' tools say the same of the same state.
 *
 * @example
 * ```ts
 * import * as Words from "@mori/clients/Words";
 *
 * Words.describe(freshness, "live"); // "outdated (edited)"
 * Words.glyph(freshness, "live"); // "✎"
 * ```
 *
 * @module
 */
import * as Freshness from "./Freshness.ts";

/**
 * A short name for the state, such as `current`, `outdated (edited)`, `failed`, or
 * `current, ended`.
 *
 * A failed execution reads as `failed` while it is current, because its result is the
 * error itself, and a skipped or cancelled one as what became of it. A completed result
 * the live runtime does not hold adds its residency.
 */
export function describe(
  freshness: Freshness.Freshness,
  residency?: Freshness.Residency,
): string {
  const state =
    freshness.status === "outdated"
      ? `outdated (${freshness.reason})`
      : freshness.status === "current" &&
          (freshness.outcome === "failed" ||
            freshness.outcome === "skipped" ||
            freshness.outcome === "cancelled")
        ? freshness.outcome
        : freshness.status;

  return residency === undefined || residency === "live"
    ? state
    : `${state}, ${residency}`;
}

/**
 * The glyph clients show for a state: `●`, `○`, `◐`, `✎`, `↻`, `◌`, `▶`, `⧗`, `■`, or
 * `✕`.
 *
 * A result the live runtime does not hold shows `○`.
 */
export function glyph(
  freshness: Freshness.Freshness,
  residency?: Freshness.Residency,
): string {
  switch (freshness.status) {
    case "unexecuted":
      return "◌";
    case "queued":
      return "⧗";
    case "running":
      return "▶";
    case "current":
      if (residency !== undefined && residency !== "live") {
        return "○";
      }
      return freshness.outcome === "failed"
        ? "✕"
        : freshness.outcome === "cancelled"
          ? "■"
          : "●";
    case "outdated":
      if (residency !== undefined && residency !== "live") {
        return "○";
      }
      switch (freshness.reason) {
        case "updated":
          return "◐";
        case "edited":
          return "✎";
        case "replaced":
          return "↻";
      }
  }
}

/**
 * The state as one stable token for styling, such as `current`, `failed`, `edited`, or
 * `ended`.
 *
 * A result the live runtime does not hold uses its residency, and an outdated live one
 * its reason, so each can carry its own color.
 */
export function tone(
  freshness: Freshness.Freshness,
  residency?: Freshness.Residency,
):
  | "unexecuted"
  | "queued"
  | "running"
  | "current"
  | "failed"
  | "cancelled"
  | Freshness.Reason
  | Exclude<Freshness.Residency, "live"> {
  if (residency !== undefined && residency !== "live") {
    return residency;
  }

  if (freshness.status === "outdated") {
    return freshness.reason;
  }

  if (Freshness.isFailed(freshness)) {
    return "failed";
  }

  if (Freshness.isCancelled(freshness)) {
    return "cancelled";
  }

  return freshness.status;
}
