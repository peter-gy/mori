/**
 * Companion records on a notebook stream, as a client that draws after every event sees
 * them: a `mori.relation` gives an `output` its table, and a `mori.syntax` record gives
 * each cell, at one etag, the parameters its controls edit.
 *
 * The host appends all events of one change at once, in the order `Executions.display`,
 * `Executions.retire` and `Notebook.publishChanged` give them. A slow connection or a
 * loaded browser hands them to the client one at a time, and the client draws after
 * each, as `Session` reduces them and `Snapshot` pairs them. Every view the client draws
 * must be one the host showed, so a rerun's table never flashes its fallback media and
 * an edited parameter never drops its control.
 *
 * One cell holds a parameter and shows a table. Its first execution has finished with
 * table `r1` and the client has caught up. Then the code is edited once, the cell reruns
 * once, and the rerun displays tables and media before the first execution retires.
 *
 * @covers packages/@mori-core/src/internal/executions.ts e2d2df135274a449
 * @covers packages/@mori-core/src/Notebook.ts 3432a98c464d2528
 * @covers packages/@mori-clients/src/Session.ts 4837576c1219bbca
 * @covers packages/@mori-view/src/Snapshot.ts 968f235b82d9032b
 * @bounds one edit, one rerun that displays tables r2 and r3 and media at most once each, then retires the first execution
 * @module
 */
type Execution = "x1" | "x2";
type Etag = "e1" | "e2";
type Revision = "r1" | "r2" | "r3";
type Display = "table" | "media";
type Event =
  | {
      readonly kind: "mori.relation";
      readonly execution: Execution;
      readonly revision: Revision;
    }
  | { readonly kind: "mori.relation.removed"; readonly execution: Execution }
  | {
      readonly kind: "output";
      readonly execution: Execution;
      readonly display: Display;
    }
  | { readonly kind: "execution"; readonly execution: Execution }
  | { readonly kind: "execution.removed"; readonly execution: Execution }
  | { readonly kind: "mori.syntax"; readonly etag: Etag }
  | { readonly kind: "cell"; readonly etag: Etag };

const revisions = new Set<Revision>(["r2", "r3"]);

/** What a client knows: `Session`'s records for one cell, keyed by execution. */
interface Known {
  readonly etag: Etag;
  readonly syntax: Etag;
  readonly previousSyntax: Etag | "none";
  readonly latest: Execution;
  readonly outputs: { readonly x1: Display | "none"; readonly x2: Display | "none" };
  readonly relations: {
    readonly x1: Revision | "none";
    readonly x2: Revision | "none";
  };
}

const caughtUp: Known = {
  etag: "e1",
  syntax: "e1",
  previousSyntax: "none",
  latest: "x1",
  outputs: { x1: "table", x2: "none" },
  relations: { x1: "r1", x2: "none" },
};

// The events the host appended, and how many of them the client has applied.
const log: Array<Event> = [];
let delivered = 0;
// The host's records, as a client that has applied every event knows them.
let host: Known = caughtUp;
// The client's records after the events it has applied.
let client: Known = caughtUp;
// Every view the host showed, starting with the one both share.
const shown = new Set<string>(["params e1 | table r1"]);

// Which revisions and media the rerun displayed, and whether the first execution retired.
const displayed = new Set<string>();
let retired = false;

// Session's reducer for one event.
const reduce = (known: Known, event: Event): Known => {
  switch (event.kind) {
    case "mori.relation":
      return {
        ...known,
        relations: { ...known.relations, [event.execution]: event.revision },
      };
    case "mori.relation.removed":
      return { ...known, relations: { ...known.relations, [event.execution]: "none" } };
    case "output":
      return {
        ...known,
        outputs: { ...known.outputs, [event.execution]: event.display },
      };
    case "execution":
      return { ...known, latest: event.execution };
    case "execution.removed":
      return {
        ...known,
        outputs: { ...known.outputs, [event.execution]: "none" },
        relations: { ...known.relations, [event.execution]: "none" },
      };
    case "mori.syntax":
      return { ...known, syntax: event.etag, previousSyntax: known.syntax };
    case "cell":
      return { ...known, etag: event.etag };
  }
};

// Snapshot: the cell's description is the one at its etag, from the latest syntax record
// or the one before. Its output is the latest execution's, or else the earlier result's,
// drawn as the table its relation names. An output that carries a table but arrived
// without its relation falls back to the media beside it, which the host never shows.
const view = (known: Known) => {
  const described = known.syntax === known.etag || known.previousSyntax === known.etag;
  const execution: Execution =
    known.outputs[known.latest] === "none" ? "x1" : known.latest;
  const output = known.outputs[execution];
  const relation = known.relations[execution];
  const drawn =
    output === "none"
      ? "nothing"
      : relation !== "none"
        ? `table ${relation}`
        : output === "table"
          ? "fallback"
          : "media";
  return `${described ? "params" : "code"} ${known.etag} | ${drawn}`;
};

const publish = (events: ReadonlyArray<Event>) => {
  for (const event of events) {
    log.push(event);
    host = reduce(host, event);
  }
  shown.add(view(host));
};

// Notebook.publishChanged: the edit's syntax record, then the cell it describes.
export const edit = () => {
  if (host.etag !== "e1") {
    return;
  }
  publish([
    { kind: "mori.syntax", etag: "e2" },
    { kind: "cell", etag: "e2" },
  ]);
};

// The rerun's execution starts and becomes the cell's latest.
export const rerun = () => {
  if (host.latest !== "x1") {
    return;
  }
  publish([{ kind: "execution", execution: "x2" }]);
};

// Executions.display with a table: the relation, then the output it describes.
export const displayTable = (revision: Revision) => {
  if (host.latest !== "x2" || !revisions.has(revision) || displayed.has(revision)) {
    return;
  }
  displayed.add(revision);
  publish([
    { kind: "mori.relation", execution: "x2", revision },
    { kind: "output", execution: "x2", display: "table" },
  ]);
};

// Executions.display without a table: the output, then the removal of the table it replaced.
export const displayMedia = () => {
  if (host.latest !== "x2" || displayed.has("media")) {
    return;
  }
  displayed.add("media");
  const removal: ReadonlyArray<Event> =
    host.relations.x2 === "none"
      ? []
      : [{ kind: "mori.relation.removed", execution: "x2" }];
  publish([{ kind: "output", execution: "x2", display: "media" }, ...removal]);
};

// Executions.retire, once the rerun has an output: the first execution's table, then it.
export const retire = () => {
  if (retired || host.outputs.x2 === "none") {
    return;
  }
  retired = true;
  publish([
    { kind: "mori.relation.removed", execution: "x1" },
    { kind: "execution.removed", execution: "x1" },
  ]);
};

// The client applies the next event and draws.
export const deliver = () => {
  const event = log[delivered];
  if (event === undefined) {
    return;
  }
  client = reduce(client, event);
  delivered += 1;
};

/** @terminating */
export const settled = () => delivered === log.length;

// Rules

/** The client draws only views the host showed. */
export const clientShowsOnlyHostViews = () => shown.has(view(client));

/** A table output never reaches the client without its table. */
export const tableOutputArrivesWithItsTable = () => !view(client).endsWith("fallback");

/** A parameter cell keeps its controls while an edit of it arrives. */
export const cellKeepsItsParameters = () => view(client).startsWith("params");

/**
 * The events the host published, which property tests compare with the real notebook's
 * stream. It returns a record, not a boolean, so tla-ts evaluates it without treating it
 * as a rule.
 */
export const observe = () => ({ log: [...log] });
