import { Effect, Queue, Stream } from "effect";
import type { Semaphore } from "effect";
import * as Host from "../src/Host.ts";
import type * as Notebook from "../src/Notebook.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Schemas } from "../src/Protocol.ts";
import type * as Records from "../src/Records.ts";
import * as MockBackend from "./MockBackend.ts";

export const projectId = Schemas.ProjectId.make("p1");

export const project: Protocol.Project = {
  id: projectId,
  name: "Scratch",
  root: null,
  status: "indexed",
  message: null,
  operations: ["notebook.create"],
};

export const cellId = (id: string) => Schemas.CellId.make(id);

export const cell = (id: string, code: string): Protocol.CellInput => ({
  id: cellId(id),
  code,
});

/** Reads a stream incrementally for the lifetime of the scope. */
export const watch = Effect.fnUntraced(function* (
  stream: Stream.Stream<Records.Entry>,
) {
  const queue = yield* Queue.unbounded<Records.Entry>();
  yield* Stream.runForEach(stream, (entry) => Queue.offer(queue, entry)).pipe(
    Effect.forkScoped,
  );

  const until = (predicate: (entry: Records.Entry) => boolean) =>
    Effect.gen(function* () {
      const seen: Array<Records.Entry> = [];

      for (;;) {
        const entry = yield* Queue.take(queue);
        seen.push(entry);

        if (predicate(entry)) {
          return seen;
        }
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: "3 seconds",
        orElse: () => Effect.die(new Error("Timed out waiting for an event")),
      }),
    );

  return {
    until,
    ready: until((entry) => entry.event === "ready"),
    /** Every event queued so far, without waiting. */
    drain: Queue.clear(queue),
  };
});

/** Describes an event as its name and, for records with a status, that status. */
export function describe(entry: Records.Entry): string {
  const body = entry.data[entry.event];

  if (body && typeof body === "object") {
    if ("state" in body && body.state && typeof body.state === "object") {
      const state = body.state;
      const status = "status" in state ? state.status : undefined;
      const outcome = "outcome" in state ? state.outcome : undefined;
      return outcome && typeof outcome === "object" && "kind" in outcome && outcome.kind
        ? `${entry.event}:${status}:${outcome.kind}`
        : `${entry.event}:${status}`;
    }

    if ("status" in body) {
      return `${entry.event}:${String(body.status)}`;
    }
  }

  return entry.event;
}

/** The lock of a notebook a host answered, for a test that holds it. */
export const lockOf = (notebook: Notebook.Interface): Semaphore.Semaphore => {
  // SAFETY: a host answers each notebook's own `Notebook.Handle`, which has its lock.
  // @ts-expect-error The interface a host answers leaves the lock out.
  const handle: Notebook.Handle = notebook;

  return handle.lock;
};

/** The record an event carries, for a known kind. */
export const body = <A>(entry: Records.Entry): A => {
  // SAFETY: tests read the body of an event whose name they just checked.
  // @ts-expect-error An entry holds its data without per-kind types.
  const value: A = entry.data[entry.event];

  return value;
};

/** A host with one project and one notebook backed by the mock. */
export const setup = Effect.fnUntraced(function* (
  options: {
    readonly cells?: ReadonlyArray<Protocol.CellInput>;
    readonly mock?: MockBackend.Options;
    readonly host?: Host.Options;
    readonly operations?: ReadonlyArray<string>;
  } = {},
) {
  const host = yield* Host.make(options.host);
  const mock = MockBackend.make(options.mock);
  yield* host.addProject(project, { backend: mock.backend });

  const notebook = yield* host.registerNotebook({
    projectId,
    id: Schemas.NotebookId.make("n1"),
    name: "Revenue",
    cells: options.cells ?? [cell("a", "let x = 1"), cell("b", "use x\nshow done")],
    operations: options.operations,
    backend: mock.backend,
  });

  const instance = mock.instances.get(notebook.id);

  if (!instance) {
    throw new Error("The mock backend was not created");
  }

  return { host, notebook, mock, instance };
});
