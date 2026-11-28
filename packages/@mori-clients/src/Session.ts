/**
 * Keeps a host's catalog and a notebook's state current from their event streams.
 *
 * A {@link HostSession} follows the catalog stream and a {@link NotebookSession}
 * follows one notebook's stream, both through `@marimo-team/client`, so they work with
 * any host that speaks the marimo host protocol. Each folds events into an immutable
 * state with the client's reducers: the snapshot ends at `ready`, `reset` discards
 * everything before the fresh snapshot, and a reconnect replays what it missed. A
 * listener sees the state after every event, so a terminal, a browser, and an agent
 * built on a session observe the same sequence.
 *
 * The notebook's analysis describes one revision of the document. {@link analysis}
 * returns it only while its `document_etag` names the current document.
 *
 * @example
 * ```ts
 * import * as Session from "@mori/clients/Session";
 *
 * const client = Session.connect({
 *   url: "http://127.0.0.1:2718/api/marimo/v1",
 *   token,
 *   attachment: { kind: "cli", name: "mori" },
 * });
 * const session = new Session.NotebookSession(client.notebook("n1"));
 * const state = await session.ready;
 * console.log(Session.cells(state).map((cell) => cell.name));
 * session.close();
 * ```
 *
 * @module
 */
import {
  Client,
  createCatalogReducer,
  createNotebookReducer,
} from "@marimo-team/client";
import type {
  CatalogReducerState,
  CatalogResource,
  CatalogStreamEvent,
  NotebookClient,
  NotebookResource,
  NotebookStreamEvent,
} from "@marimo-team/client";
import type {
  AnalysisOutput,
  AttachmentOutput,
  CellOutput,
  ConsoleOutput,
  DocumentOutput,
  ExecutionOutput,
  HostOutput,
  InputOutput,
  JsonValueOutput,
  NotebookOutput,
  OutputOutput,
  ProjectOutput,
  RunOutput,
  RuntimeOutput,
  VariableOutput,
} from "@marimo-team/client/protocol";

// ---- connections ------------------------------------------------------

/** Who a notebook stream says is attached, sent as `Marimo-Attachment-*` headers. */
export interface Attachment {
  /** Such as `browser`, `cli`, or `agent`. The host defaults to `client`. */
  readonly kind?: string | undefined;
  /** A label to show people, such as `mori-auditor`. */
  readonly name?: string | undefined;
  /** An opaque identity that groups the streams of one client. */
  readonly identity?: string | undefined;
}

/** Where a host's API is and how to authenticate with it. */
export interface Connection {
  /** The API base URL, such as `http://127.0.0.1:2718/api/marimo/v1`. */
  readonly url: string | URL;
  readonly token?: string | undefined;
  /** Sent on notebook streams so other clients see who is attached. */
  readonly attachment?: Attachment | undefined;
  /** Sends each request. Defaults to `globalThis.fetch`. */
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/**
 * A client for the host whose event streams announce `attachment`.
 *
 * The headers go only on event-stream requests, which is where a host reads them, so
 * other requests stay simple for hosts that answer cross-origin.
 */
export function connect(connection: Connection): Client {
  const base = connection.fetch ?? globalThis.fetch.bind(globalThis);
  const { attachment } = connection;
  const headers: Record<string, string> = {};

  if (attachment?.kind) {
    headers["Marimo-Attachment-Kind"] = attachment.kind;
  }

  if (attachment?.name) {
    headers["Marimo-Attachment-Name"] = attachment.name;
  }

  if (attachment?.identity) {
    headers["Marimo-Attachment-Identity"] = attachment.identity;
  }
  const announce = Object.keys(headers).length > 0;

  const send = (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Headers(init?.headers);

    if (!announce || sent.get("accept") !== "text/event-stream") {
      return base(input, init);
    }

    for (const [name, value] of Object.entries(headers)) {
      sent.set(name, value);
    }

    return base(input, { ...init, headers: sent });
  };

  return new Client(
    connection.url,
    connection.token === undefined
      ? { fetch: send }
      : { fetch: send, token: connection.token },
  );
}

/** Whether a stream is receiving events. */
export type Status = "connecting" | "connected" | "closed";

/** Calls a listener with each state, and settles waits on it. */
class Listeners<State, Event> {
  readonly #listeners = new Set<(state: State, event: Event | null) => void>();

  add(listener: (state: State, event: Event | null) => void): () => void {
    this.#listeners.add(listener);

    return () => this.#listeners.delete(listener);
  }

