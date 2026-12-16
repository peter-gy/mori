/**
 * Recent runs as execution timelines, in one lane per engine segment on a composite host.
 *
 * A run's bars are placed on its own time axis, so the order the runtime chose and
 * how long each cell took read side by side. Bars of running executions grow while
 * the run is active. A composite host reports each step of a run's plan as a segment,
 * so its lanes show which engine evaluated which cells, the values each engine
 * received from another, and how long each step took.
 *
 * A host keeps one result per cell, so a later execution of a cell removes its lane
 * from earlier runs. Each run counts the results it still holds, and a completed run
 * that lost the result of a cell it was asked to run says how many later runs
 * replaced.
 *
 * @module
 */
import { Command, Subscription, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Dot, Icon, Logo, Tag } from "@mori/design";
import { cellEngineLabel, cellLogo } from "../../engines.ts";
import type { Tone } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Clock, Effect, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { failure, notice } from "../../components/Notice.ts";
import { duration, transferText } from "@mori/render/Result";
import "./runs.css";

const RunsViewMessage = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Number },
  ClickedLane: { cell: Schema.String },
  ClickedCancel: { run: Schema.String },
  SucceededCancel: {},
  FailedOperation: { error: Notebook.OperationFailed },
});

const RunsViewDef = Html.component({
  name: "RunsView",
  props: View.Props,
  model: Schema.Struct({ now: Schema.Number }),
  message: RunsViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
  restore: () => ({ now: 0 }),
});

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

const toneOf = (run: Snapshot.Run): Tone =>
  run.status === "queued"
    ? "queued"
    : run.status === "running"
      ? "running"
      : run.outcome === "failed"
        ? "failed"
        : run.outcome === "cancelled"
          ? "unexecuted"
          : "current";

const laneTone = (execution: Snapshot.Execution): Tone => {
  if (execution.status !== "completed") {
    return execution.status;
  }

  switch (execution.outcome) {
    case "failed":
      return "failed";
    case "skipped":
    case "cancelled":
      return "unexecuted";
    default:
      return "current";
  }
};

const latestTime = (snapshot: Snapshot.Snapshot) =>
  Math.max(
    0,
    ...snapshot.runs.flatMap((run) => [
      run.createdAt,
      run.startedAt ?? 0,
      run.completedAt ?? 0,
    ]),
    ...snapshot.executions.flatMap((execution) => [
      execution.startedAt ?? 0,
      execution.completedAt ?? 0,
    ]),
  );

const Lane = RunsViewDef.fragment(
  (
    h,
    execution: Snapshot.Execution,
    labels: ReadonlyMap<string, string>,
    start: number,
    span: number,
    now: number,
  ) => {
    const from = execution.startedAt ?? start;
    const to = execution.completedAt ?? (execution.status === "running" ? now : from);
    const left = Math.min(99, Math.max(0, ((from - start) / span) * 100));
    const width = Math.max(
      execution.status === "queued" ? 0 : 0.8,
      ((to - from) / span) * 100,
    );
    const cell = execution.cell;
    const label = cell === null ? "scratch" : (labels.get(cell) ?? cell);
    const status =
      execution.status === "completed"
        ? execution.outcome === "succeeded"
          ? duration(to - from)
          : (execution.outcome ?? "")
        : execution.status;

    return h.li
      .key(execution.id)
      .class("lane")
      .attrs({
        "data-tone": laneTone(execution),
        "data-selected": cell !== null && cell === h.props.selected ? "" : undefined,
      })
      .children(
        h.button
          .class("lane-button")
          .attrs({
            type: "button",
            disabled: cell === null || !labels.has(cell) ? "" : undefined,
            "aria-label": `${label} ${status}`,
            "aria-pressed":
              cell !== null && labels.has(cell)
                ? cell === h.props.selected
                  ? "true"
                  : "false"
                : undefined,
          })
          .on("click", RunsViewMessage.ClickedLane({ cell: cell ?? "" }))
          .children(
            h.span.class("lane-label md-mono").children(label),
            h.span.class("lane-track").children(
              h.span.class("lane-bar").style({
                left: `${left}%`,
                width: `${Math.min(100 - left, width)}%`,
              }),
            ),
            h.span.class("lane-time md-data").children(status),
          ),
      );
  },
);

