/**
 * One run: a line that says what ran, how it ended and how long it took, and the
 * timeline of its executions once the line is opened.
 *
 * A lane keeps its place as milliseconds from the start of the run, and the timeline
 * keeps the run's length as a custom property. While the run is active, the clock
 * changes that one property and the browser moves every bar.
 *
 * @module
 */
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Dot, Icon, Logo, Tag } from "@mori/design";
import type { Tone } from "@mori/design";
import * as Snapshot from "@mori/view/Snapshot";
import { duration } from "@mori/render/Result";
import { Clock, Effect, Schedule, Schema, Stream } from "effect";
import { Rows } from "../../components/Rows.ts";
import { cellEngineLabel, cellLogo } from "../../engines.ts";

const ToneName = Schema.Literals([
  "current",
  "running",
  "queued",
  "outdated",
  "failed",
  "skipped",
  "cancelled",
  "unexecuted",
]);

/** One execution's bar, in milliseconds from the start of its run. */
const LaneData = Schema.Struct({
  id: Schema.String,
  /** The cell to select, or null for scratch code and a cell that is gone. */
  cell: Schema.NullOr(Schema.String),
  label: Schema.String,
  status: Schema.String,
  tone: ToneName,
  from: Schema.Number,
  /** Where the bar ends, or null while the execution runs. */
  to: Schema.NullOr(Schema.Number),
  selected: Schema.Boolean,
});
type LaneData = typeof LaneData.Type;

/** The lanes one engine evaluated, with the values it received. */
const GroupData = Schema.Struct({
  id: Schema.String,
  /** Null for cells that nothing evaluated. */
  engine: Schema.NullOr(Schema.String),
  tone: ToneName,
  status: Schema.String,
  startedAt: Schema.NullOr(Schema.Number),
  completedAt: Schema.NullOr(Schema.Number),
  inputs: Schema.Array(Schema.Struct({ name: Schema.String, text: Schema.String })),
  lanes: Schema.Array(LaneData),
});

/** What a card draws of a run. */
export const RunData = Schema.Struct({
  id: Schema.String,
  status: Snapshot.Progress,
  outcome: Schema.NullOr(Schema.String),
  tone: ToneName,
  kind: Schema.String,
  origin: Schema.String,
  message: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  start: Schema.Number,
  completedAt: Schema.NullOr(Schema.Number),
  /** The last moment the host reported of the run, by its own clock. */
  latest: Schema.Number,
  results: Schema.Number,
  settled: Schema.Number,
  /** How many cells it was asked to run whose results later runs replaced. */
  replaced: Schema.Number,
  /** The timeline as far as the card shows it, or null while the card is closed. */
  timeline: Schema.NullOr(
    Schema.Union([
      Schema.Struct({ kind: Schema.Literal("lanes"), lanes: Schema.Array(LaneData) }),
      Schema.Struct({
        kind: Schema.Literal("engines"),
        groups: Schema.Array(GroupData),
      }),
    ]),
  ),
});
export type RunData = typeof RunData.Type;

/** How much of its timeline a card shows. */
export const Shows = Schema.Literals(["none", "first", "all"]);
export type Shows = typeof Shows.Type;

const LaneMessage = UiSchema.TaggedEnum({ Pressed: {} });
const LaneEvents = UiSchema.TaggedEnum({ Selected: { cell: Schema.String } });

const Lane = Html.component({
  name: "RunLane",
  props: LaneData,
  model: Schema.Null,
  message: LaneMessage,
  events: LaneEvents,
}).make({
  init: () => null,
  update: {
    Pressed: ($) =>
      $.props.cell === null
        ? $.model
        : $.emit(LaneEvents.Selected({ cell: $.props.cell })),
  },
  view: (h) => {
    const { cell, label, status, tone, from, to, selected } = h.props;
    return h.button
      .class("lane")
      .attrs({
        type: "button",
        disabled: cell === null ? "" : undefined,
        "data-tone": tone,
        "aria-label": `${label} ${status}`,
        "aria-pressed": cell === null ? undefined : selected ? "true" : "false",
      })
      .on("click", LaneMessage.Pressed())
      .children(
        h.span.class("lane-label md-mono").children(label),
        h.span.class("lane-track").children(
          h.span.class("lane-bar").style({
            "--from": String(from),
            "--to": to === null ? null : String(to),
          }),
        ),
        h.span.class("lane-time md-data").children(status),
      );
  },
});

const Message = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Number },
  Toggled: {},
  PressedMore: {},
  PressedCancel: {},
  PickedCell: { cell: Schema.String },
});

const RunCardEvents = UiSchema.TaggedEnum({
  Selected: { cell: Schema.String },
  /** Asks for as much of the timeline of `run`. */
  Toggled: { run: Schema.String, shows: Shows },
  Cancelled: { run: Schema.String },
});

const Def = Html.component({
  name: "RunCard",
  props: Schema.Struct({
    run: RunData,
    /** Whether the notebook lets this page cancel the run. */
    cancel: Schema.Boolean,
  }),
  model: Schema.Struct({ now: Schema.Number }),
  message: Message,
  events: RunCardEvents,
  restore: () => ({ now: 0 }),
});

const Lanes = Def.fragment(
  (h, key: string, label: string | undefined, lanes: ReadonlyArray<LaneData>) =>
    Rows(h, {
      key,
      keys: lanes.map(({ id }) => id),
      size: 24,
      ordered: true,
      class: "run-lanes",
      label,
      row: (index) => {
        const lane = lanes[index];
        return (
          lane !== undefined &&
          Lane(h, {
            key: lane.id,
            props: lane,
            onEmit: { Selected: ({ cell }) => Message.PickedCell({ cell }) },
          })
        );
      },
    }),
);