  notify(state: State, event: Event | null): void {
    for (const listener of this.#listeners) {
      try {
        listener(state, event);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }
}

/** The stream stopped before the state a caller waited for arrived. */
export class SessionClosed extends Error {
  override readonly name = "SessionClosed";
}

interface StreamFailure {
  readonly reason: unknown;
}

function until<State, Event>(
  current: () => State,
  listeners: Listeners<State, Event>,
  failure: () => StreamFailure | undefined,
  predicate: (state: State) => boolean,
  timeout: number,
): Promise<State> {
  return new Promise((resolve, reject) => {
    if (predicate(current())) {
      resolve(current());
      return;
    }
    const stopped = failure();

    if (stopped !== undefined) {
      reject(stopped.reason);
      return;
    }

    const timer = setTimeout(() => {
      remove();
      reject(new Error(`Timed out after ${timeout}ms waiting for the session`));
    }, timeout);

    const remove = listeners.add((state, event) => {
      const error = failure();

      if (event === null && error !== undefined) {
        clearTimeout(timer);
        remove();

        return reject(error.reason);
      }

      if (predicate(state)) {
        clearTimeout(timer);
        remove();
        resolve(state);
      }
    });
  });
}

// ---- catalog ----------------------------------------------------------

/** What the catalog stream has said about the host. */
export interface CatalogState {
  readonly phase: "snapshot" | "replay" | "live";
  readonly status: Status;
  readonly host: HostOutput | null;
  readonly projects: ReadonlyMap<string, ProjectOutput>;
  readonly notebooks: ReadonlyMap<string, NotebookOutput>;
  readonly runtimes: ReadonlyMap<string, RuntimeOutput>;
  readonly attachments: ReadonlyMap<string, AttachmentOutput>;
}

/** A map resource for one kind, keyed by id, with its removal event. */
function records<
  K extends "project" | "notebook" | "runtime" | "attachment",
  T extends { readonly id: string },
>(kind: K, read: (event: Extract<CatalogStreamEvent, { event: K }>) => T) {
  const resource: CatalogResource<ReadonlyMap<string, T>> = {
    initial: new Map(),
    on: {
      [kind]: (
        state: ReadonlyMap<string, T>,
        event: Extract<CatalogStreamEvent, { event: K }>,
      ) => put(state, read(event)),
      [`${kind}.removed`]: (
        state: ReadonlyMap<string, T>,
        event: { data: { id: string } },
      ) => drop(state, event.data.id),
    },
  };

  return resource;
}

const catalogReducer = createCatalogReducer({
  host: {
    initial: null as HostOutput | null,
    on: { host: (_state, event) => event.data.host },
  },
  projects: records("project", (event) => event.data.project),
  notebooks: records("notebook", (event) => event.data.notebook),
  runtimes: records("runtime", (event) => event.data.runtime),
  attachments: records("attachment", (event) => event.data.attachment),
});

type CatalogReduced = CatalogReducerState<{
  readonly host: HostOutput | null;
  readonly projects: ReadonlyMap<string, ProjectOutput>;
  readonly notebooks: ReadonlyMap<string, NotebookOutput>;
  readonly runtimes: ReadonlyMap<string, RuntimeOutput>;
  readonly attachments: ReadonlyMap<string, AttachmentOutput>;
}>;

/**
 * A host's catalog, followed until {@link HostSession.close}.
 *
 * `ready` resolves with the first complete snapshot. Projects may still be indexing
 * then, so more notebooks can arrive afterwards.
 */
export class HostSession {
  /** The client the session follows, for opening notebooks and creating them. */
  readonly client: Client;
  /** Settles with the state at the end of the first snapshot. */
  readonly ready: Promise<CatalogState>;
  readonly #events;
  readonly #listeners = new Listeners<CatalogState, CatalogStreamEvent>();
  #reduced: CatalogReduced = catalogReducer.initial;
  #status: Status = "connecting";
  #connected = false;
  #closed = false;
  #state: CatalogState;
  #failure: StreamFailure | undefined;

  constructor(client: Client) {
    this.client = client;
    this.#state = this.#view();
    this.#events = client.events({ onStatus: (status) => this.#onStatus(status) });
    this.#events.subscribe(
      (event) => {
        this.#reduced = catalogReducer.reduce(this.#reduced, event);
        this.#publish(event);
      },
      (error) => {
        this.#failure = error === undefined ? undefined : { reason: error };
        this.#status = "closed";
        this.#publish(null);
      },
    );
    this.ready = this.waitFor((state) => state.phase === "live");
    this.ready.catch(() => {});
  }

  /** The state after the latest event. */
  get state(): CatalogState {
    return this.#state;
  }

  /** Calls `listener` after every event with the new state. Returns a function that stops it. */
  subscribe(listener: (state: CatalogState, event: CatalogStreamEvent | null) => void) {
    return this.#listeners.add(listener);
  }

  /**
   * Settles once `predicate` holds, or rejects when the stream stops or after `timeout` ms.
   *
   * {@link HostSession.close} rejects every pending wait with {@link SessionClosed}.
   */
  waitFor(predicate: (state: CatalogState) => boolean, timeout = 10_000) {
    return until(
      () => this.#state,
      this.#listeners,
      () => this.#stopped(),
      predicate,
      timeout,
    );
  }

  /** Follows one of the host's notebooks with the same client. */
  notebook(id: string, options: NotebookSessionOptions = {}): NotebookSession {
    return new NotebookSession(this.client.notebook(id), options);
  }

  /** Stops following the catalog. */
  close(): void {
    this.#closed = true;
    this.#events.close();
    this.#status = "closed";
    this.#publish(null);
  }

  #stopped() {
    if (this.#failure !== undefined) {
      return this.#failure;
    }

    return this.#closed
      ? { reason: new SessionClosed("The catalog session was closed") }
      : undefined;
  }

