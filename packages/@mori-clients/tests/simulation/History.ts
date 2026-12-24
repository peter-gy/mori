/**
 * What a simulated host published about one notebook, and the promises every prefix of
 * it has to keep.
 *
 * {@link check} also reads the events a client received, whose stream may begin with a
 * snapshot or replay what the client missed.
 *
 * @module
 */
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";

/** One event, as the host wrote it or a client decoded it. */
export interface Event {
  readonly event: string;
  readonly data: unknown;
  /** The cursor, absent within a snapshot. */
  readonly id?: string | undefined;
}

/** How far into its stream a cursor is. */
export const positionOf = (cursor: string | undefined): number =>
  Number(cursor?.split("-").at(-1) ?? 0);

/** Any record, read by the fields the checks need. */
interface Fields {
  readonly id: string;
  readonly run_id?: string | null;
  readonly execution_id?: string;
  readonly runtime_id?: string;
  readonly state?: { readonly status: string };
  readonly status?: string;
  readonly seq?: number;
}

/** How long a host remembers the key of a request, in milliseconds. */
const remembered = 300_000;

/** How far a run or an execution has come. */
const stages = ["queued", "running", "completed"];

/** The kind that owns records of a kind, and the field that names the owner. */
const owners = {
  execution: ["run", "run_id"],
  output: ["execution", "execution_id"],
  console: ["execution", "execution_id"],
  variable: ["execution", "execution_id"],
  input: ["execution", "execution_id"],
  "mori.binding": ["runtime", "runtime_id"],
} as const;

const isOwned = (kind: string): kind is keyof typeof owners => kind in owners;

/** The record an event of `kind` carries. */
export const recordIn = <A = Fields>(event: Event, kind = event.event): A => {
  // SAFETY: the host wrote the event, and its data holds the record under its kind.
  // @ts-expect-error The data has no type here.
  const data: Readonly<Record<string, A>> = event.data;

  return data[kind];
};

/** The id a removal names. */
const removedId = (event: Event): string => {
  // SAFETY: the data of a removal is the id of what left.
  // @ts-expect-error The data has no type here.
  const { id }: { id: string } = event.data;

  return id;
};

/** The key of the request that caused an event, or null. */
const keyOf = ({ data }: Event): string | null =>
  data !== null &&
  typeof data === "object" &&
  "request_id" in data &&
  typeof data.request_id === "string"
    ? data.request_id
    : null;

/**
 * Checks one stream event by event and answers what each one breaks.
 *
 * Records name only what exists: an owner comes before what it owns and leaves with it.
 * While a client catches up, the host sends each record as it is now, so an owner that
 * changed later comes later, and the check waits for `ready`. A run and an execution only
 * go forward, and end once.
 */
export const check = () => {
  let phase: "snapshot" | "replay" | "live" = "snapshot";
  let records = new Map<string, Map<string, Fields>>();
  /** Runs and executions that left, which never come back. */
  const left = new Set<string>();
  const of = (kind: string) => {
    const found = records.get(kind) ?? new Map<string, Fields>();
    records.set(kind, found);

    return found;
  };

  /** What `record` names that no record in the stream has. */
  const dangling = (kind: string, record: Fields) => {
    if (!isOwned(kind)) {
      return [];
    }
    const [owner, field] = owners[kind];
    const id = record[field];

    return id === null || (id !== undefined && of(owner).has(id))
      ? []
      : [`${kind} ${record.id} names ${owner} ${id}, which the stream does not hold`];
  };

  const drop = (kind: string, id: string) => {
    of(kind).delete(id);
    for (const [owned, [owner, field]] of Object.entries(owners)) {
      if (owner === kind) {
        for (const record of of(owned).values()) {
          if (record[field] === id) {
            drop(owned, record.id);
          }
        }
      }
    }
  };

  return {
    /** Expects the stream to go on after a new connection. */
    reconnect: () => {
      if (phase === "snapshot") {
        records = new Map();
      } else {
        phase = "replay";
      }
    },
    see: (event: Event): Array<string> => {
      const kind = event.event;

      if (kind === "reset") {
        phase = "snapshot";
        records = new Map();
        return [];
      }
      if (kind === "ready") {
        phase = "live";
        return [...records].flatMap(([owned, held]) =>
          [...held.values()].flatMap((record) => dangling(owned, record)),
        );
      }
      if (kind.endsWith(".removed")) {
        const removed = kind.slice(0, -".removed".length);
        const id = removedId(event);

        if (removed === "run" || removed === "execution") {
          left.add(id);
        }
        drop(removed, id);
        return [];
      }
      if (!(kind in stageless) && !isOwned(kind)) {
        return [];
      }
      const record = recordIn(event);
      const before = of(kind).get(record.id);
      const broken: Array<string> = [];

      if (left.has(record.id)) {
        broken.push(`${kind} ${record.id} came back after it was removed`);
      }
      if (phase !== "replay") {
        broken.push(...dangling(kind, record));
      }
      if (kind === "run" || kind === "execution") {
        const [from, to] = [before?.state?.status, record.state?.status];

        if (
          from !== undefined &&
          to !== undefined &&
          stages.indexOf(to) < stages.indexOf(from)
        ) {
          broken.push(`${kind} ${record.id} went from ${from} back to ${to}`);
        }
        if (kind === "run" && phase === "live" && from === "completed") {
          broken.push(`run ${record.id} ended twice`);
        }
      }
      if (
        kind === "input" &&
        before?.status !== undefined &&
        before.status !== "pending" &&
        before.status !== record.status
      ) {
        broken.push(`input ${record.id} was ${before.status} and is ${record.status}`);
      }
      of(kind).set(record.id, record);

      return broken;
    },
  };
};

