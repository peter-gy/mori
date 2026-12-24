/**
 * The numbered files that keep what one agent's `mori agent` calls read, while calls run
 * side by side and stall for any time between two steps.
 *
 * A file is modelled as the list of changes it contains, which is all its content comes
 * from. Each action is one system call: listing the folder, reading a file, linking the
 * next number, listing again, and removing the old files.
 *
 * @covers packages/@mori-agent/src/Local.ts#revisions ce7b386b1c52e7dc
 * @bounds three calls with one change each
 * @omits a call that is killed, which leaves the files as one that stalls for good, drafts, which have names of their own and which no call reads, and changes older
 *   than the 64 a file remembers, which a call would have to stall through to repeat its own
 * @mutation trustsTheLink recordedReadsStay A call that linked a number checks that nothing newer was there.
 * @mutation forgetsItsChange changesOnce A call that finds a newer file looks for its own change in it.
 * @mutation replacesTheFile recordedReadsStay A number is taken once, so no call replaces what another wrote.
 * @mutation removesTheNewest recordedReadsStay Only files older than the call's own are removed.
 * @module
 */
const variant = "none" as
  | "none"
  | "trustsTheLink"
  | "forgetsItsChange"
  | "replacesTheFile"
  | "removesTheNewest";

type Call = "a" | "b" | "c";
type Step = "list" | "read" | "link" | "check" | "clean" | "done";
const calls: ReadonlyArray<Call> = ["a", "b", "c"];

/** The files by number, each as the changes in it. Number 1 is there from the start. */
let files: ReadonlyArray<{ readonly at: number; readonly holds: string }> = [
  { at: 1, holds: "-" },
];
interface Progress {
  readonly step: Step;
  readonly at: number;
  readonly holds: string;
}
const begun: Progress = { step: "list", at: 0, holds: "" };
interface All {
  readonly a: Progress;
  readonly b: Progress;
  readonly c: Progress;
}
let progress: All = { a: begun, b: begun, c: begun };

let begunCalls = 0;

const newest = () => files.reduce((most, { at }) => (at > most ? at : most), 0);
const holding = (at: number) => files.find((file) => file.at === at)?.holds;
const go = (call: Call, next: Progress) => {
  progress = {
    a: call === "a" ? next : progress.a,
    b: call === "b" ? next : progress.b,
    c: call === "c" ? next : progress.c,
  };
};
const has = (holds: string, call: Call) => holds.split("").includes(call);

// latest(): the folder's highest number.
export const lists = (call: Call) => {
  const order = calls.indexOf(call);
  // The calls are alike, so they may as well begin in order.
  if (progress[call].step !== "list" || order > begunCalls) {
    return;
  }
  if (order === begunCalls) {
    begunCalls += 1;
  }
  go(call, { step: "read", at: newest(), holds: "" });
};

// latest(): that file, unless it was removed since. A change that is in it already ends.
export const reads = (call: Call) => {
  const { step, at } = progress[call];
  if (step !== "read") {
    return;
  }
  const holds = holding(at);
  if (holds === undefined) {
    go(call, begun);
  } else if (variant !== "forgetsItsChange" && has(holds, call)) {
    go(call, { step: "done", at: 0, holds: "" });
  } else {
    go(call, { step: "link", at, holds });
  }
};

// put(): `link` takes a free number and fails on a taken one.
export const links = (call: Call) => {
  const { step, at, holds } = progress[call];
  if (step !== "link") {
    return;
  }
  const isTaken = holding(at + 1) !== undefined;
  if (isTaken && variant !== "replacesTheFile") {
    go(call, begun);
    return;
  }
  files = [
    ...files.filter((file) => file.at !== at + 1),
    { at: at + 1, holds: `${holds}${call}` },
  ].sort((one, other) => one.at - other.at);
  go(call, { step: "check", at: at + 1, holds: "" });
};

export const checks = (call: Call) => {
  const { step, at } = progress[call];
  if (step !== "check") {
    return;
  }
  const isNewest = variant === "trustsTheLink" || newest() === at;
  go(call, isNewest ? { step: "clean", at, holds: "" } : begun);
};

// clean(): the files before the call's own. A call that stops first leaves files that
// nobody reads.
export const cleans = (call: Call, isCutOff: boolean) => {
  const { step, at } = progress[call];
  if (step !== "clean") {
    return;
  }
  if (!isCutOff) {
    files = files.filter((file) =>
      variant === "removesTheNewest" ? file.at > at : file.at >= at,
    );
  }
  go(call, { step: "done", at: 0, holds: "" });
};

const current = () => holding(newest()) ?? "";

// Rules

/** What a call that ended recorded is in the newest file, whatever others do after it. */
export const recordedReadsStay = () =>
  calls.every((call) => progress[call].step !== "done" || has(current(), call));

/** No change is made twice, since the second one would start from its own result. */
export const changesOnce = () =>
  files.every(({ holds }) => new Set(holds.split("")).size === holds.length);

export const stops = () => {
  if (calls.every((call) => progress[call].step === "done")) {
    process.exit();
  }
};