export const RunCard = Def.make({
  init: () => ({ now: 0 }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    Toggled: ($) => {
      const { id, timeline } = $.props.run;
      return $.emit(
        RunCardEvents.Toggled({ run: id, shows: timeline === null ? "first" : "none" }),
      );
    },
    PressedMore: ($) =>
      $.emit(RunCardEvents.Toggled({ run: $.props.run.id, shows: "all" })),
    PressedCancel: ($) => $.emit(RunCardEvents.Cancelled({ run: $.props.run.id })),
    PickedCell: ($, { cell }) => $.emit(RunCardEvents.Selected({ cell })),
  },
  subscriptions: ({ props }) => [
    props.run.status !== "completed" &&
      Subscription.make("clock", null, () =>
        Stream.fromEffectSchedule(
          Effect.map(Clock.currentTimeMillis, (now) => Message.Ticked({ now })),
          Schedule.spaced("250 millis"),
        ),
      ),
  ],
  view: (h, model) => {
    const { run, cancel } = h.props;
    const { timeline } = run;
    const active = run.status !== "completed";
    const now = Math.max(model.now, run.latest);
    const span = Math.max(1, (run.completedAt ?? now) - run.start);
    const shown =
      timeline === null
        ? 0
        : timeline.kind === "lanes"
          ? timeline.lanes.length
          : timeline.groups.reduce((sum, { lanes }) => sum + lanes.length, 0);

    const state = active ? run.status : (run.outcome ?? "completed");
    const took = duration(span);
    const summary = active
      ? `${run.settled} of ${run.results} · ${took}`
      : `${run.results} ${run.results === 1 ? "result" : "results"} · ${took}`;

    return h.article
      .class("run")
      .attrs({
        "data-status": run.status,
        "data-open": timeline === null ? undefined : "",
      })
      .children(
        h.header.class("run-head").children(
          h.button
            .class("run-toggle")
            .attrs({
              type: "button",
              "aria-label": `${run.kind} ${run.origin}, ${state}, ${summary}`,
              "aria-expanded": timeline === null ? "false" : "true",
            })
            .on("click", Message.Toggled())
            .children(
              Dot(h, run.tone),
              h.span
                .class("run-origin")
                .children(
                  h.span.class("run-kind").children(run.kind),
                  h.span.class("md-mono").children(run.origin),
                ),
              Tag(h, run.tone).children(state),
              h.span
                .class("run-meta md-data")
                .children(
                  active
                    ? `${run.settled} of ${run.results} · ${duration(span)}`
                    : `${run.results} ${run.results === 1 ? "result" : "results"} · ${duration(span)}`,
                ),
              h.time.class("run-time md-mono").children(clock(run.createdAt)),
              Icon(h, "chevron-down", 14).class("run-chevron"),
            ),
          active &&
            cancel &&
            Button(h, { variant: "quiet", size: "sm" })
              .on("click", Message.PressedCancel())
              .children(Icon(h, "stop", 12), "Cancel"),
        ),
        run.message !== null && h.p.class("run-message").children(run.message),
        timeline !== null &&
          h.div
            .class("run-body")
            .style({ "--span": String(span) })
            .children(
              run.replaced > 0 &&
                h.p
                  .class("run-note md-caption")
                  .children(
                    `Later runs replaced the results of ${run.replaced} ${run.replaced === 1 ? "cell" : "cells"} this run was asked to run. Each cell keeps only its latest result.`,
                  ),
              run.results === 0
                ? run.replaced === 0 &&
                    h.p
                      .class("run-note md-caption")
                      .children(
                        active
                          ? "Waiting for the runtime to plan this run…"
                          : "This run had no executions.",
                      )
                : timeline.kind === "lanes"
                  ? Lanes(h, "lanes", undefined, timeline.lanes)
                  : h.ol
                      .class("run-groups")
                      .attr("aria-label", "Engine segments")
                      .children(
                        timeline.groups.map((group) => {
                          const { engine } = group;
                          const label =
                            engine === null ? "No engine" : cellEngineLabel(engine);
                          const logo = engine === null ? undefined : cellLogo(engine);
                          return h.li
                            .key(group.id)
                            .class("run-group")
                            .attr("data-engine", engine ?? undefined)
                            .children(
                              h.div
                                .class("run-group-head")
                                .children(
                                  logo !== undefined && Logo(h, logo, 13),
                                  h.span.class("run-group-engine").children(label),
                                  group.startedAt !== null &&
                                    h.span
                                      .class("run-group-took md-data")
                                      .children(
                                        duration(
                                          (group.completedAt ?? now) - group.startedAt,
                                        ),
                                      ),
                                  h.span
                                    .class("run-group-status")
                                    .children(Dot(h, group.tone), group.status),
                                ),
                              group.inputs.length > 0 &&
                                h.ul
                                  .class("run-transfers")
                                  .attr("aria-label", `${label} received`)
                                  .children(
                                    group.inputs.map((input) =>
                                      h.li
                                        .key(input.name)
                                        .class("run-transfer")
                                        .children(
                                          h.code.class("md-mono").children(input.name),
                                          h.span.class("md-data").children(input.text),
                                        ),
                                    ),
                                  ),
                              Lanes(h, group.id, label, group.lanes),
                            );
                        }),
                      ),
              shown < run.results &&
                h.button
                  .class("runs-more")
                  .attr("type", "button")
                  .on("click", Message.PressedMore())
                  .children(`Show all ${run.results} executions`),
            ),
      );
  },
});

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/** The tone of an execution's bar. */
export const toneOf = ({ status, outcome }: Snapshot.Execution): Tone =>
  status !== "completed"
    ? status
    : outcome === "failed"
      ? "failed"
      : outcome === "skipped" || outcome === "cancelled"
        ? "unexecuted"
        : "current";
