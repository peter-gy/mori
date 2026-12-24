/**
 * Whole records on a notebook stream, as a client that draws after every event sees
 * them: an `output` carries the table it shows inside its own media, and a revision's
 * `mori.syntax`, which gives each cell the parameters its controls edit, travels in the
 * document change group that ends with that revision's `document`.
 *
 * The host appends the events of one change at once, as `Executions.display`,
 * `Executions.retire` and `Notebook.publishChanged` give them. A slow connection or a
 * loaded browser hands them to the client one at a time, and the client draws after
 * each, as `Session` reduces them and `Snapshot` reads them. `Session` exposes a live
 * group's cells, and the syntax record that describes their document, only at the
 * `document` that ends the group. Every view the client draws must be one the host
 * showed, whatever order the group's records come in, so a rerun's table never flashes
 * its fallback media and an edited parameter never drops its control.
 *
 * A client may instead subscribe to `cell` or `mori.syntax` alone. The host then sends
 * no `document`, so `Session` exposes each selected record as it arrives, and a filtered
 * client always exposes the latest record it applied.
 *
 * A `reset` starts a new set of records, and `Session` goes on exposing the last complete
 * one until the `ready` that ends the new snapshot, so it adds no view to these.
 *
 * One cell holds a parameter and shows a table. Its first execution has finished with
 * table `r1` and the client has caught up. Then the code is edited once, with the
 * group's syntax and cell in either order, the cell reruns once, and the rerun displays
 * tables and media before the first execution retires.
 *
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.display c68bb56d74468feb
 * @covers packages/@mori-core/src/internal/executions.ts#Executions.#retire fe6864b0333ff004
 * @covers packages/@mori-core/src/Notebook.ts#make.publishChanged d5129422c93bb1c9
 * @covers packages/@mori-clients/src/Session.ts#NotebookSession.#view a9976bb89a6cb1b9
 * @covers packages/@mori-clients/src/internal/records.ts#grouped f37115ed026a4a61
 * @covers packages/@mori-clients/src/Session.ts#describe afa821c538a86397
 * @bounds one edit in either order, one rerun that displays tables r2 and r3 and media at most once each, then retires the first execution
 * @omits removed cells and other kinds of records, which a client draws on their own, and resumes, whose events are the same ones
 * @mutation exposesEachRecord clientShowsOnlyHostViews a client draws a cell and its syntax before the document that ends their group
 * @mutation sendsNoSyntax cellKeepsItsParameters an edit is published without the syntax of its revision
 * @mutation waitsForDocument filteredClientExposesWhatItApplied a client of one kind waits for a document it did not ask for
 * @mutation skipsSelected filteredClientCatchesUp the host leaves out records the client selected
 * @module
 */
const variant = "none" as
  | "none"
  | "exposesEachRecord"
  | "sendsNoSyntax"
  | "waitsForDocument"
  | "skipsSelected";

type Execution = "x1" | "x2";
type Etag = "e1" | "e2";
type Revision = "r1" | "r2" | "r3";
type Shows = Revision | "media";
type Filter = "all" | "cell" | "mori.syntax";
type Event =
  | { readonly kind: "output"; readonly execution: Execution; readonly shows: Shows }
  | { readonly kind: "execution"; readonly execution: Execution }
  | { readonly kind: "execution.removed"; readonly execution: Execution }
  | { readonly kind: "mori.syntax"; readonly etag: Etag }
  | { readonly kind: "cell"; readonly etag: Etag }
  | { readonly kind: "document"; readonly etag: Etag };

const revisions = new Set<Revision>(["r2", "r3"]);

/** What a client knows: `Session`'s records for one cell, keyed by execution. */
interface Known {
  /** The latest cell, syntax and document records, by the revision they describe. */
  readonly cell: Etag;
  readonly syntax: Etag;
  readonly document: Etag;
  /** The cell and syntax `Session` exposes, which move together at a document. */
  readonly exposed: { readonly cell: Etag; readonly syntax: Etag };
  readonly latest: Execution;
  readonly outputs: { readonly x1: Shows | "none"; readonly x2: Shows | "none" };
}

const caughtUp: Known = {
  cell: "e1",
  syntax: "e1",
  document: "e1",
  exposed: { cell: "e1", syntax: "e1" },
  latest: "x1",
  outputs: { x1: "r1", x2: "none" },
};

// The kinds the client subscribed to, and whether that subscription selects `document`.
let filter: Filter = "all";
const selects = (event: Event) =>
  filter === "all" || (event.kind === filter && variant !== "skipsSelected");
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