  #onStatus(status: Status) {
    // A reconnect keeps confirmed state, but it is a replay until the next `ready`.
    if (status === "connecting" && this.#connected) {
      this.#reduced =
        this.#reduced.phase === "snapshot"
          ? catalogReducer.initial
          : { ...this.#reduced, phase: "replay" };
    }

    if (status === "connected") {
      this.#connected = true;
    }
    this.#status = status;
    this.#publish(null);
  }

  #publish(event: CatalogStreamEvent | null) {
    this.#state = this.#view();
    this.#listeners.notify(this.#state, event);
  }

  #view(): CatalogState {
    return {
      phase: this.#reduced.phase,
      status: this.#status,
      ...this.#reduced.resources,
    };
  }
}

/** The attachments of each notebook in a catalog, by notebook id. */
export function attachmentsByNotebook(
  state: CatalogState,
): ReadonlyMap<string, ReadonlyArray<AttachmentOutput>> {
  const grouped = new Map<string, Array<AttachmentOutput>>();

  for (const attachment of state.attachments.values()) {
    const list = grouped.get(attachment.notebook_id);

    if (list) {
      list.push(attachment);
    } else {
      grouped.set(attachment.notebook_id, [attachment]);
    }
  }

  return grouped;
}

/** The runtime of each notebook in a catalog, by notebook id. */
export function runtimesByNotebook(
  state: CatalogState,
): ReadonlyMap<string, RuntimeOutput> {
  return new Map(
    [...state.runtimes.values()].map((runtime) => [runtime.notebook_id, runtime]),
  );
}

// ---- notebook ---------------------------------------------------------

/** A custom event as the notebook stream delivered it. */
export interface CustomEvent {
  /** The producer's namespaced type, such as `mori.audit.completed`. */
  readonly type: string;
  readonly data: JsonValueOutput;
  /** The `Idempotency-Key` of the request that published it, when one did. */
  readonly requestId: string | null;
  readonly time: string;
  /** The stream position it arrived at. */
  readonly cursor: string | null;
}

/** Everything a notebook stream has said about one notebook. */
export interface NotebookState {
  readonly phase: "snapshot" | "replay" | "live";
  readonly status: Status;
  readonly notebook: NotebookOutput | null;
  readonly document: DocumentOutput | null;
  readonly cells: ReadonlyMap<string, CellOutput>;
  /** The latest analysis, which can describe an earlier document. See {@link analysis}. */
  readonly analysis: AnalysisOutput | null;
  readonly runtime: RuntimeOutput | null;
  readonly attachments: ReadonlyMap<string, AttachmentOutput>;
  readonly runs: ReadonlyMap<string, RunOutput>;
  readonly executions: ReadonlyMap<string, ExecutionOutput>;
  /** Outputs by item id. */
  readonly outputs: ReadonlyMap<string, OutputOutput>;
  /** Console entries by item id. */
  readonly consoles: ReadonlyMap<string, ConsoleOutput>;
  readonly variables: ReadonlyMap<string, VariableOutput>;
  readonly inputs: ReadonlyMap<string, InputOutput>;
  /** The latest custom events, oldest first. Custom events never arrive in a snapshot. */
  readonly custom: ReadonlyArray<CustomEvent>;
}

