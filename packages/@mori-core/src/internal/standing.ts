/**
 * Decides whether a host may receive its token, from the records that claim its address.
 *
 * Records of other addresses never come here, so nothing about them can refuse a request
 * to this one.
 *
 * @module
 */

/** A record that claims the address, and whether the process it names runs now. */
export interface Claim {
  /** Whether this is the record of the host the request is for. */
  readonly mine: boolean;
  /** `unknown` when the system did not say, which is no reason to trust or to rule out. */
  readonly process: "runs" | "gone" | "unknown";
}

/**
 * Whether the host of the `mine` claim stands.
 *
 * `contested` means that another running host claims the address, so one of the two would
 * receive the other's token.
 */
export const judge = (
  claims: ReadonlyArray<Claim>,
): "stands" | "gone" | "contested" | "unknown" => {
  const own = new Set(claims.flatMap(({ mine, process }) => (mine ? [process] : [])));

  if (!own.has("runs")) {
    return own.has("unknown") ? "unknown" : "gone";
  }
  const running = claims.filter(({ process }) => process === "runs");

  if (running.length > 1) {
    return "contested";
  }

  return claims.some(({ process }) => process === "unknown") ? "unknown" : "stands";
};
