/** Answers a pending execution prompt with a redacted line of text. @module */
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Button, Tag } from "@mori/design";
import * as Notebook from "@mori/view/Notebook";
import * as Snapshot from "@mori/view/Snapshot";
import { Redacted, Schema } from "effect";
import "./inputs.css";

const InputPromptMessage = UiSchema.TaggedEnum({
  UpdatedAnswer: { value: Schema.Redacted(Schema.String) },
  SubmittedAnswer: {},
  SucceededReply: {},
  FailedReply: { error: Notebook.OperationFailed },
});

/** Displays a prompt and accepts at most one successful submission per input id. */
export const InputPrompt = Html.component({
  name: "InputPrompt",
  props: Schema.Struct({
    target: Notebook.Target,
    input: Snapshot.Input,
    writable: Schema.Boolean,
    /**
     * Whether the page shows the notebook as it is now. Until it does, the control
     * keeps what was typed and sends nothing.
     */
    ready: Schema.Boolean,
  }),
  model: Schema.Struct({
    answer: Schema.Redacted(Schema.String),
    sending: Schema.Boolean,
    settled: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: InputPromptMessage,
}).make({
  init: () => ({
    answer: Redacted.make(""),
    sending: false,
    settled: false,
    error: null,
  }),
  update: {
    UpdatedAnswer: ($, { value }) => $.evolve({ answer: value, error: null }),
    SubmittedAnswer: ($) =>
      !$.props.writable ||
      !$.props.ready ||
      $.props.input.status !== "pending" ||
      $.model.sending ||
      $.model.settled
        ? $.model
        : $.evolve({ sending: true, error: null }).run(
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
    SucceededReply: ($) =>
      $.evolve({ sending: false, settled: true, answer: Redacted.make("") }),
    FailedReply: ($, { error }) => {
      const settled = error.status === 409 || error.status === 404;
      return $.evolve({
        sending: false,
        settled,
        answer: settled ? Redacted.make("") : $.model.answer,
        error: settled ? "This prompt has closed." : (error.detail ?? error.title),
      });
    },
  },
  view: (h, model) => {
    const { input, writable, ready } = h.props;
    if (input.status !== "pending" || !writable || model.settled) {
      return h.p
        .class("nb-input")
        .attr("data-status", input.status)
        .children(
          h.span.class("nb-input-prompt md-mono").children(input.prompt || "Input"),
          input.status !== "pending"
            ? Tag(h).children(input.status)
            : model.error !== null
              ? Tag(h).children(model.error)
              : model.settled
                ? Tag(h).children("answered")
                : Tag(h, "running").children("waiting for an answer"),
        );
    }

    return h.form
      .class("nb-input")
      .attr("data-status", "pending")
      .on("submit", InputPromptMessage.SubmittedAnswer())
      .children(
        h.label.class("nb-input-label").children(
          h.span.class("nb-input-prompt md-mono").children(input.prompt || "Input"),
          h.input
            .class("nb-input-field md-mono")
            .attrs({
              name: "answer",
              type: input.password ? "password" : "text",
              autocomplete: "off",
              autocapitalize: "off",
              autocorrect: "off",
              spellcheck: "false",
              enterkeyhint: "send",
              "aria-label": input.prompt.trim() || "Input",
            })
            .disabled(model.sending)
            .value(Redacted.value(model.answer))
            .on("input", ({ value }) =>
              InputPromptMessage.UpdatedAnswer({ value: Redacted.make(value) }),
            ),
        ),
        Button(h, { variant: "secondary", size: "sm" })
          .attr("type", "submit")
          .disabled(model.sending || !ready)
          .children("Send"),
        model.error !== null &&
          h.span.class("binding-error").attr("role", "alert").children(model.error),
      );
  },
});
