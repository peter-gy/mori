/**
 * Decides whether a host that a scan of the discovery records found still stands.
 *
 * A host removes its record before it closes its port, and one that crashes leaves its
 * record with a process that is gone. A record that appeared since the scan can claim the
 * same address. So the files listed now and the processes that run now say whether a scan
 * still describes an address, and a file the scan never saw asks for another scan.
 *
 * @module
 */

/** A record as a scan read it. */
export interface Claim {
  /** Names the record's file as the scan saw it, so a file that changed is another one. */
  readonly file: string;
  readonly url: string;
  readonly pid: number;
}

/** What a scan read: every file it saw, and the records whose process it checked. */
export interface Scan<C extends Claim> {
  readonly files: ReadonlyArray<string>;
  readonly claims: ReadonlyArray<C>;
}

/**
 * Whether `claim` may receive its token now.
 *
 * `unseen` asks for another scan, and `contested` means that another running host claims
 * the address, so one of the two would receive the other's token.
 */
export const judge = (
  scan: Scan<Claim>,
  claim: Claim,
  listed: ReadonlyArray<string>,
  runs: (pid: number) => boolean,
): "stands" | "gone" | "contested" | "unseen" => {
  if (listed.some((file) => !scan.files.includes(file))) {
    return "unseen";
  }
  const stands = ({ file, pid }: Claim) => listed.includes(file) && runs(pid);

  if (!stands(claim)) {
    return "gone";
  }

  return scan.claims.some(
    (other) => other.file !== claim.file && other.url === claim.url && stands(other),
  )
    ? "contested"
    : "stands";
};