const segmentTone = (
  segment: Snapshot.Segment,
  executions: ReadonlyArray<Snapshot.Execution>,
): keyof typeof segmentText => {
  if (segment.status !== "completed") {
    return segment.status;
  }

  return executions.some((execution) => execution.outcome === "failed")
    ? "failed"
    : segment.startedAt === null
      ? "unexecuted"
      : "current";
};

const segmentText = {
  running: "running",
  queued: "queued",
  failed: "failed",
  current: "settled",
  unexecuted: "not reached",
};

const SegmentLane = RunsViewDef.fragment(
  (
    h,
    segment: Snapshot.Segment,
    byId: ReadonlyMap<string, Snapshot.Execution>,
    labels: ReadonlyMap<string, string>,
    start: number,
    span: number,
    now: number,
  ) => {
    const executions = segment.executions.flatMap((id) => {
      const found = byId.get(id);

      return found === undefined ? [] : [found];
    });
    const label = cellEngineLabel(segment.engine);
    const logo = cellLogo(segment.engine);
    const tone = segmentTone(segment, executions);
    const took =
      segment.startedAt === null
        ? null
        : (segment.completedAt ?? now) - segment.startedAt;

    return h.li
      .key(segment.id)
      .class("run-group")
      .attrs({ "data-engine": segment.engine })
      .children(
        h.div
          .class("run-group-head")
          .children(
            logo !== undefined && Logo(h, logo, 13),
            h.span.class("run-group-engine").children(label),
            took !== null &&
              h.span.class("run-group-took md-data").children(duration(took)),
            h.span.class("run-group-status").children(Dot(h, tone), segmentText[tone]),
          ),
        segment.inputs.length > 0 &&
          h.ul
            .class("run-transfers")
            .attr("aria-label", `${label} received`)
            .children(
              segment.inputs.map((input) =>
                h.li
                  .key(input.name)
                  .class("run-transfer")
                  .children(
                    h.code.class("md-mono").children(input.name),
                    h.span.class("md-data").children(transferText(input)),
                  ),
              ),
            ),
        h.ol
          .class("run-lanes")
          .attr("aria-label", label)
          .children(
            executions.map((execution) => Lane(h, execution, labels, start, span, now)),
          ),
      );
  },
);

