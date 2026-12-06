import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer, Queue, Scope, Stream } from "effect";
import type { Schema } from "effect";
import { Toolkit } from "effect/ai";
import { vi } from "vite-plus/test";
import * as Calls from "../src/Calls.ts";
import * as Tools from "../src/Tools.ts";
import * as WebMcp from "../src/WebMcp.ts";

/** A model context that keeps what the page registered, as a browser would. */
const fakeContext = () => {
  const registered = new Map<
    string,
    { readonly tool: WebMcp.Definition; readonly signal: AbortSignal }
  >();
  const waits: Array<Promise<void>> = [];
  /** Each registration as `+name` and each unregistration as `-name`, in order. */
  const changes = Effect.runSync(Queue.unbounded<string>());
  const context: WebMcp.ModelContext = {
    registerTool: (tool, { signal }) => {
      registered.set(tool.name, { tool, signal });
      Queue.offerUnsafe(changes, `+${tool.name}`);
      signal.addEventListener("abort", () => {
        Queue.offerUnsafe(changes, `-${tool.name}`);
      });
      return Promise.resolve();
    },
    waitForToolsUntil: (promise) => {
      waits.push(promise);
    },
  };
  const execute = (name: string, input: Schema.JsonObject = {}) => {
    const found = registered.get(name);
    if (found === undefined) {
      throw new Error(`${name} is not registered`);
    }
    return found.tool.execute(input, { signal: new AbortController().signal });
  };
  return { context, registered, waits, changes, execute };
};

const toolkit = Toolkit.make(
  Tools.CatalogRead,
  Tools.GuideRead,
  Tools.NotebookRead,
  Tools.RuntimeRun,
  Tools.RuntimeExecute,
  Tools.NotebookSave,
  Tools.NotebookDelete,
  Tools.NotebookCreate,
);

const decision = {
  problem: {
    type: "urn:marimo:problem:decision-required",
    title: "Decision required",
    status: 409,
    detail: null,
  },
  next: "Call the tool again with `decisions`.",
  outcome: "refused" as const,
  current: [
    { id: "disk", prompt: "Overwrite?", options: [{ id: "keep", label: "Keep" }] },
  ],
};

/** Handlers that answer with what they were called with. */
const handlers = (calls: Array<string>, run: Effect.Effect<void> = Effect.void) =>
  toolkit.toLayer({
    catalog_read: (params) => Effect.succeed({ tool: "catalog_read", ...params }),
    guide_read: () => Effect.succeed("guide"),
    notebook_read: ({ host, notebook }) => Effect.succeed({ host, notebook }),
    runtime_run: ({ host, notebook, cells }) =>
      Effect.as(run, {
        host,
        notebook,
        run: { executions: (cells ?? []).map((cell) => ({ cell_id: `id-${cell}` })) },
      }),
    notebook_save: ({ decisions }) =>
      decisions === undefined ? Effect.fail(decision) : Effect.succeed({ saved: true }),
    notebook_delete: ({ notebook }) =>
      Effect.sync(() => {
        calls.push(`delete ${notebook}`);
        return { deleted: notebook };
      }),
    notebook_create: () => Effect.succeed({ created: true }),
    runtime_execute: ({ code }) => Effect.succeed({ executed: code }),
  });

const registerIn = (
  fake: ReturnType<typeof fakeContext>,
  options: WebMcp.Options,
  layer = handlers([]),
) =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    yield* WebMcp.register(toolkit, options).pipe(
      Effect.provide(layer),
      Effect.provideService(WebMcp.CurrentModelContext, fake.context),
      Scope.provide(scope),
    );
    return scope;
  });

it.live("registers every tool while the scope is open and unregisters on close", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const scope = yield* registerIn(fake, {});

    expect([...fake.registered.keys()]).toEqual([
      "catalog_read",
      "guide_read",
      "notebook_read",
      "runtime_run",
      "runtime_execute",
      "notebook_save",
      "notebook_delete",
      "notebook_create",
    ]);
    expect([...fake.registered.values()].some(({ signal }) => signal.aborted)).toBe(
      false,
    );

    yield* Scope.close(scope, Exit.void);

    expect([...fake.registered.values()].every(({ signal }) => signal.aborted)).toBe(
      true,
    );
  }),
);