/** JSON with sorted keys, to compare records whatever built them. */
export const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : inner,
  );

/** The kinds that own others and are owned by none the checks follow. */
const stageless = { run: true, runtime: true };

/** The etag a document has with these cells, or why they are not its cells. */
export const etagWith = (
  document: {
    readonly order: ReadonlyArray<string>;
    readonly app_config: Protocol.Document["app_config"];
  },
  cells: ReadonlyMap<
    string,
    {
      readonly code: string | null;
      readonly name: string;
      readonly config: Protocol.CellConfig;
    }
  >,
): string => {
  if (
    cells.size !== document.order.length ||
    document.order.some((id) => !cells.has(id))
  ) {
    return `the order ${document.order.join(",")} does not name the cells ${[...cells.keys()].join(",")}`;
  }
  return Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n"),
    appConfig: document.app_config,
    cells: document.order.flatMap((id) => {
      const cell = cells.get(id);

      return cell === undefined
        ? []
        : [
            {
              id: Protocol.Schemas.CellId.make(id),
              code: cell.code ?? "",
              name: cell.name,
              config: cell.config,
            },
          ];
    }),
  }).etag;
};

/** One revision of a document, with the request that made it. */
export interface Revision {
  readonly version: number;
  readonly etag: string;
  readonly key: string | null;
  /** The etag of each cell, by id. */
  readonly cells: ReadonlyMap<string, string>;
  readonly order: string;
  readonly appConfig: string;
  readonly config: Protocol.Document["app_config"];
}

/** What the host published about one notebook, in order. */
export class History {
  readonly id: string;
  /** Which start of the host the notebook belongs to. */
  readonly life: number;
  readonly #check = check();
  readonly revisions: Array<Revision> = [];
  readonly runs = new Map<
    string,
    {
      status: string;
      readonly key: string | null;
      /** The cells it names with the code they had when it was accepted, or its code. */
      readonly work: string;
      outcome: string | null;
    }
  >();
  /** How often each custom event was published, by its data. */
  readonly emitted = new Map<string, number>();
  /** Where in the stream each custom event is, oldest first. */
  readonly announced: Array<{ readonly text: string; readonly position: number }> = [];
  /** The runs the backend received. */
  readonly received = new Set<string>();
  /** Every runtime the host published. */
  readonly runtimes = new Set<string>();
  /** Every execution the host published. */
  readonly executions = new Set<string>();
  /** The cells that were ever deleted, whose results went with them. */
  readonly deleted = new Set<string>();
  path: string | null = null;
  /** Every path the notebook had. */
  readonly paths = new Set<string>();
  /** The inputs its cells wait for. */
  readonly pending = new Set<string>();
  saved: string | null = null;
  runtime: string | null = null;
  /** The runtime a page shows, whatever its state. */
  runtimeId: string | null = null;
  removed = false;
  readonly #cells = new Map<string, Protocol.Cell>();
  /** What each request made, and when. */
  readonly #made = new Map<string, { readonly what: string; readonly at: number }>();
  readonly #now: () => number;

  constructor(id: string, life: number, now: () => number) {
    this.id = id;
    this.life = life;
    this.#now = now;
  }

