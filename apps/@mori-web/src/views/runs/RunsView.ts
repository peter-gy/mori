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
 * Recent runs follow, a line for each. The latest one and those still active are open
 * and show their executions as a timeline, in one lane per engine segment on a
 * composite host. A run's bars are placed on its own time axis, so the order the
 * runtime chose and how long each cell took read side by side. Bars of running
 * executions grow while the run is active. A composite host reports each step of a
 * run's plan as a segment, so its lanes show which engine evaluated which cells and the
 * values each engine received from another. How long a step took and how it ended follow
 * from its executions.
 *
 * A host keeps one result per cell, so a later execution of a cell removes its lane
 * from earlier runs. Each run counts the results it still holds, and a completed run
 * that lost the result of a cell it was asked to run says how many later runs
 * replaced.
 *
 * The view folds the snapshot into the few words each row shows, and every row is a
 * component of its own. An event draws again the rows whose words changed.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Dot, Icon } from "@mori/design";
import type { Tone } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { failure, notice } from "../../components/Notice.ts";
import * as Sent from "../notebook/Sent.ts";
import {
  duration,
  explain,
  reasonText,
  statusText,
  transferText,
} from "@mori/render/Result";
import { StaleGroup } from "./NeedsRun.ts";
import type { RowData } from "./NeedsRun.ts";
import { RunCard, Shows, toneOf } from "./RunCard.ts";
import type { RunData } from "./RunCard.ts";
import "./runs.css";

const RunsViewMessage = UiSchema.TaggedEnum({
  ClickedCell: { cell: Schema.String },
  ClickedRunCell: { cell: Schema.String },
  ToggledRun: { run: Schema.String, shows: Shows },
  AskedGroup: { reason: Schema.String },
  ClickedCancel: { run: Schema.String },
  SucceededCancel: {},
  FailedOperation: { error: Notebook.OperationFailed },
});

const RunsViewDef = Html.component({
  name: "RunsView",
  props: View.Props,
  model: Schema.Struct({
    /** The runs a person opened or closed, by id. The others follow the rule. */
    toggled: Schema.Array(Schema.Struct({ run: Schema.String, shows: Shows })),
    /** The groups that show every cell. */
    groups: Schema.Array(Schema.String),
  }),
  message: RunsViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
});

const runTone = (run: Snapshot.Run): Tone =>
  run.status === "queued"
    ? "queued"
    : run.status === "running"
      ? "running"
      : run.outcome === "failed"
        ? "failed"
        : run.outcome === "cancelled"
          ? "unexecuted"
          : "current";

/** How a segment's lanes show its state. */
interface SegmentStatus {
  readonly tone: Tone;
  readonly status: string;
}

const segmentStatus = ({ state }: Snapshot.Segment): SegmentStatus => {
  if (state.status !== "completed") {
    return { tone: state.status, status: state.status };
  }
  switch (state.outcome) {
    case "succeeded":
      return { tone: "current", status: "settled" };
    case "failed":
      return { tone: "failed", status: "failed" };
    case "cancelled":
      return {
        tone: "unexecuted",
        status: state.startedAt === null ? "not reached" : "cancelled",
      };
    case null:
      return { tone: "unexecuted", status: "replaced" };
  }
};

/** What the view reads of the notebook for every run. */
interface Known {
  readonly executions: ReadonlyMap<string, Snapshot.Execution>;
  readonly labels: ReadonlyMap<string, string>;
  readonly selected: string | null;
}

/** A longer timeline opens with its first dozen lanes, and a longer group with six rows. */
const laneLimit = { most: 16, first: 12 };
const rowLimit = { most: 8, first: 6 };

/** How many of `count` items to show at first. A few more than the limit show at once. */
const atFirst = (count: number, { most, first }: typeof laneLimit) =>
  count <= most ? count : first;