it.live("registers nothing in a page without WebMCP", () =>
  Effect.gen(function* () {
    yield* WebMcp.register(toolkit).pipe(
      Effect.provide(handlers([])),
      Effect.provideService(WebMcp.CurrentModelContext, undefined),
      Effect.scoped,
    );
  }),
);

it.live("registers only the tools the offered operations back, with its own", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    yield* registerIn(fake, {
      offered: Stream.succeed(new Set(["runtime.run", "notebook.create"])),
    });

    expect([...fake.registered.keys()]).toEqual([
      "catalog_read",
      "guide_read",
      "notebook_read",
      "runtime_run",
      "notebook_create",
    ]);
  }),
);

it.live(
  "holds the page's tools as not ready until the offered operations are read",
  () =>
    Effect.gen(function* () {
      const fake = fakeContext();
      const offered = yield* Deferred.make<ReadonlySet<string>>();
      const registering = yield* registerIn(fake, {
        offered: Stream.fromEffect(Deferred.await(offered)),
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      let ready = false;
      void fake.waits[0]?.then(() => {
        ready = true;
      });

      expect(fake.waits).toHaveLength(1);
      expect(fake.registered.size).toBe(0);

      yield* Deferred.succeed(offered, new Set());
      yield* Fiber.join(registering);
      yield* Effect.promise(() => fake.waits[0] ?? Promise.resolve());

      expect(ready).toBe(true);
      expect(fake.registered.has("notebook_read")).toBe(true);
    }),
);

it.live("leaves bound fields out of the schema and fills them on each call", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    yield* registerIn(fake, { bound: { host: "sql", notebook: "n1" } });
    const run = fake.registered.get("runtime_run")?.tool.inputSchema;
    const catalog = fake.registered.get("catalog_read")?.tool.inputSchema;

    expect(Object.keys(run?.properties ?? {})).toEqual(["cells", "wait", "timeout_ms"]);
    expect(run?.required).toEqual([]);
    expect(catalog?.properties).toEqual({});
    expect(yield* Effect.promise(() => fake.execute("notebook_read"))).toEqual({
      host: "sql",
      notebook: "n1",
    });
    expect(
      yield* Effect.promise(() =>
        fake.execute("notebook_create", { host: "elsewhere", notebook: "x" }),
      ),
    ).toEqual({ created: true });
  }),
);

it.live("hints at what each call does from the tool's annotations", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    yield* registerIn(fake, {});
    const hints = (name: string) => fake.registered.get(name)?.tool.annotations;

    expect(hints("notebook_read")).toEqual({
      readOnlyHint: true,
      untrustedContentHint: true,
      consequentialHint: false,
    });
    expect(hints("runtime_run")).toEqual({
      readOnlyHint: false,
      untrustedContentHint: true,
      consequentialHint: true,
    });
    expect(hints("notebook_delete")?.consequentialHint).toBe(true);
    expect(hints("notebook_save")?.consequentialHint).toBe(true);
    expect(hints("runtime_execute")?.consequentialHint).toBe(true);
    expect(fake.registered.get("guide_read")?.tool.description).toContain(
      "catalog_read lists",
    );
  }),
);

it("marks every tool's result as content the agent reads as data", () => {
  for (const [name, tool] of Object.entries(Tools.toolkit.tools)) {
    expect(WebMcp.annotationsOf(tool).untrustedContentHint, name).toBe(true);
  }
});

