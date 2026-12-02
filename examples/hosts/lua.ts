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
  "notebook.edit",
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

const literal =
  /\s*(-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')\s*(?:,|$)/y;

/** The literal a Lua scene writes, as a parameter declares it. */
const literalOf = (written: string) =>
  written === "true" || written === "false"
    ? {
        kind: "boolean" as const,
        value: written === "true",
        spelling: ["false", "true"] as const,
      }
    : written.startsWith('"') || written.startsWith("'")
      ? {
          kind: "text" as const,
          value: written
            .slice(1, -1)
            .replaceAll(/\\(.)/g, (_, char: string) =>
              char === "n" ? "\n" : char === "t" ? "\t" : char,
            ),
          quote: written.startsWith('"') ? ('"' as const) : ("'" as const),
        }
      : {
          kind: "number" as const,
          value: Number(written),
          integer: !/[.eE]/.test(written),
        };

/**
 * Declares the scene's top-level `local` literals as parameters, such as
 * `local floor = 160`. A value the scene lists in `controls()` is a live input instead,
 * so its literal is only where the runtime starts.
 */
const syntax: Backend.Backend["syntax"] = {
  language: "lua",
  describe: (code) => {
    const controlled = new Set(
      [...code.matchAll(/\bid\s*=\s*"([A-Za-z_]\w*)"/g)].map(([, id]) => id),
    );
    const parameters = [];
    let depth = 0;

    for (const [line, text] of code.split("\n").entries()) {
      if (/^(?:local\s+)?function\b/.test(text)) {
        depth += /\bend\s*(?:--.*)?$/.test(text) ? 0 : 1;
        continue;
      }
      if (/^end\b/.test(text)) {
        depth = Math.max(0, depth - 1);
        continue;
      }
      const head = /^local\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*=/.exec(text);

      if (depth > 0 || head === null) {
        continue;
      }
      const names = head[1].split(",").map((name) => name.trim());
      const values: Array<{ readonly start: number; readonly written: string }> = [];
      const rest = text.replace(/\s*--.*$/, "");

      literal.lastIndex = head[0].length;
      for (let match = literal.exec(rest); match !== null; match = literal.exec(rest)) {
        values.push({
          start: match.index + match[0].indexOf(match[1]),
          written: match[1],
        });
        if (literal.lastIndex >= rest.length) {
          break;
        }
      }
      if (values.length !== names.length || literal.lastIndex < rest.length) {
        continue;
      }
      for (const [index, name] of names.entries()) {
        const { start, written } = values[index];

        if (!controlled.has(name)) {
          parameters.push({
            name,
            range: {
              start: { line, character: start },
              end: { line, character: start + written.length },
            },
            literal: literalOf(written),
          });
        }
      }
    }

    return { language: "lua", parameters, sql: null };
  },
};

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
    /** The scene source `active` evaluated. */
    let loaded = "";
    /** A Lua state a run loaded from edited source, which the backend closes itself. */
    let reloaded: LuaEngine | undefined;
    /** Each live input's value, which survives a run that reloads the scene. */
    const values = new Map<string, number>();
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
      syntax,
      prepare: () => prepare(source.code),
      start: (runtimeId, prepared: Effect.Success<ReturnType<typeof prepare>>) =>
        Effect.gen(function* () {
          active = prepared.lua;
          loaded = source.code;
          values.clear();
          for (const binding of prepared.bindings) {
            values.set(binding.id, binding.value);
          }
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
          reloaded?.global.close();
          reloaded = undefined;
          displayed = undefined;
          captures.clear();
          yield* report(Backend.Event.Stopped({ runtimeId }));
        }),
      runCells: ({ runId, document: current, cellIds }) =>
        Effect.gen(function* () {
          const cell = current.cells.get(sceneCell);
          if (cell && active && cell.code !== loaded) {
            // A run evaluates the edited scene in a fresh state, which keeps the
            // current value of each live input.
            const fresh = yield* Effect.result(
              Effect.acquireUseRelease(
                Effect.tryPromise({
                  try: () =>
                    new LuaFactory().createEngine({
                      injectObjects: false,
                      enableProxy: false,
                    }),
                  catch: loadError,
                }),
                (engine) =>
                  Effect.try({
                    try: () => {
                      engine.doStringSync(cell.code);
                      for (const [name, value] of values) {
                        engine.global.call("configure", name, value, elapsed());
                      }
                      return engine;
                    },
                    catch: loadError,
                  }),
                (engine, exit) =>
                  Effect.sync(() => {
                    if (exit._tag === "Failure") {
                      engine.global.close();
                    }
                  }),
              ),
            );
            if (fresh._tag === "Failure") {
              return yield* report(
                Backend.Event.RunDone({
                  runId,
                  outcome: "failed",
                  message: fresh.failure.message,
                }),
              );
            }
            reloaded?.global.close();
            reloaded = fresh.success;
            active = fresh.success;
            loaded = cell.code;
          }
          const lua = active;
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
          values.set(name, value);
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
