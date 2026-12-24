/**
 * Decides which scan of the discovery records may vouch for a request.
 *
 * A scan reads each record at some moment after it starts, so a scan that was already
 * under way when a request arrived can still name a host that stopped before the request.
 * Scans are numbered in the order they start, and {@link needed} names the first one that
 * is new enough for a request.
 *
 * @module
 */

/** The scans of one gateway, by number. */
export interface Scans {
  /** The last scan that started, 0 before the first. */
  readonly started: number;
  /** The last scan that finished, 0 before the first. */
  readonly finished: number;
  /** The last scan that had started when a request to a host failed. */
  readonly doubted: number;
}

/** No scan yet. */
export const none: Scans = { started: 0, finished: 0, doubted: 0 };

/** The next scan starts. */
export const start = (scans: Scans): Scans => ({
  ...scans,
  started: scans.started + 1,
});

/** The last scan that started finished. */
export const finish = (scans: Scans): Scans => ({ ...scans, finished: scans.started });

/** A request to a host failed, so no scan that started before now vouches for one. */
export const doubt = (scans: Scans): Scans => ({ ...scans, doubted: scans.started });

/**
 * The first scan that vouches for a request that arrives now.
 *
 * A `write` needs a scan that starts after it. A `read` takes the last finished scan while
 * that is `recent`, and otherwise the next one to finish.
 */
export const needed = (
  scans: Scans,
  use: "read" | "write",
  recent: boolean,
): number => {
  if (use === "write") {
    return scans.started + 1;
  }

  return recent && scans.finished > scans.doubted
    ? scans.finished
    : Math.max(scans.finished, scans.doubted) + 1;
};