it.live("saves with the person's decision and drops one a caller passes", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const questions: Array<WebMcp.Question> = [];
    yield* registerIn(fake, {
      bound: { host: "sql", notebook: "n1" },
      ask: (question) =>
        Effect.sync(() => {
          questions.push(question);
          return { _tag: "Declined" };
        }),
    });

    expect(
      Object.keys(
        fake.registered.get("notebook_save")?.tool.inputSchema.properties ?? {},
      ),
    ).toEqual([]);
    expect(
      yield* Effect.promise(() =>
        fake.execute("notebook_save", { decisions: { disk: "keep" } }),
      ),
    ).toMatchObject({ problem: { type: "urn:mori:agent:declined" } });
    expect(questions).toMatchObject([{ _tag: "Save", failure: decision }]);
  }),
);

it.live("registers on Chrome 149's navigator.modelContext and runs its calls", () =>
  Effect.gen(function* () {
    const registered = new Map<string, WebMcp.Definition>();
    vi.stubGlobal("navigator", {
      modelContext: {
        registerTool: (
          tool: WebMcp.Definition,
          { signal }: { signal: AbortSignal },
        ) => {
          registered.set(tool.name, tool);
          signal.addEventListener("abort", () => registered.delete(tool.name));
        },
      },
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));
    const scope = yield* Scope.make();
    yield* WebMcp.register(toolkit, { bound: { host: "sql", notebook: "n1" } }).pipe(
      Effect.provide(handlers([])),
      Scope.provide(scope),
    );

    expect(registered.has("notebook_read")).toBe(true);
    expect(
      yield* Effect.promise(
        () => registered.get("notebook_read")?.execute({}) ?? Promise.resolve(null),
      ),
    ).toEqual({ host: "sql", notebook: "n1" });

    yield* Scope.close(scope, Exit.void);
    expect(registered.size).toBe(0);
  }).pipe(Effect.scoped),
);

it.live("registers and unregisters only the tools a changed offer adds or drops", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const offers = yield* Queue.unbounded<ReadonlySet<string>>();
    yield* Queue.offer(offers, new Set(["runtime.run"]));
    yield* registerIn(fake, { offered: Stream.fromQueue(offers) });
    const kept = fake.registered.get("runtime_run");

    expect(fake.registered.has("notebook_create")).toBe(false);

    yield* Queue.clear(fake.changes);

    yield* Queue.offer(offers, new Set(["runtime.run", "notebook.create"]));
    expect(yield* Queue.take(fake.changes)).toBe("+notebook_create");
    expect(fake.registered.get("runtime_run")).toBe(kept);

    yield* Queue.offer(offers, new Set(["notebook.create"]));
    expect(yield* Queue.take(fake.changes)).toBe("-runtime_run");
    expect(yield* Queue.size(fake.changes)).toBe(0);
  }),
);

it.live("interrupts a call's handler when the call is aborted", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const interrupted = yield* Deferred.make<void>();
    yield* registerIn(
      fake,
      { bound: { host: "sql", notebook: "n1" } },
      handlers(
        [],
        Effect.never.pipe(
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        ),
      ),
    );
    const call = new AbortController();
    const pending = fake.registered
      .get("runtime_run")
      ?.tool.execute({}, { signal: call.signal });
    call.abort();

    yield* Deferred.await(interrupted);
    expect(
      yield* Effect.promise(
        () =>
          pending?.then(
            () => "settled",
            () => "rejected",
          ) ?? Promise.resolve("missing"),
      ),
    ).toBe("rejected");
  }),
);

it.live("asks the person before a delete and answers declined when they refuse", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const calls: Array<string> = [];
    const questions: Array<WebMcp.Question> = [];
    let answer: WebMcp.Answer = { _tag: "Declined" };
    yield* registerIn(
      fake,
      {
        bound: { host: "sql", notebook: "n1" },
        ask: (question) =>
          Effect.sync(() => {
            questions.push(question);
            return answer;
          }),
      },
      handlers(calls),
    );

    const refused = yield* Effect.promise(() => fake.execute("notebook_delete"));
    expect(questions).toEqual([{ _tag: "Delete", host: "sql", notebook: "n1" }]);
    expect(calls).toEqual([]);
    expect(refused).toMatchObject({
      problem: { type: "urn:mori:agent:declined" },
      outcome: "refused",
    });

    answer = { _tag: "Confirmed", result: null };
    expect(yield* Effect.promise(() => fake.execute("notebook_delete"))).toEqual({
      deleted: "n1",
    });
    expect(calls).toEqual(["delete n1"]);
  }),
);

