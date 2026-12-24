/**
 * The private marimo processes of a composite host and the child notebooks two documents
 * open in them, in `Marimo.ts`: a process is started and probed for the first child that
 * needs it, retired at the first ambiguity, and replaced for the next child.
 *
 * A process can be retired or crash at any step, a stop can interrupt whoever waits for a
 * process or for a child, and a process that is ending can still answer a request. So a
 * child has to know that its process is gone from before its first request, and what a
 * child asked for has to be accounted for though nobody waits for it any more.
 *
 * A generation is one process. Its exit is fair, because the supervisor kills what is left
 * after its grace period, and so is every answer, because a request that outlasts its
 * bound retires the process.
 *
 * @covers packages/@mori-compose/src/Marimo.ts#engine.retire acdb254d98938200
 * @covers packages/@mori-compose/src/Marimo.ts#engine.send 539207a1951358dc
 * @covers packages/@mori-compose/src/Marimo.ts#engine.remove 8c5717ebe1faa012
 * @covers packages/@mori-compose/src/Marimo.ts#engine.open d65b8a846115a6a1
 * @covers packages/@mori-compose/src/Marimo.ts#engine.spawn 7f8783db3630ea20
 * @covers packages/@mori-compose/src/Marimo.ts#engine.probe fca8e2f04d957905
 * @covers packages/@mori-compose/src/Marimo.ts#engine.live 64cfe8a86ff9098c
 * @covers packages/@mori-compose/src/Marimo.ts#engine.remote 522a01e80305063e
 * @covers packages/@mori-compose/src/Child.ts#lend 3d73f0327c4d6e40
 * @bounds two processes, two documents that each open and close one child at a time, one interruption, one crash
 * @omits what a child does once it is open, whose document ChildDocument.tla.ts covers and whose runs CompositeRuntime.tla.ts covers
 * @omits the retry of an opening that lost its process, because the document asks again here, which is the same step
 * @mutation tellsAfterAnswer lostProcessLosesItsChildren a child registers before it asks for a notebook
 * @mutation leavesProbed processHasOwner an interrupted probe retires its process
 * @mutation forgetsCreation removedDocumentLeavesNothing a creation nobody waits for is removed
 * @mutation stopsAtOnce nextRunFindsProcessGone a stop waits until the retired process exited
 * @mutation ignoresExit deadProcessIsReplaced an exit retires the process while no child is open
 * @mutation neverRetires deadlock a lost answer retires the process
 * @module
 */
const variant = "none" as
  | "none"
  | "tellsAfterAnswer"
  | "leavesProbed"
  | "forgetsCreation"
  | "stopsAtOnce"
  | "ignoresExit"
  | "neverRetires";

type Document = "a" | "b";
type Process = 1 | 2;

const documents: ReadonlyArray<Document> = ["a", "b"];
const processes: ReadonlyArray<Process> = [1, 2];

// Each generation: whether its process runs, and `Generation.state` as the engine has it.
const running = new Map<Process, boolean>([
  [1, false],
  [2, false],
]);
const states = new Map<Process, "none" | "probing" | "live" | "retiring" | "retired">([
  [1, "none"],
  [2, "none"],
]);
// `current`, and the document whose open holds `once` while it starts a process.
let current: 0 | Process = 0;
let starter: "none" | Document = "none";
let crashed = false;

// Where each document's child is, the process it is in, and whether it was told that the
// process is gone.
const children = new Map<Document, "none" | "waiting" | "creating" | "open">([
  ["a", "none"],
  ["b", "none"],
]);
const places = new Map<Document, 0 | Process>([
  ["a", 0],
  ["b", 0],
]);
const told = new Set<Document>();
// The notebooks each process holds, and the creations nobody waits for any more.
const notebooks = new Map<Document, 0 | Process>([
  ["a", 0],
  ["b", 0],
]);
const abandoned = new Map<Document, 0 | Process>([
  ["a", 0],
  ["b", 0],
]);
// Whether the document's cell runs in the process, and whether its runtime was stopped.
const working = new Map<Document, 0 | Process>([
  ["a", 0],
  ["b", 0],
]);
let interrupted = false;

const childOf = (document: Document) => children.get(document) ?? "none";
const placeOf = (document: Document) => places.get(document) ?? 0;
const stateOf = (id: 0 | Process) => (id === 0 ? "none" : (states.get(id) ?? "none"));
const alive = (id: 0 | Process) => id !== 0 && running.get(id) === true;

// retire(): ends a live generation and tells every child registered in it.
const retire = (id: Process) => {
  if (stateOf(id) !== "live" && stateOf(id) !== "probing") {
    return;
  }
  states.set(id, "retiring");
  for (const document of documents) {
    if (
      placeOf(document) === id &&
      (childOf(document) === "open" ||
        (childOf(document) === "creating" && variant !== "tellsAfterAnswer"))
    ) {
      told.add(document);
    }
  }
};

const leave = (document: Document) => {
  children.set(document, "none");
  places.set(document, 0);
  told.delete(document);
};

// Projection.get(): a document needs its child, which opens afresh once it was told.
export const needs = (document: Document) => {
  if (childOf(document) === "none") {
    children.set(document, "waiting");
  }
};

/** live(): the first to need a process starts one, and the others wait for it. @fair */
export const spawns = (document: Document) => {
  if (childOf(document) !== "waiting" || starter !== "none") {
    return;
  }
  if (current !== 0 && stateOf(current) === "live") {
    return;
  }
  const fresh = processes.find((id) => stateOf(id) === "none");
  if (fresh === undefined) {
    return;
  }
  starter = document;
  states.set(fresh, "probing");
  running.set(fresh, true);
};

const probing = () => processes.find((id) => stateOf(id) === "probing");

