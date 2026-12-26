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
 * the provider answers that question with how the save ended. Until the person picks
 * every option, keeping editing or a newer request declines it, and a question the
 * agent withdraws closes its dialog. Once the save is out, the answer waits for the
 * host's: saved, refused, or unknown when the reply never arrived, so the file may
 * have been written. Closing the dialog or replacing it leaves that save to finish.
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
import * as Popup from "@mori/design/Popup";
import { Button } from "@mori/design";
import { kitStyles } from "@mori/design/Kit";
import { sx } from "@mori/design/sx";
import * as stylex from "@stylexjs/stylex";
import { mayHaveRun } from "@mori/clients/Mutations";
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

/** A save that is out after its dialog closed or was replaced, for an agent's question. */
const Submitted = Schema.Struct({ request: Schema.Number, agent: Schema.Number });

const SaveDecisionProviderMessage = UiSchema.TaggedEnum({
  RequestedSaveDecision: {
    target: Notebook.Target,
    etag: Schema.String,
    error: Notebook.OperationFailed,
    agent: Schema.NullOr(Schema.Number),
  },
  PickedSaveOption: { decision: Schema.String, option: Schema.String },
  RequestedCloseSaveDecision: {},
  WithdrewSaveDecision: { agent: Schema.Number },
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

/**
 * Whether the document moved on before a save that followed an edit reached the host, as
 * when someone changes a cell while the last edit's run starts the runtime. The page has
 * nothing to say: the later edit comes with a save of its own, and without one the header
 * goes on showing unsaved changes.
 */
export const overtaken = (error: Notebook.OperationFailed) =>
  error.status === 412 && error.decisions.length === 0;

/**
 * A request to the {@link SaveDecisionProvider} above the sender to stop waiting for the
 * person on the agent's question `agent`, which no call waits on anymore.
 */
export const withdraw = (agent: number) =>
  SaveDecisionProviderMessage.WithdrewSaveDecision({ agent });

/** Answers the agent's question `agent`, when an agent asked for the save. */
const answer = (agent: number | null, result: Bridge.Answer) =>
  agent === null
    ? []
    : [Bridge.AnswerAgent.make({ id: agent, answer: result }).pipe(Command.asNoop)];

const declined: Bridge.Answer = { _tag: "Declined" };

const saved: Bridge.Answer = { _tag: "Confirmed", result: { saved: true } };

/** How a save the person finished failed, as the agent reads it. */
const failed = (error: Notebook.OperationFailed): Bridge.Answer => ({
  _tag: "Confirmed",
  result:
    error.status === 0 || mayHaveRun(error.status)
      ? Failure.unknown(error.detail ?? error.title)
      : Failure.local(
          error.title,
          error.detail ?? `The host answered ${error.status}.`,
          "Call notebook_read, then notebook_save again.",
        ),
});

/** Holds the save that waits for a decision and saves again with the option picked. */
export const SaveDecisionProvider = Html.component({
  name: "SaveDecisionProvider",
  model: Schema.Struct({
    pending: Schema.NullOr(Pending),
    /** Saves that are out for an agent's question after their dialog went. */
    submitted: Schema.Array(Submitted),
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
      "WithdrewSaveDecision",
    ],
  },
  restore: false,
}).make({
  init: () => ({ pending: null, submitted: [], requests: 0 }),
  update: ($, message) => {
    const { pending, submitted, requests } = $.model;
    /**
     * The saves still out once the dialog lets go of `pending`: one already sent keeps
     * its agent's question for the host's answer.
     */
    const released =
      pending?.phase === "submitting" && pending.agent !== null
        ? [...submitted, { request: pending.request, agent: pending.agent }]
        : submitted;
    /** The agent's question the dialog stops asking when it lets go of `pending`. */
    const dropped =
      pending?.phase === "choosing" ? answer(pending.agent, declined) : [];
    /** Opens the dialog for a new request, which supersedes the one before it. */
    const ask = (
      target: Notebook.Target,
      etag: string,
      error: Notebook.OperationFailed,
      agent: number | null,
    ) => {
      const same = pending !== null && pending.agent === agent;
      return $.set({
        requests: requests + 1,
        submitted: same ? submitted : released,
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
      }).run(...(same ? [] : dropped));
    };
    /** The save `request` was for, and the saves left out without it. */
    const settled = (request: number) => ({
      agent:
        pending?.request === request
          ? pending.agent
          : (submitted.find((entry) => entry.request === request)?.agent ?? null),
      pending: pending?.request === request ? null : pending,
      submitted: submitted.filter((entry) => entry.request !== request),
    });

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
          return $.set({ requests, submitted, pending: { ...pending, picked } });
        }
        const { request } = pending;

        return $.set({
          requests,
          submitted,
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
        $.set({ requests, submitted: released, pending: null }).run(...dropped),
      WithdrewSaveDecision: ({ agent }) =>
        $.set({
          requests,
          submitted: submitted.filter((entry) => entry.agent !== agent),
          pending:
            pending?.agent !== agent
              ? pending
              : pending.phase === "choosing"
                ? null
                : { ...pending, agent: null },
        }),
      SucceededSave: ({ request, etag }) => {
        const next = settled(request);
        return $.set({
          requests,
          submitted: next.submitted,
          pending: next.pending,
        }).run(...answer(next.agent, saved));
      },
      FailedSave: ({ request, error }) => {
        const next = settled(request);
        if (pending?.request === request && error.decisions.length > 0) {
          return ask(pending.target, pending.etag, error, pending.agent);
        }
        return $.set({ requests, submitted: next.submitted, pending: next.pending })
          .send(ToastProvider, notice(failure(error)))
          .run(...answer(next.agent, failed(error)));
      },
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
    const keep = Popup.keeper(h);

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
            dialog.backdrop(sx(h.div, stylex.attrs(kitStyles.dialogBackdrop))),
            dialog.popup(sx(h.div, stylex.attrs(kitStyles.dialogPopup))).children(
              ...keep("dialog", dialog, () => [
                dialog
                  .title(sx(h.h2, stylex.attrs(kitStyles.dialogTitle)))
                  .children("Save this document?"),
                dialog
                  .description(sx(h.p, stylex.attrs(kitStyles.dialogDescription)))
                  .children(
                    pending?.detail ??
                      "The host needs a choice before it saves this document.",
                  ),
                (pending?.decisions ?? []).map((decision) =>
                  h.fieldset
                    .key(decision.id)
                    .class("save-decision-choice")
                    .children(
                      sx(h.legend, stylex.attrs(kitStyles.fieldLabel)).children(
                        decision.prompt,
                      ),
                      sx(h.div, stylex.attrs(kitStyles.dialogActions)).children(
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
                sx(h.div, stylex.attrs(kitStyles.dialogActions)).children(
                  dialog
                    .close(Button(h, { variant: "quiet" }))
                    .children(saving ? "Saving…" : "Keep editing"),
                ),
              ]),
            ),
          ),
        ),
    });
  },
});
