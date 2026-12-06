/**
 * Which results no longer describe the notebook, why, and a way to bring them back.
 *
 * Results whose values no live runtime holds are grouped by residency, and outdated
 * live results by their reason, each with the sentence the freshness engine gives: the
 * variable or cell that changed. Run
 * stale acts only once `Notebook.ready` has a snapshot, so it never reruns cells whose
 * results are still arriving.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button, Dot, Icon, Tag } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import * as View from "@mori/view/View";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { failure, notice } from "../../components/Notice.ts";
import { explain, reasonText, statusText } from "@mori/render/Result";
import "./freshness.css";

const FreshnessViewMessage = UiSchema.TaggedEnum({
  ClickedRow: { cell: Schema.String },
  ClickedRunStale: {},
  ClickedRunCell: { cell: Schema.String },
  SucceededRun: { run: Schema.String },
  FailedOperation: { error: Notebook.OperationFailed },
});

const FreshnessViewDef = Html.component({
  name: "FreshnessView",
  props: View.Props,
  model: Schema.Struct({}),
  message: FreshnessViewMessage,
  events: View.Events,
  queries: {
    notebook: {
      query: Notebook.Live,
      args: ({ props }) => View.target(props),
      restore: false,
    },
  },
});

/** Whether the live runtime holds the cell's values, so a reason decides its group. */
const live = (cell: Snapshot.Cell) =>
  cell.residency !== "ended" && cell.residency !== "restored";