  /** Records what a request made, and answers what it made before while its key counts. */
  #make(key: string | null, kind: string, what: string): Array<string> {
    if (key === null) {
      return [];
    }
    const name = `${kind} ${key}`;
    const earlier = this.#made.get(name);
    const at = this.#now();
    this.#made.set(name, { what, at: earlier?.at ?? at });

    return earlier === undefined || at - earlier.at >= remembered
      ? []
      : [`request ${key} made ${kind} ${earlier.what} and ${kind} ${what}`];
  }

  /** Records one event and answers the promises it breaks. */
  see(event: Event): Array<string> {
    const broken = this.#check.see(event);
    const key = keyOf(event);

    switch (event.event) {
      case "notebook":
        this.path = recordIn<Protocol.NotebookRecord>(event).path;
        if (this.path !== null) {
          this.paths.add(this.path);
        }
        break;
      case "notebook.removed":
        this.removed = true;
        break;
      case "cell": {
        const cell = recordIn<Protocol.Cell>(event);
        this.#cells.set(cell.id, cell);
        break;
      }
      case "cell.removed":
        this.#cells.delete(removedId(event));
        this.deleted.add(removedId(event));
        break;
      case "execution":
        this.executions.add(recordIn(event).id);
        break;
      case "document":
        broken.push(...this.#document(recordIn<Protocol.Document>(event), key));
        break;
      case "input": {
        const input = recordIn(event);
        if (input.status === "pending") {
          this.pending.add(input.id);
        } else {
          this.pending.delete(input.id);
        }
        break;
      }
      case "runtime":
        this.runtimeId = recordIn(event).id;
        this.runtimes.add(this.runtimeId);
        this.runtime = recordIn(event).state?.status ?? null;
        break;
      case "runtime.removed":
        this.runtime = null;
        this.runtimeId = null;
        break;
      case "run": {
        const run = recordIn<Protocol.Run>(event);
        const known = this.runs.get(run.id);

        if (known === undefined) {
          broken.push(...this.#make(key, "run", run.id));
        }
        this.runs.set(run.id, {
          status: run.state.status,
          key: known?.key ?? key,
          work: known?.work ?? this.#work(run.origin),
          outcome: run.state.status === "completed" ? run.state.outcome.kind : null,
        });
        break;
      }
      case "custom": {
        const text = JSON.stringify(recordIn<{ data: unknown }>(event).data);
        this.emitted.set(text, (this.emitted.get(text) ?? 0) + 1);
        this.announced.push({ text, position: positionOf(event.id) });
        broken.push(...this.#make(key, "event", text));
        break;
      }
      default:
        break;
    }
    return broken;
  }

  #work(origin: Protocol.RunOrigin): string {
    switch (origin.kind) {
      case "code":
        return origin.code;
      case "cells":
        return JSON.stringify(
          origin.cell_ids.map((id) => [id, this.#cells.get(id)?.code ?? null]),
        );
      default:
        return origin.kind;
    }
  }

  #document(document: Protocol.Document, key: string | null): Array<string> {
    const broken: Array<string> = [];
    const last = this.revisions.at(-1);
    const built = etagWith(document, this.#cells);
    this.saved = document.saved_etag;

    if (built !== document.etag) {
      broken.push(`document ${document.version} is not what its cells say: ${built}`);
    }
    if (last?.version === document.version) {
      return last.etag === document.etag
        ? broken
        : [...broken, `document version ${document.version} has two contents`];
    }
    if (last !== undefined && document.version !== last.version + 1) {
      broken.push(`document went from version ${last.version} to ${document.version}`);
    }
    broken.push(...this.#make(key, "revision", String(document.version)));
    this.revisions.push({
      version: document.version,
      etag: document.etag,
      key,
      cells: new Map(
        document.order.map((id) => [id, this.#cells.get(id)?.etag ?? ""] as const),
      ),
      order: document.order_etag,
      appConfig: document.app_config_etag,
      config: document.app_config,
    });

    return broken;
  }

  /** Records that the backend received a run, and answers the promises that breaks. */
  receive(runId: string, work: string): Array<string> {
    const run = this.runs.get(runId);
    const broken = [
      ...(this.received.has(runId) ? [`run ${runId} reached the backend twice`] : []),
      ...(run === undefined
        ? [`run ${runId} reached the backend before its record`]
        : []),
      ...(run?.status === "completed"
        ? [`run ${runId} reached the backend after it ended ${run.outcome}`]
        : []),
      ...(run !== undefined && run.work !== work
        ? [`run ${runId} was accepted for ${run.work}, and the backend got ${work}`]
        : []),
    ];
    this.received.add(runId);

    return broken;
  }
}
