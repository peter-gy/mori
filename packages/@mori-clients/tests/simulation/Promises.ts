/**
 * What people rely on, checked against what the host and the engine really did. Each
 * check answers the promises that did not hold.
 *
 * @module
 */
import * as Session from "../../src/Session.ts";
import type { Change } from "@mori/protocol/Schemas";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import type * as Engine from "./Engine.ts";
import * as History from "./History.ts";

/** The etag a cell has with this code, name and config. */
const etagOf = (cell: Extract<Change, { kind: "create_cell" }>["cell"]) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n"),
    cells: [
      {
        id: Protocol.Schemas.CellId.make("c"),
        code: cell.code,
        name: cell.name ?? "_",
        config: cell.config ?? {},
      },
    ],
  }).cells.get("c")?.etag;

/** The revision a request made with the one before it, which are one if it made none. */
const around = (
  { revisions }: History.History,
  key: string | null,
  version: number,
): readonly [History.Revision, History.Revision] | null => {
  const made = revisions.findIndex((revision) => key !== null && revision.key === key);
  const at =
    made < 0 ? revisions.findIndex((entry) => entry.version === version) : made;
  const after = revisions[at];
  const before = made < 0 ? after : revisions[at - 1];

  return before === undefined || after === undefined ? null : [before, after];
};

/**
 * My edit replaced only what I had read, and it is in the document as I wrote it. A
 * document that already held what I asked for lost nothing, whoever wrote it.
 */
export const edited = (
  history: History.History,
  told: { readonly requestId: string | null; readonly version: number },
  changes: ReadonlyArray<Change>,
): Array<string> => {
  const found = around(history, told.requestId, told.version);

  if (found === null) {
    return [`version ${told.version} was reported, which never was`];
  }
  const [before, after] = found;

  return changes.flatMap((change) => {
    switch (change.kind) {
      case "create_cell":
        return [
          ...(before !== after &&
          before.cells.has(change.cell.id) &&
          before.cells.get(change.cell.id) !== etagOf(change.cell)
            ? [`creating ${change.cell.id} replaced a cell`]
            : []),
          ...(after.cells.get(change.cell.id) === etagOf(change.cell)
            ? []
            : [`the new cell ${change.cell.id} does not hold what was written`]),
        ];
      case "replace_cell": {
        const { id } = change.cell;

        return [
          ...(before.cells.get(id) === change.base_etag ||
          before.cells.get(id) === etagOf(change.cell)
            ? []
            : [`editing ${id} replaced a version of it that nobody read`]),
          ...(after.cells.get(id) === etagOf(change.cell)
            ? []
            : [`${id} does not hold what was written`]),
        ];
      }
      case "delete_cell":
        return [
          ...(before.cells.get(change.id) === change.base_etag ||
          !before.cells.has(change.id)
            ? []
            : [`deleting ${change.id} took a version of it that nobody read`]),
          ...(after.cells.has(change.id) ? [`${change.id} is still there`] : []),
        ];
      case "set_order":
        return [
          ...(before.order === change.base_etag ||
          [...before.cells.keys()].join() === change.order.join()
            ? []
            : ["moving cells undid an order that nobody read"]),
          ...([...after.cells.keys()].join() === change.order.join()
            ? []
            : ["the cells are not in the order that was asked for"]),
        ];
      default:
        return [];
    }
  });
};

/** My setting replaced only the settings I had read, and left the other ones alone. */
export const configured = (
  history: History.History,
  told: { readonly requestId: string | null; readonly version: number },
  asked: { readonly base: string; readonly set: Readonly<Record<string, number>> },
): Array<string> => {
  const found = around(history, told.requestId, told.version);

  if (found === null) {
    return [`version ${told.version} was reported, which never was`];
  }
  const [before, after] = found;
  const expected = History.canonical({ ...before.config, ...asked.set });
  const holds = History.canonical(after.config);

  return [
    ...(before.appConfig === asked.base || History.canonical(before.config) === expected
      ? []
      : ["the settings replaced some that nobody read"]),
    ...(holds === expected ? [] : [`the settings are ${holds}, not ${expected}`]),
  ];
};

