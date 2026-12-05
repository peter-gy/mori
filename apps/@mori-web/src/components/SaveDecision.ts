/**
 * Asks how to finish a save the host could not complete on its own.
 *
 * A host answers a save whose file changed or vanished on disk with the decisions it
 * needs, such as whether to reload the file or overwrite it. A component below a
 * {@link SaveDecisionProvider} sends it the failure as `RequestedSaveDecision`, and
 * {@link SaveDecisionDialog} shows one dialog for the page with the host's options.
 * Picking an option saves the document again with it. A later failure that asks the
 * same question replaces the pending one, so the dialog saves the newest document.
 * The answer to a save settles only the request it was sent for: a newer request stays
 * open, and an answer that asks for another decision opens the dialog again. The
 * document stays unsaved until a save succeeds.
 *
 * A save an agent asked for through WebMCP comes with the number of its question, and
 * the provider answers that question with how the save ended: saved, failed, or
 * declined when the person keeps editing or a newer request replaces it.
 *
 * The dialog shows each path the host's explanation marks in backticks as code that
 * selects whole. A file host names a conflict copy that way, the file beside the
 * notebook where it kept another program's version, which may be someone's only copy
 * of their work.
 *
 * @module
 */
import { Command, UiSchema } from "effect/ui";
import { Dialog, ToastProvider } from "effect/ui/kit";
import { Html } from "effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Failure from "@mori/agent/Failure";
import { Schema } from "effect";
import * as Bridge from "../agent/Bridge.ts";
import { failure, notice } from "./Notice.ts";

/**
 * A save that waits for a person's choice, `choosing` while options are missing and
 * `submitting` once the save with every option picked is out.
 */
const Pending = Schema.Struct({
  /** Tells this request apart from the requests before and after it. */
  request: Schema.Number,
  phase: Schema.Literals(["choosing", "submitting"]),
  target: Notebook.Target,
  /** The document the next save writes. */
  etag: Schema.String,
  detail: Schema.NullOr(Schema.String),
  decisions: Schema.Array(Notebook.Decision),
  /** The option picked for each decision so far, by decision id. */
  picked: Schema.Record(Schema.String, Schema.String),
  /** The agent's question this save answers, when an agent asked for it. */
  agent: Schema.NullOr(Schema.Number),
});

const SaveDecisionProviderMessage = UiSchema.TaggedEnum({
  RequestedSaveDecision: {
    target: Notebook.Target,
    etag: Schema.String,
    error: Notebook.OperationFailed,
    agent: Schema.NullOr(Schema.Number),
  },
  PickedSaveOption: { decision: Schema.String, option: Schema.String },
  RequestedCloseSaveDecision: {},
  SucceededSave: { request: Schema.Number, etag: Schema.String },
  FailedSave: { request: Schema.Number, error: Notebook.OperationFailed },
});

/**
 * A request to the {@link SaveDecisionProvider} above the sender to finish a save that
 * failed with `error`, for the agent's question `agent` when one asked. A failure that
 * needs no decision shows as a toast.
 */
export const decide = (
  target: Notebook.Target,
  etag: string,
  error: Notebook.OperationFailed,
  agent: number | null = null,
) => SaveDecisionProviderMessage.RequestedSaveDecision({ target, etag, error, agent });

/** Answers the agent's question `agent`, when an agent asked for the save. */
const answer = (agent: number | null, result: Bridge.Answer) =>
  agent === null
    ? []
    : [Bridge.AnswerAgent.make({ id: agent, answer: result }).pipe(Command.asNoop)];

const declined: Bridge.Answer = { _tag: "Declined" };

/** Holds the save that waits for a decision and saves again with the option picked. */
export const SaveDecisionProvider = Html.component({
  name: "SaveDecisionProvider",
  model: Schema.Struct({
    pending: Schema.NullOr(Pending),
    /** The number the next request gets. */
    requests: Schema.Number,
  }),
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
  init: () => ({ pending: null, requests: 0 }),
  update: ($, message) => {
    const { pending, requests } = $.model;
    /** Opens the dialog for a new request, which supersedes the one before it. */
    const ask = (
      target: Notebook.Target,
      etag: string,
      error: Notebook.OperationFailed,
      agent: number | null,
    ) =>
      $.set({
        requests: requests + 1,
        pending: {
          request: requests,
          phase: "choosing",
          target,
          etag,
          detail: error.detail,
          decisions: error.decisions,
          picked: {},
          agent,
        },
      }).run(
        ...(pending?.agent === agent ? [] : answer(pending?.agent ?? null, declined)),
      );

    return SaveDecisionProviderMessage.match(message, {
      RequestedSaveDecision: ({ target, etag, error, agent }) =>
        error.decisions.length === 0
          ? $.send(ToastProvider, notice(failure(error))).run(
              ...answer(agent, declined),
            )
          : ask(target, etag, error, agent),
      PickedSaveOption: ({ decision, option }) => {
        if (pending?.phase !== "choosing") {
          return $.model;
        }
        const picked = { ...pending.picked, [decision]: option };

        if (!pending.decisions.every((entry) => picked[entry.id] !== undefined)) {
          return $.set({ requests, pending: { ...pending, picked } });
        }
        const { request } = pending;

        return $.set({
          requests,
          pending: { ...pending, phase: "submitting", picked },
        }).run(
          Notebook.Save.make({
            target: pending.target,
            etag: pending.etag,
            decisions: picked,
          }).pipe(
            Command.match({
              onSuccess: (etag) =>
                SaveDecisionProviderMessage.SucceededSave({ request, etag }),
              onFailure: (error) =>
                SaveDecisionProviderMessage.FailedSave({ request, error }),
            }),
          ),
        );
      },
      RequestedCloseSaveDecision: () =>
        $.set({ requests, pending: null }).run(
          ...answer(pending?.agent ?? null, declined),
        ),
      SucceededSave: ({ request, etag }) =>
        pending?.request === request
          ? $.set({ requests, pending: null }).run(
              ...answer(pending.agent, {
                _tag: "Confirmed",
                result: { saved: true, document: { etag } },
              }),
            )
          : $.model,
      FailedSave: ({ request, error }) =>
        pending?.request === request && error.decisions.length > 0
          ? ask(pending.target, pending.etag, error, pending.agent)
          : $.set({
              requests,
              pending: pending?.request === request ? null : pending,
            })
              .send(ToastProvider, notice(failure(error)))
              .run(
                ...(pending?.request === request
                  ? answer(pending.agent, {
                      _tag: "Confirmed",
                      result: Failure.local(
                        error.title,
                        error.detail ?? `The host answered ${error.status}.`,
                        "Call notebook_read, then notebook_save again.",
                      ),
                    })
                  : []),
              ),
    });
  },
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
          dialog.portal(h.div)?.children(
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
