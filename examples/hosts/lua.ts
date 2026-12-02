/**
 * Serves a Lua ball simulation and level designer through the marimo host protocol.
 *
 * Run `bun examples/hosts/lua.ts`, start a notebook's runtime and run its scene.
 * The Lua runtime lives until that notebook stops. Changing an input updates the
 * running scene and the SVG in the existing output.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { serveHost } from "@mori/cli/Serve";
import * as Backend from "@mori/core/Backend";
import * as Host from "@mori/core/Host";
import * as Ids from "@mori/core/Ids";
import { Problems, Schemas } from "@mori/core/Protocol";
import type * as Protocol from "@mori/core/Protocol";
import * as Value from "@mori/core/Value";
import { Effect, Fiber, Layer, Schema } from "effect";
import { LuaFactory } from "wasmoon";
import type { LuaEngine } from "wasmoon";

const directory = NodeUrl.fileURLToPath(new URL("./lua", import.meta.url));
const sceneCell = Schemas.CellId.make("scene");
const operations = [
  "runtime.start",
  "runtime.stop",
  "runtime.restart",
  "runtime.run",
  "runtime.cancel",
  "runtime.interrupt",
  "mori.binding.commit",
  "mori.value.read",
];
const controls = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      value: Schema.Finite,
      min: Schema.Finite,
      max: Schema.Finite,
      step: Schema.Finite,
    }),
  ),
);

const loadError = (cause: unknown) =>
  new Backend.BackendError({ message: String(cause) });
const inputs = (lua: LuaEngine) => controls(lua.global.call("controls")[0]);

const prepare = (source: string) =>
  Effect.gen(function* () {
    const lua = yield* Effect.acquireRelease(
      Effect.tryPromise({
        try: () =>
          new LuaFactory().createEngine({
            injectObjects: false,
            enableProxy: false,
          }),
        catch: loadError,
      }),
      (engine) => Effect.sync(() => engine.global.close()),
    );
    const bindings = yield* Effect.try({
      try: () => {
        lua.doStringSync(source);
        return inputs(lua).map(({ id, value, min, max, step }) => ({
          id,
          value,
          control: { kind: "number" as const, min, max, step },
        }));
      },
      catch: loadError,
    });
    return { lua, bindings };
  });

const make: Backend.Make = ({ document, report }) =>
  Effect.gen(function* () {
    const source = document.cells.get(sceneCell);
    if (!source) {
      return yield* new Backend.BackendError({ message: "Missing Lua scene" });
    }
    let active: LuaEngine | undefined;
    let started = 0;
    let displayed: Protocol.ExecutionId | undefined;
    const captures = new Map<string, { revision: Protocol.Revision; value: number }>();
    const elapsed = () => (performance.now() - started) / 1000;

    const draw = (lua: LuaEngine, executionId: Protocol.ExecutionId) => {
      const svg = Schema.decodeUnknownSync(Schema.String)(
        lua.global.call("draw", elapsed())[0],
      );
      return report(
        Backend.Event.OutputDisplayed({
          executionId,
          media: { mimetype: "image/svg+xml", data: svg },
        }),
      );
    };
    return {
      prepare: () => prepare(source.code),
      start: (runtimeId, prepared: Effect.Success<ReturnType<typeof prepare>>) =>
        Effect.gen(function* () {
          active = prepared.lua;
          started = performance.now();
          displayed = undefined;
          captures.clear();
          yield* report(
            Backend.Event.Running({
              runtimeId,
              version: "Lua 5.4",
              bindings: prepared.bindings,
            }),
          );
        }),
      stop: (runtimeId) =>
        Effect.gen(function* () {
          active = undefined;
          displayed = undefined;
          captures.clear();
          yield* report(Backend.Event.Stopped({ runtimeId }));
        }),
      runCells: ({ runId, document: current, cellIds }) =>
        Effect.gen(function* () {
          const lua = active;
          const cell = current.cells.get(sceneCell);
          if (!cell || !lua || !cellIds.includes(sceneCell)) {
            return yield* report(
              Backend.Event.RunDone({
                runId,
                outcome: "failed",
                message: "Scene unavailable",
              }),
            );
          }
          const executionId = Ids.execution();
          yield* report(
            Backend.Event.Planned({
              runId,
              executions: [
                {
                  id: executionId,
                  cellId: sceneCell,
                  codeFingerprint: cell.code_fingerprint,
                },
              ],
            }),
          );
          yield* report(Backend.Event.Started({ executionId }));
          yield* draw(lua, executionId);
          for (const { id: name, value } of inputs(lua)) {
            captures.set(name, {
              revision: { execution_id: executionId, update: 0 },
              value,
            });
            yield* report(
              Backend.Event.VariableBound({
                executionId,
                name,
                type: "number",
                preview: String(value),
              }),
            );
          }
          displayed = executionId;
          yield* report(
            Backend.Event.Completed({ executionId, outcome: { kind: "succeeded" } }),
          );
          yield* report(Backend.Event.RunDone({ runId, outcome: "succeeded" }));
        }),
      commitBinding: (name: string, value: Protocol.Json) =>
        Effect.gen(function* () {
          if (typeof value !== "number" || !active) {
            return yield* new Problems.InvalidRequestProblem({
              detail: "A running Lua scene accepts numeric inputs",
            });
          }
          active.global.call("configure", name, value, elapsed());
          const capture = captures.get(name);
          if (capture) {
            captures.set(name, {
              value,
              revision: { ...capture.revision, update: capture.revision.update + 1 },
            });
          }
          if (displayed) {
            yield* draw(active, displayed);
          }
        }),
      readValue: (name, revision, accept) =>
        Effect.sync(() => {
          const capture = captures.get(name);
          if (
            capture?.revision.execution_id !== revision.execution_id ||
            capture.revision.update !== revision.update
          ) {
            return null;
          }
          return Value.accepts(accept, "json")
            ? Value.json(capture.value)
            : { encoding: "json" as const, mode: "sample" as const };
        }),
      cancel: () => Effect.void,
      interrupt: Effect.void,
      replyInput: () =>
        Effect.fail(
          new Problems.NotFoundProblem({
            detail: "The scene has no pending text prompt",
          }),
        ),
      forget: () => Effect.void,
    };
  });

/** Provides the Lua host with a project rooted at the example scene files. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* Host.Service;
    const projectId = Schemas.ProjectId.make("lua");
    yield* host.addProject(
      {
        id: projectId,
        name: "Lua playground",
        root: directory,
        status: "indexed",
        message: null,
        operations: [],
      },
      { backend: make },
    );
    for (const name of ["physics", "level"]) {
      const path = name + ".lua";
      const code = yield* Effect.tryPromise({
        try: () => NodeFs.readFile(NodePath.join(directory, path), "utf8"),
        catch: loadError,
      });
      yield* host.registerNotebook({
        projectId,
        name: name + ".lua",
        path,
        cells: [{ id: sceneCell, name: "scene", code, config: { hide_code: true } }],
        backend: make,
        saved: true,
        operations,
      });
    }
  }),
).pipe(Layer.provideMerge(Host.layer({ operations })));

if (import.meta.main) {
  const server = Effect.runFork(
    Effect.gen(function* () {
      const served = yield* serveHost({ host: layer, name: "mori-lua", port: 0 });
      process.stdout.write(`Serving ${served.api}\nRecord ${served.record}\n`);
      return yield* Effect.never;
    }).pipe(Effect.scoped),
  );
  process.once("SIGINT", () => Effect.runFork(Fiber.interrupt(server)));
}