/** spawn(): the probe proved the process, which later opens find. @fair */
export const proves = () => {
  const id = probing();
  if (id === undefined || starter === "none") {
    return;
  }
  starter = "none";
  if (!alive(id)) {
    retire(id);
    return;
  }
  states.set(id, "live");
  current = id;
};

/** open(): registers the child, then asks the process to create its notebook. @fair */
export const creates = (document: Document) => {
  if (
    childOf(document) !== "waiting" ||
    current === 0 ||
    stateOf(current) !== "live" ||
    abandoned.get(document) !== 0
  ) {
    return;
  }
  children.set(document, "creating");
  places.set(document, current);
};

/** The answer to the creation, which a process that is ending may still give. @fair */
export const answers = (document: Document) => {
  const place = placeOf(document);
  if (childOf(document) !== "creating" || place === 0) {
    return;
  }
  if (!alive(place)) {
    // The answer is lost, which retires the process and fails the opening.
    if (variant !== "neverRetires") {
      retire(place);
      leave(document);
    }
    return;
  }
  notebooks.set(document, place);
  children.set(document, "open");
};

/** close(): a child that was told gives way to a fresh one. @fair */
export const replaces = (document: Document) => {
  if (childOf(document) !== "open" || !told.has(document)) {
    return;
  }
  // stop(): the runtime of a retired process has ended once the process has exited.
  if (variant !== "stopsAtOnce" && alive(placeOf(document))) {
    return;
  }
  leave(document);
};

// The document's cell runs, for as long as it likes.
export const runs = (document: Document) => {
  const place = placeOf(document);
  if (childOf(document) !== "open" || told.has(document) || !alive(place)) {
    return;
  }
  if (working.get(document) !== 0) {
    return;
  }
  working.set(document, place);
};

// A stop interrupts whoever starts a process or waits for a child.
export const interrupts = (document: Document) => {
  if (interrupted) {
    return;
  }
  const child = childOf(document);
  if (child !== "waiting" && child !== "creating") {
    return;
  }
  interrupted = true;
  if (starter === document) {
    const id = probing();
    starter = "none";
    if (id !== undefined && variant !== "leavesProbed") {
      retire(id);
    }
  }
  if (child === "creating" && variant !== "forgetsCreation") {
    abandoned.set(document, placeOf(document));
  }
  if (child === "creating" && variant === "forgetsCreation") {
    notebooks.set(document, placeOf(document));
  }
  leave(document);
};

/** lend(): the creation goes on without its caller, and what it brings is removed. @fair */
export const discards = (document: Document) => {
  if (abandoned.get(document) !== 0) {
    abandoned.set(document, 0);
  }
};

// The document goes, and its child with what its cell was doing: remove().
export const closes = (document: Document) => {
  if (childOf(document) !== "open" || told.has(document)) {
    return;
  }
  notebooks.set(document, 0);
  working.set(document, 0);
  leave(document);
};

// The answer to some request is lost, or a stream breaks, while the process goes on.
export const loses = () => {
  if (current !== 0 && stateOf(current) === "live" && current === 1) {
    retire(current);
  }
};

// The process exits on its own.
export const crashes = () => {
  if (crashed || current === 0 || !alive(current) || stateOf(current) !== "live") {
    return;
  }
  crashed = true;
  exit(current);
};

const exit = (id: Process) => {
  running.set(id, false);
  for (const document of documents) {
    if (notebooks.get(document) === id) {
      notebooks.set(document, 0);
    }
    if (working.get(document) === id) {
      working.set(document, 0);
    }
  }
};

/** spawn(): a wait for the process's exit retires its generation. @fair */
export const noticesExit = (id: Process) => {
  if (variant === "ignoresExit" || stateOf(id) !== "live" || alive(id)) {
    return;
  }
  retire(id);
};

/** The supervisor ends a retired process, with force once its grace period is over. @fair */
export const exits = (id: Process) => {
  if (stateOf(id) !== "retiring") {
    return;
  }
  exit(id);
  states.set(id, "retired");
};

// Rules

/** Every child of a process that was retired knows that the process is gone. */
export const lostProcessLosesItsChildren = () =>
  documents.every(
    (document) =>
      childOf(document) !== "open" ||
      ["live", "probing"].includes(stateOf(placeOf(document))) ||
      told.has(document),
  );

/** A process that runs is being started, is the current one, or is being ended. */
export const processHasOwner = () =>
  processes.every(
    (id) =>
      !alive(id) ||
      current === id ||
      stateOf(id) === "retiring" ||
      (stateOf(id) === "probing" && starter !== "none"),
  );

/** A notebook in a running process belongs to an open child of a document. */
export const removedDocumentLeavesNothing = () =>
  documents.every(
    (document) =>
      notebooks.get(document) === 0 ||
      childOf(document) === "open" ||
      stateOf(notebooks.get(document) ?? 0) === "retiring",
  );

/** A document's next child never starts while its cell still runs in an earlier process. */
export const nextRunFindsProcessGone = () =>
  documents.every(
    (document) =>
      working.get(document) === 0 || working.get(document) === placeOf(document),
  );

const replaced = () => current === 0 || alive(current) || stateOf(current) !== "live";

/** @leadsTo replaced */
export const deadProcessIsReplaced = () => current !== 0 && !alive(current);

export const settles = () => {
  if (
    documents.every(
      (document) =>
        (childOf(document) === "none" ||
          (childOf(document) === "open" && !told.has(document)) ||
          // The bound on processes ends the model here, not the code.
          (childOf(document) === "waiting" && stateOf(2) !== "none")) &&
        abandoned.get(document) === 0,
    ) &&
    starter === "none"
  ) {
    process.exit();
  }
};
