/**
 * Every name the notebook's cells bound, with its type, a preview, and its revision,
 * under what the selected cell defines and read.
 *
 * The selected cell's section names its engine, state and execution, what it defines
 * and reads, how many cells it depends on and how many depend on it, and each revision
 * its execution recorded reading, walking back through the executions that produced
 * them. A read that crossed engines on a composite host names the transfer its
 * segment reported: the size and encoding of the bytes and how long the engine took
 * to load them. A link cell shows its source's health and the sample each reader got.
 *
 * On a composite host each name carries the logo of the engine that bound it, or of
 * the source notebook for a name a link cell imported, so values of the same name in
 * different engines stay distinguishable.
 *
 * A revision names the execution that bound the value and how often it was updated
 * since. A row flashes when its revision changes, so a run shows which values it
 * actually replaced.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dot, Icon, Logo, Tag } from "@mori/design";
import { LinkedSource } from "../../components/LinkedSource.ts";
import { cellEngineLabel, cellLogo, notebookFileLogo } from "../../engines.ts";
import type { LogoName } from "@mori/design";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { explain, reasonText, statusText, transferText } from "@mori/render/Result";
import "./variables.css";

const VariablesViewMessage = UiSchema.TaggedEnum({
  SelectedCell: { cell: Schema.String },
});

const VariablesViewDef = Html.component({
  name: "VariablesView",
  props: View.Props,
  model: Schema.Struct({}),
  message: VariablesViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
});

/** Where a variable's value came from: its engine, or the notebook a link read. */
interface Origin {
  readonly logo: LogoName | undefined;
  readonly label: string;
  readonly linked: boolean;
}

/** The origin of `variable`, bound in `engine`, or null on a single-engine host. */
const originOf = (
  snapshot: Snapshot.Snapshot,
  variable: Snapshot.Variable,
  engine: string | null,
): Origin | null => {
  if (engine === null) {
    return null;
  }
  if (engine === "link") {
    const link = variable.cell === null ? undefined : snapshot.links[variable.cell];
    const source = link?.notebook?.path ?? link?.locator;

    return {
      logo: source === undefined ? undefined : notebookFileLogo(source),
      label: source === undefined ? "Linked" : `Linked from ${source}`,
      linked: true,
    };
  }

  return { logo: cellLogo(engine), label: cellEngineLabel(engine), linked: false };
};

const shortRevision = (variable: Snapshot.Variable) =>
  `${variable.execution.slice(-6)}${variable.update > 0 ? `+${variable.update}` : ""}`;

/** A fixed-width slot, so names line up whether or not their origin has a logo. */
const OriginMark = VariablesViewDef.fragment((h, origin: Origin | null) =>
  h.span
    .class("vars-origin")
    .attr("title", origin?.label)
    .children(
      origin !== null &&
        (origin.logo !== undefined
          ? Logo(h, origin.logo, 14, origin.label)
          : origin.linked &&
            h.span
              .attrs({ role: "img", "aria-label": origin.label })
              .children(Icon(h, "plug", 13))),
    ),
);

const Engine = VariablesViewDef.fragment((h, engine: string) => {
  const logo = cellLogo(engine);

  return h.span
    .class("vars-engine")
    .children(logo !== undefined && Logo(h, logo, 12), cellEngineLabel(engine));
});

/** Why an outdated cell needs a run, with the cells the change passed through. */
const reasonOf = (cell: Snapshot.Cell) => {
  if (cell.detail === null) {
    return cell.reason === null ? "" : reasonText[cell.reason];
  }
  const { cause, via } = explain(cell.detail);
  return via.length === 0 ? cause : `${cause}, via ${via.join(" → ")}`;
};

