/**
 * The agent's tools and a person's client on one notebook, in process, on a host with
 * scripted cells. A test can hold what the agent's stream delivers and answer or delay
 * its requests, so it decides the order in which the agent learns things.
 */
import { expect } from "@effect/vitest";
import type { Client } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import * as MockBackend from "@mori/core/testing/MockBackend";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { Effect, Layer, Schema } from "effect";
import * as Failure from "../src/Failure.ts";
import * as Files from "../src/Files.ts";
import * as Handlers from "../src/Handlers.ts";
import * as Hosts from "../src/Hosts.ts";
import * as Layouts from "../src/Layouts.ts";
import * as Reads from "../src/Reads.ts";
import * as Renders from "../src/Renders.ts";
import * as Runs from "../src/Runs.ts";
import * as Tools from "../src/Tools.ts";

const token = "handlers";
const target = { host: "lab", notebook: "n1" };

const absent = <A>(what: string) =>
  Effect.fail(Failure.local(what, "The test has none.", "")) as Effect.Effect<
    A,
    Failure.Failure
  >;

/** Part of a tool's input, before the toolkit decodes it. */
export type Input = Schema.Json;
type Fields = Readonly<Record<string, Schema.Json>>;

interface Options {
  readonly backend?: MockBackend.Options;
  readonly operations?: ReadonlyArray<string>;
  /** What the project permits besides its notebooks' operations. */
  readonly projectOperations?: ReadonlyArray<string>;
  /** The directory of the host's project. Defaults to none. */
  readonly root?: string;
  /** How long one call waits in all, in milliseconds. */
  readonly patience?: number;
  /** Where the agent's reads are kept. Defaults to memory. */
  readonly reads?: Layer.Layer<Reads.Service>;
  /** Answers one of the agent's requests in place of the host, now or later. */
  readonly intercept?: (
    path: string,
  ) => Response | undefined | Promise<Response | undefined>;
  /** Whether the host never answers one of the agent's reads. */
  readonly silent?: (path: string) => boolean;
  /** Runs once the host answered one of the agent's requests, before the agent hears it. */
  readonly answered?: (path: string) => Promise<void> | undefined;
}

/** Holds back what notebook streams deliver, and drops them as a lost connection does. */
const makeGate = () => {
  let open = Promise.resolve();
  let release: (() => void) | undefined;
  const connected = new Set<TransformStreamDefaultController<Uint8Array>>();
  return {
    drop: () => {
      for (const controller of connected) {
        controller.terminate();
      }
      connected.clear();
    },
    hold: () => {
      open = new Promise((resolve) => {
        release = resolve;
      });
    },
    release: () => release?.(),
    through: (response: Response) =>
      response.body === null
        ? response
        : new Response(
            response.body.pipeThrough(
              new TransformStream<Uint8Array, Uint8Array>({
                start: (controller) => {
                  connected.add(controller);
                },
                transform: async (chunk, controller) => {
                  await open;
                  controller.enqueue(chunk);
                },
              }),
            ),
            { status: response.status, headers: response.headers },
          ),
  };
};

const cell = (id: string, code: string) => ({
  id: Protocol.Schemas.CellId.make(id),
  code,
  name: id,
});

