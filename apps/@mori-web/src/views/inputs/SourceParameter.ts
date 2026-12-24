/**
 * Edits a literal in the source document and runs the revision the host accepts, when
 * the cell runs on an edit as `Snapshot.runsOnEdit` says. A manual cell, such as an
 * HTTP POST, keeps its edit and waits for someone to run it.
 *
 * The control shows the person's latest value at once and sends one edit at a time, as
 * `ValueWrites.ts` describes. A value they moved past while its edit was out is neither
 * run nor saved, since the edit that follows replaces it.
 *
 * @module
 */
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Schema } from "effect";
import { askBeforeUnload } from "../../components/BeforeUnload.ts";
import { failure, notice } from "../../components/Notice.ts";
import { NumberControl } from "../../components/NumberControl.ts";
import {
  SaveDecisionProvider,
  decide,
  overtaken,
} from "../../components/SaveDecision.ts";
import * as ValueWrites from "./ValueWrites.ts";
import { Revision, Writes } from "./Writes.ts";
import "./inputs.css";

const Scalar = Schema.Union([Schema.Finite, Schema.Boolean, Schema.String]);

/** Typed text that is not sent yet. */
const Draft = Schema.Struct({
  text: Schema.String,
  /** The literal it was typed over. */
  from: Schema.String,
  /** The cell's revision then, or null once the host refused that one. */
  seen: Schema.NullOr(Revision),
});

const Message = UiSchema.TaggedEnum({
  Committed: { value: Scalar, seen: Revision },
  EditedText: { text: Schema.String },
  SubmittedText: {},
  DiscardedText: {},
  SucceededEdit: { accepted: Notebook.Accepted },
  FailedEdit: { error: Notebook.OperationFailed },
  /** The run and the save of the cell's revision `version` are through. */
  Settled: {
    document: Schema.String,
    version: Schema.Number,
    settled: Notebook.Settled,
  },
  FailedSave: { etag: Schema.String, error: Notebook.OperationFailed },
});

const revisionOf = (cell: Snapshot.Cell): ValueWrites.Revision => ({
  name: cell.etag,
  version: cell.version,
});