/** A run in the words and numbers its card shows, with as much of its timeline. */
const runData = (
  { executions, labels, selected }: Known,
  run: Snapshot.Run,
  shows: Shows,
): RunData => {
  const known = (ids: ReadonlyArray<string>) =>
    ids.flatMap((id) => {
      const found = executions.get(id);
      return found === undefined ? [] : [found];
    });
  const own = known(run.executions);
  const start = run.startedAt ?? run.createdAt;
  const lane = (execution: Snapshot.Execution) => {
    const from = execution.startedAt ?? start;
    const to = execution.completedAt ?? (execution.status === "running" ? null : from);
    const { cell, outcome } = execution;

    return {
      id: execution.id,
      cell: cell !== null && labels.has(cell) ? cell : null,
      label: cell === null ? "scratch" : (labels.get(cell) ?? cell),
      status:
        execution.status !== "completed"
          ? execution.status
          : outcome === "succeeded"
            ? duration((to ?? from) - from)
            : (outcome ?? ""),
      tone: toneOf(execution),
      from: from - start,
      to: to === null ? null : to - start,
      selected: cell !== null && cell === selected,
    };
  };
  let left = shows === "all" ? own.length : atFirst(own.length, laneLimit);
  const lanes = (of: ReadonlyArray<Snapshot.Execution>) => {
    const taken = of.slice(0, left);
    left -= taken.length;
    return taken.map(lane);
  };
  const [asked = "", ...others] = run.cells;
  const kept = new Set(own.map(({ cell }) => cell));

  return {
    id: run.id,
    status: run.status,
    outcome: run.outcome,
    tone: runTone(run),
    kind: run.origin === "runtime" ? "Triggered by" : "Ran",
    origin:
      run.origin === "cells"
        ? run.cells.length === 0
          ? "cells"
          : `${labels.get(asked) ?? "a cell"}${others.length > 0 ? ` and ${others.length} more` : ""}`
        : run.origin === "runtime"
          ? "runtime"
          : "scratch code",
    message: run.message,
    createdAt: run.createdAt,
    start,
    completedAt: run.completedAt,
    latest: own.reduce(
      (latest, { startedAt, completedAt }) =>
        Math.max(latest, startedAt ?? 0, completedAt ?? 0),
      start,
    ),
    results: own.length,
    settled: own.filter(({ status }) => status === "completed").length,
    replaced:
      run.status === "completed"
        ? run.cells.filter((cell) => !kept.has(cell)).length
        : 0,
    timeline:
      shows === "none"
        ? null
        : run.segments.length === 0
          ? { kind: "lanes", lanes: lanes(own) }
          : {
              kind: "engines",
              groups: run.segments.map((segment) => ({
                id: segment.id,
                engine: segment.engine,
                ...segmentStatus(segment),
                startedAt:
                  segment.state.status === "queued" ? null : segment.state.startedAt,
                completedAt:
                  segment.state.status === "completed"
                    ? segment.state.completedAt
                    : null,
                inputs: segment.inputs.map((input) => ({
                  name: input.name,
                  text: transferText(input),
                })),
                lanes: lanes(known(segment.executions)),
              })),
            },
  };
};

/** Whether the live runtime holds the cell's values, so a reason decides its group. */
const live = (cell: Snapshot.Cell) =>
  cell.residency !== "ended" && cell.residency !== "restored";

/**
 * The groups of cells that need a run: first those whose values no live runtime
 * holds, by residency, then outdated live results, by reason.
 */
const groups: ReadonlyArray<{
  readonly key:
    | Snapshot.Reason
    | Exclude<Snapshot.Residency, "live">
    | "cancelled"
    | "unexecuted";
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
    key: "cancelled",
    title: "Cancelled",
    matches: (cell) => live(cell) && cell.status === "cancelled",
  },
  {
    key: "unexecuted",
    title: "Never ran",
    matches: (cell) => cell.status === "unexecuted",
  },
];

/** Why a cell needs a run, where its group's title doesn't say it. */
const causeOf = (
  snapshot: Snapshot.Snapshot,
  cell: Snapshot.Cell,
): Pick<RowData, "cause" | "via"> =>
  cell.waitsFor !== null
    ? {
        cause: `Keeps its last result until you run ${
          Snapshot.cell(snapshot, cell.waitsFor)?.label ?? cell.waitsFor
        }, which changes something outside the document.`,
        via: [],
      }
    : cell.status === "unexecuted"
      ? { cause: null, via: [] }
      : cell.detail === null
        ? { cause: cell.reason === null ? null : reasonText[cell.reason], via: [] }
        : explain(cell.detail);

/**
 * What to say when no cell needs a run. Only results that all succeeded describe the
 * document, so the sentence names the cells that have none.
 */
const settledText = (count: (status: Snapshot.Status) => number) => {
  const running = count("running") + count("queued");
  const failed = count("failed");
  const skipped = count("skipped");
  const without = [
    ...(running > 0
      ? [`${running} ${running === 1 ? "is" : "are"} still running`]
      : []),
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(skipped > 0 ? [`${skipped} ${skipped === 1 ? "was" : "were"} skipped`] : []),
  ];

  return without.length === 0
    ? "Every result describes the document as it is now."
    : `No cell needs a run now, though ${without.join(", ").replace(/, ([^,]*)$/, " and $1")}.`;
};