/** What a page shows of an execution is what the engine reported of it. */
const executed = (
  state: Session.NotebookState,
  id: string,
  engine: Engine.Ledger,
): Array<string> => {
  const shown = state.executions.get(id)?.state;
  const truth = engine.executions.get(id);

  if (truth === undefined || shown === undefined) {
    return truth === undefined ? [`execution ${id} is shown, which never ran`] : [];
  }
  const results = Session.results(state, id);
  const text = results.output === null ? null : Session.shown(results.output);
  const printed = results.console.map(({ content }) =>
    content.kind === "text" ? content.text : "",
  );
  const ended = shown.status === "completed" ? shown.outcome.kind : null;
  const capped = text?.preview !== undefined;
  const data = text?.media?.data ?? null;
  const same = capped
    ? data !== null && truth.output?.startsWith(data.slice(0, 1000)) === true
    : data === truth.output;

  return [
    ...(ended === (truth.outcome ?? "cancelled") ||
    // A cell that was running as its engine went down shows that as its failure.
    (truth.outcome === null && ended === "failed")
      ? []
      : [`execution ${id} is shown ${ended}, and the engine said ${truth.outcome}`]),
    ...(same
      ? []
      : [`execution ${id} shows ${data?.slice(0, 40)}, not ${truth.output}`]),
    ...(printed.join("") === truth.console.join("")
      ? []
      : [
          `execution ${id} shows the console ${printed.join("")}, not ${truth.console.join("")}`,
        ]),
    ...results.variables.flatMap(({ name, preview }) =>
      truth.variables.get(name) === preview
        ? []
        : [`${name} is shown as ${preview}, not ${truth.variables.get(name)}`],
    ),
  ];
};

/**
 * What a page at rest shows of runs is what the engine reported: how each ended, what it
 * displayed and printed, and for each cell the result of the last time it ran.
 */
export const ran = (
  state: Session.NotebookState,
  history: History.History,
  engine: Engine.Ledger,
): Array<string> => {
  const live = state.runtime?.state.status === "ready" ? state.runtime.id : null;
  const committed = live === null ? [] : (engine.values.get(live) ?? []);

  return [
    ...[...state.executions.keys()].flatMap((id) => executed(state, id, engine)),
    ...[...state.runs.values()].flatMap((run) => {
      const ended = run.state.status === "completed" ? run.state.outcome.kind : null;
      const truth = engine.outcome(run.id);

      return ended === truth || (truth === null && ended !== "succeeded")
        ? []
        : [`run ${run.id} is shown ${ended}, and the engine ended it ${truth}`];
    }),
    ...[...engine.latest].flatMap(([cell, id]) =>
      state.cells.has(cell) &&
      !history.deleted.has(cell) &&
      history.executions.has(id) &&
      !state.executions.has(id)
        ? [`${cell} does not show its last result`]
        : [],
    ),
    ...[...state.inputs.values()].flatMap(({ id, status }) => {
      const answers = engine.answers.get(id) ?? [];

      return [
        ...(answers.length > 0 && status !== "answered"
          ? [`input ${id} got an answer and is shown ${status}`]
          : []),
        ...(answers.length > 1 ? [`input ${id} got ${answers.join(" and ")}`] : []),
      ];
    }),
    ...(state.analysis?.document_etag === state.document?.etag
      ? []
      : ["the analysis is of another version of the document"]),
    ...[...state.bindings.values()].flatMap(({ id, value }) =>
      value === (committed.at(-1) ?? 0)
        ? []
        : [`${id} is shown as ${JSON.stringify(value)}, not ${committed.at(-1) ?? 0}`],
    ),
  ];
};