it.live("asks the person before a run that names cells or runs scratch code", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const questions: Array<WebMcp.Question> = [];
    let answer: WebMcp.Answer = { _tag: "Declined" };
    yield* registerIn(fake, {
      bound: { host: "hurl", notebook: "n1" },
      ask: (question) =>
        Effect.sync(() => {
          questions.push(question);
          return answer;
        }),
    });

    const refused = yield* Effect.promise(() =>
      fake.execute("runtime_run", { cells: ["order"] }),
    );
    expect(questions).toEqual([
      { _tag: "Run", host: "hurl", notebook: "n1", cells: ["order"] },
    ]);
    expect(refused).toMatchObject({ problem: { type: "urn:mori:agent:declined" } });

    answer = { _tag: "Confirmed", result: null };
    expect(
      yield* Effect.promise(() => fake.execute("runtime_run", { cells: ["order"] })),
    ).toMatchObject({ run: { executions: [{ cell_id: "id-order" }] } });
    yield* Effect.promise(() => fake.execute("runtime_run"));
    expect(questions).toHaveLength(2);

    answer = { _tag: "Declined" };
    const code = 'POST {{github}}/repos/marimo-team/marimo/issues\n{"title": "Hello"}';
    expect(
      yield* Effect.promise(() => fake.execute("runtime_execute", { code })),
    ).toMatchObject({ problem: { type: "urn:mori:agent:declined" } });
    expect(questions.at(-1)).toEqual({
      _tag: "Execute",
      host: "hurl",
      notebook: "n1",
      code,
    });
  }),
);

it.live("finishes a save that needs decisions with the person's answer", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const questions: Array<WebMcp.Question> = [];
    yield* registerIn(fake, {
      bound: { host: "sql", notebook: "n1" },
      ask: (question) =>
        Effect.sync(() => {
          questions.push(question);
          return { _tag: "Confirmed", result: { saved: true, etag: "e2" } };
        }),
    });

    expect(yield* Effect.promise(() => fake.execute("notebook_save"))).toEqual({
      saved: true,
      etag: "e2",
    });
    expect(questions).toMatchObject([
      { _tag: "Save", host: "sql", notebook: "n1", failure: decision },
    ]);
  }),
);

it.live("declines consequential steps when no one can be asked", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const calls: Array<string> = [];
    yield* registerIn(
      fake,
      { bound: { host: "sql", notebook: "n1" } },
      handlers(calls),
    );

    expect(yield* Effect.promise(() => fake.execute("notebook_delete"))).toMatchObject({
      problem: { type: "urn:mori:agent:declined" },
    });
    expect(calls).toEqual([]);
  }),
);

it.live("publishes each call with the cells it named or ran", () =>
  Effect.gen(function* () {
    const fake = fakeContext();
    const calls = yield* Layer.build(Calls.Calls.layer);
    const seen = yield* Calls.calls.pipe(
      Stream.take(1),
      Stream.runCollect,
      Effect.provide(calls),
      Effect.forkChild,
    );
    yield* Effect.yieldNow;
    yield* registerIn(fake, { bound: { host: "sql", notebook: "n1" } }).pipe(
      Effect.provide(calls),
    );
    yield* Effect.promise(() => fake.execute("runtime_run", { cells: ["chart"] }));
    expect(yield* Fiber.join(seen)).toEqual([
      {
        tool: "runtime_run",
        host: "sql",
        notebook: "n1",
        cells: ["chart", "id-chart"],
        failed: false,
      },
    ]);
  }).pipe(Effect.scoped),
);