// Session's reducer for one event, with the exposure `Session.#view` gives a document,
// or gives each record when the subscription leaves out the document.
const reduce = (known: Known, event: Event, groups: boolean): Known => {
  switch (event.kind) {
    case "output":
      return {
        ...known,
        outputs: { ...known.outputs, [event.execution]: event.shows },
      };
    case "execution":
      return { ...known, latest: event.execution };
    case "execution.removed":
      return { ...known, outputs: { ...known.outputs, [event.execution]: "none" } };
    case "mori.syntax":
      return {
        ...known,
        syntax: event.etag,
        exposed: groups ? known.exposed : { ...known.exposed, syntax: event.etag },
      };
    case "cell":
      return {
        ...known,
        cell: event.etag,
        exposed: groups ? known.exposed : { ...known.exposed, cell: event.etag },
      };
    case "document":
      return {
        ...known,
        document: event.etag,
        exposed: {
          cell: known.cell,
          syntax: known.syntax === event.etag ? known.syntax : known.exposed.syntax,
        },
      };
  }
};

// Snapshot: the cell's description is the exposed syntax's entry at its etag. Its output
// is the latest execution's, or else the earlier result's, drawn as the table its own
// media describes, or as its media.
const view = (known: Known) => {
  const described = known.exposed.syntax === known.exposed.cell;
  const execution: Execution =
    known.outputs[known.latest] === "none" ? "x1" : known.latest;
  const output = known.outputs[execution];
  const drawn =
    output === "none" ? "nothing" : output === "media" ? "media" : `table ${output}`;
  return `${described ? "params" : "code"} ${known.exposed.cell} | ${drawn}`;
};

const publish = (events: ReadonlyArray<Event>) => {
  for (const event of events) {
    log.push(event);
    host = reduce(host, event, true);
  }
  shown.add(view(host));
};

/** The client subscribes, before the host publishes anything, to every kind or to one. */
export const subscribe = (kinds: Filter) => {
  if (log.length > 0 || filter !== "all") {
    return;
  }
  filter = kinds;
};

/**
 * Notebook.publishChanged: one group with the edit's syntax and its cell, in either
 * order, ending with the document. The shipped host sends the syntax first.
 */
export const edit = (first: "mori.syntax" | "cell") => {
  if (host.cell !== "e1") {
    return;
  }
  const syntax: Event = { kind: "mori.syntax", etag: "e2" };
  const cell: Event = { kind: "cell", etag: "e2" };
  publish([
    ...(variant === "sendsNoSyntax"
      ? [cell]
      : first === "mori.syntax"
        ? [syntax, cell]
        : [cell, syntax]),
    { kind: "document", etag: "e2" },
  ]);
};

// The rerun's execution starts and becomes the cell's latest.
export const rerun = () => {
  if (host.latest !== "x1") {
    return;
  }
  publish([{ kind: "execution", execution: "x2" }]);
};

// Executions.display with a table: one output whose media describes it.
export const displayTable = (revision: Revision) => {
  if (host.latest !== "x2" || !revisions.has(revision) || displayed.has(revision)) {
    return;
  }
  displayed.add(revision);
  publish([{ kind: "output", execution: "x2", shows: revision }]);
};

// Executions.display without a table: one output that shows media alone.
export const displayMedia = () => {
  if (host.latest !== "x2" || displayed.has("media")) {
    return;
  }
  displayed.add("media");
  publish([{ kind: "output", execution: "x2", shows: "media" }]);
};

// Executions.retire, once the rerun has an output: the first execution goes.
export const retire = () => {
  if (retired || host.outputs.x2 === "none") {
    return;
  }
  retired = true;
  publish([{ kind: "execution.removed", execution: "x1" }]);
};

// The client applies the next event its subscription selects and draws. The host
// sends it no other event.
export const deliver = () => {
  const event = log[delivered];
  if (event === undefined) {
    return;
  }
  if (selects(event)) {
    const groups =
      filter === "all"
        ? variant !== "exposesEachRecord"
        : variant === "waitsForDocument";
    client = reduce(client, event, groups);
  }
  delivered += 1;
};

const settled = () => delivered === log.length;

// Rules

/** A client that follows the whole stream draws only views the host showed. */
export const clientShowsOnlyHostViews = () =>
  filter !== "all" || shown.has(view(client));

/** A parameter cell keeps its controls while an edit of it arrives, in either order. */
export const cellKeepsItsParameters = () =>
  filter !== "all" || view(client).startsWith("params");

/** A filtered client exposes the latest selected record it applied, without a document. */
export const filteredClientExposesWhatItApplied = () =>
  filter === "all" ||
  (filter === "cell"
    ? client.exposed.cell === client.cell
    : client.exposed.syntax === client.syntax);

/** Once a filtered client has applied every event, it exposes the host's latest record. */
export const filteredClientCatchesUp = () =>
  filter === "all" ||
  !settled() ||
  (filter === "cell"
    ? client.exposed.cell === host.cell
    : client.exposed.syntax === host.syntax);

/**
 * The events the host published, which property tests compare with the real notebook's
 * stream. It returns a record, not a boolean, so tla-ts evaluates it without treating it
 * as a rule.
 */
export const observe = () => ({ log: [...log] });

export const stops = () => {
  if (settled()) {
    process.exit();
  }
};