const RunCard = RunsViewDef.fragment(
  (
    h,
    snapshot: Snapshot.Snapshot,
    run: Snapshot.Run,
    now: number,
    latest: boolean,
    byId: ReadonlyMap<string, Snapshot.Execution>,
    labels: ReadonlyMap<string, string>,
  ) => {
    const executions = run.executions.flatMap((id) => {
      const found = byId.get(id);

      return found === undefined ? [] : [found];
    });
    const start = run.startedAt ?? run.createdAt;
    const end = Math.max(start + 1, run.completedAt ?? now);
    const span = end - start;
    const origin =
      run.origin === "cells"
        ? run.cells.length === 0
          ? "cells"
          : `${labels.get(run.cells[0] ?? "") ?? "a cell"}${run.cells.length > 1 ? ` and ${run.cells.length - 1} more` : ""}`
        : run.origin === "runtime"
          ? "runtime"
          : "scratch code";
    const active = run.status !== "completed";
    const kept = new Set(executions.map((execution) => execution.cell));
    const replaced = active ? 0 : run.cells.filter((cell) => !kept.has(cell)).length;

    return h.article
      .key(run.id)
      .class("run")
      .attrs({ "data-status": run.status, "data-latest": latest ? "" : undefined })
      .children(
        h.header.class("run-head").children(
          Dot(h, toneOf(run)),
          h.span
            .class("run-origin")
            .children(
              h.span
                .class("run-kind")
                .children(run.origin === "runtime" ? "Triggered by" : "Ran"),
              h.span.class("md-mono").children(origin),
            ),
          Tag(h, toneOf(run)).children(
            run.status === "completed" ? (run.outcome ?? "completed") : run.status,
          ),
          h.span.class("run-spacer"),
          h.span
            .class("run-meta md-data")
            .children(
              `${executions.length} ${executions.length === 1 ? "result" : "results"} · ${duration(span)}`,
            ),
          h.time.class("run-time md-mono").children(clock(run.createdAt)),
          active &&
            snapshot.operations.includes("runtime.cancel") &&
            Button(h, { variant: "quiet", size: "sm" })
              .on("click", RunsViewMessage.ClickedCancel({ run: run.id }))
              .children(Icon(h, "stop", 12), "Cancel"),
        ),
        run.message !== null && h.p.class("run-message").children(run.message),
        replaced > 0 &&
          h.p
            .class("run-replaced md-caption")
            .children(
              `Later runs replaced the results of ${replaced} ${replaced === 1 ? "cell" : "cells"} this run was asked to run. Each cell keeps only its latest result.`,
            ),
        executions.length === 0 && replaced > 0
          ? null
          : executions.length === 0
            ? h.p
                .class("run-empty md-caption")
                .children(
                  active
                    ? "Waiting for the runtime to plan this run…"
                    : "This run had no executions.",
                )
            : run.segments.length === 0
              ? h.ol
                  .class("run-lanes")
                  .children(
                    executions.map((execution) =>
                      Lane(h, execution, labels, start, span, now),
                    ),
                  )
              : h.ol
                  .class("run-groups")
                  .attr("aria-label", "Engine segments")
                  .children(
                    run.segments.map((segment) =>
                      SegmentLane(h, segment, byId, labels, start, span, now),
                    ),
                  ),
      );
  },
);

export const RunsView = RunsViewDef.make({
  init: () => ({ now: 0 }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedLane: ($, { cell }) =>
      cell === "" ? $.model : $.emit(View.Events.Selected({ cell })),
    ClickedCancel: ($, { run }) =>
      $.run(
        Notebook.Cancel.make({ target: View.target($.props), run }).pipe(
          Command.match({
            onSuccess: () => RunsViewMessage.SucceededCancel(),
            onFailure: (error) => RunsViewMessage.FailedOperation({ error }),
          }),
        ),
      ),
    SucceededCancel: ($) => $.model,
    FailedOperation: ($, { error }) => $.send(ToastProvider, notice(failure(error))),
  },
  subscriptions: ({ queries }) => [
    AsyncResult.isSuccess(queries.notebook) &&
      Snapshot.active(queries.notebook.value) &&
      Subscription.make("clock", null, () =>
        Stream.fromEffectSchedule(
          Effect.map(Clock.currentTimeMillis, (now) => RunsViewMessage.Ticked({ now })),
          Schedule.spaced("120 millis"),
        ),
      ),
  ],
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: () =>
        h.p.class("view-empty").children("The document's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const now = Math.max(model.now, latestTime(snapshot));
        const byId = new Map(
          snapshot.executions.map((execution) => [execution.id, execution]),
        );
        const labels = new Map(snapshot.cells.map((cell) => [cell.id, cell.label]));

        return snapshot.runs.length === 0
          ? h.div
              .class("view-empty runs-empty")
              .children(
                h.p.children("No runs yet."),
                h.p
                  .class("md-caption")
                  .children(
                    "Run a cell, or nudge a parameter, and each execution appears here on a timeline.",
                  ),
              )
          : h.div
              .class("runs")
              .children(
                snapshot.runs
                  .slice(0, 12)
                  .map((run, index) =>
                    RunCard(h, snapshot, run, now, index === 0, byId, labels),
                  ),
              );
      },
    }),
});
