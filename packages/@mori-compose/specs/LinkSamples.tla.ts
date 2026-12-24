/**
 * The samples a link keeps while cells of other engines read them.
 *
 * A link commits a new sample whenever its source moves, whatever its notebook runs
 * meanwhile. A segment that reads the link's name chooses the sample the name holds,
 * opens its engine, stages the sample's blob for the bridge, and records the revision its
 * cells read once they complete. The link drops each older sample nothing reads, which
 * releases its blob. A client relies on both sides: a cell loads the sample its run chose,
 * and a composite that links this notebook traces a result through the sample it read.
 *
 * @covers packages/@mori-compose/src/Links.ts#install cb1137f5ee20b7af
 * @covers packages/@mori-compose/src/Links.ts#trim 45f49b9456a1dc47
 * @covers packages/@mori-compose/src/Links.ts#make.read 261872781ca4d29f
 * @covers packages/@mori-compose/src/Coordinator.ts#segment 7a6dacd510702d85
 * @covers packages/@mori-compose/src/Coordinator.ts#evaluate 3d6a59dc2e3e4be9
 * @covers packages/@mori-compose/src/Results.ts#make 6a461d67408c73e4
 * @bounds one link with one name, two newer source revisions, one reader cell run twice
 * @omits samples of equal bytes, which share a blob the spool pins once per owner, and
 * the samples of links that ended, which `pastOf` filters by the same `read`
 * @mutation dropsChoice chosenSampleStaysReadable a segment's choice no longer counts as read
 * @mutation dropsReads readSamplesArePublished a completed result no longer counts as a reader
 * @mutation dropsNewest boundSampleStaysReadable the sample the name holds is dropped unless a result read it
 * @mutation forgetsToWake quietLinkHoldsOnlyWhatIsRead a segment that ends no longer wakes the link
 * @module
 */
const variant = "none" as
  | "none"
  | "dropsChoice"
  | "dropsReads"
  | "dropsNewest"
  | "forgetsToWake";

// The source's revision, and the one the link's name holds. The link has sampled once.
let source = 0;
let bound = 0;
// The samples the link publishes, and the revisions whose blob the spool still has.
let published: ReadonlyArray<number> = [0];
let files: ReadonlyArray<number> = [0];
// The link committed or trimmed, and its release waits for its turn on the spool.
let releasing = false;
let woken = false;
// The segment under way, and the sample it chose for its bridge.
let segment: "none" | "chosen" | "staged" = "none";
let choice: number | "none" = "none";
let segments = 0;
// The revision each retained result read, oldest first.
let results: ReadonlyArray<number> = [];

/** Links' `read`: a result read the sample, a segment chose it, or the name holds it. */
const read = (revision: number) =>
  (variant !== "dropsNewest" && revision === bound) ||
  (variant !== "dropsReads" && results.includes(revision)) ||
  (variant !== "dropsChoice" && choice === revision);

// The source binds the name again, which wakes the link.
export const sourceMoves = () => {
  if (source === 2) {
    return;
  }
  source += 1;
  woken = true;
};

/** refresh(): commits what the source holds now and drops the samples nothing reads. */
export const refresh = () => {
  if (!woken || releasing) {
    return;
  }
  woken = false;
  if (bound < source) {
    bound = source;
    published = [...published, source];
    files = [...files, source];
  }
  published = published.filter(read);
  releasing = true;
};

/** The spool's turn for the link's release, which keeps what the link still publishes. */
export const release = () => {
  if (!releasing) {
    return;
  }
  releasing = false;
  files = files.filter(
    (revision) =>
      published.includes(revision) || (segment === "staged" && choice === revision),
  );
};

/** evaluate(): under the lock, the segment chooses the capture the name holds. */
export const choose = () => {
  if (segment !== "none" || segments === 2) {
    return;
  }
  segments += 1;
  segment = "chosen";
  choice = bound;
};

/** The admission stages the blob, once the engine opened and took the document. */
export const stage = () => {
  if (segment !== "chosen") {
    return;
  }
  segment = "staged";
};

const ends = () => {
  segment = "none";
  choice = "none";
  if (variant !== "forgetsToWake") {
    woken = true;
  }
};

/** The child run completes, and the reader's result records the revision it read. */
export const completes = () => {
  if (segment !== "staged" || choice === "none") {
    return;
  }
  results = [...results, choice];
  ends();
};

/** A cancellation, a refused admission, or a fault ends the segment without a result. */
export const cancels = () => {
  if (segment === "none") {
    return;
  }
  ends();
};

/** Retention forgets the oldest result, and the coordinator wakes the links. */
export const forgets = () => {
  if (results.length === 0) {
    return;
  }
  results = results.slice(1);
  woken = true;
};

// Rules

/** The blob a segment chose is there when its bridge loads it. */
export const chosenSampleStaysReadable = () =>
  choice === "none" || files.includes(choice);

/** The link publishes the sample every retained result read. */
export const readSamplesArePublished = () =>
  results.every((revision) => published.includes(revision));

/** The sample the name holds is published and its blob is there. */
export const boundSampleStaysReadable = () =>
  published.includes(bound) && files.includes(bound);

/** Once the link is quiet, the spool holds only the samples something reads. */
export const quietLinkHoldsOnlyWhatIsRead = () =>
  woken ||
  releasing ||
  segment !== "none" ||
  files.every((revision) => revision === bound || results.includes(revision));

export const stops = () => {
  if (
    source === 2 &&
    segments === 2 &&
    segment === "none" &&
    results.length === 0 &&
    !woken &&
    !releasing
  ) {
    process.exit();
  }
};