/**
 * The groups of stale cells: first those whose values no live runtime holds, by
 * residency, then outdated live results, by reason.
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

const snapshotOf = (
  result: AsyncResult.AsyncResult<Snapshot.Snapshot, Notebook.Disconnected>,
) => (AsyncResult.isSuccess(result) ? result.value : Snapshot.empty);

const Cause = FreshnessViewDef.fragment((h, detail: string) => {
  const { cause, via } = explain(detail);

  return h.span.class("fresh-cause").children(
    cause,
    via.length > 0 &&
      h.span.class("fresh-via").children(
        " via ",
        via.map((name, index) =>
          h.code.key(`${index}`).children(index === 0 ? name : ` → ${name}`),
        ),
      ),
  );
});

export const FreshnessView = FreshnessViewDef.make({
  init: () => ({}),
  update: ($, message) => {
    const run = (cells: ReadonlyArray<Snapshot.Cell>) =>
      $.run(
        Notebook.Run.make({
          target: View.target($.props),
          cells: cells.map((cell) => ({ id: cell.id, etag: cell.etag })),
        }).pipe(
          Command.match({
            onSuccess: (id) => FreshnessViewMessage.SucceededRun({ run: id }),
            onFailure: (error) => FreshnessViewMessage.FailedOperation({ error }),
          }),
        ),
      );

    return FreshnessViewMessage.match(message, {
      ClickedRow: ({ cell }) =>
        $.emit(View.Events.Selected({ cell: $.props.selected === cell ? null : cell })),
      ClickedRunStale: () => {
        const live = Notebook.ready($.queries.notebook);
        const stale = live === undefined ? [] : Snapshot.stale(live);

        return stale.length === 0 ? $.model : run(stale);
      },
      ClickedRunCell: ({ cell }) => {
        const found = Snapshot.cell(snapshotOf($.queries.notebook), cell);

        return found === undefined ? $.model : run([found]);
      },
      SucceededRun: () => $.model,
      FailedOperation: ({ error }) => $.send(ToastProvider, notice(failure(error))),
    });
  },
  view: (h) =>
    AsyncResult.match(h.queries.notebook, {
      onInitial: () => h.p.class("view-empty").children("Connecting to the document…"),
      onFailure: () =>
        h.p.class("view-empty").children("The document's stream stopped."),
      onSuccess: ({ value: snapshot }) => {
        const count = (status: Snapshot.Status) =>
          snapshot.cells.filter((cell) => cell.status === status).length;
        const stale = Snapshot.stale(snapshot);
        const waiting = snapshot.cells.filter(
          (cell) => cell.waitsFor !== null && cell.needsRun,
        );
        const runnable =
          snapshot.operations.includes("runtime.run") &&
          Notebook.ready(h.queries.notebook) !== undefined;
        const stats: ReadonlyArray<readonly [Snapshot.Status, string, number]> = [
          ["current", "current", count("current")],
          ["outdated", "outdated", count("outdated")],
          ["running", "running", count("running") + count("queued")],
          ["unexecuted", "not run", count("unexecuted")],
          ["failed", "failed", count("failed")],
          ["skipped", "skipped", count("skipped")],
        ];

        return h.div.class("fresh").children(
          h.section.class("fresh-summary").children(
            h.dl.class("fresh-stats").children(
              stats.map(([status, label, value]) =>
                h.div
                  .key(status)
                  .class("fresh-stat")
                  .attrs({
                    "data-status": status,
                    "data-zero": value === 0 ? "" : undefined,
                  })
                  .children(
                    h.dd.class("fresh-number").children(String(value)),
                    h.dt.children(Dot(h, status), label),
                  ),
              ),
            ),
            Button(h, { variant: stale.length > 0 ? "primary" : "control" })
              .disabled(stale.length === 0 || !runnable)
              .on("click", FreshnessViewMessage.ClickedRunStale())
              .children(
                Icon(h, "play", 14),
                stale.length === 0
                  ? "Everything is current"
                  : `Run ${stale.length} stale`,
              ),
          ),
          stale.length === 0
            ? waiting.length === 0 &&
                h.div
                  .class("fresh-clear")
                  .children(
                    Icon(h, "check", 18),
                    h.p.children("Every result describes the document as it is now."),
                  )
            : h.div.class("fresh-groups").children(
                groups.map((group) => {
                  const cells = stale.filter(group.matches);

                  return cells.length === 0
                    ? null
                    : h.section
                        .key(group.key)
                        .class("fresh-group")
                        .attr("data-reason", group.key)
                        .children(
                          h.h3
                            .class("fresh-group-title md-label")
                            .children(
                              group.title,
                              h.span
                                .class("fresh-group-count")
                                .children(String(cells.length)),
                            ),
                          h.ul.class("fresh-list").children(
                            cells.map((cell) =>
                              h.li
                                .key(cell.id)
                                .class("fresh-row")
                                .attr(
                                  "data-selected",
                                  cell.id === h.props.selected ? "" : undefined,
                                )
                                .children(
                                  h.button
                                    .class("fresh-row-main")
                                    .attr("type", "button")
                                    .on(
                                      "click",
                                      FreshnessViewMessage.ClickedRow({
                                        cell: cell.id,
                                      }),
                                    )
                                    .children(
                                      Dot(h, cell.status),
                                      h.span
                                        .class("fresh-row-text")
                                        .children(
                                          h.span
                                            .class("fresh-row-label md-mono")
                                            .children(cell.label),
                                          h.span
                                            .class("fresh-row-detail")
                                            .children(
                                              cell.status === "unexecuted"
                                                ? "No execution has produced a result for this cell."
                                                : cell.detail === null
                                                  ? cell.reason === null
                                                    ? ""
                                                    : reasonText[cell.reason]
                                                  : Cause(h, cell.detail),
                                            ),
                                        ),
                                      Tag(h, cell.status).children(statusText(cell)),
                                    ),
                                  runnable &&
                                    Button(h, { variant: "quiet", size: "sm" })
                                      .attr("aria-label", `Run ${cell.label}`)
                                      .on(
                                        "click",
                                        FreshnessViewMessage.ClickedRunCell({
                                          cell: cell.id,
                                        }),
                                      )
                                      .children(Icon(h, "play", 12), "Run"),
                                ),
                            ),
                          ),
                        );
                }),
              ),
          waiting.length > 0 &&
            h.section
              .class("fresh-group")
              .attr("data-reason", "waiting")
              .children(
                h.h3
                  .class("fresh-group-title md-label")
                  .children(
                    "Waits for a cell you run",
                    h.span.class("fresh-group-count").children(String(waiting.length)),
                  ),
                h.ul.class("fresh-list").children(
                  waiting.map((cell) =>
                    h.li
                      .key(cell.id)
                      .class("fresh-row")
                      .children(
                        h.span
                          .class("fresh-row-main")
                          .children(
                            Dot(h, cell.status),
                            h.span
                              .class("fresh-row-text")
                              .children(
                                h.span
                                  .class("fresh-row-label md-mono")
                                  .children(cell.label),
                                h.span
                                  .class("fresh-row-detail")
                                  .children(
                                    `Keeps its last result until you run ${
                                      Snapshot.cell(snapshot, cell.waitsFor)?.label ??
                                      cell.waitsFor
                                    }, which changes something outside the notebook.`,
                                  ),
                              ),
                            Tag(h, cell.status).children(statusText(cell)),
                          ),
                      ),
                  ),
                ),
              ),
        );
      },
    }),
});
