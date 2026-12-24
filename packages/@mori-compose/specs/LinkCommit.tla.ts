/**
 * A link that binds two names of one source, while the source runs again and again.
 *
 * One cell of the source binds `x`, and a second one reads `x` and binds `y`. A run of the
 * first evaluates both, and a run of the second binds `y` alone. The link reads its names
 * one after the other, so the source can move between two reads. A person reading the
 * composite relies on one version: the samples a link holds were the source's values at
 * one moment, one run of the source runs their readers once, and a source that failed a
 * read and then stays quiet is read again once it answers.
 *
 * @covers packages/@mori-compose/src/Links.ts#refresh 2f3698484eb5d485
 * @covers packages/@mori-compose/src/Links.ts#make.advance abf1528887140a44
 * @covers packages/@mori-compose/src/Links.ts#commit 08941d26420d0019
 * @covers packages/@mori-compose/src/Links.ts#install 06b1d2a0c258525f
 * @covers packages/@mori-compose/src/Links.ts#follow 2d7c23594ec187a0
 * @covers packages/@mori-compose/src/Links.ts#later bff87274779fb5bd
 * @bounds two names, three source runs, each of both names or of the second alone, two
 * failed reads
 * @omits the first samples, which `settle` commits by the same reads and the same check,
 * a stream that lags its source, since a read of an older revision is refused, a name the
 * link can't take at all, whose old sample then stays beside newer ones, and how long a
 * retry waits, which is 30 seconds at most
 * @mutation skipsCheck samplesAreOneVersion the commit no longer compares what it read with what the source holds
 * @mutation readsAnyRevision samplesAreOneVersion a read takes the revision the source holds by then, not the one the refresh saw
 * @mutation commitsEachName samplesAreOneVersion a refresh commits a moved name while the source evaluates the other
 * @mutation commitsHeldNames readersRunOncePerRun a refresh commits a name again that did not move
 * @mutation commitsTheRest samplesAreOneVersion a failed read of one name leaves the other to be committed alone
 * @mutation givesUp failedReadIsMadeUp the link stops reading after its second failure
 * @mutation dropsWake linkHoldsTheLatest a wake that finds a refresh under way is lost
 * @module
 */
const variant = "none" as
  | "none"
  | "skipsCheck"
  | "readsAnyRevision"
  | "commitsEachName"
  | "commitsHeldNames"
  | "commitsTheRest"
  | "givesUp"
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
let sawX = 0;
let sawY = 0;
// Where the refresh stands: which names it takes, and whether a wake came meanwhile.
let phase: "idle" | "readsX" | "readsY" | "installs" = "idle";
let takesX = false;
let takesY = false;
let woken = false;
// How many reads failed, and whether the link is due to try again.
let failures = 0;
let retrying = false;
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

/** A refresh ends, and what it read is of no use to the next one. */
const ends = () => {
  phase = "idle";
  takesX = false;
  takesY = false;
  readX = 0;
  readY = 0;
  sawX = 0;
  sawY = 0;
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
  const movedX = !evaluatingX && (x !== heldX || variant === "commitsHeldNames");
  const movedY = !evaluatingY && (y !== heldY || variant === "commitsHeldNames");
  if (
    (!movedX && !movedY) ||
    (variant !== "commitsEachName" && (evaluatingX || evaluatingY))
  ) {
    return;
  }
  takesX = movedX;
  takesY = movedY;
  sawX = x;
  sawY = y;
  phase = takesX ? "readsX" : "readsY";
};

/** take(): the source refuses a revision it no longer holds, and the refresh ends. @fair */
export const reads = () => {
  if (phase === "readsX") {
    if (evaluatingX) {
      ends();
      return;
    }
    readX = x;
    phase = takesY ? "readsY" : "installs";
  } else if (phase === "readsY") {
    if (evaluatingY) {
      ends();
      return;
    }
    readY = y;
    phase = "installs";
  }
};

/** The source fails the read, as a host that is overloaded does. */
export const readFails = () => {
  if ((phase !== "readsX" && phase !== "readsY") || failures === 2) {
    return;
  }
  failures += 1;
  if (variant !== "givesUp" || failures < 2) {
    retrying = true;
  }
  if (variant === "commitsTheRest" && takesX && takesY) {
    takesX = phase === "readsY";
    takesY = phase === "readsX";
    phase = takesX ? "installs" : "readsY";
    return;
  }
  ends();
};

/** later(): the wait before another try ends, and wakes the link. @fair */
export const retries = () => {
  if (!retrying) {
    return;
  }
  retrying = false;
  wake();
};

/** install(): commits every sample when the source still holds each of them. @fair */
export const installs = () => {
  if (phase !== "installs") {
    return;
  }
  const current =
    (!takesX || (!evaluatingX && readX === x)) &&
    (!takesY || (!evaluatingY && readY === y));
  if (variant !== "skipsCheck" && !current) {
    ends();
    return;
  }
  const seen = (!takesX || readX === sawX) && (!takesY || readY === sawY);
  if (variant !== "readsAnyRevision" && variant !== "skipsCheck" && !seen) {
    ends();
    return;
  }
  heldX = takesX ? readX : heldX;
  heldY = takesY ? readY : heldY;
  asked += 1;
  ends();
};

// Rules

/** The samples a link holds were the source's values at one moment. */
export const samplesAreOneVersion = () => versions.includes(heldX * 10 + heldY);

/** One run of the source has the link ask for one run of the readers. */
export const readersRunOncePerRun = () => asked <= 1;

const holdsTheLatest = () => evaluatingX || evaluatingY || (heldX === x && heldY === y);

/**
 * What a failed read left out is held once the source answers, although it stays quiet.
 *
 * @leadsTo holdsTheLatest
 */
export const failedReadIsMadeUp = () => failures > 0 && !holdsTheLatest();

/**
 * A link that lags a quiet source comes to hold what the source holds.
 *
 * @leadsTo holdsTheLatest
 */
export const linkHoldsTheLatest = () => !holdsTheLatest();

export const stops = () => {
  const quiet = !evaluatingX && !evaluatingY && !completing;
  if (runs === 3 && quiet && !woken && !retrying && phase === "idle") {
    process.exit();
  }
};
