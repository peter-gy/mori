/**
 * The document of a child notebook in the private marimo, which the engine keeps as its
 * own edits left it, in `Marimo.ts`, and the coordinator's two writers of it.
 *
 * A run writes the cells it is about to run, and a prune deletes live values whose cells
 * left the composite. Each edit names the revision the engine kept, and the process
 * refuses one that names another. A stop can interrupt a writer while its edit is on the
 * way, and the process applies that edit all the same.
 *
 * A revision is a number the process counts up with each edit it accepts. The answer to an
 * edit is fair, because one that outlasts its bound retires the process.
 *
 * @covers packages/@mori-compose/src/Marimo.ts#engine.open.change 8d9d30c4532bd4a7
 * @covers packages/@mori-compose/src/Marimo.ts#engine.open.apply 1ded6207a52b601b
 * @covers packages/@mori-compose/src/Marimo.ts#engine.open.child 8e176f139a39c5ae
 * @covers packages/@mori-compose/src/Child.ts#within b8e7db27e987ee8b
 * @covers packages/@mori-compose/src/Projection.ts#write d6f77e53ebe81a5f
 * @covers packages/@mori-compose/src/Coordinator.ts#make.pruneLive fc119a5546dd26f3
 * @covers packages/@mori-compose/src/Coordinator.ts#make.removeLive 08fdc9f62373a4be
 * @bounds two writers, four edits, two interruptions
 * @omits what the edits change, because an edit replaces the whole projection and only the revision it names can make it fail
 * @omits a lost answer, which retires the process and its child, as PythonProcess.tla.ts covers
 * @mutation dropsAnswer keptIsTheProcess an interrupted writer takes the answer to its edit along
 * @mutation readsEarly neverRefused a writer reads the kept document while an earlier edit is on its way
 * @mutation skipsCheck runKeepsItsCells a prune no longer looks for a run once it has the turn
 * @module
 */
const variant = "none" as "none" | "dropsAnswer" | "readsEarly" | "skipsCheck";

type Writer = "run" | "prune";

// The revision the process holds, and the one the engine keeps.
let actual = 0;
let kept = 0;
// The edit on its way: the revision it names, and whether the process answered it.
let edit: "none" | "sent" | "answered" = "none";
let base = 0;
// Whether its writer still waits for it.
let awaited = false;

// Where each writer is, and the revision it read. `writing` is the coordinator's turn.
const at = new Map<Writer, "idle" | "waiting" | "read" | "editing" | "written">([
  ["run", "idle"],
  ["prune", "idle"],
]);
const seen = new Map<Writer, number>([
  ["run", 0],
  ["prune", 0],
]);
let turn: "none" | Writer = "none";
let interruptions = 0;
// Whether the child holds the live cell that the run reads.
let holdsLive = true;

// Observations: the process refused an edit, and a run was admitted without its cells.
let refused = false;
let ranWithout = false;

const place = (writer: Writer) => at.get(writer) ?? "idle";

export const begins = (writer: Writer) => {
  if (place(writer) !== "idle" || actual >= 4) {
    return;
  }
  at.set(writer, "waiting");
};

/** write() and removeLive(): the kept document, once no edit is on its way. @fair */
export const reads = (writer: Writer) => {
  if (place(writer) !== "waiting" || turn !== "none") {
    return;
  }
  if (edit !== "none" && variant !== "readsEarly") {
    return;
  }
  // pruneLive(): a run in progress may read the cells, so the prune leaves them.
  if (writer === "prune" && place("run") !== "idle" && variant !== "skipsCheck") {
    at.set("prune", "idle");
    return;
  }
  turn = writer;
  seen.set(writer, kept);
  at.set(writer, "read");
};

/** edit(): the request goes out in a fiber of the generation's. @fair */
export const sends = (writer: Writer) => {
  if (place(writer) !== "read" || edit !== "none") {
    return;
  }
  edit = "sent";
  base = seen.get(writer) ?? 0;
  awaited = true;
  at.set(writer, "editing");
};

const editor = (): Writer => (place("run") === "editing" ? "run" : "prune");

/** The process applies an edit that names its revision, and refuses any other. @fair */
export const processAnswers = () => {
  if (edit !== "sent") {
    return;
  }
  if (base !== actual) {
    refused = true;
    edit = "none";
    return;
  }
  actual += 1;
  edit = "answered";
  if (awaited) {
    holdsLive = editor() === "run";
  }
};

/** apply(): the kept document follows the answer, whoever still waits for it. @fair */
export const applies = () => {
  if (edit !== "answered") {
    return;
  }
  edit = "none";
  if (awaited || variant !== "dropsAnswer") {
    kept = actual;
  }
  if (awaited) {
    const writer = editor();
    at.set(writer, writer === "run" ? "written" : "idle");
    turn = turn === writer ? "none" : turn;
    awaited = false;
  }
};

/** segment(): the child admits the run, which finds the cells it wrote. @fair */
export const admits = () => {
  if (place("run") !== "written") {
    return;
  }
  ranWithout ||= !holdsLive;
  at.set("run", "idle");
};

// A stop or a cancellation interrupts the run while it waits for its write.
export const interrupts = () => {
  const stage = place("run");
  if (interruptions === 2 || stage === "idle" || stage === "written") {
    return;
  }
  interruptions += 1;
  if (stage === "editing") {
    awaited = false;
  }
  at.set("run", "idle");
  turn = turn === "run" ? "none" : turn;
};

// Rules

/** The engine keeps what the process holds whenever no edit is on its way. */
export const keptIsTheProcess = () => edit !== "none" || kept === actual;

/** The process never refuses an edit of the only writer it has. */
export const neverRefused = () => !refused;

/** A run finds in the child every cell it wrote there. */
export const runKeepsItsCells = () => !ranWithout;

export const settles = () => {
  if (edit === "none" && place("run") === "idle" && place("prune") === "idle") {
    process.exit();
  }
};
