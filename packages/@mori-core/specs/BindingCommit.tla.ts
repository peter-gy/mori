/**
 * Commits to a runtime binding in @mori/core's Notebook, as `mori.binding.commit` answers
 * them while editors compete, the live value leaves, and the runtime is replaced.
 *
 * Two editors each capture the binding as a gesture starts and send one new value, which
 * may arrive after the binding changed. A commit holds the notebook's control across the
 * engine's write, which runs without the lock, so the engine can report that the value
 * left, or that the runtime ended, before the commit publishes. A retry of an accepted
 * commit answers from its receipt.
 *
 * `prepare` and `commitBinding` are copied from the code, because the schemas they check
 * values with import Effect at runtime.
 *
 * @covers packages/@mori-core/src/Notebook.ts#make.handle.commitBinding d2c6772bf34f378f
 * @covers packages/@mori-core/src/Notebook.ts#make.clearBindings 39833ec5f31df7bd
 * @covers packages/@mori-core/src/Notebook.ts#make.publish 870b10c5f0aa3976
 * @covers packages/@mori-core/src/internal/bindings.ts#prepare eb80defa30f2424b
 * @bounds two editors with one gesture each, one removal, one replacement of the runtime
 * @omits the readers of a value, which `LiveValue` checks, and an engine that refuses a value, which changes nothing
 * @mutation ignoresRevision commitsAreCompareAndSet a commit is taken whatever revision its editor saw
 * @mutation keepsRevision bindingShowsAcceptedCommits an accepted commit does not advance the revision
 * @mutation answersCurrent retryAnswersTheReceipt a retry answers with the binding as it is now
 * @mutation publishesUnchecked removedBindingTakesNoCommit a commit is published without checking that its binding is still there
 * @mutation keepsBindings bindingBelongsToTheReadyRuntime a runtime that ends leaves its bindings on the stream
 * @module
 */
const variant = "none" as
  | "none"
  | "ignoresRevision"
  | "keepsRevision"
  | "answersCurrent"
  | "publishesUnchecked"
  | "keepsBindings";

type Editor = "left" | "right";
type Value = 0 | 1 | 2;
type Generation = 1 | 2;

/** A `mori.binding` record. */
interface Binding {
  readonly runtime: Generation;
  readonly revision: number;
  readonly value: Value;
}

/** What an editor sends: the runtime and revision its gesture started from. */
interface Commit {
  readonly runtime: Generation;
  readonly revision: number;
  readonly value: Value;
}

let generation: Generation = 1;
let ready = true;
// The record the stream shows, `none` once it was removed.
let binding: Binding | "none" = { runtime: 1, revision: 0, value: 0 };
let removed = false;

const commits = new Map<Editor, Commit>();
// The answers kept for retries.
const receipts = new Map<Editor, Binding>();
// The commit that holds control, with the binding `prepare` captured.
let applying: { readonly editor: Editor; readonly before: Binding } | "none" = "none";

// Observations for the rules: each accepted commit with the binding it replaced, whether
// a retry answered something else than the first answer, and whether a commit was
// accepted after the value had left.
const accepted: Array<{
  readonly editor: Editor;
  readonly before: Binding;
  readonly after: Binding;
}> = [];
const retried = new Set<Editor>();
let changedReceipt = false;
let acceptedAfterRemoval = false;

// An editor captures the binding it sees and settles on a value.
export const capture = (editor: Editor, value: Value) => {
  if (commits.has(editor) || binding === "none") {
    return;
  }
  commits.set(editor, {
    runtime: binding.runtime,
    revision: binding.revision,
    value,
  });
};

// commitBinding: `requireReady` and RuntimeBindings.prepare under the lock. A refusal
// keeps no receipt, and the value the binding holds is answered without a write.
export const dispatch = (editor: Editor) => {
  const commit = commits.get(editor);
  if (
    commit === undefined ||
    receipts.has(editor) ||
    applying !== "none" ||
    !ready ||
    binding === "none" ||
    commit.runtime !== generation ||
    (commit.revision !== binding.revision && variant !== "ignoresRevision")
  ) {
    return;
  }
  if (commit.value === binding.value) {
    receipts.set(editor, { ...binding });
    return;
  }
  applying = { editor, before: { ...binding } };
};

// commitBinding: the engine took the value, and the binding is published under the lock
// unless it is no longer the one `prepare` captured.
export const publish = () => {
  if (applying === "none") {
    return;
  }
  const { editor, before } = applying;
  const commit = commits.get(editor);
  applying = "none";
  const same =
    binding !== "none" &&
    binding.runtime === before.runtime &&
    binding.revision === before.revision;
  if (commit === undefined || !ready || (!same && variant !== "publishesUnchecked")) {
    return;
  }
  const after: Binding = {
    runtime: before.runtime,
    revision: before.revision + (variant === "keepsRevision" ? 0 : 1),
    value: commit.value,
  };
  acceptedAfterRemoval = acceptedAfterRemoval || (removed && before.runtime === 1);
  binding = { ...after };
  receipts.set(editor, { ...after });
  accepted.push({ editor, before: { ...before }, after: { ...after } });
};

// Idempotency: a retry of an accepted commit answers from its receipt.
export const retry = (editor: Editor) => {
  const receipt = receipts.get(editor);
  const first = accepted.find((commit) => commit.editor === editor);
  if (receipt === undefined || first === undefined || retried.has(editor)) {
    return;
  }
  retried.add(editor);
  const answer = variant === "answersCurrent" ? binding : receipt;
  changedReceipt =
    changedReceipt || answer === "none" || answer.revision !== first.after.revision;
};

// The engine's BindingRemoved report, as when the binding's cell is deleted.
export const leaveRuntime = () => {
  if (!ready || binding === "none" || generation !== 1 || removed) {
    return;
  }
  removed = true;
  binding = "none";
};

// publish(): a runtime that stops being ready takes its bindings along first.
export const endRuntime = () => {
  if (!ready) {
    return;
  }
  ready = false;
  if (variant !== "keepsBindings") {
    binding = "none";
  }
};

// A replacement declares the binding again at revision zero. It becomes ready only after
// the commands of the old runtime let go of control.
export const replaceRuntime = () => {
  if (ready || generation === 2 || applying !== "none") {
    return;
  }
  generation = 2;
  ready = true;
  binding = { runtime: 2, revision: 0, value: 0 };
};

const settled = () => applying === "none";

// Rules

/**
 * An accepted commit replaced exactly the revision its editor saw. A revision is replaced
 * once, so a gesture is written at most once, however often it is sent.
 */
export const commitsAreCompareAndSet = () =>
  accepted.every(({ editor, before }) => {
    const commit = commits.get(editor);

    return (
      commit !== undefined &&
      commit.runtime === before.runtime &&
      commit.revision === before.revision
    );
  });

/** The revision counts the commits accepted in this runtime, and the last one set the value. */
export const bindingShowsAcceptedCommits = () => {
  if (binding === "none") {
    return true;
  }
  const { revision, value } = binding;
  const own = accepted.filter(({ after }) => after.runtime === generation);
  const last = own.find(({ after }) => after.revision === revision);

  return (
    own.length === revision && value === (last === undefined ? 0 : last.after.value)
  );
};

/** A retry answers as the first request was answered, whatever changed since. */
export const retryAnswersTheReceipt = () => !changedReceipt;

/** A value that left its runtime takes no commit, one already on its way included. */
export const removedBindingTakesNoCommit = () => !acceptedAfterRemoval;

/** Only a ready runtime has bindings, and they are its own. */
export const bindingBelongsToTheReadyRuntime = () =>
  binding === "none" || (ready && binding.runtime === generation);

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
