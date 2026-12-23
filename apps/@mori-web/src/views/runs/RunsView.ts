/**
 * What needs a run, what is running, and what ran.
 *
 * The cells that need a run come first: those whose values no live runtime holds,
 * grouped by residency, then outdated live results, grouped by reason, each with the
 * sentence the freshness rules give for the variable or cell that changed, and last
 * the cells a manual cell holds. Each can run on its own once `Notebook.ready` has a
 * snapshot, so a run never starts for cells whose results are still arriving. The
 * workspace header runs them all.
 *
 * Recent runs follow as execution timelines, in one lane per engine segment on a
 * composite host. A run's bars are placed on its own time axis, so the order the runtime chose and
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
import type { View as UiView } from "effect/ui";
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
import {
  duration,
  explain,
  reasonText,
  statusText,
  transferText,
} from "@mori/render/Result";
import "./runs.css";

const RunsViewMessage = UiSchema.TaggedEnum({
  Ticked: { now: Schema.Number },
  ClickedCell: { cell: Schema.String },
  ClickedRunCell: { cell: Schema.String },
  SucceededRun: {},
  ClickedCancel: { run: Schema.String },
  SucceededCancel: {},
  FailedOperation: { error: Notebook.OperationFailed },
});
type RunsViewMessage = typeof RunsViewMessage.Type;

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
          .on("click", RunsViewMessage.ClickedCell({ cell: cell ?? "" }))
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

/** How a segment's lane shows its state. */
interface SegmentStatus {
  readonly tone: Tone;
  readonly text: string;
}

const segmentStatus = ({ state }: Snapshot.Segment): SegmentStatus => {
  if (state.status !== "completed") {
    return { tone: state.status, text: state.status };
  }

  if (state.startedAt === null) {
    return { tone: "unexecuted", text: "not reached" };
  }

  switch (state.outcome) {
    case "succeeded":
      return { tone: "current", text: "settled" };
    case "failed":
      return { tone: "failed", text: "failed" };
    case "cancelled":
      return { tone: "unexecuted", text: "cancelled" };
  }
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
    const status = segmentStatus(segment);
    const { state } = segment;
    const took =
      state.status === "queued" || state.startedAt === null
        ? null
        : (state.status === "completed" ? state.completedAt : now) - state.startedAt;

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
            h.span.class("run-group-status").children(Dot(h, status.tone), status.text),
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

/** Whether the live runtime holds the cell's values, so a reason decides its group. */
const live = (cell: Snapshot.Cell) =>
  cell.residency !== "ended" && cell.residency !== "restored";

/**
 * The groups of cells that need a run: first those whose values no live runtime
 * holds, by residency, then outdated live results, by reason.
 */
const groups: ReadonlyArray<{
  readonly key: Snapshot.Reason | Exclude<Snapshot.Residency, "live"> | "unexecuted";
  readonly title: string;
  readonly matches: (cell: Snapshot.Cell) => boolean;
}> = [
  {
    key: "restored",
    title: "From an earlier session",
    matches: (cell) => cell.residency === "restored",
  },
  {
    key: "ended",
    title: "Runtime ended",
    matches: (cell) => cell.residency === "ended",
  },
  {
    key: "edited",
    title: "Code changed",
    matches: (cell) => live(cell) && cell.reason === "edited",
  },
  {
    key: "replaced",
    title: "A value was bound again",
    matches: (cell) => live(cell) && cell.reason === "replaced",
  },
  {
    key: "updated",
    title: "A value was updated",
    matches: (cell) => live(cell) && cell.reason === "updated",
  },
  {
    key: "unexecuted",
    title: "Never ran",
    matches: (cell) => cell.status === "unexecuted",
  },
];

const Cause = RunsViewDef.fragment((h, detail: string) => {
  const { cause, via } = explain(detail);

  return h.span.class("stale-cause").children(
    cause,
    via.length > 0 &&
      h.span.class("stale-via").children(
        " via ",
        via.map((name, index) =>
          h.code.key(`${index}`).children(index === 0 ? name : ` → ${name}`),
        ),
      ),
  );
});

/** One cell that needs a run, with why, and a Run button when `runnable`. */
const StaleRow = RunsViewDef.fragment(
  (h, cell: Snapshot.Cell, detail: UiView.Input<RunsViewMessage>, runnable: boolean) =>
    h.li
      .key(cell.id)
      .class("stale-row")
      .attr("data-selected", cell.id === h.props.selected ? "" : undefined)
      .children(
        h.button
          .class("stale-row-main")
          .attrs({
            type: "button",
            "aria-pressed": cell.id === h.props.selected ? "true" : "false",
          })
          .on("click", RunsViewMessage.ClickedCell({ cell: cell.id }))
          .children(
            Dot(h, cell.status),
            h.span
              .class("stale-row-text")
              .children(
                h.span.class("stale-row-label md-mono").children(cell.label),
                h.span.class("stale-row-detail").children(detail),
              ),
            Tag(h, cell.status).children(statusText(cell)),
          ),
        runnable &&
          Button(h, { variant: "quiet", size: "sm" })
            .class("stale-run")
            .attr("aria-label", `Run ${cell.label}`)
            .on("click", RunsViewMessage.ClickedRunCell({ cell: cell.id }))
            .children(Icon(h, "play", 12), "Run"),
      ),
);

const StaleGroup = RunsViewDef.fragment(
  (h, key: string, title: string, rows: ReadonlyArray<UiView.Input<RunsViewMessage>>) =>
    h.section
      .key(key)
      .class("stale-group")
      .attr("data-reason", key)
      .children(
        h.h4
          .class("stale-group-title md-label")
          .children(
            title,
            h.span.class("stale-group-count").children(String(rows.length)),
          ),
        h.ul.class("stale-list").children(...rows),
      ),
);

/** The cells that need a run, by group, with counts of every state above them. */
const NeedsRun = RunsViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, runnable: boolean) => {
    const count = (status: Snapshot.Status) =>
      snapshot.cells.filter((cell) => cell.status === status).length;
    const stale = Snapshot.stale(snapshot);
    const waiting = snapshot.cells.filter(
      (cell) => cell.waitsFor !== null && cell.needsRun,
    );
    const stats: ReadonlyArray<readonly [Snapshot.Status, string, number]> = [
      ["current", "current", count("current")],
      ["outdated", "outdated", count("outdated")],
      ["running", "running", count("running") + count("queued")],
      ["unexecuted", "not run", count("unexecuted")],
      ["failed", "failed", count("failed")],
      ["skipped", "skipped", count("skipped")],
    ];

    return h.section
      .class("stale")
      .attr("aria-label", "Needs a run")
      .children(
        h.h3.class("runs-title md-label").children("Needs a run"),
        h.dl.class("stale-stats").children(
          stats.map(([status, label, value]) =>
            h.div
              .key(status)
              .class("stale-stat")
              .attrs({
                "data-status": status,
                "data-zero": value === 0 ? "" : undefined,
              })
              .children(
                h.dd.class("stale-number").children(String(value)),
                h.dt.children(Dot(h, status), label),
              ),
          ),
        ),
        stale.length === 0 && waiting.length === 0
          ? h.p
              .class("stale-clear")
              .children(
                Icon(h, "check", 16),
                "Every result describes the document as it is now.",
              )
          : [
              ...groups.map((group) => {
                const cells = stale.filter(group.matches);

                return cells.length === 0
                  ? null
                  : StaleGroup(
                      h,
                      group.key,
                      group.title,
                      cells.map((cell) =>
                        StaleRow(
                          h,
                          cell,
                          cell.status === "unexecuted"
                            ? "No execution has produced a result for this cell."
                            : cell.detail === null
                              ? cell.reason === null
                                ? ""
                                : reasonText[cell.reason]
                              : Cause(h, cell.detail),
                          runnable,
                        ),
                      ),
                    );
              }),
              waiting.length > 0 &&
                StaleGroup(
                  h,
                  "waiting",
                  "Waits for a cell you run",
                  waiting.map((cell) =>
                    StaleRow(
                      h,
                      cell,
                      `Keeps its last result until you run ${
                        Snapshot.cell(snapshot, cell.waitsFor)?.label ?? cell.waitsFor
                      }, which changes something outside the document.`,
                      false,
                    ),
                  ),
                ),
            ],
      );
  },
);