/** The cells that need a run, by group, with counts of every state above them. */
const NeedsRun = RunsViewDef.fragment(
  (h, snapshot: Snapshot.Snapshot, runnable: boolean, whole: ReadonlyArray<string>) => {
    const count = (...statuses: ReadonlyArray<Snapshot.Status>) =>
      snapshot.cells.filter((cell) => statuses.includes(cell.status)).length;
    const stale = Snapshot.stale(snapshot);
    const waiting = snapshot.cells.filter(
      (cell) => cell.waitsFor !== null && cell.needsRun,
    );
    const stats: ReadonlyArray<readonly [Snapshot.Status, string, number]> = [
      ["current", "current", count("current")],
      ["outdated", "outdated", count("outdated")],
      ["running", "running", count("running", "queued")],
      ["unexecuted", "not run", count("unexecuted")],
      ["failed", "failed", count("failed")],
      ["skipped", "skipped", count("skipped")],
    ];
    const cancelled = count("cancelled");
    const group = (
      reason: string,
      title: string,
      cells: ReadonlyArray<Snapshot.Cell>,
      runs: boolean,
    ) =>
      cells.length > 0 &&
      StaleGroup(h, {
        key: reason,
        props: {
          reason,
          title,
          count: cells.length,
          rows: cells
            .slice(
              0,
              whole.includes(reason) ? cells.length : atFirst(cells.length, rowLimit),
            )
            .map((cell) => ({
              id: cell.id,
              label: cell.label,
              status: cell.status,
              state: statusText(cell),
              ...causeOf(snapshot, cell),
              selected: cell.id === h.props.selected,
              runnable: runs,
            })),
        },
        onEmit: {
          Selected: ({ cell }) => RunsViewMessage.ClickedCell({ cell }),
          AskedRun: ({ cell }) => RunsViewMessage.ClickedRunCell({ cell }),
          AskedAll: () => RunsViewMessage.AskedGroup({ reason }),
        },
      });

    return h.section
      .class("stale")
      .attr("aria-label", "Needs a run")
      .children(
        h.h3.class("runs-title md-label").children("Needs a run"),
        h.dl.class("stale-stats").children(
          // The last column is empty while no run was cancelled, so none of them moves.
          [
            ...stats,
            ...(cancelled > 0 ? [["cancelled", "cancelled", cancelled] as const] : []),
          ].map(([status, label, value]) =>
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
                count("running", "queued", "failed", "skipped") === 0 &&
                  Icon(h, "check", 16),
                settledText(count),
              )
          : [
              ...groups.map(({ key, title, matches }) =>
                group(key, title, stale.filter(matches), runnable),
              ),
              group("waiting", "Waits for a cell you run", waiting, false),
            ],
      );
  },
);

export const RunsView = RunsViewDef.make({
  init: () => ({ toggled: [], groups: [] }),
  update: {
    ClickedCell: ($, { cell }) =>
      $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
    ClickedRunCell: ($, { cell }) => {
      const ready = Notebook.ready($.queries.notebook);
      const found = ready === undefined ? undefined : Snapshot.cell(ready, cell);

      return found === undefined
        ? $.model
        : $.send(
            Sent.Sent,
            Sent.SentMessage.AskedRun({
              target: View.target($.props),
              label: found.label,
              cells: [{ id: found.id, etag: found.etag }],
            }),
          );
    },
    AskedGroup: ($, { reason }) =>
      $.evolve({ groups: (groups) => [...groups, reason] }),
    ToggledRun: ($, { run, shows }) =>
      $.evolve({
        toggled: (toggled) => [
          ...toggled.filter((item) => item.run !== run),
          { run, shows },
        ],
      }),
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
  view: (h, model) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: (failure) =>
        h.p.class("view-empty").children(Notebook.stopped(failure).message),
      onSuccess: ({ value: snapshot }) => {
        const known: Known = {
          executions: new Map(snapshot.executions.map((item) => [item.id, item])),
          labels: new Map(snapshot.cells.map((cell) => [cell.id, cell.label])),
          selected: h.props.selected,
        };
        const runnable =
          snapshot.operations.includes("runtime.run") &&
          Notebook.ready(h.queries.notebook) !== undefined;
        const cancel = snapshot.operations.includes("runtime.cancel");

        return h.div.class("runs").children(
          NeedsRun(h, snapshot, runnable, model.groups),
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
                : snapshot.runs.slice(0, 12).map((run, index) =>
                    RunCard(h, {
                      key: run.id,
                      props: {
                        run: runData(
                          known,
                          run,
                          model.toggled.find((item) => item.run === run.id)?.shows ??
                            (index === 0 || run.status !== "completed"
                              ? "first"
                              : "none"),
                        ),
                        cancel,
                      },
                      onEmit: {
                        Selected: ({ cell }) => RunsViewMessage.ClickedCell({ cell }),
                        Toggled: (toggled) => RunsViewMessage.ToggledRun(toggled),
                        Cancelled: ({ run: id }) =>
                          RunsViewMessage.ClickedCancel({ run: id }),
                      },
                    }),
                  ),
            ),
        );
      },
    }),
});
