/**
 * Asks how to finish a save the host could not complete on its own.
 *
 * A host answers a save whose file changed or vanished on disk with the decisions it
 * needs, such as whether to reload the file or overwrite it. A component below a
 * {@link SaveDecisionProvider} sends it the failure as `RequestedSaveDecision`, and
 * {@link SaveDecisionDialog} shows one dialog for the page with the host's options.
 * Picking an option saves the document again with it. A later failure that asks the
 * same question replaces the pending one, so the dialog saves the newest document.
 * The document stays unsaved until a save succeeds.
 *
 * @module
 */
import { Command, UiSchema } from "@effect/ui";
import { Dialog, ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import { Schema } from "effect";
import { failure, notice } from "./Notice.ts";

/** A save that waits for a person's choice. */
const Pending = Schema.Struct({
  target: Notebook.Target,
  /** The document the next save writes. */
  etag: Schema.String,
  detail: Schema.NullOr(Schema.String),
  decisions: Schema.Array(Notebook.Decision),
  /** The option picked for each decision so far, by decision id. */
  picked: Schema.Record(Schema.String, Schema.String),
});

const SaveDecisionProviderMessage = UiSchema.TaggedEnum({
  RequestedSaveDecision: {
    target: Notebook.Target,
    etag: Schema.String,
    error: Notebook.OperationFailed,
  },
  PickedSaveOption: { decision: Schema.String, option: Schema.String },
  RequestedCloseSaveDecision: {},
  SucceededSave: { etag: Schema.String },
  FailedSave: { error: Notebook.OperationFailed },
});

/**
 * A request to the {@link SaveDecisionProvider} above the sender to finish a save that
 * failed with `error`. A failure that needs no decision shows as a toast.
 */
export const decide = (
  target: Notebook.Target,
  etag: string,
  error: Notebook.OperationFailed,
) => SaveDecisionProviderMessage.RequestedSaveDecision({ target, etag, error });

/** Holds the save that waits for a decision and saves again with the option picked. */
export const SaveDecisionProvider = Html.component({
  name: "SaveDecisionProvider",
  model: Schema.Struct({ pending: Schema.NullOr(Pending) }),
  message: SaveDecisionProviderMessage,
  shares: {
    value: ({ model }) => ({ pending: model.pending }),
    receives: [
      "RequestedSaveDecision",
      "PickedSaveOption",
      "RequestedCloseSaveDecision",
    ],
  },
  restore: false,
}).make({
  init: () => ({ pending: null }),
  update: ($, message) =>
    SaveDecisionProviderMessage.match(message, {
      RequestedSaveDecision: ({ target, etag, error }) =>
        error.decisions.length === 0
          ? $.send(ToastProvider, notice(failure(error)))
          : $.set({
              pending: {
                target,
                etag,
                detail: error.detail,
                decisions: error.decisions,
                picked: {},
              },
            }),
      PickedSaveOption: ({ decision, option }) => {
        const pending = $.model.pending;

        if (pending === null) {
          return $.model;
        }
        const picked = { ...pending.picked, [decision]: option };

        return pending.decisions.every((entry) => picked[entry.id] !== undefined)
          ? $.set({ pending: { ...pending, picked } }).run(
              Notebook.Save.make({
                target: pending.target,
                etag: pending.etag,
                decisions: picked,
              }).pipe(
                Command.match({
                  onSuccess: (etag) =>
                    SaveDecisionProviderMessage.SucceededSave({ etag }),
                  onFailure: (error) =>
                    SaveDecisionProviderMessage.FailedSave({ error }),
                }),
              ),
            )
          : $.set({ pending: { ...pending, picked } });
      },
      RequestedCloseSaveDecision: () => ({ pending: null }),
      SucceededSave: () => ({ pending: null }),
      FailedSave: ({ error }) =>
        $.set({ pending: null }).send(ToastProvider, notice(failure(error))),
    }),
});

const SaveDecisionDialogMessage = UiSchema.TaggedEnum({
  PickedSaveOption: { decision: Schema.String, option: Schema.String },
  RequestedCloseSaveDecision: {},
});

/** The dialog for the save a {@link SaveDecisionProvider} holds. */
export const SaveDecisionDialog = Html.component({
  name: "SaveDecisionDialog",
  model: Schema.Null,
  message: SaveDecisionDialogMessage,
  reads: { provider: SaveDecisionProvider },
}).make({
  init: () => null,
  update: ($, message) => $.send(SaveDecisionProvider, message),
  view: (h) => {
    const pending = h.reads.provider.pending;
    const saving = h.isRunning(Notebook.Save);

    return Dialog(h, {
      props: { open: pending !== null },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => SaveDecisionDialogMessage.RequestedCloseSaveDecision(),
        Settled: () => undefined,
      },
      view: (dialog) =>
        h.div.children(
          dialog.portal(h.dialog.class("md-dialog-portal"))?.children(
            dialog.backdrop(h.div.class("md-dialog-backdrop")),
            dialog.popup(h.div.class("md-dialog save-decision")).children(
              dialog.title(h.h2.class("md-heading")).children("Save this notebook?"),
              dialog
                .description(h.p.class("md-caption"))
                .children(
                  pending?.detail ??
                    "The host needs a choice before it saves this notebook.",
                ),
              (pending?.decisions ?? []).map((decision) =>
                h.fieldset
                  .key(decision.id)
                  .class("save-decision-choice")
                  .children(
                    h.legend.class("md-field-label").children(decision.prompt),
                    h.div.class("dialog-actions").children(
                      decision.options.map((option, index) =>
                        Button(h, {
                          variant:
                            index === decision.options.length - 1
                              ? "primary"
                              : "secondary",
                        })
                          .key(option.id)
                          .attr(
                            "aria-pressed",
                            pending?.picked[decision.id] === option.id
                              ? "true"
                              : "false",
                          )
                          .disabled(saving)
                          .on(
                            "click",
                            SaveDecisionDialogMessage.PickedSaveOption({
                              decision: decision.id,
                              option: option.id,
                            }),
                          )
                          .children(option.label),
                      ),
                    ),
                  ),
              ),
              h.div
                .class("dialog-actions")
                .children(
                  dialog
                    .close(Button(h, { variant: "quiet" }))
                    .children(saving ? "Saving…" : "Keep editing"),
                ),
            ),
          ),
        ),
    });
  },
});
