import { Schema } from "effect";
import { Schemas } from "@mori/protocol/Schemas";
import * as Syntax from "@mori/protocol/Syntax";
/**
 * Notebook session states built by hand, as a host's stream would leave them.
 *
 * @module
 */
import type * as Protocol from "@mori/protocol/Schemas";
import type * as Session from "@mori/clients/Session";

type State = Session.NotebookState;

/** The settings of a cell that sets none. */
const defaults = {
  column: null,
  disabled: false,
  hide_code: false,
  expand_output: false,
};

/** A cell with `code`, fingerprinted by its code. */
export const cell = (
  id: string,
  code: string,
  name = "_",
  config: Partial<Protocol.CellConfig> = {},
) =>
  Schema.decodeUnknownSync(Schemas.Cell)({
    id,
    notebook_id: "n1",
    code,
    name,
    config: { ...defaults, ...config },
    etag: `etag-${code}`,
    code_fingerprint: `fp-${code}`,
    version: 1,
  });

/** A completed, successful execution of `of`, reading `depends_on`. */
export const ran = (
  id: string,
  of: Protocol.CellOutput,
  dependsOn: Record<
    string,
    { readonly execution_id: string; readonly update: number }
  > = {},
  at = "2026-11-27T12:00:01.000Z",
) =>
  Schema.decodeUnknownSync(Schemas.Execution)({
    id,
    run_id: "r1",
    runtime_id: "rt1",
    caused_by_id: null,
    cell_id: of.id,
    code_fingerprint: of.code_fingerprint,
    created_at: at,
    state: {
      status: "completed",
      started_at: at,
      completed_at: at,
      outcome: { kind: "succeeded" },
      depends_on: dependsOn,
    },
  });

/** The ready runtime `rt1`, which produced every result {@link ran} makes. */
export const live = Schema.decodeUnknownSync(Schemas.Runtime)({
  id: "rt1",
  notebook_id: "n1",
  marimo_version: null,
  created_at: "2026-11-27T12:00:01.000Z",
  state: { status: "ready" },
});

/** A variable `name` that `execution` bound. */
export const bound = (name: string, execution: string, update = 0) =>
  Schema.decodeUnknownSync(Schemas.Variable)({
    id: `${execution}:${name}`,
    execution_id: execution,
    name,
    revision: { execution_id: execution, update },
    type: "float",
    preview: "0.08",
  });

/** A notebook state of `cells` in order, with the analysis naming what each defines and reads. */
export function state(options: {
  readonly cells: ReadonlyArray<Protocol.CellOutput>;
  readonly graph: Record<
    string,
    { readonly defs: ReadonlyArray<string>; readonly refs: ReadonlyArray<string> }
  >;
  readonly executions?: ReadonlyArray<Protocol.ExecutionOutput>;
  readonly variables?: ReadonlyArray<Protocol.VariableOutput>;
  readonly consoles?: ReadonlyArray<Protocol.ConsoleOutput>;
  readonly inputs?: ReadonlyArray<Protocol.InputOutput>;
  /** The host's `mori.syntax` record, as the stream carries it. */
  readonly syntax?: typeof Syntax.Syntax.Encoded;
  /** The engine of each cell, by id, in a composite document. */
  readonly engines?: Readonly<Record<string, string | null>>;
  /** The notebook's runtime. Defaults to none. */
  readonly runtime?: Protocol.RuntimeOutput;
}): State {
  const etag = "doc-1";
  const analysis = Schema.decodeUnknownSync(Schemas.Analysis)({
    notebook_id: "n1",
    document_etag: etag,
    cells: Object.fromEntries(
      Object.entries(options.graph).map(([id, { defs, refs }]) => [
        id,
        { defs: [...defs], refs: [...refs], diagnostics: [] },
      ]),
    ),
  });

  return {
    phase: "live",
    links: null,
    breakpoints: null,
    configuration: null,
    syntax:
      options.syntax === undefined && options.engines === undefined
        ? null
        : Schema.decodeUnknownSync(Syntax.Syntax)(
            options.syntax ?? {
              notebook_id: "n1",
              document_etag: etag,
              engine: null,
              language: "python",
              cells: Object.fromEntries(
                options.cells.map((item) => [
                  item.id,
                  {
                    etag: item.etag,
                    engine: options.engines?.[item.id] ?? null,
                    language: "plaintext",
                    parameters: [],
                    sql: null,
                    manual: false,
                  },
                ]),
              ),
            },
          ),
    status: "connected",
    notebook: {
      id: "n1",
      project_id: "p1",
      path: "model.py",
      name: "model",
      operations: ["notebook.edit", "runtime.run"],
      modified_at: null,
    },
    document: Schema.decodeUnknownSync(Schemas.Document)({
      notebook_id: "n1",
      order: options.cells.map((item) => item.id),
      app_config: {},
      etag,
      saved_etag: etag,
      order_etag: "order-1",
      app_config_etag: "config-1",
      version: 1,
    }),
    cells: new Map(options.cells.map((item) => [item.id, item])),
    analysis,
    runtime: options.runtime ?? null,
    attachments: new Map(),
    runs: new Map(),
    requests: new Map(),
    executions: new Map((options.executions ?? []).map((item) => [item.id, item])),
    outputs: new Map(),
    segments: new Map(),
    bindings: new Map(),
    consoles: new Map((options.consoles ?? []).map((item) => [item.id, item])),
    variables: new Map((options.variables ?? []).map((item) => [item.id, item])),
    inputs: new Map((options.inputs ?? []).map((item) => [item.id, item])),
    custom: [],
  };
}
