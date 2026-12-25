/**
 * What the selected cell defines and read, or one line asking for a selection.
 *
 * @module
 */
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Dot, Icon, Logo, Tag } from "@mori/design";
import { Links } from "@mori/protocol/Composite";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { LinkedSource } from "../../components/LinkedSource.ts";
import { cellEngineLabel, cellLogo } from "../../engines.ts";

const Link = Schema.toEncoded(Links.fields.links.value);

/** One recorded input, of the selected execution or of one that produced its inputs. */
const ReadData = Schema.Struct({
  key: Schema.String,
  read: Snapshot.Read,
  depth: Schema.Number,
  reader: Schema.String,
  readerEngine: Schema.NullOr(Schema.String),
  /** The cell that produced the value, while the notebook has it. */
  source: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String })),
  /** What to say of the producer without its cell. */
  producer: Schema.String,
  producerEngine: Schema.NullOr(Schema.String),
  transfer: Schema.NullOr(
    Schema.Struct({ digest: Schema.String, text: Schema.String }),
  ),
  link: Schema.NullOr(Link),
});
export type ReadData = typeof ReadData.Type;

/** What the section draws of the selected cell. */
const CellData = Schema.Struct({
  label: Schema.String,
  status: Snapshot.Status,
  state: Schema.String,
  engine: Schema.NullOr(Schema.String),
  execution: Schema.NullOr(Schema.String),
  /** Why an outdated cell needs a run, or null. */
  reason: Schema.NullOr(Schema.String),
  facts: Schema.Array(Schema.Struct({ term: Schema.String, value: Schema.String })),
  link: Schema.NullOr(Link),
  reads: Schema.Array(ReadData),
  /** What to say when there are no reads. */
  none: Schema.String,
});
export type CellData = typeof CellData.Type;

/** More recorded inputs than this wait behind a button. */
const first = 4;

const Message = UiSchema.TaggedEnum({
  PressedMore: {},
  PressedSource: { cell: Schema.String },
});
const Events = UiSchema.TaggedEnum({ Selected: { cell: Schema.String } });

const Def = Html.component({
  name: "SelectedCell",
  props: Schema.Struct({ cell: Schema.NullOr(CellData) }),
  model: Schema.Struct({ all: Schema.Boolean }),
  message: Message,
  events: Events,
});

const Engine = Def.fragment((h, engine: string) => {
  const logo = cellLogo(engine);

  return h.span
    .class("vars-engine")
    .children(logo !== undefined && Logo(h, logo, 12), cellEngineLabel(engine));
});

const Read = Def.fragment((h, item: ReadData) => {
  const { read, reader, readerEngine, source, producer, producerEngine } = item;
  const { transfer, link } = item;
  return h.li
    .key(item.key)
    .class("vars-read")
    .attr("data-transfer", transfer === null ? undefined : "")
    .style({ "--read-depth": String(Math.min(item.depth, 3)) })
    .children(
      h.div
        .class("vars-read-path")
        .children(
          h.code.class("vars-read-name").children(read.name),
          Icon(h, "arrow-right", 13),
          h.span.children(reader),
          readerEngine !== null && Engine(h, readerEngine),
        ),
      h.div.class("vars-read-source").children(
        source === null
          ? h.span.children(producer)
          : h.button
              .class("vars-cell-label")
              .attrs({ type: "button", title: `Select ${source.label}` })
              .on("click", Message.PressedSource({ cell: source.id }))
              .children(source.label),
        producerEngine !== null && Engine(h, producerEngine),
        transfer !== null &&
          h.span
            .class("vars-transfer")
            .attr("title", `sha256 ${transfer.digest}`)
            .children(`Transfer · ${transfer.text}`),
      ),
      link !== null && LinkedSource(h, link, read),
      read.revision !== null &&
        h.div
          .class("vars-read-revision")
          .children(
            h.code.children(read.revision.execution),
            h.span.children(`update ${read.revision.update}`),
          ),
    );
});

export const SelectedCell = Def.make({
  init: () => ({ all: false }),
  update: {
    PressedMore: ($) => $.evolve({ all: true }),
    PressedSource: ($, { cell }) => $.emit(Events.Selected({ cell })),
  },
  view: (h, { all }) => {
    const { cell } = h.props;
    const section = h.section
      .class("vars-selected")
      .attr("aria-label", "Selected cell");
    if (cell === null) {
      return section.children(
        h.p.class("vars-selected-note").children("Select a cell to see what it read."),
      );
    }
    const { reads } = cell;
    const shown = all || reads.length <= first + 1 ? reads : reads.slice(0, first);
    return section.children(
      h.div
        .class("vars-selected-head")
        .children(
          Dot(h, cell.status),
          h.span.class("vars-selected-label md-mono").children(cell.label),
          cell.engine !== null && Engine(h, cell.engine),
          Tag(h, cell.status).children(cell.state),
          cell.execution !== null &&
            h.code.class("vars-selected-execution").children(cell.execution),
        ),
      cell.reason !== null && h.p.class("vars-selected-reason").children(cell.reason),
      h.dl
        .class("vars-facts")
        .children(
          cell.facts.map(({ term, value }) =>
            h.div
              .key(term)
              .children(h.dt.children(term), h.dd.class("md-data").children(value)),
          ),
        ),
      cell.link !== null && LinkedSource(h, cell.link),
      reads.length === 0
        ? h.p.class("vars-selected-note").children(cell.none)
        : h.ol
            .class("vars-reads")
            .attr("aria-label", "Recorded inputs")
            .children(shown.map((read) => Read(h, read))),
      shown.length < reads.length &&
        h.button
          .class("vars-more")
          .attr("type", "button")
          .on("click", Message.PressedMore())
          .children(`Show all ${reads.length} recorded inputs`),
    );
  },
});