/** How a notebook session follows its stream. */
export interface NotebookSessionOptions {
  /** How many custom events {@link NotebookState.custom} keeps. Defaults to 200. */
  readonly customLimit?: number | undefined;
}

function put<T extends { readonly id: string }>(
  map: ReadonlyMap<string, T>,
  record: T,
): ReadonlyMap<string, T> {
  const next = new Map(map);
  next.set(record.id, record);

  return next;
}

function drop<T>(map: ReadonlyMap<string, T>, id: string): ReadonlyMap<string, T> {
  if (!map.has(id)) {
    return map;
  }
  const next = new Map(map);
  next.delete(id);

  return next;
}

type Kind =
  | "cell"
  | "attachment"
  | "run"
  | "execution"
  | "output"
  | "console"
  | "variable";

/** A map resource for a notebook kind, keyed by id, with its removal event. */
function items<K extends Kind, T extends { readonly id: string }>(
  kind: K,
  read: (event: Extract<NotebookStreamEvent, { event: K }>) => T,
): NotebookResource<ReadonlyMap<string, T>> {
  return {
    initial: new Map(),
    on: {
      [kind]: (
        state: ReadonlyMap<string, T>,
        event: Extract<NotebookStreamEvent, { event: K }>,
      ) => put(state, read(event)),
      [`${kind}.removed`]: (
        state: ReadonlyMap<string, T>,
        event: { data: { id: string } },
      ) => drop(state, event.data.id),
    },
  };
}

function notebookReducer(customLimit: number) {
  return createNotebookReducer({
    document: {
      initial: null as DocumentOutput | null,
      on: { document: (_state, event) => event.data.document },
    },
    cells: items("cell", (event) => event.data.cell),
    analysis: {
      initial: null as AnalysisOutput | null,
      on: { analysis: (_state, event) => event.data.analysis },
    },
    runtime: {
      initial: null as RuntimeOutput | null,
      on: {
        runtime: (_state, event) => event.data.runtime,
        "runtime.removed": (state, event) =>
          state?.id === event.data.id ? null : state,
      },
    },
    attachments: items("attachment", (event) => event.data.attachment),
    runs: items("run", (event) => event.data.run),
    executions: items("execution", (event) => event.data.execution),
    outputs: items("output", (event) => event.data.output),
    consoles: items("console", (event) => event.data.console),
    variables: items("variable", (event) => event.data.variable),
    inputs: {
      initial: new Map() as ReadonlyMap<string, InputOutput>,
      on: {
        input: (state, event) => put(state, event.data.input),
        // Inputs have no removal event of their own: they leave with their execution.
        "execution.removed": (state, event) => {
          const kept = [...state.values()].filter(
            (input) => input.execution_id !== event.data.id,
          );

          return kept.length === state.size
            ? state
            : new Map(kept.map((input) => [input.id, input]));
        },
      },
    },
    custom: {
      initial: [] as ReadonlyArray<CustomEvent>,
      on: {
        custom: (state, event) =>
          [
            ...state,
            {
              type: event.data.custom.type,
              data: event.data.custom.data,
              requestId: event.data.request_id ?? null,
              time: event.data.time,
              cursor: event.id ?? null,
            },
          ].slice(-customLimit),
      },
    },
  });
}

type NotebookReducer = ReturnType<typeof notebookReducer>;

type NotebookReduced = NotebookReducer["initial"];

/**
 * One notebook's state, followed until {@link NotebookSession.close}.
 *
 * Opening the session opens the notebook's stream, which attaches this client to the
 * notebook for as long as it stays open. The notebook client also carries the
 * notebook's operations, so a caller edits and runs through `session.client`.
 */
export class NotebookSession {
  readonly client: NotebookClient;
  /** Settles with the state at the end of the first snapshot. */
  readonly ready: Promise<NotebookState>;
  readonly #reducer: NotebookReducer;
  readonly #events;
  readonly #listeners = new Listeners<NotebookState, NotebookStreamEvent>();
  #reduced: NotebookReduced;
  #status: Status = "connecting";
  #connected = false;
  #closed = false;
  #state: NotebookState;
  #failure: StreamFailure | undefined;

