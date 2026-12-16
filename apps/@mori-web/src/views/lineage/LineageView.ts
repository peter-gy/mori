/**
 * The exact input revisions recorded for a cell's latest execution.
 *
 * On a composite host, a read that crossed engines names the transfer its segment
 * reported: the size and encoding of the bytes and how long the engine took to load
 * them.
 *
 * @module
 */
import { LinkedSource } from "../../components/LinkedSource.ts";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Icon, Logo, Tag } from "@mori/design";
import { cellEngineLabel, cellLogo } from "../../engines.ts";
import * as Composite from "@mori/view/Composite";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { statusText, transferText } from "@mori/render/Result";
import "./lineage.css";

const Message = UiSchema.TaggedEnum({
  SelectedCell: { cell: Schema.NullOr(Schema.String) },
});

const Definition = Html.component({
  name: "LineageView",
  props: View.Props,
  model: Schema.Struct({}),
  message: Message,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
});

const Engine = Definition.fragment((h, engine: string) => {
  const logo = cellLogo(engine);

  return h.span
    .class("lineage-engine")
    .children(logo !== undefined && Logo(h, logo, 12), cellEngineLabel(engine));
});

const Reads = Definition.fragment(
  (h, snapshot: Snapshot.Snapshot, cell: Snapshot.Cell) => {
    const { root, reads } =
      cell.execution === null
        ? { root: undefined, reads: [] }
        : Composite.lineage(snapshot, cell.execution);
    const byCell = new Map(
      snapshot.cells.map((candidate) => [candidate.id, candidate]),
    );

    return h.div.class("lineage-result").children(
      h.div
        .class("lineage-result-head")
        .children(
          root?.engine !== undefined && root.engine !== null && Engine(h, root.engine),
          Tag(h, cell.status).children(
            cell.status === "outdated" ? "outdated" : statusText(cell),
          ),
        ),
      Object.hasOwn(snapshot.links, cell.id) &&
        LinkedSource(h, snapshot.links[cell.id]),
      cell.execution !== null &&
        h.p
          .class("lineage-execution")
          .children("Execution ", h.code.children(cell.execution)),
      reads.length === 0
        ? h.p
            .class("lineage-empty")
            .children(
              root?.reads === null
                ? "Input revisions appear when this execution completes."
                : root === undefined
                  ? "Run this cell to inspect the values it reads."
                  : "This execution recorded no input reads.",
            )
        : h.ol
            .class("lineage-reads")
            .attr("aria-label", "Recorded inputs")
            .children(
              reads.map(({ consumer, read, producer, transfer, depth }) => {
                const source =
                  producer === undefined || producer.cell === null
                    ? undefined
                    : byCell.get(producer.cell);
                const reader =
                  consumer.cell === null ? undefined : byCell.get(consumer.cell);
                const handoff = transfer !== undefined;

                return h.li
                  .key(JSON.stringify([consumer.id, read.name]))
                  .class("lineage-read")
                  .attrs({ "data-handoff": handoff ? "" : undefined })
                  .style({ "--lineage-depth": String(Math.min(depth, 3)) })
                  .children(
                    h.div
                      .class("lineage-read-path")
                      .children(
                        h.code.class("lineage-name").children(read.name),
                        Icon(h, "arrow-right", 13),
                        h.span.children(reader?.label ?? consumer.cell ?? "scratch"),
                        consumer.engine !== null && Engine(h, consumer.engine),
                      ),
                    h.div.class("lineage-source").children(
                      source === undefined
                        ? h.span.children(
                            read.revision === null
                              ? "Unbound"
                              : (producer?.cell ?? "Producer record unavailable"),
                          )
                        : h.button
                            .class("lineage-cell")
                            .attrs({ type: "button", title: `Select ${source.label}` })
                            .on("click", Message.SelectedCell({ cell: source.id }))
                            .children(source.label),
                      producer !== undefined &&
                        producer.engine !== null &&
                        Engine(h, producer.engine),
                      transfer !== undefined &&
                        h.span
                          .class("lineage-handoff")
                          .attr("title", `sha256 ${transfer.digest}`)
                          .children(`Handoff · ${transferText(transfer)}`),
                    ),
                    source &&
                      Object.hasOwn(snapshot.links, source.id) &&
                      LinkedSource(h, snapshot.links[source.id], read),
                    read.revision !== null &&
                      h.div
                        .class("lineage-revision")
                        .children(
                          h.code.children(read.revision.execution),
                          h.span.children(`update ${read.revision.update}`),
                        ),
                  );
              }),
            ),
    );
  },
);

/** Inspects the recorded input lineage of the cell selected across the workspace. */
export const LineageView = Definition.make({
  init: () => ({}),
  update: { SelectedCell: ($, { cell }) => $.emit(View.Events.Selected({ cell })) },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: () =>
        h.p.class("view-empty").children("The document's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const selected = Snapshot.cell(snapshot, h.props.selected);

        return h.div.class("lineage").children(
          h.label.class("lineage-picker").children(
            h.span.children("Cell"),
            h.select
              .class("md-input")
              .value(selected?.id ?? "")
              .on("change", ({ value }) =>
                Message.SelectedCell({ cell: value || null }),
              )
              .children(
                h.option.attr("value", "").children("Select a cell"),
                snapshot.cells.map((cell) =>
                  h.option.key(cell.id).attr("value", cell.id).children(cell.label),
                ),
              ),
          ),
          selected === undefined
            ? h.p
                .class("lineage-empty")
                .children("Select a cell to see the revisions it read.")
            : Reads(h, snapshot, selected),
        );
      },
    }),
});
