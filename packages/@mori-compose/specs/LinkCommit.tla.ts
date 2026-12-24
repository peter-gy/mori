/**
 * A link that binds two names of one source, while the source runs again and again.
 *
 * One cell of the source binds `x`, and a second one reads `x` and binds `y`. A run of the
 * first evaluates both, and a run of the second binds `y` alone. The link reads its names
 * one after the other, so the source can move between two reads. A person reading the
 * composite relies on one version: the samples a link holds were the source's values at
 * one moment, and one run of the source runs their readers once.
 *
 * @covers packages/@mori-compose/src/Links.ts#refresh b304de70ff3b083b
 * @covers packages/@mori-compose/src/Links.ts#make.advance c0ef475305a882e9
 * @covers packages/@mori-compose/src/Links.ts#commit e00f7de3a231b58f
 * @covers packages/@mori-compose/src/Links.ts#install cb1137f5ee20b7af
 * @covers packages/@mori-compose/src/Links.ts#follow 9629edec6c09ca7d
 * @bounds two names, three source runs, each of both names or of the second alone
 * @omits the first samples, which `settle` commits by the same reads and the same check,
 * and a stream that lags its source, since a read of an older revision is refused
 * @mutation skipsCheck samplesAreOneVersion the commit no longer compares what it read with what the source holds
 * @mutation readsAnyRevision samplesAreOneVersion a read takes the revision the source holds by then, not the one the refresh saw
 * @mutation commitsEachName samplesAreOneVersion a refresh commits a moved name while the source evaluates the other
 * @mutation commitsHeldNames readersRunOncePerRun a refresh commits a name again that did not move
 * @mutation dropsWake linkHoldsTheLatest a wake that finds a refresh under way is lost
 * @module
 */
const variant = "none" as
  | "none"
  | "skipsCheck"
  | "readsAnyRevision"
  | "commitsEachName"
  | "commitsHeldNames"
  | "dropsWake";

type Scope = "both" | "second";

// The source: the version of each name, which cells its run has yet to evaluate, and how
// many runs it began. A name has no value from its cell's plan to its evaluation.
let x = 1;
let y = 1;
let evaluatingX = false;
let evaluatingY = false;
let completing = false;
let runs = 0;
// The link: the samples it holds, and what a refresh under way has read.
let heldX = 1;
let heldY = 1;
let readX = 0;
let readY = 0;
let sawX = 1;
let sawY = 1;
// Where the refresh stands: which names it takes, and whether a wake came meanwhile.
let phase: "idle" | "readsX" | "readsY" | "installs" = "idle";
let takesX = false;
let takesY = false;
let woken = false;
// Observations: the pairs of values the source held between its runs, as x * 10 + y, and
// the reader runs the link asked for since the source's last run began.
const versions: Array<number> = [11];
let asked = 0;

const wake = () => {
  if (variant === "dropsWake" && phase !== "idle") {
    return;
  }
  woken = true;
};

/** A client runs the source, which takes the bindings of the planned cells away. */
export const sourceRuns = (scope: Scope) => {
  if (evaluatingX || evaluatingY || completing || runs === 3) {
    return;
  }
  runs += 1;
  asked = 0;
  evaluatingX = scope === "both";
  evaluatingY = true;
  wake();
};

/** @fair */
export const bindsX = () => {
  if (!evaluatingX) {
    return;
  }
  evaluatingX = false;
  x += 1;
  wake();
};

/** @fair */
export const bindsY = () => {
  if (evaluatingX || !evaluatingY) {
    return;
  }
  evaluatingY = false;
  y += 1;
  versions.push(x * 10 + y);
  completing = true;
  wake();
};

/** The run's own record follows its last value, and wakes the link with nothing new. */
export const completes = () => {
  if (!completing) {
    return;
  }
  completing = false;
  wake();
};

/** refresh(): collects the names that moved, unless the source evaluates one. @fair */
export const refresh = () => {
  if (!woken || phase !== "idle") {
    return;
  }
  woken = false;
  takesX = !evaluatingX && (x !== heldX || variant === "commitsHeldNames");
  takesY = !evaluatingY && (y !== heldY || variant === "commitsHeldNames");
  if (
    (!takesX && !takesY) ||
    (variant !== "commitsEachName" && (evaluatingX || evaluatingY))
  ) {
    return;
  }
  sawX = x;
  sawY = y;
  phase = takesX ? "readsX" : "readsY";
};

/** take(): the source refuses a revision it no longer holds, and the refresh ends. @fair */
export const reads = () => {
  if (phase === "readsX") {
    if (evaluatingX) {
      phase = "idle";
      return;
    }
    readX = x;
    phase = takesY ? "readsY" : "installs";
  } else if (phase === "readsY") {
    if (evaluatingY) {
      phase = "idle";
      return;
    }
    readY = y;
    phase = "installs";
  }
};

/** install(): commits every sample when the source still holds each of them. @fair */
export const installs = () => {
  if (phase !== "installs") {
    return;
  }
  phase = "idle";
  const current =
    (!takesX || (!evaluatingX && readX === x)) &&
    (!takesY || (!evaluatingY && readY === y));
  if (variant !== "skipsCheck" && !current) {
    return;
  }
  const seen = (!takesX || readX === sawX) && (!takesY || readY === sawY);
  if (variant !== "readsAnyRevision" && variant !== "skipsCheck" && !seen) {
    return;
  }
  heldX = takesX ? readX : heldX;
  heldY = takesY ? readY : heldY;
  asked += 1;
};

// Rules

/** The samples a link holds were the source's values at one moment. */
export const samplesAreOneVersion = () => versions.includes(heldX * 10 + heldY);

/** One run of the source has the link ask for one run of the readers. */
export const readersRunOncePerRun = () => asked <= 1;

const holdsTheLatest = () => evaluatingX || evaluatingY || (heldX === x && heldY === y);

/**
 * A link that lags a quiet source comes to hold what the source holds.
 *
 * @leadsTo holdsTheLatest
 */
export const linkHoldsTheLatest = () => !holdsTheLatest();

export const stops = () => {
  const quiet = !evaluatingX && !evaluatingY && !completing;
  if (runs === 3 && quiet && !woken && phase === "idle") {
    process.exit();
  }
};