  constructor(client: NotebookClient, options: NotebookSessionOptions = {}) {
    this.client = client;
    this.#reducer = notebookReducer(options.customLimit ?? 200);
    this.#reduced = this.#reducer.initial;
    this.#state = this.#view();
    this.#events = client.events({ onStatus: (status) => this.#onStatus(status) });
    this.#events.subscribe(
      (event) => {
        this.#reduced = this.#reducer.reduce(this.#reduced, event);
        this.#publish(event);
      },
      (error) => {
        this.#failure = error === undefined ? undefined : { reason: error };
        this.#status = "closed";
        this.#publish(null);
      },
    );
    this.ready = this.waitFor((state) => state.phase === "live");
    this.ready.catch(() => {});
  }

  /** The state after the latest event. */
  get state(): NotebookState {
    return this.#state;
  }

  /** Why the stream stopped, when it stopped on its own. */
  get error() {
    return this.#failure?.reason;
  }

  /** Calls `listener` after every event with the new state. Returns a function that stops it. */
  subscribe(
    listener: (state: NotebookState, event: NotebookStreamEvent | null) => void,
  ) {
    return this.#listeners.add(listener);
  }

  /**
   * Settles once `predicate` holds, or rejects when the stream stops or after `timeout` ms.
   *
   * {@link NotebookSession.close} rejects every pending wait with {@link SessionClosed}.
   */
  waitFor(predicate: (state: NotebookState) => boolean, timeout = 10_000) {
    return until(
      () => this.#state,
      this.#listeners,
      () => this.#stopped(),
      predicate,
      timeout,
    );
  }

  /** Waits until a run has completed and returns it. */
  async settled(runId: string, timeout = 30_000): Promise<RunOutput> {
    const state = await this.waitFor(
      (current) => current.runs.get(runId)?.state.status === "completed",
      timeout,
    );

    const run = state.runs.get(runId);
    if (!run) {
      throw new Error("Missing completed run " + runId);
    }
    return run;
  }

  /** Closes the stream, which detaches this client from the notebook. */
  close(): void {
    this.#closed = true;
    this.#events.close();
    this.#status = "closed";
    this.#publish(null);
  }

  #stopped() {
    if (this.#failure !== undefined) {
      return this.#failure;
    }

    return this.#closed
      ? { reason: new SessionClosed("The notebook session was closed") }
      : undefined;
  }

  #onStatus(status: Status) {
    // A reconnect keeps confirmed state while the stream replays what it missed.
    if (status === "connecting" && this.#connected) {
      this.#reduced = this.#reducer.resume(this.#reduced);
    }

    if (status === "connected") {
      this.#connected = true;
    }
    this.#status = status;
    this.#publish(null);
  }

  #publish(event: NotebookStreamEvent | null) {
    this.#state = this.#view();
    this.#listeners.notify(this.#state, event);
  }

  #view(): NotebookState {
    return {
      phase: this.#reduced.phase,
      status: this.#status,
      notebook: this.#reduced.notebook,
      ...this.#reduced.resources,
    };
  }
}

/** The analysis when it describes the current document, and null otherwise. */
export function analysis(state: NotebookState): AnalysisOutput | null {
  return state.analysis !== null &&
    state.document !== null &&
    state.analysis.document_etag === state.document.etag
    ? state.analysis
    : null;
}

/** The cells in document order. Cells the order does not list yet come last. */
export function cells(
  state: Pick<NotebookState, "document" | "cells">,
): ReadonlyArray<CellOutput> {
  const order = state.document?.order ?? [];
  const listed = order.flatMap((id) => state.cells.get(id) ?? []);
  const ordered = new Set(order);
  const rest = [...state.cells.values()].filter((cell) => !ordered.has(cell.id));

  return [...listed, ...rest];
}

/** The output, console, and inputs one execution produced. */
export interface Results {
  readonly output: OutputOutput | null;
  readonly console: ReadonlyArray<ConsoleOutput>;
  readonly inputs: ReadonlyArray<InputOutput>;
  readonly variables: ReadonlyArray<VariableOutput>;
}

const bySeq = (a: { readonly seq: number }, b: { readonly seq: number }) =>
  a.seq - b.seq;

/** What an execution produced, with console entries and inputs in `seq` order. */
export function results(state: NotebookState, executionId: string): Results {
  const mine = <T extends { readonly execution_id: string }>(
    map: ReadonlyMap<string, T>,
  ) => [...map.values()].filter((item) => item.execution_id === executionId);

  return {
    output: mine(state.outputs)[0] ?? null,
    console: mine(state.consoles).sort(bySeq),
    inputs: mine(state.inputs).sort(bySeq),
    variables: mine(state.variables),
  };
}

/** Whether the notebook permits an operation for this client, such as `runtime.run`. */
export function permits(state: NotebookState, operation: string): boolean {
  return state.notebook?.operations.includes(operation) ?? false;
}