/** Renders a literal the host declared and guards its edits with the cell etag. */
export const SourceParameter = Html.component({
  name: "SourceParameter",
  props: Schema.Struct({
    target: Notebook.Target,
    cell: Snapshot.Cell,
    parameter: Snapshot.Parameter,
    writable: Schema.Boolean,
    /**
     * Whether the page shows the notebook as it is now. Until it does, the control
     * keeps what was typed and sends nothing.
     */
    ready: Schema.Boolean,
    /** Whether the page may run cells. A manual or disabled cell still waits. */
    run: Schema.Boolean,
    save: Schema.Boolean,
  }),
  model: Schema.Struct({
    writes: Writes,
    draft: Schema.NullOr(Draft),
    /** The text on its way, which goes back to the field if the host refuses it. */
    submitted: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: () => ({
    writes: ValueWrites.initial,
    draft: null,
    submitted: null,
    error: null,
  }),
  update: ($, message) => {
    const { target, cell, parameter } = $.props;
    const { writes, draft, submitted } = $.model;
    const value = ValueWrites.shown(writes, {
      value: parameter.literal.value,
      version: cell.version,
    });

    /** Sends the edit a step asks for. */
    const follow = ({ state, write }: ValueWrites.Step) => {
      const step = $.evolve({ writes: state, error: null });
      return write === null
        ? step
        : step.run(
            Notebook.Edit.make({
              target,
              read: {
                cells: { [cell.id]: write.base.name },
                order: null,
                appConfig: null,
              },
              changes: [
                {
                  kind: "set_parameter",
                  cell: cell.id,
                  name: parameter.name,
                  value: Schema.decodeUnknownSync(Scalar)(write.value),
                },
              ],
            }).pipe(
              Command.match({
                onSuccess: (accepted) => Message.SucceededEdit({ accepted }),
                onFailure: (error) => Message.FailedEdit({ error }),
              }),
            ),
          );
    };
    /** Whether a control may send `value` now, and what to say when it may not. */
    const refusal = (value: typeof Scalar.Type) =>
      !$.props.writable || !$.props.ready || cell.code === null
        ? { error: null }
        : Snapshot.withParameter(cell.code, parameter, value) === undefined
          ? { error: "This value does not fit the literal." }
          : null;
    const commit = (value: typeof Scalar.Type, seen: ValueWrites.Revision) => {
      const refused = refusal(value);
      return refused === null
        ? follow(ValueWrites.change(writes, value, seen))
        : $.evolve(refused);
    };

    const save = (etag: string) =>
      $.props.save
        ? [
            Notebook.Save.make({ target, etag }).pipe(
              Command.match({
                onSuccess: () => Component.noop,
                onFailure: (error) => Message.FailedSave({ etag, error }),
              }),
            ),
          ]
        : [];

    return Message.match(message, {
      Committed: ({ value, seen }) => commit(value, seen),
      EditedText: ({ text }) =>
        $.evolve({
          draft:
            draft === null
              ? { text, from: String(value), seen: revisionOf(cell) }
              : { ...draft, text },
          error: null,
        }),
      SubmittedText: () => {
        if (draft === null) {
          return $.model;
        }
        const refused = refusal(draft.text);
        // An etag covers the whole cell, so it may move while the literal stays.
        const seen =
          draft.from === value ? revisionOf(cell) : (draft.seen ?? revisionOf(cell));
        return refused === null
          ? commit(draft.text, seen).evolve({
              draft: null,
              submitted: draft.text,
            })
          : $.evolve(refused);
      },
      DiscardedText: () => $.evolve({ draft: null, error: null }),
      SucceededEdit: ({ accepted }) => {
        const { document } = accepted;
        const revision = Notebook.revisionOf(accepted, cell.id);
        if (revision === undefined || writes.sending === null) {
          return $.evolve({ writes: ValueWrites.failed(writes) }).run(
            ...save(document),
          );
        }
        const { etag, version } = revision;
        const next = follow(
          ValueWrites.succeeded(writes, {
            value: writes.sending.value,
            revision: { name: etag, version },
          }),
        );
        if (writes.next !== null) {
          return next;
        }
        const step = next.evolve({ submitted: null });
        return $.props.run && Snapshot.runsOnEdit(cell)
          ? step.run(
              Notebook.Settle.make({
                target,
                cell: { id: cell.id, etag },
                document,
                save: $.props.save,
              }).pipe(
                Command.map((settled) =>
                  Message.Settled({ document, version, settled }),
                ),
              ),
            )
          : step.run(...save(document));
      },
      FailedEdit: ({ error }) => {
        const stale = error.status === 412;
        const typed = draft !== null || submitted !== null;
        return $.evolve({
          writes: ValueWrites.failed(writes),
          // Text typed since the refused one went out is newer than it.
          draft:
            draft !== null
              ? { ...draft, seen: stale ? null : draft.seen }
              : submitted === null
                ? null
                : { seen: null, from: String(value), text: submitted },
          submitted: null,
          error: stale
            ? typed
              ? "Someone else changed this cell. Apply again to replace their value, or press Escape to see it."
              : "This cell changed. Try again using its latest value."
            : (error.detail ?? error.title),
        });
      },
      Settled: ({ document, version, settled: { run, save: stored } }) => {
        // A later value of this control replaced the revision, and runs in its place.
        const replaced =
          run?.status === 412 &&
          (writes.sending !== null || writes.taken?.revision.version !== version);
        const told =
          run === null || replaced
            ? $.evolve({})
            : $.send(ToastProvider, notice(failure(run)));
        return stored === null || overtaken(stored)
          ? told
          : told.send(SaveDecisionProvider, decide(target, document, stored));
      },
      FailedSave: ({ etag, error }) =>
        overtaken(error)
          ? $.model
          : $.send(SaveDecisionProvider, decide(target, etag, error)),
    });
  },
  // The last value may still wait for the one that is out.
  subscriptions: ({ model }) => [model.writes.sending !== null && askBeforeUnload],
  view: (h, model) => {
    const { parameter, cell, writable, ready } = h.props;
    const { name, literal } = parameter;
    const seen = revisionOf(cell);
    const value = ValueWrites.shown(model.writes, {
      value: literal.value,
      version: cell.version,
    });
    const field = () => {
      if (!writable) {
        return h.output
          .class("md-mono")
          .attr("aria-label", name)
          .children(String(value));
      }
      if (literal.kind === "number" && typeof value === "number") {
        const nudge = (direction: 1 | -1) => {
          const stepped = Snapshot.step({ ...literal, value }, direction);
          return h.button
            .class("nudge")
            .attrs({
              type: "button",
              "aria-label": (direction === 1 ? "Increase " : "Decrease ") + name,
            })
            .disabled(!ready || stepped === value)
            .on("click", Message.Committed({ seen, value: stepped }))
            .children(direction === 1 ? "+" : "−");
        };
        return h.span.class("nudge-group").children(
          nudge(-1),
          h.span.class("nudge-value").children(
            NumberControl(h, {
              props: {
                label: name,
                value,
                seen,
                disabled: !writable,
                pending: !ready,
                step: literal.integer
                  ? 1
                  : Number((Math.abs(value) * 0.01 || 0.01).toPrecision(2)),
                variant: "nudge",
              },
              onEmit: { Committed: Message.Committed },
            }),
          ),
          nudge(1),
        );
      }
      if (literal.kind === "boolean") {
        return h.input
          .attrs({ type: "checkbox", "aria-label": name })
          .checked(value === true)
          .disabled(!ready)
          .on("change", ({ checked }) => Message.Committed({ value: checked, seen }));
      }
      return h.form
        .class("binding-entry")
        .on("submit", Message.SubmittedText())
        .children(
          h.textarea
            .attrs({ rows: "1", "aria-label": name })
            .value(model.draft?.text ?? String(value))
            .on("input", ({ value: text }) => Message.EditedText({ text }))
            .on(
              "keydown",
              ({ key, ctrl, meta }) =>
                key === "Enter" && (ctrl || meta)
                  ? Message.SubmittedText()
                  : key === "Escape" && model.draft !== null
                    ? Message.DiscardedText()
                    : undefined,
              { preventDefault: true },
            ),
          Button(h, { variant: "secondary", size: "sm" })
            .attr("type", "submit")
            .disabled(!ready || model.draft === null)
            .children("Apply"),
        );
    };
    return h.div
      .class("nb-param")
      .children(
        h.code.class("nb-param-name").children(name),
        field(),
        model.error !== null &&
          h.p.class("binding-error").attr("role", "alert").children(model.error),
      );
  },
});