/** The agent's tools and a person's client on one notebook with three cells. */
export const open = (options: Options = {}) =>
  Effect.gen(function* () {
    const { backend } = MockBackend.make(options.backend);
    const projectId = Protocol.Schemas.ProjectId.make("p1");
    let running: Host.Interface | undefined;
    let root = options.root ?? null;
    const seeded = Layer.effectDiscard(
      Effect.gen(function* () {
        const host = yield* Host.Service;
        yield* host.addProject(
          {
            id: projectId,
            name: "Scratch",
            root,
            status: "indexed",
            message: null,
            operations: [...(options.projectOperations ?? [])],
          },
          { backend },
        );
        running = host;
        yield* host.registerNotebook({
          projectId,
          id: Protocol.Schemas.NotebookId.make("n1"),
          name: "Prices",
          cells: [
            cell("price", "let price = 1"),
            cell("tax", "let tax = 2"),
            cell("total", "use price\nuse tax\nlet total = 3"),
          ],
          backend,
          operations: options.operations,
        });
      }),
    );
    const serve = () =>
      Http.toWebHandler(Layer.provideMerge(seeded, Host.layer()), { token });
    let app = serve();
    yield* Effect.addFinalizer(() => Effect.promise(() => app.dispose()));
    const sent: Array<string> = [];
    const gate = makeGate();
    const theirs = makeGate();
    yield* Effect.addFinalizer(() => Effect.sync(gate.release));
    const connect = (attachment: Session.Attachment, agent: boolean): Client =>
      Session.connect({
        url: `http://127.0.0.1:2718${Protocol.basePath}`,
        token,
        attachment,
        fetch: async (input, init) => {
          const request = new Request(input, init);
          request.headers.set("host", "127.0.0.1:2718");
          const path = new URL(request.url).pathname;
          const asks = agent && request.method !== "GET";
          if (asks) {
            sent.push(path);
            const answer = await options.intercept?.(path);
            if (answer !== undefined) {
              return answer;
            }
          }
          if (agent && options.silent?.(path) === true) {
            return new Promise(() => {});
          }
          const response = await app.handler(request, {
            remoteAddress: "127.0.0.1",
            localPort: 2718,
          });
          if (asks) {
            await options.answered?.(path);
          }
          return path.endsWith("/events")
            ? (agent ? gate : theirs).through(response)
            : response;
        },
      });

    const services = Layer.mergeAll(
      options.patience === undefined
        ? Layer.empty
        : Layer.succeed(Runs.Patience, options.patience),
      options.reads ?? Reads.memory,
      Layer.effect(
        Hosts.Service,
        Hosts.make(
          { name: "agent" },
          Effect.succeed([
            {
              id: "lab",
              name: "lab",
              url: "http://127.0.0.1",
              process: "lab",
              fetch: globalThis.fetch,
              sharesDisk: false,
              connect: (attachment) => connect(attachment, true),
            },
          ]),
        ),
      ),
      Layer.succeed(
        Files.Service,
        Files.Service.of({
          read: (path) =>
            path === "rates.csv"
              ? Effect.succeed({ name: path, bytes: new Uint8Array([1]) })
              : absent("file"),
          write: () => absent("file"),
        }),
      ),
      Layer.succeed(
        Layouts.Service,
        Layouts.Service.of({
          read: () => absent("layout"),
          edit: () => absent("layout"),
        }),
      ),
      Layer.succeed(
        Renders.Service,
        Renders.Service.of({ render: () => absent("render") }),
      ),
    );
    const context = yield* Layer.build(
      Handlers.layer.pipe(Layer.provideMerge(services)),
    );
    const toolkit = yield* Tools.toolkit.pipe(Effect.provide(context));

    const call = (name: keyof typeof Tools.toolkit.tools, input: Fields) =>
      Tools.settle(
        name,
        toolkit.handle(name, { ...target, ...input }, undefined, Tools.strict),
      ).pipe(Effect.provide(context));
    /** Calls a tool that should work and decodes its reply. */
    const ok = <A, I>(
      schema: Schema.Codec<A, I>,
      name: keyof typeof Tools.toolkit.tools,
      input: Fields,
    ) =>
      Effect.flatMap(call(name, input), ({ result, failed }) => {
        expect(failed, JSON.stringify(result)).toBe(false);
        return Schema.decodeUnknownEffect(schema)(result);
      });
    /** Calls a tool that should fail and decodes its failure. */
    const refused = (name: keyof typeof Tools.toolkit.tools, input: Fields) =>
      Effect.flatMap(call(name, input), ({ result, failed }) => {
        expect(failed, JSON.stringify(result)).toBe(true);
        return Schema.decodeUnknownEffect(Failure.Failure)(result);
      });

    const person = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new Session.NotebookSession(
            connect({ kind: "browser", name: "person" }, false).notebook("n1"),
          ),
      ),
      (session) => Effect.sync(() => session.close()),
    );
    yield* Effect.promise(() => person.ready);
    /** Waits until the agent's stream shows a change a person made. */
    const reaches = (predicate: (state: Session.NotebookState) => boolean) =>
      Effect.flatMap(Hosts.Service, (hosts) => hosts.open(target)).pipe(
        Effect.flatMap(({ session }) =>
          Effect.promise(() => session.waitFor(predicate)),
        ),
        Effect.provide(context),
      );
    /** Adds a notebook to the host, as an import or a join does. */
    const register = (id: string) =>
      running?.registerNotebook({
        projectId,
        id: Protocol.Schemas.NotebookId.make(id),
        name: id,
        cells: [],
        backend,
      }) ?? Effect.die("The host is not running.");
    const making = (input: Fields, name: "notebook_create" | "catalog") =>
      Tools.settle(
        name,
        toolkit.handle(name, { host: target.host, ...input }, undefined, Tools.strict),
      ).pipe(Effect.provide(context));
    /** Creates a notebook, or calls catalog, which take no notebook to work on. */
    const create = <A, I>(
      schema: Schema.Codec<A, I>,
      input: Fields,
      name: "notebook_create" | "catalog" = "notebook_create",
    ) =>
      Effect.flatMap(making(input, name), ({ result, failed }) => {
        expect(failed, JSON.stringify(result)).toBe(false);
        return Schema.decodeUnknownEffect(schema)(result);
      });
    /** Fails to create a notebook and decodes why. */
    const uncreated = (input: Fields) =>
      Effect.flatMap(making(input, "notebook_create"), ({ result, failed }) => {
        expect(failed, JSON.stringify(result)).toBe(true);
        return Schema.decodeUnknownEffect(Failure.Failure)(result);
      });
    return {
      call: ok,
      refused,
      create,
      uncreated,
      person,
      reaches,
      register,
      sent,
      /** Closes the agent's streams of the notebook, as when its host is gone. */
      leave: Effect.flatMap(Hosts.Service, (hosts) => hosts.close(target)).pipe(
        Effect.provide(context),
      ),
      /** Holds what the agent's stream delivers from now on, and lets it go on. */
      stream: { hold: gate.hold, release: gate.release },
      /**
       * Replaces the host by a new process with the same notebook and no runtime, for the
       * project in `directory` when one is given.
       */
      restart: (directory = root) =>
        Effect.promise(async () => {
          const old = app;
          root = directory;
          app = serve();
          gate.drop();
          theirs.drop();
          await old.dispose();
        }),
    };
  });

