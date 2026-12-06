/**
 * A host whose cells define numbers from other cells' names, such as
 * `tax = price * 0.25` and `total = price + tax`.
 *
 * Run `bun examples/hosts/arithmetic.ts` to serve it on a free port and publish a
 * discovery record for `mori web`, `mori hosts`, and `marimo pair list`.
 *
 * @module
 */
import { serveHost } from "@mori/cli/Serve";
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Host from "@mori/core/Host";
import * as Ids from "@mori/core/Ids";
import { Problems, Schemas } from "@mori/core/Protocol";
import type * as Protocol from "@mori/core/Protocol";
import { Effect, Fiber, Layer } from "effect";

/** Splits `name = expression` into the name it defines and the names it reads. */
const parse = (code: string) => {
  const [, name = "", expression = ""] = /^\s*(\w+)\s*=(.*)$/s.exec(code) ?? [];
  return { name, expression, refs: [...new Set(expression.match(/[A-Za-z_]\w*/g))] };
};

/** Evaluates a sum of products of numbers and names, such as `price * 0.25 + 5`. */
const evaluate = (code: string, values: ReadonlyMap<string, number>) => {
  const { name, expression } = parse(code);
  const factor = (token: string) => {
    const value = /^[\d.]+$/.test(token) ? Number(token) : values.get(token);
    if (value === undefined || Number.isNaN(value)) {
      throw new Error(`${token || "a term"} is not defined`);
    }
    return value;
  };
  const product = (term: string) =>
    term.split("*").reduce((value, token) => value * factor(token.trim()), 1);
  if (name === "") {
    throw new Error("Expected `name = expression`");
  }
  return { name, value: expression.split("+").reduce((sum, t) => sum + product(t), 0) };
};

/** Each cell's name, the names it reads, and the cells that define them. */
const analyze = (document: Document.State) => {
  const cells = [...document.cells.values()].map((c) => ({
    id: c.id,
    ...parse(c.code),
  }));
  return Object.fromEntries(
    cells.map(({ id, name, refs }): [string, Protocol.CellAnalysis] => [
      id,
      {
        defs: name === "" ? [] : [name],
        refs,
        parents: cells.flatMap((other) =>
          refs.includes(other.name) ? [other.id] : [],
        ),
        diagnostics: [],
      },
    ]),
  );
};

/** Declares a cell that sets a name to a number, such as `price = 120`, as a parameter. */
const syntax: Backend.Backend["syntax"] = {
  language: "plaintext",
  describe: (code) => {
    const [, name, equals, literal] = /^(\w+)(\s*=\s*)([\d.]+)\s*$/.exec(code) ?? [];
    const value = Number(literal);

    if (name === undefined || equals === undefined || literal === undefined) {
      return { language: "plaintext", parameters: [], sql: null, manual: false };
    }
    const start = name.length + equals.length;

    return {
      language: "plaintext",
      parameters: Number.isFinite(value)
        ? [
            {
              name,
              range: {
                start: { line: 0, character: start },
                end: { line: 0, character: start + literal.length },
              },
              literal: { kind: "number", value, integer: !literal.includes(".") },
            },
          ]
        : [],
      sql: null,
      manual: false,
    };
  },
};

/** A failed outcome that shows the error's message. */
const failure = (error: unknown): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: {
    kind: "exception",
    name: "Error",
    message: error instanceof Error ? error.message : String(error),
    source: "arithmetic",
    severity: "error",
    range: null,
    traceback: null,
    related: [],
  },
});

/** Builds one notebook's backend, whose runtime holds the values its cells defined. */
const make: Backend.Make = ({ report }) =>
  Effect.sync(() => {
    const values = new Map<string, number>();

    return {
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.andThen(
          Effect.sync(() => values.clear()),
          report(Backend.Event.Running({ runtimeId })),
        ),
      stop: (runtimeId) => report(Backend.Event.Stopped({ runtimeId })),
      analyze: (document) => Effect.succeed(analyze(document)),
      syntax,
      runCells: ({ runId, document, cellIds }) =>
        Effect.gen(function* () {
          // The requested cells and every cell that reads from them, parents first.
          const cells = [...document.cells.values()];
          const graph = analyze(document);
          const seen = new Set<Document.Cell>();
          const order: Array<Document.Cell> = [];
          const visit = (cell: Document.Cell) => {
            if (!seen.has(cell)) {
              seen.add(cell);
              cells
                .filter((c) => graph[c.id]?.parents?.includes(cell.id))
                .forEach(visit);
              order.unshift(cell);
            }
          };
          cells.filter((cell) => cellIds.includes(cell.id)).forEach(visit);

          const executions = order.map((cell) => ({
            id: Ids.execution(),
            cellId: cell.id,
            codeFingerprint: cell.code_fingerprint,
            code: cell.code,
          }));
          yield* report(Backend.Event.Planned({ runId, executions }));

          let failed = false;
          for (const { id: executionId, code } of executions) {
            yield* report(Backend.Event.Started({ executionId }));
            let outcome: Protocol.ExecutionOutcome = { kind: "succeeded" };
            try {
              const { name, value } = evaluate(code, values);
              const preview = String(value);
              values.set(name, value);
              const media = { mimetype: "text/plain", data: preview };
              yield* report(Backend.Event.OutputDisplayed({ executionId, media }));
              yield* report(
                Backend.Event.VariableBound({ executionId, name, preview }),
              );
            } catch (error) {
              failed = true;
              values.delete(parse(code).name);
              outcome = failure(error);
            }
            yield* report(Backend.Event.Completed({ executionId, outcome }));
          }
          const outcome = failed ? "failed" : "succeeded";
          yield* report(Backend.Event.RunDone({ runId, outcome }));
        }),
      cancel: () => Effect.void,
      interrupt: Effect.void,
      replyInput: (inputId) =>
        Effect.fail(new Problems.NotFoundProblem({ detail: `No input ${inputId}` })),
      forget: () => Effect.void,
    };
  });

const projectId = Schemas.ProjectId.make("arithmetic");
const cell = (id: string, code: string) => ({ id: Schemas.CellId.make(id), code });

/** A host with one in-memory project holding a notebook that prices an order. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* Host.Service;
    yield* host.addProject(
      {
        id: projectId,
        name: "Arithmetic",
        root: null,
        status: "indexed",
        message: null,
        operations: ["notebook.create"],
      },
      { backend: make },
    );
    yield* host.registerNotebook({
      projectId,
      name: "Order",
      cells: [
        cell("price", "price = 120"),
        cell("tax", "tax = price * 0.25"),
        cell("total", "total = price + tax"),
      ],
      backend: make,
    });
  }),
).pipe(
  Layer.provideMerge(
    Host.layer({
      operations: Host.operations.filter((op) => op !== "runtime.execute"),
    }),
  ),
);

if (import.meta.main) {
  const server = Effect.runFork(
    Effect.gen(function* () {
      const served = yield* serveHost({ host: layer, port: 0, name: "arithmetic" });
      process.stdout.write(`Serving ${served.api}\nRecord ${served.record}\n`);
      return yield* Effect.never;
    }).pipe(Effect.scoped),
  );
  process.once("SIGINT", () => Effect.runFork(Fiber.interrupt(server)));
}