/** Each revision the cell's execution read, and those its producers read in turn. */
const Reads = VariablesViewDef.fragment(
  (
    h,
    snapshot: Snapshot.Snapshot,
    cells: ReadonlyMap<string, Snapshot.Cell>,
    lineage: ReturnType<typeof Composite.lineage>,
  ) =>
    lineage.reads.length === 0
      ? h.p
          .class("vars-selected-note")
          .children(
            lineage.root?.reads === null
              ? "Input revisions appear when this execution completes."
              : lineage.root === undefined
                ? "Run this cell to see the values it reads."
                : "This execution recorded no input reads.",
          )
      : h.ol
          .class("vars-reads")
          .attr("aria-label", "Recorded inputs")
          .children(
            lineage.reads.map(({ consumer, read, producer, transfer, depth }) => {
              const source =
                producer === undefined || producer.cell === null
                  ? undefined
                  : cells.get(producer.cell);
              const reader =
                consumer.cell === null ? undefined : cells.get(consumer.cell);

              return h.li
                .key(JSON.stringify([consumer.id, read.name]))
                .class("vars-read")
                .attrs({ "data-transfer": transfer === undefined ? undefined : "" })
                .style({ "--read-depth": String(Math.min(depth, 3)) })
                .children(
                  h.div
                    .class("vars-read-path")
                    .children(
                      h.code.class("vars-read-name").children(read.name),
                      Icon(h, "arrow-right", 13),
                      h.span.children(reader?.label ?? consumer.cell ?? "scratch"),
                      consumer.engine !== null && Engine(h, consumer.engine),
                    ),
                  h.div.class("vars-read-source").children(
                    source === undefined
                      ? h.span.children(
                          read.revision === null
                            ? "Unbound"
                            : (producer?.cell ?? "Producer record unavailable"),
                        )
                      : h.button
                          .class("vars-cell-label")
                          .attrs({ type: "button", title: `Select ${source.label}` })
                          .on(
                            "click",
                            VariablesViewMessage.SelectedCell({ cell: source.id }),
                          )
                          .children(source.label),
                    producer !== undefined &&
                      producer.engine !== null &&
                      Engine(h, producer.engine),
                    transfer !== undefined &&
                      h.span
                        .class("vars-transfer")
                        .attr("title", `sha256 ${transfer.digest}`)
                        .children(`Transfer · ${transferText(transfer)}`),
                  ),
                  source &&
                    Object.hasOwn(snapshot.links, source.id) &&
                    LinkedSource(h, snapshot.links[source.id], read),
                  read.revision !== null &&
                    h.div
                      .class("vars-read-revision")
                      .children(
                        h.code.children(read.revision.execution),
                        h.span.children(`update ${read.revision.update}`),
                      ),
                );
            }),
          ),
);

/** What the selected cell defines and read, or one line asking for a selection. */
const Selected = VariablesViewDef.fragment(
  (
    h,
    snapshot: Snapshot.Snapshot,
    cells: ReadonlyMap<string, Snapshot.Cell>,
    cell: Snapshot.Cell | undefined,
  ) => {
    if (cell === undefined) {
      return h.section
        .class("vars-selected")
        .attr("aria-label", "Selected cell")
        .children(
          h.p
            .class("vars-selected-note")
            .children("Select a cell to see what it read."),
        );
    }
    const lineage =
      cell.execution === null
        ? { root: undefined, reads: [] }
        : Composite.lineage(snapshot, cell.execution);
    const engine = lineage.root?.engine ?? cell.engine;
    const facts: ReadonlyArray<readonly [string, string]> = [
      ["defines", cell.defs.join(", ") || "–"],
      ["reads", cell.refs.filter((ref) => ref !== "mo").join(", ") || "–"],
      ["upstream", String(Snapshot.upstream(snapshot, cell.id).size)],
      ["downstream", String(Snapshot.downstream(snapshot, cell.id).size)],
    ];

    return h.section
      .class("vars-selected")
      .attr("aria-label", "Selected cell")
      .children(
        h.div
          .class("vars-selected-head")
          .children(
            Dot(h, cell.status),
            h.span.class("vars-selected-label md-mono").children(cell.label),
            engine !== null && Engine(h, engine),
            Tag(h, cell.status).children(
              cell.status === "outdated" ? "outdated" : statusText(cell),
            ),
            cell.execution !== null &&
              h.code.class("vars-selected-execution").children(cell.execution),
          ),
        cell.status === "outdated" &&
          h.p.class("vars-selected-reason").children(reasonOf(cell)),
        h.dl
          .class("vars-facts")
          .children(
            facts.map(([term, value]) =>
              h.div
                .key(term)
                .children(h.dt.children(term), h.dd.class("md-data").children(value)),
            ),
          ),
        Object.hasOwn(snapshot.links, cell.id) &&
          LinkedSource(h, snapshot.links[cell.id]),
        Reads(h, snapshot, cells, lineage),
      );
  },
);

