/**
 * Answers one pending input, such as Python's `input()`, from inside a cell's console.
 *
 * The answer is typed into a field of its own and sent with `Notebook.Reply`. It is
 * kept as a `Schema.Redacted` value, so neither the message log nor history restore
 * holds what was typed, and a password prompt obscures it as it is entered.
 *
 * @module
 */
import { Command, UiSchema } from "@effect/ui";
import { ToastProvider } from "@effect/ui-kit";
import { Html } from "@effect/ui/html";
import { Button } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Redacted, Schema } from "effect";
import { failure, notice } from "../../components/Notice.ts";

const InputPromptMessage = UiSchema.TaggedEnum({
  UpdatedAnswer: { value: Schema.Redacted(Schema.String) },
  SubmittedAnswer: {},
  SucceededReply: {},
  FailedReply: { error: Notebook.OperationFailed },
});

export const InputPrompt = Html.component({
  name: "InputPrompt",
  props: Schema.Struct({ target: Notebook.Target, input: Snapshot.Input }),
  model: Schema.Struct({
    answer: Schema.Redacted(Schema.String),
    sending: Schema.Boolean,
  }),
  message: InputPromptMessage,
}).make({
  init: () => ({ answer: Redacted.make(""), sending: false }),
  update: {
    UpdatedAnswer: ($, { value }) => $.evolve({ answer: value }),
    // The input stays pending until the host's answered record arrives, so a second
    // submit waits for the first reply instead of sending another.
    SubmittedAnswer: ($) =>
      $.model.sending
        ? $.model
        : $.evolve({ sending: true }).run(
            Notebook.Reply.make({
              target: $.props.target,
              input: $.props.input.id,
              value: $.model.answer,
            }).pipe(
              Command.match({
                onSuccess: () => InputPromptMessage.SucceededReply(),
                onFailure: (error) => InputPromptMessage.FailedReply({ error }),
              }),
            ),
          ),
    SucceededReply: ($) => $.evolve({ sending: false }),
    FailedReply: ($, { error }) =>
      $.evolve({ sending: false }).send(ToastProvider, notice(failure(error))),
  },
  view: (h, model) => {
    const { input } = h.props;
    const field = `nb-input-${input.id}`;

    return h.form
      .class("nb-input")
      .attr("data-status", "pending")
      .on("submit", InputPromptMessage.SubmittedAnswer())
      .children(
        h.label
          .class("nb-input-prompt md-mono")
          .attr("for", field)
          .children(input.prompt),
        h.input
          .class("nb-input-field md-mono")
          .attrs({
            id: field,
            name: "answer",
            type: input.password ? "password" : "text",
            autocomplete: "off",
            spellcheck: "false",
            "aria-label": input.prompt.trim() === "" ? "Input" : input.prompt.trim(),
          })
          .disabled(model.sending)
          .value(Redacted.value(model.answer))
          .on("input", ({ value }) =>
            InputPromptMessage.UpdatedAnswer({ value: Redacted.make(value) }),
          ),
        Button(h, { variant: "secondary", size: "sm" })
          .attr("type", "submit")
          .disabled(model.sending)
          .children("Send"),
      );
  },
});