export const RunsView = RunsViewDef.make({
  init: () => ({ now: 0 }),
  update: {
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedCell: ($, { cell }) =>
      cell === ""
        ? $.model
        : $.emit(
            View.Events.Selected({ cell: $.props.selected === cell ? null : cell }),
          ),
    ClickedRunCell: ($, { cell }) => {
      const ready = Notebook.ready($.queries.notebook);
      const found = ready === undefined ? undefined : Snapshot.cell(ready, cell);

      return found === undefined
        ? $.model
        : $.run(
            Notebook.Run.make({
              target: View.target($.props),
              cells: [{ id: found.id, etag: found.etag }],
            }).pipe(
              Command.match({
                onSuccess: () => RunsViewMessage.SucceededRun(),
                onFailure: (error) => RunsViewMessage.FailedOperation({ error }),
              }),
            ),
          );
    },
    SucceededRun: ($) => $.model,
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
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const now = Math.max(model.now, latestTime(snapshot));
        const byId = new Map(
          snapshot.executions.map((execution) => [execution.id, execution]),
        );
        const labels = new Map(snapshot.cells.map((cell) => [cell.id, cell.label]));
        const runnable =
          snapshot.operations.includes("runtime.run") &&
          Notebook.ready(h.queries.notebook) !== undefined;

        return h.div.class("runs").children(
          NeedsRun(h, snapshot, runnable),
          h.section
            .class("runs-history")
            .attr("aria-label", "Recent runs")
            .children(
              h.h3.class("runs-title md-label").children("Recent runs"),
              snapshot.runs.length === 0
                ? h.p
                    .class("runs-empty md-caption")
                    .children(
                      "Run a cell, or nudge a parameter, and each execution appears here on a timeline.",
                    )
                : snapshot.runs
                    .slice(0, 12)
                    .map((run, index) =>
                      RunCard(h, snapshot, run, now, index === 0, byId, labels),
                    ),
            ),
        );
      },
    }),
});