export const VariablesView = VariablesViewDef.make({
  init: () => ({}),
  update: {
    SelectedCell: ($, { cell }) =>
      $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
  },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const cells = new Map(snapshot.cells.map((cell) => [cell.id, cell]));
        const executions = new Map(
          snapshot.executions.map((execution) => [execution.id, execution]),
        );
        // The binding execution's segment names the engine exactly. The cell's marker
        // covers a binding whose execution the snapshot no longer retains.
        const origins = new Map(
          snapshot.variables.map((variable) => [
            variable.id,
            originOf(
              snapshot,
              variable,
              executions.get(variable.execution)?.engine ??
                cells.get(variable.cell ?? "")?.engine ??
                null,
            ),
          ]),
        );
        const engines = [...origins.values()].some((origin) => origin !== null);
        const rows = [...snapshot.variables].sort(
          (a, b) =>
            (cells.get(a.cell ?? "")?.index ?? Infinity) -
              (cells.get(b.cell ?? "")?.index ?? Infinity) ||
            a.name.localeCompare(b.name),
        );

        return h.div.class("vars").children(
          Selected(h, snapshot, cells, Snapshot.cell(snapshot, h.props.selected)),
          rows.length === 0
            ? h.div
                .class("vars-empty")
                .children(
                  h.p.children("No variables yet."),
                  h.p
                    .class("md-caption")
                    .children("Values appear here once their cells run."),
                )
            : h.table.class("vars-table").children(
                h.thead.children(
                  h.tr.children(
                    h.th.attr("scope", "col").children("Name"),
                    h.th.attr("scope", "col").children("Value"),
                    h.th.attr("scope", "col").children("Type"),
                    h.th.attr("scope", "col").children("Bound by"),
                    h.th.attr("scope", "col").children("Revision"),
                  ),
                ),
                h.tbody.children(
                  rows.map((variable) => {
                    const cell = cells.get(variable.cell ?? "");

                    return h.tr
                      .key(variable.name)
                      .class("vars-row")
                      .attrs({
                        "data-selected":
                          cell !== undefined && cell.id === h.props.selected
                            ? ""
                            : undefined,
                        "data-status": cell?.status,
                      })
                      .children(
                        h.td
                          .class("vars-name")
                          .children(
                            engines && OriginMark(h, origins.get(variable.id) ?? null),
                            h.code.children(variable.name),
                          ),
                        h.td
                          .class("vars-value")
                          .attr("title", variable.preview ?? "")
                          .children(
                            h.code
                              .key(variable.revision)
                              .class("vars-flash")
                              .children(variable.preview ?? "–"),
                          ),
                        h.td.class("vars-type").children(variable.type ?? ""),
                        h.td.class("vars-cell").children(
                          cell === undefined
                            ? "–"
                            : h.button
                                .class("vars-cell-label")
                                .attrs({
                                  type: "button",
                                  "aria-pressed":
                                    cell.id === h.props.selected ? "true" : "false",
                                })
                                .on(
                                  "click",
                                  VariablesViewMessage.SelectedCell({ cell: cell.id }),
                                )
                                .children(Dot(h, cell.status), cell.label),
                        ),
                        h.td
                          .class("vars-revision")
                          .children(
                            h.code
                              .key(variable.revision)
                              .class("vars-flash")
                              .attr("title", variable.revision)
                              .children(shortRevision(variable)),
                          ),
                      );
                  }),
                ),
              ),
        );
      },
    }),
});