export const Any = Schema.Record(Schema.String, Schema.Json);
export const Edited = Schema.Struct({
  cells: Schema.Array(Schema.Struct({ id: Schema.String })),
  undo: Any,
  run: Schema.NullOr(Any),
});

export const cells = (...changes: ReadonlyArray<Input>) => ({
  edit: { kind: "cells", changes },
});
export const replace = (id: string, code: string) => ({
  kind: "replace_cell",
  cell: { id, code },
});
export const canvas = (patch: Input) => ({ edit: { kind: "canvas", patch } });
export const everything = { view: { kind: "cells" } };

/** What a person sees of the cells, in order. */
export const shape = (state: Session.NotebookState) =>
  Session.cells(state).map(({ id, name, code }) => ({ id, name, code }));

/** Sets the notebook's guide as a person does, and answers once everyone sees it. */
export const guide = (person: Session.NotebookSession, text: string) =>
  Effect.promise(async () => {
    const answer = await person.client.configure({
      base_etag: person.state.document?.app_config_etag ?? "*",
      set: { [Guide.key]: text },
    });
    expect(answer.ok).toBe(true);
    await person.waitFor((state) => state.document?.app_config[Guide.key] === text);
  });

/** A refusal as a host answers it. */
export const problem = (status: number, kind: string, detail: string) =>
  Response.json(
    { type: `urn:marimo:problem:${kind}`, title: kind, status, detail },
    { status, headers: { "content-type": "application/problem+json" } },
  );

/** Replaces the notebook's canvas as a person's page does. */
export const draw = (person: Session.NotebookSession, drawn: Canvas.Canvas) =>
  Effect.promise(async () => {
    const answer = await person.client.configure({
      base_etag: person.state.document?.app_config_etag ?? "*",
      set: { [Canvas.key]: Schema.decodeUnknownSync(Schema.Json)(drawn) },
    });
    expect(answer.ok).toBe(true);
    const etag = answer.ok ? answer.data.document.app_config_etag : "";
    await person.waitFor((state) => state.document?.app_config_etag === etag);
  });
