/** Presents a scratch request and the run the host accepted for it. @module */
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Icon } from "@mori/design";
import { sx } from "@mori/design/sx";
import { space, tones } from "@mori/design/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { CellOutputView } from "@mori/render/Media";

const styles = stylex.create({
  root: {
    display: "grid",
    minWidth: 0,
    gap: "6px",
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.s2,
  },
  status: {
    margin: 0,
  },
  error: {
    margin: 0,
    color: tones.failed,
  },
});

/** Tracks a scratch submission until the host accepts or declines it. */
export const ScratchRequest = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("submitting") }),
  Schema.Struct({ kind: Schema.Literal("accepted"), run: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("rejected"), message: Schema.String }),
]);
export type ScratchRequest = typeof ScratchRequest.Type;

/** Whether leaving the page ended the request, since nothing waits for its answer. */
export const isLeft = ({ kind }: ScratchRequest) => kind === "submitting";

const Observation = Schema.Struct({
  run: Snapshot.Run,
  execution: Schema.optional(Snapshot.Execution),
});

/** Finds a run already available on the shared notebook stream. */
export function scratchObservation(
  snapshot: Snapshot.Snapshot,
  request: ScratchRequest,
) {
  if (
    request.kind !== "accepted" ||
    snapshot.phase !== "live" ||
    snapshot.connection !== "connected"
  ) {
    return undefined;
  }
  const run = snapshot.runs.find((item) => item.id === request.run);
  return run === undefined
    ? undefined
    : {
        run,
        execution: snapshot.executions.find(
          (item) => item.run === run.id && item.cell === null,
        ),
      };
}

const ScratchResultMessage = UiSchema.TaggedEnum({
  PressedCancel: { run: Schema.String },
  AcceptedCancel: {},
  RejectedCancel: { error: Notebook.OperationFailed },
  PressedDismiss: {},
  AddedQuery: { cell: Schema.String, accepted: Notebook.Accepted },
});

const ScratchResultEvents = UiSchema.TaggedEnum({
  Dismissed: {},
  AddedQuery: { cell: Schema.String, accepted: Notebook.Accepted },
});

export const ScratchResult = Html.component({
  name: "ScratchResult",
  props: Schema.Struct({
    target: Notebook.Target,
    request: ScratchRequest,
    observation: Schema.optional(Observation),
    connected: Schema.Boolean,
    operations: Schema.Array(Schema.String),
    label: Schema.String,
    after: Schema.NullOr(Schema.String),
  }),
  model: Schema.NullOr(
    Schema.Union([
      Schema.Literal("requested"),
      Schema.Struct({ error: Schema.String }),
    ]),
  ),
  message: ScratchResultMessage,
  events: ScratchResultEvents,
  restore: false,
  queries: {
    run: {
      query: Notebook.ScratchRun,
      args: ({ props }) =>
        props.connected &&
        props.request.kind === "accepted" &&
        props.observation === undefined
          ? { target: props.target, run: props.request.run }
          : undefined,
      restore: false,
      dropPrevious: true,
    },
  },
}).make({
  init: () => null,
  update: ($, message) =>
    ScratchResultMessage.match(message, {
      PressedCancel: ({ run }) =>
        $.set(null).run(
          Notebook.Cancel.make({ target: $.props.target, run }).pipe(
            Command.match({
              onSuccess: () => ScratchResultMessage.AcceptedCancel(),
              onFailure: (error) => ScratchResultMessage.RejectedCancel({ error }),
            }),
          ),
        ),
      AcceptedCancel: () => $.set("requested"),
      RejectedCancel: ({ error }) => $.set({ error: error.detail ?? error.title }),
      PressedDismiss: () => $.emit(ScratchResultEvents.Dismissed()),
      AddedQuery: (event) => $.emit(ScratchResultEvents.AddedQuery(event)),
    }),
  view: (h, cancelStatus) => {
    const { target, request, observation, connected, label, operations, after } =
      h.props;
    const result = h.queries.run;
    const snapshot = connected ? Notebook.ready(result) : undefined;
    const found = observation ?? (snapshot && scratchObservation(snapshot, request));
    const run = found?.run;
    const execution = found?.execution;
    const scratch = execution?.scratch;
    const cancelling = h.isRunning(Notebook.Cancel);
    const active = run?.status === "queued" || run?.status === "running";
    let status: string | undefined;
    if (request.kind === "submitting") {
      status = "Submitting SQL…";
    } else if (request.kind === "rejected") {
      status = request.message;
    } else if (run === undefined) {
      status =
        snapshot !== undefined
          ? "Result is no longer available."
          : connected && AsyncResult.isFailure(result)
            ? "Could not follow the SQL run."
            : "Connecting to the SQL run…";
    } else if (active) {
      const progress = run.status === "queued" ? "Queued" : "Running";
      status = cancelling
        ? "Requesting cancellation…"
        : cancelStatus === "requested"
          ? "Cancellation requested"
          : (cancelStatus?.error ?? progress);
    } else if (run.outcome === "cancelled") {
      status = "Cancelled";
    } else if (run.outcome === "failed") {
      status = run.message ?? (scratch?.error ? undefined : "SQL execution failed.");
    } else if (!scratch?.output) {
      status = "Completed";
    }

    return sx(h.section, stylex.attrs(styles.root))
      .attr("aria-label", label)
      .children(
        sx(h.header, stylex.attrs(styles.header)).children(
          h.strong.children(label),
          active &&
            operations.includes("runtime.cancel") &&
            Button(h, { variant: "quiet", size: "sm" })
              .disabled(cancelling || cancelStatus === "requested")
              .on("click", ScratchResultMessage.PressedCancel({ run: run.id }))
              .children(Icon(h, "stop", 13), "Cancel"),
          request.kind !== "submitting" &&
            !active &&
            Button(h, { variant: "quiet", size: "sm" })
              .on("click", ScratchResultMessage.PressedDismiss())
              .children(Icon(h, "close", 13), "Dismiss"),
        ),
        status &&
          sx(h.p, stylex.attrs(styles.status)).attr("role", "status").children(status),
        scratch?.error &&
          sx(h.p, stylex.attrs(styles.error))
            .attr("role", "status")
            .children(scratch.error.message),
        scratch?.output &&
          execution &&
          CellOutputView(
            h,
            target,
            { id: execution.id, output: scratch.output, label },
            operations,
            (event) => ScratchResultMessage.AddedQuery(event),
            after,
          ),
      );
  },
});
